import { EventEmitter } from "events";
import WebSocket from "ws";
import type { ClientNotification } from "../protocol/ClientNotification";
import type { ClientRequest } from "../protocol/ClientRequest";
import type { InitializeParams } from "../protocol/InitializeParams";
import type { InitializeResponse } from "../protocol/InitializeResponse";
import type { RequestId } from "../protocol/RequestId";
import type { ServerNotification } from "../protocol/ServerNotification";
import type { ServerRequest } from "../protocol/ServerRequest";

// ---------------------------------------------------------------------------
// JSON-RPC wire types
// ---------------------------------------------------------------------------
export type JsonRpcRequest = { id: RequestId; method: string; params?: unknown };
export type JsonRpcResponse = { id: RequestId; result?: unknown; error?: unknown };
export type JsonRpcNotification = { method: string; params?: unknown };

// ---------------------------------------------------------------------------
// Emitter typings
// ---------------------------------------------------------------------------
export interface CodexClientEvents {
  notification: (note: ServerNotification) => void;
  request: (req: ServerRequest) => void;
  error: (err: Error) => void;
  close: () => void;
  connected: () => void;
  reconnected: () => void;
}

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------
export class CodexClient extends EventEmitter {
  private ws: WebSocket | null = null;
  private url: string;
  private initialized = false;
  private pending = new Map<
    RequestId,
    { resolve: (v: unknown) => void; reject: (e: unknown) => void; timer?: ReturnType<typeof setTimeout> }
  >();
  private nextId = 1;

  /** Track whether a connect attempt is already in flight. */
  private connecting = false;

  /** Queue of callers waiting for the current connect() to finish. */
  private connectWaiters: { resolve: () => void; reject: (e: unknown) => void }[] = [];

  /** Default per-request timeout (ms). 0 = no timeout. */
  requestTimeoutMs = 120_000;

  /** Ping interval handle for keepalive. */
  private pingInterval: ReturnType<typeof setInterval> | null = null;

  /** Ping interval in ms. */
  private readonly PING_INTERVAL_MS = 30_000;

  /** Maximum retries when the websocket ingress queue is temporarily full. */
  private readonly MAX_OVERLOAD_RETRIES = 5;

  /** Whether automatic reconnection is enabled. */
  autoReconnect = true;

  /** Current reconnect backoff delay (ms). */
  private reconnectDelay = 1_000;
  private readonly MAX_RECONNECT_DELAY = 30_000;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  /** Whether the client was intentionally disconnected. */
  private intentionalClose = false;

  constructor(url: string) {
    super();
    this.url = url;
  }

  // -----------------------------------------------------------------------
  // Public helpers
  // -----------------------------------------------------------------------

  get isConnected(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  get isInitialized(): boolean {
    return this.initialized;
  }

  setUrl(url: string) {
    if (this.url !== url) {
      this.url = url;
      // Close the existing connection so the next connect() opens to the new URL.
      this.initialized = false;
      this.stopPing();
      if (this.reconnectTimer) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }
      if (this.ws) {
        this.ws.removeAllListeners();
        this.ws.terminate();
        this.ws = null;
      }
      this.rejectAllPending("URL changed – reconnecting");
    }
  }

  // -----------------------------------------------------------------------
  // Connection
  // -----------------------------------------------------------------------

  async connect(): Promise<void> {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      return;
    }

    // If already connecting, piggy-back on the existing attempt.
    if (this.connecting) {
      return new Promise<void>((resolve, reject) => {
        this.connectWaiters.push({ resolve, reject });
      });
    }

    this.connecting = true;
    this.intentionalClose = false;

    try {
      await new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(this.url);
        this.ws = ws;

        ws.on("open", () => {
          this.reconnectDelay = 1_000; // reset backoff on successful connect
          this.startPing();
          this.emit("connected");
          resolve();
        });

        ws.on("error", (err: Error) => {
          this.emit("error", err);
          reject(err);
        });

        ws.on("close", () => {
          this.stopPing();
          this.initialized = false;
          this.rejectAllPending("WebSocket closed");
          this.emit("close");
          this.scheduleReconnect();
        });

        ws.on("message", (data: WebSocket.RawData) => this.handleMessage(data));
      });

      // Resolve any piggy-backed callers.
      for (const w of this.connectWaiters) {
        w.resolve();
      }
    } catch (err) {
      for (const w of this.connectWaiters) {
        w.reject(err);
      }
      this.scheduleReconnect();
      throw err;
    } finally {
      this.connectWaiters = [];
      this.connecting = false;
    }
  }

  disconnect() {
    this.intentionalClose = true;
    this.stopPing();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.removeAllListeners();
      this.ws.close();
      this.ws = null;
    }
    this.initialized = false;
    this.rejectAllPending("Client disconnected");
  }

  // -----------------------------------------------------------------------
  // Ping / Pong keepalive
  // -----------------------------------------------------------------------

  private startPing() {
    this.stopPing();
    this.pingInterval = setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        // Best-effort keepalive only. The app-server websocket transport is
        // experimental, so do not force-close the connection if the peer does
        // not answer protocol-level pings promptly.
        this.ws.ping();
      }
    }, this.PING_INTERVAL_MS);
  }

  private stopPing() {
    if (this.pingInterval) {
      clearInterval(this.pingInterval);
      this.pingInterval = null;
    }
  }

  // -----------------------------------------------------------------------
  // Automatic reconnection
  // -----------------------------------------------------------------------

  private scheduleReconnect() {
    if (!this.autoReconnect || this.intentionalClose || this.reconnectTimer) {
      return;
    }
    const delay = this.reconnectDelay;
    this.reconnectDelay = Math.min(this.reconnectDelay * 2, this.MAX_RECONNECT_DELAY);

    this.reconnectTimer = setTimeout(async () => {
      this.reconnectTimer = null;
      try {
        await this.connect();
        this.emit("reconnected");
      } catch {
        // connect() failure already schedules the next attempt.
      }
    }, delay);
  }

  // -----------------------------------------------------------------------
  // Initialize handshake
  // -----------------------------------------------------------------------

  async ensureInitialized(params: InitializeParams): Promise<InitializeResponse> {
    if (this.initialized && this.isConnected) {
      return { userAgent: "" } as InitializeResponse;
    }
    await this.connect();
    const result = (await this.sendRequest("initialize", params)) as InitializeResponse;
    this.sendNotification({ method: "initialized" } satisfies ClientNotification);
    this.initialized = true;
    return result;
  }

  // -----------------------------------------------------------------------
  // Request / Response / Notification
  // -----------------------------------------------------------------------

  async sendRequest(method: ClientRequest["method"] | string, params?: unknown): Promise<unknown> {
    let attempt = 0;

    for (;;) {
      try {
        return await this.sendRequestOnce(method, params);
      } catch (err) {
        if (!this.isRetryableOverloadError(err) || attempt >= this.MAX_OVERLOAD_RETRIES) {
          throw err;
        }

        const baseDelay = Math.min(250 * 2 ** attempt, 4_000);
        const jitter = Math.floor(Math.random() * 250);
        attempt += 1;
        await new Promise((resolve) => setTimeout(resolve, baseDelay + jitter));
      }
    }
  }

  private async sendRequestOnce(method: ClientRequest["method"] | string, params?: unknown): Promise<unknown> {
    const id = this.nextId++;
    const payload: JsonRpcRequest = { id, method, params };

    return new Promise((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      if (this.requestTimeoutMs > 0) {
        timer = setTimeout(() => {
          const entry = this.pending.get(id);
          if (entry) {
            this.pending.delete(id);
            reject(new Error(`Request ${method} (id=${id}) timed out after ${this.requestTimeoutMs}ms`));
          }
        }, this.requestTimeoutMs);
      }
      this.pending.set(id, { resolve, reject, timer });

      try {
        this.send(payload);
      } catch (err) {
        if (timer) {
          clearTimeout(timer);
        }
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  sendResponse(id: RequestId, result: unknown) {
    const payload: JsonRpcResponse = { id, result };
    this.send(payload);
  }

  sendError(id: RequestId, error: unknown) {
    const payload: JsonRpcResponse = { id, error };
    this.send(payload);
  }

  sendNotification(note: JsonRpcNotification | ClientNotification) {
    this.send(note as JsonRpcNotification);
  }

  // -----------------------------------------------------------------------
  // Internals
  // -----------------------------------------------------------------------

  private handleMessage(data: WebSocket.RawData) {
    let msg: unknown;
    try {
      msg = JSON.parse(data.toString());
    } catch (err) {
      this.emit("error", err as Error);
      return;
    }

    if (typeof msg !== "object" || msg === null) {
      return;
    }

    const record = msg as Record<string, unknown>;
    const hasId = Object.prototype.hasOwnProperty.call(record, "id");
    const hasMethod = typeof record.method === "string";

    // Server request (has both method and id)
    if (hasMethod && hasId) {
      this.emit("request", record as unknown as ServerRequest);
      return;
    }

    // Server notification (method but no id)
    if (hasMethod) {
      this.emit("notification", record as unknown as ServerNotification);
      return;
    }

    // Response to one of our requests (id but no method)
    if (hasId) {
      const id = record.id as RequestId;
      const entry = this.pending.get(id);
      if (!entry) {
        return;
      }
      this.pending.delete(id);
      if (entry.timer) {
        clearTimeout(entry.timer);
      }
      if (record.error) {
        entry.reject(record.error);
      } else {
        entry.resolve(record.result);
      }
    }
  }

  private send(payload: JsonRpcRequest | JsonRpcNotification | JsonRpcResponse) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error("Codex app-server WebSocket is not connected.");
    }
    this.ws.send(JSON.stringify(payload));
  }

  private rejectAllPending(reason: string) {
    for (const [, entry] of this.pending) {
      if (entry.timer) {
        clearTimeout(entry.timer);
      }
      entry.reject(new Error(reason));
    }
    this.pending.clear();
  }

  private isRetryableOverloadError(err: unknown): boolean {
    if (!err || typeof err !== "object") {
      return false;
    }

    const record = err as { code?: unknown; message?: unknown };
    return record.code === -32001 || record.message === "Server overloaded; retry later.";
  }
}
