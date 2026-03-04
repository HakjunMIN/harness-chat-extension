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
  requestTimeoutMs = 30_000;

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

    try {
      await new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(this.url);
        this.ws = ws;

        ws.on("open", () => {
          this.emit("connected");
          resolve();
        });

        ws.on("error", (err: Error) => {
          this.emit("error", err);
          reject(err);
        });

        ws.on("close", () => {
          this.initialized = false;
          this.rejectAllPending("WebSocket closed");
          this.emit("close");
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
      throw err;
    } finally {
      this.connectWaiters = [];
      this.connecting = false;
    }
  }

  disconnect() {
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.initialized = false;
    this.rejectAllPending("Client disconnected");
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
    const id = this.nextId++;
    const payload: JsonRpcRequest = { id, method, params };
    this.send(payload);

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
}
