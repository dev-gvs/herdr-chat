import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { presentTool } from "../../host/tools.ts";
import { CLAUDE_TOOLS } from "../../host/providers/claude/tools.ts";

const loader = `
export async function resolve(specifier, context, next) {
  if (["gpui-kit", "gpui-base", "gpui-fps", "herdr", "websocket"].includes(specifier)) {
    return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(stub(specifier)) };
  }
  return next(specifier, context);
}
function stub(name) {
  const el = \`
    function make(kind, extra = {}) {
      const node = { _kind: kind, _id: null, _children: [], _texts: [], _handlers: {}, _tip: null, _svg: null, ...extra };
      const proxy = new Proxy(node, {
        get(t, p) {
          if (p in t) return t[p];
          if (p === "id") return (v) => { t._id = v; return proxy; };
          if (p === "tooltip") return (v) => { t._tip = v; return proxy; };
          if (p === "on_hover" || p === "on_click" || p === "on_mouse_down") return (fn, fn2) => { t._handlers[p] = fn2 ?? fn; return proxy; };
          if (p === "child") return (c) => {
            if (typeof c === "string" || typeof c === "number") t._texts.push(String(c));
            else if (c) t._children.push(c);
            return proxy;
          };
          if (p === "children") return (cs) => {
            for (const c of cs ?? []) {
              if (typeof c === "string" || typeof c === "number") t._texts.push(String(c));
              else if (c) t._children.push(c);
            }
            return proxy;
          };
          if (p === "when") return (cond, fn) => (cond ? fn(proxy) : proxy);
          return () => proxy;
        },
      });
      return proxy;
    }
  \`;
  if (name === "gpui-kit") {
    return el + "export class View {} export const div = () => make('div'); export const svg = (p) => make('svg', { _svg: p }); export const image = (p) => make('image', { _svg: p }); export const canvas = () => make('canvas');";
  }
  if (name === "gpui-base") {
    return el + [
      "export const v_flex = () => make('v_flex');",
      "export const h_flex = () => make('h_flex');",
      "export const Popup = { new: (id, trigger) => make('Popup', { _id: id, _children: trigger ? [trigger] : [] }) };",
      "export const Popover = { new: (id) => make('Popover', { _id: id }) };",
      "export const InputState = { new: () => ({ on() {}, focus() {}, value: () => '', set_value() {}, selected_range: () => ({ start: 0, end: 0 }), set_selected_range() {}, replace() {} }) };",
      "export const Input = { new: () => make('Input') };",
      "export const TextareaState = { new: () => ({ on() {}, focus() {}, value: () => '', set_value() {}, set_auto_grow() {}, set_selected_range() {}, replace() {}, tokens: () => [] }) };",
      "export const Textarea = { new: () => make('Textarea') };",
      "export const TextView = { new: () => make('TextView'), markdown: (id, text) => make('TextView', { _id: id, _texts: [String(text)] }) };",
      "export const ScrollHandle = { new: () => ({}) };",
      "export const Scrollbar = { new: () => make('Scrollbar') };",
    ].join("\\n");
  }
  if (name === "gpui-fps") return el + "export const fps_monitor = () => make('fps');";
  if (name === "websocket") return "export class WebSocket {}";
  return [
    "export const agents = () => [];",
    "export const appHome = () => '/tmp';",
    "export const closeOverlay = () => {};",
    "export const exec = async () => ({ code: 0, stdout: '', stderr: '' });",
    "export const focused = () => null;",
    "export const hc = async () => ({ code: 0, stdout: '', stderr: '' });",
    "export const home = () => '/home/test';",
    "export const layout = () => ({});",
    "export const nextCommand = async () => null;",
    "export const notify = () => {};",
    "export const openOverlay = () => {};",
    "export const panes = () => [];",
    "export const pickFolder = async () => null;",
    "export const props = () => ({});",
    "export const watchFolder = () => ({ close() {} });",
    "export const readTextFile = async () => null;",
    "export const run = () => {};",
    "export const settings = () => ({ dark: true, zoom: 1 });",
    "export const setShared = () => {};",
    "export const shared = () => null;",
    "export const spaces = () => [];",
    "export const terminals = () => [];",
    "export const theme = () => new Proxy({}, { get: () => '#ffffff' });",
    "export const updates = () => null;",
    "export const window = () => ({ active: true });",
  ].join("\\n");
}
`;

register("data:text/javascript," + encodeURIComponent(loader));
(globalThis as any).localStorage = { getItem: () => null, setItem() {} };

const { footerControls } = await import("../../herdr-app/mods/chat/chrome.js");
const { tool, toolTitle, item } = await import("../../herdr-app/mods/chat/cards.js");
const { buildRows } = await import("../../herdr-app/mods/chat/rows.js");
const { DialogCard } = await import("../../herdr-app/mods/chat/dialogs.js");
const { MediaMenu } = await import("../../herdr-app/mods/chat/mediamenu.js");
const { default: HerdrChat } = await import("../../herdr-app/mods/chat/main.js");

const T = new Proxy({}, { get: () => "#888888" });

function walk(root: any, fn: (n: any) => void) {
  if (!root || typeof root !== "object") return;
  fn(root);
  for (const ch of root._children ?? []) walk(ch, fn);
}

function findById(root: any, id: string): any {
  let found: any = null;
  walk(root, (n) => { if (!found && n._id === id) found = n; });
  return found;
}

function textsOf(root: any): string[] {
  const out: string[] = [];
  walk(root, (n) => out.push(...(n._texts ?? [])));
  return out;
}

function svgsOf(root: any): string[] {
  const out: string[] = [];
  walk(root, (n) => { if (n._svg) out.push(n._svg); });
  return out;
}

function makeCardCtx(extra: Record<string, any> = {}) {
  return {
    t: T,
    mono: "JetBrains Mono",
    expanded: new Set<string>(),
    full: new Map(),
    cwd: "/w",
    colW: 700,
    now: 1_700_000_000_000,
    line: "#333333",
    hover: null,
    workOrder: [],
    workFocus: new Map(),
    children: new Map(),
    toggle() {},
    setHover() {},
    openFile() {},
    copy() {},
    copied: () => false,
    ...extra,
  };
}

test("model picker trigger avoids 'Default Default' when model and effort are both Default", () => {
  const makeView = (model: any, thinking: any) => ({
    store: { state: { model, thinking, capabilities: { thinkingLevels: ["low", "medium", "high"] }, statuses: [], usage: null } },
    undecided: () => false,
    providerId: () => "claude",
    visibleStatuses: () => [],
    hiddenStatuses: () => [],
    picker: null,
    colW: () => 700,
  });
  const el1 = footerControls(makeView({ id: "default", name: "Default" }, null), T, { width: 600 });
  assert.deepEqual(textsOf(findById(el1, "chip-model")), ["Default"]);
  assert.equal(findById(el1, "chip-thinking"), null);

  const el2 = footerControls(makeView({ id: "default", name: "Default" }, "high"), T, { width: 600 });
  assert.deepEqual(textsOf(findById(el2, "chip-model")), ["Default", "High"]);
  assert.ok(findById(el2, "chip-thinking"));
});

test("Claude ExitPlanMode title avoids dumping plan markdown and dialog omits duplicate plan body", () => {
  const plan = "# Plan\n\n1. Create hello.txt\n2. Say hi";
  const presented = presentTool(CLAUDE_TOOLS, "ExitPlanMode", { plan }, "/w");
  assert.equal(presented.title, "Proposed plan");
  assert.ok(!presented.title.includes("# Plan"));

  const dlg = new DialogCard(() => {}, () => {});
  const ask = {
    id: "ask-1",
    method: "permission",
    title: "Claude Code's plan is ready",
    message: plan,
    choices: [{ id: "approve", label: "Approve", kind: "allow" }, { id: "keep", label: "Keep planning", kind: "deny" }],
  };
  const hidden = dlg.permissionView(ask, 1, T, () => {}, makeCardCtx({ hideDialogMessage: true }));
  assert.equal(findById(hidden, "dlg-message"), null, "duplicate plan body omitted when ProposedPlanCard is present");
  assert.ok(findById(hidden, "dlg-choice-approve"), "approval choices preserved");

  const shown = dlg.permissionView(ask, 1, T, () => {}, makeCardCtx({ hideDialogMessage: false }));
  assert.ok(findById(shown, "dlg-message"), "plan body still shown when no ProposedPlanCard exists");
});

test("file tool row and toolTitle preserve clickable file link and Read line range", () => {
  const opened: Array<[string, number]> = [];
  const c = makeCardCtx({
    cwd: "/w",
    openFile: (path: string, line: number) => opened.push([path, line]),
  });
  const it = {
    id: "t-read",
    kind: "tool",
    name: "Read",
    title: "Read src/app.ts:10-40",
    status: "done",
    detail: { type: "read", path: "/w/src/app.ts", offset: 10, limit: 31 },
  };
  const titleNode = toolTitle(it, it.detail, c);
  assert.deepEqual(textsOf(titleNode), ["Read", "src/app.ts", ":10-40"]);

  const rowNode = tool(it, c);
  assert.deepEqual(textsOf(findById(rowNode, "tool-t-read")), ["Read", "src/app.ts", ":10-40"]);
  const link = findById(rowNode, "tool-path-t-read");
  assert.ok(link?._handlers?.on_click, "file path in tool row is clickable");
  let stopped = false;
  link._handlers.on_click({}, { stop_propagation: () => { stopped = true; } });
  assert.equal(stopped, true);
  assert.deepEqual(opened, [["/w/src/app.ts", 10]]);
});

test("answer footer stays on the assistant row above a later !command shell row", () => {
  const items = [
    { id: "u1", kind: "user", text: "Hi", ts: 1000 },
    { id: "a1", kind: "assistant", text: "Hello!", ts: 1200, model: "anthropic/claude-opus-5-5", durationMs: 500, usage: { input: 10, output: 20 } },
    { id: "sh1", kind: "tool", name: "bash", title: "$ ls", status: "done", shell: true, ts: 2000 },
  ];
  const rows = buildRows(items, { phase: "idle", cwd: "/w" });
  assert.deepEqual(rows.map((r: any) => [r.id, r.kind]), [["u1", "item"], ["a1", "item"], ["sh1", "item"]]);
  assert.equal((rows[1] as any)?.footer?.model, "anthropic/claude-opus-5-5");
  assert.ok(!rows.some((r: any) => r.kind === "footer"), "no orphaned footer row below shell command");
});

test("modelName resolves raw model IDs via resolvedId/resolvedName and remembered catalog/live models", () => {
  const fake: any = {
    store: { state: { model: { provider: "anthropic", id: "default", name: "Default", resolvedId: "claude-opus-5-5", resolvedName: "Opus 5.5" } } },
    modelNames: new Map(),
    rememberModels: HerdrChat.prototype.rememberModels,
    modelName: HerdrChat.prototype.modelName,
  };
  assert.equal(fake.modelName("anthropic/claude-opus-5-5"), "Opus 5.5");

  fake.rememberModels([
    { provider: "anthropic", id: "opus", name: "Opus 5.5" },
    { provider: "anthropic", id: "sonnet", name: "Sonnet 5.5" },
  ]);
  fake.store.state.model = { provider: "anthropic", id: "sonnet", name: "Sonnet 5.5" };
  assert.equal(fake.modelName("anthropic/claude-opus-5-5"), "Opus 5.5");
  assert.equal(fake.modelName("claude-opus-5-5"), "Opus 5.5");
  assert.equal(fake.modelName("anthropic/claude-sonnet-5-5"), "Sonnet 5.5");
});

test("skill pill tooltip abbreviates Linux /home/<user> paths", () => {
  const c = makeCardCtx();
  const userItem = {
    id: "u-skill",
    kind: "user",
    text: "run it",
    ts: 1000,
    skills: [{ name: "my-skill", command: "my-skill", path: "/home/woolf/.claude/skills/my-skill/SKILL.md" }],
  };
  const node = item(userItem, c);
  const pill = findById(node, "skill-pill-u-skill-0");
  assert.equal(pill?._tip, "~/.claude/skills/my-skill/SKILL.md");
});

test("MediaMenu uses uppercase URL in copy-url failure message", async () => {
  const said: string[] = [];
  const menu = new MediaMenu({ say: (text: string) => said.push(text) });
  await menu.act("copy-url", { url: "https://example.com/a.png" }, {
    notify() {},
    write_to_clipboard() { throw new Error("denied"); },
  });
  assert.equal(said[0], "Could not copy URL: denied");
});

test("agent card omits disclosure chevron and click toggle when it has zero steps", () => {
  const zero = tool({
    id: "ag-0",
    kind: "tool",
    name: "Agent",
    title: "Agent Quick check",
    status: "done",
    ts: 1000,
    detail: { type: "agent", description: "Quick check" },
  }, makeCardCtx());
  const headZero = findById(zero, "agent-ag-0");
  assert.equal(headZero._handlers.on_click, undefined, "0-step agent is not clickable to expand");
  assert.ok(!svgsOf(headZero).some((p) => p.includes("chevron")), "no chevron for 0-step agent");

  const withStep = tool({
    id: "ag-1",
    kind: "tool",
    name: "Agent",
    title: "Agent Deep check",
    status: "done",
    ts: 1000,
    detail: { type: "agent", description: "Deep check" },
  }, makeCardCtx({
    children: new Map([["ag-1", [{ id: "k1", kind: "tool", name: "Bash", title: "$ ls", status: "done" }]]]),
  }));
  const headOne = findById(withStep, "agent-ag-1");
  assert.ok(headOne._handlers.on_click, "agent with steps is clickable");
  assert.ok(svgsOf(headOne).some((p) => p.includes("chevron")), "chevron shown when steps exist");
});
