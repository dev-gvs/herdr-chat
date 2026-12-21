// Codex: background terminals listed past the end of the turn (polled), their
// streamed output and Stop; a `!command` is thread/shellCommand, a turn of its
// own that isn't an autonomous run.
import { test } from "node:test";
import assert from "node:assert/strict";
import { idle } from "./harness.ts";
import { codexHost } from "../fake-codex/host.ts";

test("codex: a background terminal stays listed after the turn, shows its output, and stops", async () => {
  const h = await codexHost({
    name: "cx-bg",
    scenario: {
      prompts: [{ match: "dev server", steps: [{ background: { processId: "77", command: "npm run dev", output: ["ready on :5173\n", "GET /\n"], forever: true } }, { text: "It runs." }] }],
    },
    env: { HERDR_CHAT_CODEX_BG_POLL_MS: "100" },
  });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    assert.equal(c.state.capabilities.background, true);
    await c.req("send", { text: "Start the dev server" });
    await c.waitFor((x) => idle(x) && x.items.some((i) => i.kind === "assistant" && i.text === "It runs."), 10_000, "turn done");
    await c.waitFor((x) => x.state.background?.length === 1, 5000, "the terminal listed");
    const [task] = c.state.background;
    assert.equal(task.id, "77");
    assert.equal(task.kind, "command");
    assert.equal(task.command, "npm run dev", "the shell wrapper taken off");
    assert.ok(task.item && c.items.some((i) => i.id === task.item), "linked to its card");
    await new Promise((r) => setTimeout(r, 300));
    assert.match((await c.req("background_output", { task: "77" })).text, /ready on :5173\nGET \//);
    await c.req("background_stop", { task: "77" });
    await c.waitFor((x) => x.state.background?.length === 0, 5000, "stopped");
    assert.equal(c.items.find(i => i.taskResult)?.taskResult.status, "Stopped");
    assert.equal(h.requests("thread/backgroundTerminals/terminate").at(-1).params.processId, "77");
  } finally {
    await h.stop();
  }
});

test("codex: !command is thread/shellCommand: a shell card, a run the person started, no message", async () => {
  const h = await codexHost({ name: "cx-shell" });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    assert.equal(c.state.capabilities.shell, true);
    await c.req("shell", { command: "echo hi; exit 2" });
    await c.waitFor((x) => idle(x) && x.items.some((i) => i.kind === "tool" && i.shell && i.status !== "running"), 10_000, "shell done");
    const card = c.items.find((i) => i.kind === "tool" && i.shell)!;
    assert.equal(card.detail.type, "bash");
    assert.equal(card.detail.command, "echo hi; exit 2");
    assert.equal(card.detail.exitCode, 2);
    assert.equal(card.status, "error");
    assert.match(card.output, /^hi/);
    assert.equal(h.requests("thread/shellCommand")[0].params.command, "echo hi; exit 2");
    assert.ok(!c.items.some((i) => i.kind === "notice" && /on its own/.test(i.text)), "not an autonomous run");
    assert.ok(!c.items.some((i) => i.kind === "user"));
  } finally {
    await h.stop();
  }
});

test("polling drops vanished terminals without inventing an exit result", async () => {
  const { CodexBackground } = await import("../../host/providers/codex/background.ts");
  const events: any[] = [];
  let data = ["unknown", "failed", "done"].map(id => ({ processId: id, itemId: id }));
  const bg = new CodexBackground({
    thread: () => "t", busy: () => true, request: async () => ({ data }),
    emit: e => events.push(e), log() {},
  });
  await bg.refresh();
  bg.completed({ id: "unknown", source: "unifiedExecStartup", status: "completed" });
  bg.completed({ id: "failed", status: "failed", exitCode: 3 });
  bg.completed({ id: "done", status: "completed", exitCode: 0 });
  data = [];
  await bg.refresh();
  assert.deepEqual(events.filter(e => e.type === "task_finished").map(e => [e.task, e.status]),
    [["failed", "Failed"], ["done", "Finished"]]);
  assert.deepEqual(events.at(-1), { type: "background", tasks: [] });
});
