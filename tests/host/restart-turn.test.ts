import { codexHost } from "../fake-codex/host.ts";
import { idle } from "./harness.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RestartTurn } from "../../host/providers/codex/restart.ts";

test("restart continuation matches the latest interrupted turn exactly once and respects stop", () => {
  const dir = mkdtempSync(join(tmpdir(), "restart-turn-"));
  try {
    const file = join(dir, "pending");
    const previous = new RestartTurn(file);
    const next = new RestartTurn(file);
    const interrupted = { id: "a", status: "interrupted" };
    for (const [thread, id, status] of [["other", "a", "interrupted"], ["one", "a", "completed"], ["one", "a", "inProgress"], ["one", "b", "interrupted"]] as const) {
      previous.remember("one", "a");
      next.recover(thread, { id, status });
      assert.equal(next.take(), null);
    }
    previous.remember("one", "a");
    previous.clear();
    next.recover("one", interrupted);
    assert.equal(next.take(), null);
    previous.remember("one", "a");
    next.recover("one", interrupted);
    assert.match(next.take()!, /Do not repeat/);
    next.remember("one", "b");
    next.recover("one", { ...interrupted, id: "b" });
    assert.equal(next.take(), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the host resumes only the interrupted turn, without resending the original command", async () => {
  const dir = mkdtempSync(join(tmpdir(), "restart-host-"));
  const thread = "019a0000-0000-7000-8000-000000000001";
  const session = join("/tmp", "rollout-2026-11-03T10-00-00-" + thread + ".jsonl");
  mkdirSync(join(dir, "state", "chats"), { recursive: true });
  new RestartTurn(join(dir, "state", "chats", "c-test.turn")).remember(thread, "a");
  const history = [{ id: "a", status: "interrupted", items: [
    { type: "userMessage", id: "u", content: [{ type: "text", text: "start my server" }] }
  ] }];
  const h = await codexHost({ name: "cx-restart", dir, session, env: { HERDR_CHAT_CONTINUE_ON_RESTART: "1" },
    scenario: { history, prompts: [{ match: "chat host restarted", steps: [{ text: "Already done" }] }] } });
  try {
    await h.client.waitFor(x => idle(x) && x.items.some(i => i.text === "Already done"), 6000);
    const requests = h.requests("turn/start");
    assert.equal(requests.length, 1);
    assert.doesNotMatch(requests[0].params.input[0].text, /start my server/);
  } finally {
    await h.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("interrupting a subagent targets only its thread and turn", async () => {
  const h = await codexHost({ name: "cx-child", scenario: { prompts: [{ match: "delegate", steps: [
    { subagent: { prompt: "check", steps: [{ wait: 3000 }] } }, { text: "Parent finished" }
  ] }] } });
  try {
    const c = h.client;
    await c.waitFor(idle, 5000);
    await c.req("send", { text: "delegate" });
    await c.waitFor(x => Object.keys(x.state.foreground ?? {}).length === 1, 5000);
    const task = String(Object.values(c.state.foreground)[0]);
    await c.req("background_stop", { task });
    const interrupt = h.requests("turn/interrupt")[0].params;
    assert.equal("child:" + interrupt.threadId, task);
    assert.notEqual(interrupt.threadId, h.requests("turn/start")[0].params.threadId);
    await c.waitFor(x => idle(x) && x.items.some(i => i.text === "Parent finished"), 5000);
  } finally { await h.stop(); }
});
