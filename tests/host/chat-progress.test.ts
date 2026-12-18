import assert from "node:assert/strict";
import { test } from "node:test";
import "./chat-layout-stubs.ts";
import { ClaudeBackground } from "../../host/providers/claude/background.ts";

const { default: Chat } = await import("../../herdr-app/mods/chat/main.js");
const { buildRows } = await import("../../herdr-app/mods/chat/rows.js");
const { Timeline } = await import("../../herdr-app/mods/chat/timeline.js");
const { contextMetrics } = await import("../../herdr-app/mods/chat/details.js");
const { changeAppearance } = await import("../../herdr-app/mods/chat/appearance.js");
const { nestedBlocks, extraSegments } = await import("../../herdr-app/mods/chat/mdextras.js");

test("steering separates interrupted work from continued work", () => {
  const rows = buildRows([
    { kind: "user", id: "a", ts: 10 },
    { kind: "thinking", id: "b", text: "first", ts: 30 },
    { kind: "user", id: "c", steer: true, ts: 110 },
    { kind: "thinking", id: "d", text: "second", ts: 140 },
    { kind: "assistant", id: "e", text: "done", ts: 170 },
  ], { phase: "idle" });
  const folds: any[] = rows.filter((r: any) => r.kind === "fold");
  assert.equal(folds[0]?.cut, true);
  assert.equal(folds[1]?.continued, true);
});

test("held sends resume once and cancel on attachment replacement", () => {
  let sends = 0;
  const chip = { pending: true };
  const chat = Object.assign(Object.create(Chat.prototype), {
    composer: { chips: [chip], message: () => "go" }, quotes: { wrap: (s: string) => s },
    debug: { mark() {} }, send() { sends++; },
  });
  const cx = { notify() {} };
  chat.heldSend = { chips: [chip], wire: "go" };
  chat.resumeHeldSend(cx);
  assert.equal(sends, 0);
  chip.pending = false;
  chat.resumeHeldSend(cx);
  chat.resumeHeldSend(cx);
  assert.equal(sends, 1);
  chat.heldSend = { chips: [chip], wire: "go" };
  chat.composer.chips = [{ pending: false }];
  chat.resumeHeldSend(cx);
  assert.equal(chat.heldSend, null);
  assert.equal(sends, 1);
});

test("a manual scroll cancels pending follow", () => {
  const t = new Timeline("chat", () => 1);
  t.total = t.contentTotal = 1000;
  t.viewPt = 400;
  t.top = 200;
  t.animateTo(Infinity, { spawn() {} }, true);
  t.scrollBy(10);
  assert.equal(t.motion, null);
  assert.equal(t.sticky, false);
  assert.equal(t.top, 190);
});

test("context tick uses a token threshold, never the compaction timestamp", () => {
  const u = { contextTokens: 8000, contextWindow: 10000, compactAt: 1200, cachedInputTokens: 0 };
  assert.equal(contextMetrics(u).tick, null);
  const m = contextMetrics({ ...u, autoCompactThreshold: 9000 });
  assert.equal(m.percent, 80);
  assert.equal(m.tick, 90);
  assert.match(m.tip, /Cached input 0/);
});

test("nested disclosure text stays in reading order", () => {
  const [outer] = nestedBlocks("<details><summary>A</summary>\n<details><summary>B</summary>\ninside\n</details>\nafter\n</details>");
  assert.deepEqual(extraSegments(outer), ["A", "B", "inside", "after"]);
});

test("font sizes stay bounded and reset clears per-chat overrides", () => {
  assert.equal(changeAppearance({}, "code 0"), null);
  const fonts = changeAppearance({}, "code 13.5 JetBrains Mono");
  assert.equal(fonts.code.family, "JetBrains Mono");
  assert.deepEqual(changeAppearance(fonts, "reset"), {});
});

test("waiting for a command differs from waiting for user input", () => {
  const bg = new ClaudeBackground();
  const update = bg.onSystem({ subtype: "background_tasks_changed", tasks: [
    { task_id: "a", task_type: "local_bash", awaited: true },
    { task_id: "b", task_type: "local_bash", needs_user_action: true },
  ] }, () => "Bash");
  assert.ok(update?.type === "background");
  assert.ok(update.tasks[0] && update.tasks[1]);
  assert.equal(update.tasks[0].needsUserAction, undefined);
  assert.equal(update.tasks[1].needsUserAction, true);
});
