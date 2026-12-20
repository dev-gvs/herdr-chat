import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import "./gpui-stub.ts";

register("data:text/javascript," + encodeURIComponent(`
  export async function resolve(name, ctx, next) {
    const result = await next(name, ctx);
    if (name === "gpui-base") result.url += encodeURIComponent(" export const TextareaState = {}, Textarea = {}, ScrollHandle = {};");
    if (name === "herdr") result.url += encodeURIComponent(" export const shared = () => null, setShared = () => {}, window = () => ({}), readTextFile = () => null, home = () => '/tmp', openOverlay = () => {};");
    return result;
  }
`));

const { row, tool, toolIcon } = await import("../../herdr-app/mods/chat/cards.js");
const { formatDayAwareTimestamp: stamp, formatChatTimestampTooltip: tip, tabular } = await import("../../herdr-app/mods/chat/util.js");

const ts = (day: number, year = 2026) => new Date(year, 11, day, 14, 32).getTime();
const now = ts(15);
const ctx = () => ({
  t: new Proxy({}, { get: () => "#888888" }), workOrder: [] as string[], workFocus: new Map(),
  expanded: new Set(), full: new Map(), hover: "m", copied: () => false, colW: 800, now,
});
function nodes(el: any): any[] {
  return [el, ...el._children.flatMap(nodes)];
}
const find = (el: any, id: string) => nodes(el).find(n => n._id === id);
const texts = (el: any) => nodes(el).flatMap(n => n._texts);

test("message times use local calendar days and ordinal English dates", () => {
  assert.deepEqual([16, 15, 14, 3].map(day => stamp(ts(day), now)), ["14:32", "14:32", "yesterday at 14:32", "12/03 14:32"]);
  assert.equal(stamp(ts(31, 2025), now), "12/31/2025 14:32");
  assert.equal(stamp(ts(31, 2025), new Date(2026, 0, 1).getTime()), "yesterday at 14:32");
  for (const day of ["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd", "23rd", "31st"])
    assert.equal(tip(ts(parseInt(day))), `14:32, ${day} December 2026`);
  assert.equal(tip(NaN), "");
  assert.equal(stamp(NaN), "");
});

test("tool icons distinguish generic tools and thinking", () => {
  for (const [name, glyph] of Object.entries({ Read: "eye", inspect: "eye", edit: "square-pen", Write: "square-pen", TodoWrite: "list-todo", AskUser: "message-circle", git_review: "git-pull-request", shell: "terminal", grep: "search", web_search: "globe", Task: "bot", unknown: "wrench" }))
    assert.equal(toolIcon({ type: "generic", tool: name }, name), glyph);
  for (const streaming of [true, false]) {
    const view = row({ item: { id: "th", kind: "thinking", text: "reason", streaming } }, ctx());
    assert.ok(nodes(view).some(n => n._path === "mods/chat/icons/brain.svg"));
  }
});

test("only tools with details enter keyboard order or disclose a body", () => {
  const c = { ...ctx(), hover: "w:a" };
  const entry = { id: "a", name: "inspect", args: "{ }", status: "done", ts: ts(14) };
  const label = tool(entry, c);
  assert.equal(find(label, "tool-a")._on.on_click, undefined);
  assert.equal(find(label, "when-a")._tip, tip(entry.ts));
  assert.ok(texts(label).includes("yesterday at 14:32"));
  assert.deepEqual(c.workOrder, []);
  for (const extra of [{ output: "ok" }, { args: '{"q":1}' }, { status: "running" }])
    assert.equal(typeof find(tool({ ...entry, ...extra }, c), "tool-a")._on.on_click, "function");
  assert.equal(c.workOrder.length, 3);
  const edit = tool({ ...entry, detail: { type: "edit", added: 2150, removed: 999500 } }, c);
  assert.ok(texts(edit).includes("+2.2k"));
  assert.ok(texts(edit).includes("-1m"));
  assert.equal(tabular({ tabular_nums: () => "enabled" }), "enabled");
  const old = {};
  assert.equal(tabular(old), old);
});

const user = { id: "m", kind: "user", text: "hello", ts: ts(13) };
test("user actions float only for grouped wide messages", () => {
  for (const colW of [591, 592]) for (const groupedWithNext of [false, true]) {
    const view = row({ item: user, groupedWithNext }, { ...ctx(), colW });
    const msg = find(view, "msg-m");
    assert.equal(msg._kind, groupedWithNext && colW >= 592 ? "h_flex" : "v_flex");
    assert.equal(find(view, "ts-m")._tip, tip(user.ts));
    assert.equal(find(view, "edit-m")._tip, "Edit and resend");
  }
});

test("copy disables while copied and clears a clipboard failure after one second", () => {
  const render = (done = false) => find(row({ item: user }, { ...ctx(), copied: () => done, copy() { throw Error(); } }), "copy-msg:m");
  const done = render(true);
  assert.equal(done._tip, "Copy message");
  assert.equal(done._on.on_click, undefined);
  assert.ok(nodes(done).some(n => n._path === "mods/chat/icons/check.svg"));
  let clear: any;
  const cx = { notify() {}, timer: { after(ms: number, fn: any) { assert.equal(ms, 1000); clear = fn; } } };
  render()._on.on_click({}, cx);
  assert.ok(texts(render()).includes("Failed to copy"));
  clear(cx);
  assert.ok(!texts(render()).includes("Failed to copy"));
});

test("only finished empty answers need a placeholder", () => {
  const render = (extra: object) => texts(row({ item: { id: "a", kind: "assistant", text: " ", ...extra } }, ctx()));
  assert.ok(render({}).includes("(empty response)"));
  for (const extra of [{ streaming: true }, { suppressEmptyResponse: true }, { stopReason: "toolUse" }, { error: "failed" }, { stopReason: "aborted" }])
    assert.ok(!render(extra).includes("(empty response)"));
  assert.ok(render({ interrupted: true }).includes("Interrupted"));
  assert.ok(render({ stopReason: "aborted" }).includes("Stopped"));
});

test("tool rows render with an empty favicon cache and after it fills", () => {
  const siteIcons = new Map<string, string>();
  const c = { ...ctx(), siteIcons, desktopIcons: new Map() };
  const entry = { id: "web", name: "fetch", title: "Fetch https://EXAMPLE.com", status: "done" };
  assert.ok(find(tool(entry, c), "tool-web"));
  assert.ok(find(tool({ ...entry, detail: { type: "generic", server: "github" } }, c), "tool-web"));
  siteIcons.set("example.com", "/tmp/example.png");
  assert.ok(find(tool(entry, c), "tool-web"));
});

test("rejected commands in saved notices do not expose the shell invocation", () => {
  const text = 'Codex tool error: exec_command failed: CreateProcess { message: "Rejected(shell invocation)" }';
  const rendered = texts(row({ item: { id: "n", kind: "notice", source: "notify", level: "warning", text } }, ctx()));
  assert.ok(rendered.includes("Codex blocked a shell command."));
  assert.ok(!rendered.includes(text));
});

test("live activity prioritizes startup, subagent waits, Zen previews and Thinking", async () => {
  const { liveActivity } = await import("../../herdr-app/mods/chat/activity.js");
  const items = [{ kind: "user" }, { kind: "thinking", text: "**Read files**\nDetails" },
    { kind: "tool", status: "running", detail: { agentType: "wait", count: 2 } }];
  const render = (state: object) => row({ kind: "activity" }, { ...ctx(), provider: "codex", activity: liveActivity(state, items, "Codex", "zen", false) });
  const start = render({ phase: "starting", startingPhase: "mcp" });
  assert.ok(texts(start).includes("Starting Codex MCP servers"));
  assert.ok(nodes(start).some(n => n._path === "mods/chat/icons/providers/codex.svg"));
  const working = { phase: "working" };
  const wait = render(working);
  assert.ok(texts(wait).includes("Waiting on 2 subagents"));
  assert.ok(nodes(wait).some(n => n._path === "mods/chat/icons/bot.svg"));
  items.pop();
  assert.ok(texts(render(working)).includes("Read files"));
  items.pop();
  assert.ok(texts(render(working)).includes("Thinking"));
});

test("full-color icons show failure separately and keep semantic fallbacks", () => {
  const item = { id: "m", name: "browser", detail: { type: "generic", tool: "browser" }, status: "error" };
  const paths = (x: object) => nodes(tool({ ...item, ...x }, ctx())).map(n => n._path);
  assert.ok(paths({}).includes("mods/chat/icons/browser.svg"));
  const failed = paths({ iconPath: "/tmp/icon.png" });
  assert.ok(failed.includes("icon.png") && failed.includes("mods/chat/icons/x.svg"));
  assert.ok(paths({ iconPath: "/elsewhere/icon.png" }).includes("mods/chat/icons/browser.svg"));
});

test("timestamp preferences and completion boundaries", async () => {
  assert.equal(stamp(ts(15), now, "12"), "2:32 PM");
  assert.match(tip(ts(15), "12"), /^2:32 PM,/);
  const { buildRows } = await import("../../herdr-app/mods/chat/rows.js");
  const items = [{ ...user, ts: 1000 }, { id: "a", kind: "assistant", ts: 1800, text: "ok", completedAt: 6200, durationMs: 300 },
    { id: "n", kind: "notice", ts: 9000, taskResult: { status: "Finished" } }];
  const rows = buildRows(items, { phase: "idle" });
  assert.equal(rows.at(-1).footer.ms, 5200);
  assert.equal(rows.at(-1).answer.id, "a");
});
