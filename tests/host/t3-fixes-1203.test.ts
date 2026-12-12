// Fixes ported from T3 Code on 2026-12-03: a Stop hook's continuation keeps
// the answer before it, settled runs keep the replies a person needs, a stopped
// run folds once a newer one ran, and thinking cut off by Esc says so.
import { test } from "node:test";
import assert from "node:assert/strict";
import { idle } from "./harness.ts";
import { startClaude } from "../fake-claude/host.ts";
import { buildRows } from "../../herdr-app/mods/chat/rows.js";

const shown = (items: any[]) => buildRows(items, { cwd: "/", phase: "idle" }).flatMap((r: any) => (r.kind === "item" ? [r.item.kind === "assistant" ? `A: ${r.item.text}` : r.item.kind === "notice" ? `N: ${r.item.text}` : r.item.kind] : r.kind === "fold" ? ["fold"] : []));

test("claude: a Stop hook's feedback is a notice, and the answer before it stays on screen, live and after a restart", async () => {
  const scenario = { turns: [{ match: "Check", steps: [{ text: "Here is the answer." }, { stopHook: "Run the formatter before finishing." }, { text: "The formatter has run." }] }] };
  const live = await startClaude({ name: "t3-stop-hook", speed: 4, scenario });
  let before: string[];
  try {
    const c = live.client;
    await c.waitFor(idle, 10_000);
    await c.req("send", { text: "Check the changes" });
    await c.waitFor((x) => idle(x) && x.items.some((i) => i.kind === "assistant" && i.text === "The formatter has run."), 15_000, "the reply after the hook");
    before = shown(c.items);
    assert.deepEqual(before, ["user", "A: Here is the answer.", "N: Stop hook asked Claude to continue: Run the formatter before finishing.", "A: The formatter has run."]);
    assert.ok(!c.items.some((i) => i.kind === "notice" && /stop hook problem/.test(i.text)), "no 'stop hook problem' warning");
  } finally {
    await live.stop();
  }
  const again = await startClaude({ name: "t3-stop-hook-again", speed: 4, scenario, dir: live.dir });
  try {
    const c = again.client;
    await c.waitFor((x) => idle(x) && x.items.some((i) => i.kind === "assistant"), 10_000, "history loaded");
    assert.deepEqual(shown(c.items), before, "the same after a restart");
  } finally {
    await again.stop();
  }
});

let n = 0;
const user = (text: string) => ({ id: `u${++n}`, kind: "user", ts: n, text, images: 0 });
const reply = (text: string) => ({ id: `a${++n}`, kind: "assistant", ts: n, text, streaming: false, stopReason: "stop" });
const tool = (name: string, status = "done") => ({ id: `x${++n}`, kind: "tool", ts: n, toolCallId: `c${n}`, name, title: name, status, args: "{}", output: "", outputTruncated: false, detail: { type: "generic", tool: name } });
const think = () => ({ id: `t${++n}`, kind: "thinking", ts: n, text: "hmm", streaming: false, durationMs: 1000 });
const ANSWER = "The failing test reads the config before the fixture writes it, so it sees the defaults. I moved the write into the suite's setup and the whole suite passes now, including the two tests that were flaky on CI.";

test("a settled run keeps the reply before an answered question on screen", () => {
  const items = [user("Set it up"), reply("Two ways to set this up; which one?"), tool("AskUserQuestion"), think(), tool("Bash"), reply("Set up with the first way.")];
  assert.deepEqual(shown(items), ["user", "A: Two ways to set this up; which one?", "fold", "A: Set up with the first way."]);
  const unanswered = [user("Set it up"), reply("Let me look first."), tool("Bash"), reply("Set up.")];
  assert.deepEqual(shown(unanswered), ["user", "fold", "A: Set up."], "commentary before other work still folds");
});

test("a settled run keeps a real answer that a short sign-off followed", () => {
  const items = [user("Why does it fail?"), think(), tool("Bash"), reply(ANSWER), tool("TaskStop"), reply("Stopped the watcher. Done.")];
  assert.deepEqual(shown(items), ["user", "fold", `A: ${ANSWER}`, "A: Stopped the watcher. Done."]);
  const narration = "I'm checking the remaining test files now to see whether any of them also read the config at import time, which would explain the other failures we saw on CI last week in the integration job, before I go on to fix it.";
  assert.deepEqual(shown([user("Why?"), reply(narration), tool("TaskStop"), reply("Done.")]), ["user", "fold", "A: Done."], "interim narration still folds");
  assert.deepEqual(shown([user("Why?"), reply(ANSWER), tool("Bash"), reply("Done.")]), ["user", "fold", "A: Done."], "real work between them: the earlier one was commentary");
  const long = `## Summary\n\n${ANSWER}`;
  assert.deepEqual(shown([user("Why?"), reply(ANSWER), tool("TaskStop"), reply(long)]), ["user", "fold", `A: ${long}`], "the last reply isn't a thin sign-off");
});

test("claude: a run stopped mid-tool stays itemized while it's the latest, then folds as 'You stopped after …'", async () => {
  const h = await startClaude({
    name: "t3-stopped", speed: 2,
    scenario: { turns: [{ match: "Build", steps: [{ text: "Building." }, { tool: "Bash", input: { command: "make" }, ask: false, durationMs: 20_000 }, { text: "Built." }] }] },
  });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    await c.req("send", { text: "Build it" });
    await c.waitFor((x) => x.items.some((i) => i.kind === "tool" && i.status === "running"), 5000, "the tool runs");
    await c.req("abort");
    await c.waitFor((x) => idle(x) && x.items.some((i) => i.kind === "tool" && i.status === "error"), 5000, "stopped");
    assert.equal(c.items.find((i) => i.kind === "user").stopped, true);
    assert.deepEqual(shown(c.items), ["user", "A: Building.", "tool"], "the latest stopped run isn't folded");
    await c.req("send", { text: "never mind" });
    await c.waitFor((x) => idle(x) && x.items.some((i) => i.kind === "assistant" && i.text === "ok: never mind"), 10_000, "the next run");
    const rows = buildRows(c.items, { cwd: "/", phase: "idle" });
    const folds = rows.filter((r: any) => r.kind === "fold");
    assert.deepEqual(folds.map((r: any) => r.stopped === true), [true, false].slice(0, folds.length));
    assert.deepEqual(shown(c.items).slice(0, 3), ["user", "A: Building.", "fold"], "the stopped run folds, its reply stays");
  } finally {
    await h.stop();
  }
  const again = await startClaude({ name: "t3-stopped-again", speed: 2, dir: h.dir });
  try {
    const c = again.client;
    await c.waitFor((x) => idle(x) && x.items.some((i) => i.kind === "assistant" && i.text === "ok: never mind"), 10_000, "history loaded");
    assert.deepEqual(c.items.filter((i) => i.kind === "user").map((i) => i.stopped === true), [true, false], "the transcript's interrupt marker says which run was stopped");
    assert.equal((buildRows(c.items, { cwd: "/", phase: "idle" }).find((r: any) => r.kind === "fold") as any)?.stopped, true);
  } finally {
    await again.stop();
  }
});

test("a stopped run with no reply folds with its time once a newer run exists", () => {
  const u = { ...user("Build it"), stopped: true, ts: 1000 };
  const t = { ...tool("Bash", "error"), ts: 1500, durationMs: 3000 };
  const rows = buildRows([u, t, user("next"), reply("ok")], { cwd: "/", phase: "idle" });
  const fold: any = rows.find((r: any) => r.kind === "fold");
  assert.deepEqual([fold.stopped, fold.ms], [true, 3500]);
  assert.deepEqual(buildRows([u, t], { cwd: "/", phase: "idle" }).map((r: any) => r.kind), ["item", "item", "interrupt"], "the latest stays itemized");
});

test("claude: after /reload the resumed process's cost, which counts the earlier turns, isn't added to them again", async () => {
  const h = await startClaude({ name: "t3-cost", speed: 4 });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    await c.req("send", { text: "one" });
    await c.waitFor((x) => idle(x) && x.state.usage?.cost > 0, 10_000, "the first turn's cost");
    const first = c.state.usage.cost;
    await c.req("send", { text: "/reload" });
    await c.waitFor((x) => h.inputs().filter((r) => r.type === "_start").length === 2 && idle(x), 10_000, "restarted");
    await c.req("send", { text: "two" });
    await c.waitFor((x) => idle(x) && x.items.some((i) => i.kind === "assistant" && i.text === "ok: two"), 10_000, "the second turn");
    await c.waitFor((x) => x.state.usage?.cost > first, 5000, "the second turn's cost");
    assert.equal(Math.round(c.state.usage.cost / first), 2, `two turns, each costing ${first}: ${c.state.usage.cost}`);
  } finally {
    await h.stop();
  }
});

test("claude: thinking cut off by Esc is marked interrupted, not finished, live", async () => {
  const h = await startClaude({
    name: "t3-thinking-stopped", speed: 1,
    scenario: { turns: [{ match: "Think", steps: [{ thinking: "Weighing the options one by one. ".repeat(40) }, { text: "Done thinking." }] }] },
  });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    await c.req("send", { text: "Think hard" });
    await c.waitFor((x) => x.items.some((i) => i.kind === "thinking" && i.streaming && i.text.length > 20), 10_000, "thinking streams");
    await c.req("abort");
    await c.waitFor((x) => idle(x) && x.items.some((i) => i.kind === "thinking" && !i.streaming), 5000, "stopped");
    const th = c.items.find((i) => i.kind === "thinking");
    assert.equal(th.interrupted, true);
    assert.ok(!c.items.some((i) => i.kind === "assistant" && i.text === "Done thinking."));
    assert.equal(c.items.at(-1).stopReason, "aborted", "the run says it was stopped");
  } finally {
    await h.stop();
  }
});

test("claude: thinking that ends on its own isn't marked interrupted", async () => {
  const h = await startClaude({ name: "t3-thinking-done", speed: 4, scenario: { turns: [{ match: "Think", steps: [{ thinking: "Short thought." }, { text: "Answer." }] }] } });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    await c.req("send", { text: "Think" });
    await c.waitFor((x) => idle(x) && x.items.some((i) => i.kind === "assistant" && i.text === "Answer."), 10_000, "answered");
    assert.equal(c.items.find((i) => i.kind === "thinking").interrupted, undefined);
  } finally {
    await h.stop();
  }
});

test("a stopped turn includes the final tool's time and puts its footer below the divider", () => {
  const items = [{ ...user("build"), ts: 100, stopped: true, durationMs: 12000 },
    { ...reply("checking"), ts: 200, durationMs: 100 }, { ...tool("build"), ts: 300 }];
  const rows = buildRows(items, { cwd: "/", phase: "idle" });
  assert.deepEqual(rows.slice(-2).map((r: any) => r.kind), ["interrupt", "footer"]);
  assert.equal((rows.at(-1) as any).footer.ms, 12000);
});
