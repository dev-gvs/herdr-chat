import assert from "node:assert/strict";
import { test } from "node:test";
import "./chat-layout-stubs.ts";
import { compactionConfig } from "../../host/providers/codex/adapter.ts";
const { QuestionsForm } = await import("../../herdr-app/mods/chat/questions.js");
const { Composer } = await import("../../herdr-app/mods/chat/composer.js");
const { Store } = await import("../../herdr-app/mods/chat/store.js");
const { default: Chat } = await import("../../herdr-app/mods/chat/main.js");

test("Codex uses late async compaction only on compatible versions with default limits", () => {
  const value = (version: string, config = {}) => compactionConfig(version, config)["features.async_compaction"];
  assert.equal(value("0.161.0"), undefined);
  assert.equal(value("0.162.0"), true);
  assert.equal(value("0.163.0-alpha.5"), true);
  assert.deepEqual(value("0.163.0"), { enabled: true, model_async_compact_threshold_percent: 85 });
  assert.equal(value("0.179.0", { model_auto_compact_token_limit: 80000 }), true);
  assert.equal(value("0.179.0", { features: { async_compaction: false } }), undefined);
  assert.equal(value("0.179.0", { features: { async_compaction: { enabled: true } } }), undefined);
});

test("a new selection cancels the old auto-advance and Previous keeps the answer", async () => {
  const form = new QuestionsForm(["a", "b", "c"].map(id => ({ id, options: [{ label: "one" }, { label: "two" }] })), { onChange() {}, focusComposer() {}, scroll: null });
  const jobs: any[] = [];
  const cx = { spawn: (job: any) => jobs.push(job), sleep: (ms: number) => assert.equal(ms, 200), notify() {} };
  form.digit(1, cx);
  form.digit(2, cx);
  await jobs.shift()(cx);
  assert.equal(form.cur.q, 0);
  await jobs.shift()(cx);
  assert.equal(form.cur.q, 1);
  form.show(0);
  assert.equal(form.cur.i, 1);
  form.digit(1, cx);
  form.release();
  await jobs.shift()(cx);
  assert.equal(form.cur.q, 0);
});

test("history restores sent context, files, and the original unsent attachments", () => {
  const store = new Store();
  store.items = [{ kind: "user", source: "composer", text: "read <herdr_context version=\"1\">", imagePaths: ["sent.png"], files: [{path: "a.pdf", bytes: 32}] }];
  const draft = [{path: "draft.png", pending: true}];
  const c = Object.assign(Object.create(Composer.prototype), { value: "", chips: draft, set(text: string) { this.value = text; } });
  const quotes = { clear() {}, wrap: (s: string) => s, restore: (el: any) => el.set("read context") };
  c.recall(store.sentPrompts(), -1, quotes);
  assert.equal(c.value, "read context");
  assert.deepEqual(c.chips.map((x: any) => x.path), ["sent.png", "a.pdf"]);
  c.recall(store.sentPrompts(), 1, quotes);
  assert.equal(c.chips, draft);
  assert.equal(c.value, "");
});

test("queue shortcuts skip non-removable messages", () => {
  const queue = { followUpIds: ["locked", "first", "last"], followUpRemovable: [false, true, true] };
  const calls: string[][] = [];
  const v = Object.assign(Object.create(Chat.prototype), { store: { state: { queue } }, caps: () => ({ steer: true }),
    visibleDialog: () => null, queueRow: (op: string, id: string) => calls.push([op, id]) });
  v.queueShortcut("move");
  v.queueShortcut("edit");
  assert.deepEqual(calls, [["move", "first"], ["edit", "last"]]);
});

test("Claude retries initialization, then omits user MCP servers only for the final process", async t => {
  const { ClaudeProcess, ControlTimeout } = await import("../../host/providers/claude/process.ts");
  const { ClaudeAdapter } = await import("../../host/providers/claude/adapter.ts");
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { resolve } = await import("node:path");
  const dir = mkdtempSync(resolve(tmpdir(), "claude-start-"));
  const original = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = dir;
  const launches: string[][] = [];
  const notices: string[] = [];
  const adapter = new ClaudeAdapter({ cwd: dir, command: resolve("tests/fake-claude/fake-claude.mjs"), args: [], log() {} });
  t.mock.method(ClaudeProcess.prototype, "control", async function (this: InstanceType<typeof ClaudeProcess>, req: { subtype: string }) {
    if (req.subtype === "initialize") {
      launches.push(this.child.spawnargs);
      if (launches.length < 3) throw new ControlTimeout("timeout");
    }
    return {};
  });
  try {
    await adapter.start(null, { running: false, working: false, log() {}, emit(e) { if (e.type === "notice") notices.push(e.text); } });
    assert.equal(launches.length, 3);
    assert.deepEqual(launches[0], launches[1]);
    assert.deepEqual(launches[2]?.slice(-3), ["--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}']);
    assert.match(notices.join(" "), /tools are unavailable/);
  } finally {
    await adapter.dispose();
    if (original === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = original;
    rmSync(dir, { force: true, recursive: true });
  }
});

test("question references stay with their own answer and clear on single-choice selection", () => {
  const questions = ["a", "b"].map(id => ({ id, options: [{ label: "yes" }], allowOther: false }));
  const form = new QuestionsForm(questions, { onChange() {}, focusComposer() {}, scroll: null });
  for (const q of questions) form.others.set(q.id, { value: () => "", set_value() {} });
  form.addFiles(questions[0], ["/tmp/example file.pdf"], { notify() {} });
  form.setOrToggle(questions[1], 0);
  assert.deepEqual(form.answers(), { a: '@"/tmp/example file.pdf"', b: "yes" });
  form.setOrToggle(questions[0], 0);
  assert.deepEqual(form.answers(), { a: "yes", b: "yes" });
});

test("previous and next effort wrap at both ends", () => {
  const changes: string[] = [];
  const view = Object.assign(Object.create(Chat.prototype), {
    hasThinking: () => true, thinkingLevels: () => ["low", "high"], flash() {},
    store: { state: { thinking: "low" } },
    fire(_op: string, args: {level: string}) { changes.push(args.level); this.store.state.thinking = args.level; },
  });
  view.cycleEffort({}, -1);
  view.cycleEffort({}, 1);
  assert.deepEqual(changes, ["high", "low"]);
});
