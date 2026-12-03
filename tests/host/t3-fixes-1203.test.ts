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
