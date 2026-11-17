// A chat watched in its pane ends a run as idle, so Herdr has no unseen "done" to toast.
import { test } from "node:test";
import assert from "node:assert/strict";
import { idle } from "./harness.ts";
import { startClaude } from "../fake-claude/host.ts";

test("set_watched: a run that ends watched reports idle, an unwatched one done", async () => {
  const h = await startClaude({
    name: "watched", speed: 0.5,
    scenario: { turns: [{ match: "one", steps: [{ text: "First." }] }, { match: "two", steps: [{ text: "Second." }] }] },
  });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000, "started");
    await c.req("send", { text: "one", mode: "auto" });
    await h.waitStatus(/^done/);
    await c.req("set_watched", { on: true });
    const before = h.statuses.length;
    await c.req("send", { text: "two", mode: "auto" });
    await c.waitFor((x) => idle(x) && x.items.some((i: any) => i.kind === "assistant" && i.text === "Second."), 10_000, "second answer");
    await h.waitStatus(/^idle/);
    const after = h.statuses.slice(before).map((s) => s.replace(/\(.*/, ""));
    assert.ok(after.includes("working"), `the second run worked: ${after}`);
    assert.ok(!after.includes("done"), `no done after a watched run: ${after}`);
  } finally {
    await h.stop();
  }
});
