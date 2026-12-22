// Claude Code: background work listed past the end of the turn, its output and
// Stop; a `!command` runs beside the conversation as a shell card, and the
// model reads it with the next prompt, as the TUI's `!` does.
import { test } from "node:test";
import assert from "node:assert/strict";
import { idle } from "./harness.ts";
import { startClaude } from "../fake-claude/host.ts";

test("claude: a background shell and a monitor stay listed after the turn, show their output, and stop one at a time", async () => {
  const h = await startClaude({
    name: "claude-bg", speed: 4,
    scenario: {
      turns: [{
        match: "dev server",
        steps: [
          { bgTask: { id: "bdev", command: "npm run dev", description: "Start the dev server", lines: ["ready on :5173", "GET /"], everyMs: 200, forever: true } },
          { bgTask: { id: "bmon", tool: "Monitor", command: "tail -f log", description: "Watch the log", lines: ["tick"], everyMs: 200, forever: true } },
          { text: "Both are running." },
        ],
      }],
    },
  });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    assert.equal(c.state.capabilities.background, true);
    await c.req("send", { text: "Start the dev server" });
    await c.waitFor((x) => idle(x) && x.items.some((i) => i.kind === "assistant" && i.text === "Both are running."), 10_000, "turn done");
    await c.waitFor((x) => x.state.background?.length === 2, 5000, "two tasks after the turn");
    const [dev, mon] = c.state.background;
    assert.equal(dev.id, "bdev");
    assert.equal(dev.kind, "command");
    assert.equal(dev.command, "npm run dev", "the command from the Bash card");
    assert.equal(dev.description, "Start the dev server");
    assert.equal(dev.output, true);
    assert.ok(dev.item && c.items.some((i) => i.id === dev.item && i.kind === "tool"), "linked to its tool card");
    assert.equal(mon.kind, "monitor", "a Monitor's shell is a monitor");
    await new Promise((r) => setTimeout(r, 300));
    const out = await c.req("background_output", { task: "bdev" });
    assert.match(out.text, /ready on :5173/);
    await c.req("background_stop", { task: "bdev" });
    await c.waitFor((x) => x.state.background?.length === 1 && x.state.background[0].id === "bmon", 5000, "the dev server gone");
    assert.equal(h.controls("stop_task").at(-1).request.task_id, "bdev");
    await c.req("background_stop", {});
    await c.waitFor((x) => x.state.background?.length === 0, 5000, "stop all");
    await assert.rejects(c.req("background_output", { task: "bdev" }), /no output/);
  } finally {
    await h.stop();
  }
});

test("claude: !command runs without a turn, shows as a shell card with its exit code, and the next prompt carries it", async () => {
  const h = await startClaude({ name: "claude-shell", speed: 4 });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    assert.equal(c.state.capabilities.shell, true);
    await c.req("shell", { command: "echo hi; echo oops >&2; exit 3" });
    await c.waitFor((x) => x.items.some((i) => i.kind === "tool" && i.shell && i.status !== "running"), 5000, "shell done");
    const card = c.items.find((i) => i.kind === "tool" && i.shell)!;
    assert.equal(card.status, "error");
    assert.equal(card.detail.type, "bash");
    assert.equal(card.detail.command, "echo hi; echo oops >&2; exit 3");
    assert.equal(card.detail.exitCode, 3);
    assert.equal(card.output, "hi\noops");
    assert.equal(c.state.phase, "idle", "no run");
    assert.ok(!c.items.some((i) => i.kind === "user"), "the CLI's rows are not messages");
    const sent = h.inputs().find((r) => r.type === "bash_command");
    assert.equal(sent.command, "echo hi; echo oops >&2; exit 3");

    await c.req("shell", { command: "printf ok" });
    await c.waitFor((x) => x.items.filter((i) => i.kind === "tool" && i.shell && i.status === "done").length === 1, 5000, "second shell");
    assert.equal(c.items.find((i) => i.kind === "tool" && i.shell && i.status === "done")!.detail.exitCode, 0);

    await c.req("send", { text: "what did that print?" });
    await c.waitFor((x) => idle(x) && x.items.some((i) => i.kind === "assistant"), 10_000, "answer");
    const prompt = h.inputs().find((r) => r.type === "user");
    const texts = prompt.message.content.map((b: any) => b.text);
    assert.deepEqual(texts, [
      "<bash-input>echo hi; echo oops &gt;&amp;2; exit 3</bash-input>",
      "<bash-stdout>hi</bash-stdout><bash-stderr>oops</bash-stderr><bash-exit-code>3</bash-exit-code>",
      "<bash-input>printf ok</bash-input>",
      "<bash-stdout>ok</bash-stdout><bash-stderr></bash-stderr>",
      "what did that print?",
    ]);
    assert.equal(c.items.find((i) => i.kind === "user")!.text, "what did that print?", "the bubble is only what was typed");
    await c.req("send", { text: "again" });
    await c.waitFor((x) => idle(x) && x.items.filter((i) => i.kind === "assistant").length === 2, 10_000, "second answer");
    assert.equal(typeof h.inputs().filter((r) => r.type === "user")[1].message.content, "string", "sent once");

    // The transcript rebuilds the shell cards before the prompt that carried them.
    await c.req("resume");
    await c.waitFor((x) => idle(x) && x.items.some((i) => i.kind === "user"), 10_000, "resumed");
    const kinds = c.items.filter((i) => i.kind === "tool" || i.kind === "user").map((i) => (i.kind === "user" ? `user ${i.text}` : `shell ${i.detail.command} ${i.detail.exitCode}`));
    assert.deepEqual(kinds.slice(0, 3), ["shell echo hi; echo oops >&2; exit 3 3", "shell printf ok 0", "user what did that print?"]);
  } finally {
    await h.stop();
  }
});

test("claude: the TUI's own ! rows in a transcript become shell cards, not messages", async () => {
  const { mkdtempSync, writeFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { historyEvents } = await import("../../host/providers/claude/history.ts");
  const dir = mkdtempSync(join(tmpdir(), "claude-shell-"));
  const file = join(dir, "s.jsonl");
  const rec = (uuid: string, parentUuid: string | null, content: unknown) => JSON.stringify({ type: "user", uuid, parentUuid, timestamp: "2026-11-20T10:00:00Z", message: { role: "user", content } });
  writeFileSync(file, [
    rec("u1", null, "<bash-input>ls</bash-input>"),
    rec("u2", "u1", "<bash-stdout>a.ts\nb.ts</bash-stdout><bash-stderr></bash-stderr>"),
    rec("u3", "u2", "<bash-input>false</bash-input>"),
    rec("u4", "u3", "<bash-stdout></bash-stdout><bash-stderr></bash-stderr><bash-exit-code>1</bash-exit-code>"),
    rec("u5", "u4", "now fix it"),
  ].join("\n") + "\n");
  const evs = historyEvents(file);
  const ended = evs.filter((e) => e.type === "tool_ended") as any[];
  assert.deepEqual(ended.map((e) => [e.args.command, e.output, e.result.exitCode, e.shell]), [["ls", "a.ts\nb.ts", 0, true], ["false", "", 1, true]]);
  assert.deepEqual(evs.filter((e) => e.type === "user_message").map((e: any) => e.text), ["now fix it"]);
});

test("claude: a launch receipt leaves the agent running across turns until its report arrives", async () => {
  const h = await startClaude({ name: "claude-agent-receipt", scenario: { turns: [{
    match: "review", steps: [
      { subagent: { description: "Review", background: "outlives", steps: [{ sleep: 1800 }], report: "Reviewed." } },
      { text: "Working." },
    ],
  }] } });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    await c.req("send", { text: "review" });
    await c.waitFor(x => idle(x) && x.state.background?.length === 1, 10_000);
    const agent = () => c.items.find(i => i.detail?.type === "agent");
    assert.equal(agent()?.status, "running");
    await c.waitFor(() => agent()?.status === "done", 10_000);
    assert.equal(agent()?.output, "Reviewed.");
  } finally {
    await h.stop();
  }
});

test("claude: replay respects agent outcomes, including a delivered handback without a notification", async t => {
  const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { historyEvents } = await import("../../host/providers/claude/history.ts");
  const { Timeline } = await import("../../host/timeline.ts");
  const { CLAUDE_TOOLS } = await import("../../host/providers/claude/tools.ts");
  const dir = mkdtempSync(join(tmpdir(), "claude-reports-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "s.jsonl");
  const sub = join(dir, "s", "subagents");
  mkdirSync(sub, { recursive: true });
  const rows = [
    { type: "assistant", uuid: "a", message: { content: [{ type: "tool_use", name: "Agent", id: "call", input: {} }] } },
    { type: "user", uuid: "ack", parentUuid: "a", toolUseResult: { agentId: "worker", status: "async_launched" },
      message: { content: [{ type: "tool_result", tool_use_id: "call", content: "Launched" }] } },
  ];
  function replay(status?: string) {
    const records = status ? [...rows, { type: "system", subtype: "task_notification", task_id: "worker", status, uuid: "n", parentUuid: "ack" }] : rows;
    writeFileSync(file, records.map(r => JSON.stringify(r)).join("\n"));
    const tl = new Timeline(dir, null, CLAUDE_TOOLS);
    tl.load(historyEvents(file));
    tl.closeOpen("settled", "Claude");
    return tl.items.find(i => i.kind === "tool" && i.name === "Agent") as any;
  }
  assert.equal(replay().status, "running");
  assert.equal(replay("failed").status, "error");
  assert.equal(replay("stopped").status, "declined");
  writeFileSync(join(sub, "agent-worker.jsonl"), [
    { type: "assistant", message: { content: [{ type: "tool_use", name: "SubagentHandback", id: "report", input: { message: "Delivered" } }] } },
    { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "report", content: "ok" }] } },
  ].map(r => JSON.stringify(r)).join("\n"));
  assert.equal(replay().output, "Delivered");
  assert.equal(replay().status, "done");
  assert.equal(replay("failed").status, "error");
});
