import test from "node:test";
import assert from "node:assert/strict";
import WebSocket from "ws";
import { CodexClient } from "../src/codexClient";

function attachOpenSocket(client: CodexClient, send: (data: string) => void) {
  (client as unknown as { ws: { readyState: number; send: (data: string) => void } }).ws = {
    readyState: WebSocket.OPEN,
    send,
  };
}

test("sendRequest writes json-rpc payload and resolves on result", async () => {
  const client = new CodexClient("ws://localhost:8765");
  let sent = "";
  attachOpenSocket(client, (data) => {
    sent = data;
  });

  const pending = client.sendRequest("ping", { ok: true });
  (client as unknown as { handleMessage: (data: string) => void }).handleMessage(
    JSON.stringify({ id: 1, result: { pong: true } }),
  );

  await assert.doesNotReject(async () => {
    const result = await pending;
    assert.deepEqual(result, { pong: true });
  });
  assert.equal(sent, JSON.stringify({ id: 1, method: "ping", params: { ok: true } }));
});

test("sendRequest rejects on error response", async () => {
  const client = new CodexClient("ws://localhost:8765");
  attachOpenSocket(client, () => {});

  const pending = client.sendRequest("doWork");
  (client as unknown as { handleMessage: (data: string) => void }).handleMessage(
    JSON.stringify({ id: 1, error: { message: "failed" } }),
  );

  await assert.rejects(pending, (err) => {
    assert.deepEqual(err, { message: "failed" });
    return true;
  });
});

test("sendRequest handles a response that arrives during send", async () => {
  const client = new CodexClient("ws://localhost:8765");
  attachOpenSocket(client, () => {
    (client as unknown as { handleMessage: (data: string) => void }).handleMessage(
      JSON.stringify({ id: 1, result: { ok: true } }),
    );
  });

  const result = await client.sendRequest("ping");
  assert.deepEqual(result, { ok: true });
});

test("handleMessage emits notification and request events", async () => {
  const client = new CodexClient("ws://localhost:8765");

  const notification = new Promise<{ method: string }>((resolve) => {
    client.once("notification", (note) => resolve(note as { method: string }));
  });
  const request = new Promise<{ method: string; id: number }>((resolve) => {
    client.once("request", (req) => resolve(req as { method: string; id: number }));
  });

  (client as unknown as { handleMessage: (data: string) => void }).handleMessage(
    JSON.stringify({ method: "note/test" }),
  );
  (client as unknown as { handleMessage: (data: string) => void }).handleMessage(
    JSON.stringify({ id: 9, method: "req/test" }),
  );

  assert.equal((await notification).method, "note/test");
  const req = await request;
  assert.equal(req.method, "req/test");
  assert.equal(req.id, 9);
});
