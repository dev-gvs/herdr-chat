import { test } from "node:test";
import assert from "node:assert/strict";
import type { Chat } from "../../host/chat.ts";
import { ChatClient } from "../../host/client.ts";
import { ChatServer } from "../../host/server.ts";

test("refreshing a historical image only updates clients that loaded the reply", async (t) => {
  const old = { kind: "assistant" as const, ts: 1, streaming: false, id: "a1", text: "composer screenshot" };
  const recent = { kind: "user", id: "u2", text: "why not Kate" };
  const chat = {
    sinks: [], opts: { chat: "test" }, flush() {},
    timeline: { items: [old, recent] },
    snapshotData: () => ({ state: {}, items: [recent], hasOlder: true }),
    op: () => ({ items: [old] }),
  };
  const server = new ChatServer(chat as unknown as Chat, "token", () => {});
  t.after(() => server.close());
  const { port } = await server.listen();
  const tail = await ChatClient.connect(port, "token");
  const reader = await ChatClient.connect(port, "token");
  t.after(() => { tail.close(); reader.close(); });
  for (const op of ["history", "history_window"]) {
    server.snapshot();
    const page = await reader.req(op);
    reader.items.unshift(...page.items);
    const refreshed = { ...old, text: "image unavailable" };
    const answer = { ...old, id: "a3", text: "Kate" };
    server.patch({ state: {}, upsert: [refreshed, answer], remove: [] });
    await Promise.all([tail.req("ping"), reader.req("ping")]);
    assert.deepEqual(tail.items, [recent, answer]);
    assert.deepEqual(reader.items, [refreshed, recent, answer]);
    assert.deepEqual(tail.seqErrors, []);
  }
});
