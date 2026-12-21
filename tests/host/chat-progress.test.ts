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
  const items = [
    { kind: "user", id: "a", ts: 10 },
    { kind: "thinking", id: "b", text: "first", ts: 30 },
    { kind: "user", id: "c", steer: true, ts: 110 },
    { kind: "thinking", id: "d", text: "second", ts: 140 },
    { kind: "assistant", id: "e", text: "done", ts: 170 },
  ];
  const rows = buildRows(items, { phase: "idle" });
  assert.deepEqual(rows.map((r: any) => r.id), ["a", "turn-a", "c", "e"]);
  const expanded = buildRows(items, { phase: "idle" }, (id: string) => id === "turn-a");
  const folds: any[] = expanded.filter((r: any) => r.kind === "fold" && !r.whole);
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

test("workflow retries retain the first failure and stop outstanding members", async () => {
  const { Workflows } = await import("../../host/providers/claude/workflow.ts");
  const w = new Workflows();
  const rec = { task_id: "wf", workflow_progress: [{ type: "workflow_agent", label: "test", index: 0, attempt: 1, state: "error", resultPreview: "first" }] };
  w.update(rec);
  w.update({ ...rec, workflow_progress: [{ ...rec.workflow_progress[0], attempt: 2, state: "start", startedAt: 2, resultPreview: undefined }] });
  const members = w.update({ task_id: "wf", status: "stopped" });
  assert.deepEqual(members?.map(m => [m.attempt, m.state, m.result]), [[1, "Failed", "first"], [2, "Stopped", undefined]]);
});

test("a task notification result cannot adopt a Claude copy", async () => {
  const { compactCopy, copyTranscript } = await import("../../host/providers/claude/compact-copy.ts");
  assert.equal(JSON.parse(copyTranscript('{"sessionId":"a","text":"a"}', "a", "b")).text, "a");
  const p: any = { control: async () => ({}), write() {
    p.onRecord({ type: "system", subtype: "task_notification" });
    p.onRecord({ type: "result", subtype: "success" });
    p.onRecord({ type: "system", subtype: "compact_boundary", compact_metadata: { pre_tokens: 1000, post_tokens: 300 } });
    p.onRecord({ type: "result", subtype: "success" });
    return true;
  } };
  assert.deepEqual(await compactCopy(p), { before: 1000, after: 300, cost: 0 });
  p.write = () => { p.onRecord({ type: "result", subtype: "success" }); return true; };
  await assert.rejects(compactCopy(p), /Missing compaction boundary/);
});

test("resume requires the latest top-level stopped prompt and no pending answer", () => {
  const chat = Object.assign(Object.create(Chat.prototype), {
    store: { state: { phase: "idle" }, items: [{ kind: "user", stopped: true }] },
    conn: { status: "connected" }, quotes: {}, visibleDialog: () => null,
  });
  assert.equal(chat.canResume(), true);
  chat.editingQueued = {};
  assert.equal(chat.canResume(), false);
  chat.editingQueued = null;
  chat.store.items.push({ kind: "user" });
  assert.equal(chat.canResume(), false);
});

test("rich composer keeps quote, link and rule source ranges outside fences", async () => {
  const { markdownSpans } = await import("../../herdr-app/mods/chat/composer-markdown.js");
  const text = "> read\n[link](https://example.com)\n---\n~~~\n> source\n~~~";
  assert.deepEqual(markdownSpans(text).map((s: any) => [s.kind, text.slice(s.start, s.end)]),
    [["quote", "> read"], ["link", "[link](https://example.com)"], ["rule", "---"]]);
});

test("only explicit weekly account readings appear as members", async () => {
  const { snapshotWindows } = await import("../../host/providers/codex/limits.ts");
  const [window] = snapshotWindows({ secondary: { usedPercent: 20, members: [
    { label: "One", usedPercent: 15 }, { label: "Two", usedPercent: 25 }, { usedPercent: 90 },
  ] } });
  assert.deepEqual(window?.members?.map(m => m.label), ["One", "Two"]);
});

test("live work follows the bottom unless the reader left the new turn", async () => {
  const { Store } = await import("../../herdr-app/mods/chat/store.js");
  for (const kind of ["tool", "thinking"]) for (const scrolled of [true, false]) {
    const timeline = new Timeline("chat", () => 1);
    const store = new Store();
    store.state.phase = "working";
    const chat = Object.assign(Object.create(Chat.prototype), {
      timeline, store, pendingAnchor: true, syncIcons() {}, sessionKey() {}, providerName() {},
      activity() {}, announcer: { observe() {} },
    });
    const patch = (id: string, kind: string) => chat.onRecord({ t: "patch", upsert: [{ id, kind }] }, {});
    patch("old", "tool");
    patch("sent", "user");
    patch("old", "tool");
    assert.equal(timeline.turnAnchor?.id, "sent");
    timeline.total = timeline.contentTotal = 1000;
    timeline.viewPt = 400;
    timeline.top = 600;
    if (scrolled) timeline.scrollBy(30);
    patch("work", kind);
    assert.equal(timeline.sticky, !scrolled);
    if (scrolled) assert.equal(timeline.top, 570);
  }
});

test("queued turns respect the reader and dismiss only for new top-level work", async () => {
  const { Store } = await import("../../herdr-app/mods/chat/store.js");
  for (const following of [true, false]) {
    const timeline = new Timeline("chat", () => 1);
    timeline.sticky = following;
    const store = new Store();
    store.state.phase = "working";
    const chat = Object.assign(Object.create(Chat.prototype), {
      timeline, store, syncIcons() {}, sessionKey() {}, providerName() {},
      activity() {}, announcer: { observe() {} },
    });
    const patch = (...upsert: object[]) => chat.onRecord({ t: "patch", upsert }, {});
    patch({ id: "q", kind: "user", source: "queued" });
    patch({ id: "q", kind: "user", source: "queued" }, { id: "nested", parent: "prev", kind: "tool" });
    assert.equal(timeline.turnAnchor?.id, following ? "q" : undefined);
    patch({ id: "step", kind: "thinking" });
    assert.equal(timeline.turnAnchor, null);
    assert.equal(timeline.sticky, following);
  }
});

test("a wake begins a new work segment and finished commands fold without hiding failures", () => {
  const rows = buildRows([
    { id: "u", kind: "user", ts: 1 }, { id: "a", kind: "assistant", text: "first", ts: 10 },
    { id: "n", kind: "notice", source: "host", runStart: true, ts: 1000 },
    { id: "b", kind: "tool", detail: { type: "bash" }, ts: 1100 },
    { id: "ok", kind: "notice", ts: 1200, taskResult: { item: "b", status: "Finished" } },
    { id: "err", kind: "notice", ts: 1300, taskResult: { status: "Failed", exitCode: 1 } },
  ], { phase: "working" });
  assert.deepEqual(rows.map((r: any) => r.id), ["u", "a", "n", "working", "g-b", "err", "activity"]);
  assert.equal(rows[3].since, 1000);
  assert.deepEqual(rows[4].items.map((i: any) => i.id), ["b", "ok"]);
});

test("minimap preview separates badge alt text and preserves task states", async () => {
  const { previewText } = await import("../../herdr-app/mods/chat/minimap.js");
  assert.equal(previewText("[![Build](a)](b)![](empty)![Ready](c)\n- [X] reviewed\n- [ ] pending"),
    "Build Ready [x] reviewed [ ] pending");
});

test("legacy Codex terminal disappearances stay out of the transcript", () => {
  const items = ["Ended", "Failed", "Stopped"].map(status => ({
    id: status, kind: "notice", ts: 1, source: "host", taskResult: { status },
  }));
  const ids = (provider: string) => buildRows(items, { provider, phase: "idle" }).map((row: any) => row.id);
  assert.deepEqual(ids("codex"), ["Failed", "Stopped"]);
  assert.deepEqual(ids("claude"), ["Ended", "Failed", "Stopped"]);
});
