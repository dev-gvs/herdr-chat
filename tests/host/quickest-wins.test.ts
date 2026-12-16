import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { presentTool } from "../../host/tools.ts";
import { CODEX_TOOLS } from "../../host/providers/codex/tools.ts";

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
      const node = { _kind: kind, _id: null, _children: [], _texts: [], _handlers: {}, _tip: null, ...extra };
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
    return el + "export class View {} export const div = () => make('div'); export const svg = () => make('svg'); export const image = () => make('image'); export const canvas = () => make('canvas');";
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

const { SHORTCUTS } = await import("../../herdr-app/mods/chat/shortcuts.js");
const { default: HerdrChat } = await import("../../herdr-app/mods/chat/main.js");
const { tool } = await import("../../herdr-app/mods/chat/cards.js");
const { relatedModel } = await import("../../herdr-app/mods/chat/related.js");
const { questionAnswerPreview, toolBodyView } = await import("../../herdr-app/mods/chat/toolresults.js");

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

function makeCtx(extra: Record<string, any> = {}) {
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
    modelName: (m: string) => (m === "gpt-5.4" ? "GPT-5.4" : m),
    toggle() {},
    setHover() {},
    openFile() {},
    copy() {},
    copied: () => false,
    ...extra,
  };
}

test("previousTurn and nextTurn are bindable shortcuts routed to minimap turn navigation", () => {
  assert.ok("previousTurn" in SHORTCUTS);
  assert.ok("nextTurn" in SHORTCUTS);
  const calls: Array<[string, any]> = [];
  const fake: any = {
    modalOpen: () => false,
    isEmpty: () => false,
    log() {},
    caps: () => ({}),
    minimap: {
      measure: () => calls.push(["measure", null]),
      neighbour: (d: number) => { calls.push(["neighbour", d]); return d < 0 ? 1 : 3; },
      go: (i: number) => calls.push(["go", i]),
    },
  };
  HerdrChat.prototype.shortcut.call(fake, "previousTurn", { notify() {} });
  HerdrChat.prototype.shortcut.call(fake, "nextTurn", { notify() {} });
  assert.deepEqual(calls, [
    ["measure", null], ["neighbour", -1], ["go", 1],
    ["measure", null], ["neighbour", 1], ["go", 3],
  ]);
});

test("subagent cards and Related threads surface selected reasoningEffort alongside model", () => {
  const presented = presentTool(CODEX_TOOLS, "collabAgentToolCall", {
    prompt: "Check parser", model: "gpt-5.4", reasoningEffort: "high",
  }, "/w");
  assert.equal((presented.detail as any).reasoningEffort, "high");

  const it = {
    id: "ag-eff", kind: "tool", name: "collabAgentToolCall", title: presented.title,
    status: "done", ts: 1000, detail: presented.detail,
  };
  const card = tool(it, makeCtx());
  const head = findById(card, "agent-ag-eff");
  assert.ok(textsOf(head).includes("GPT-5.4 · High"));
  assert.match(head._tip, /GPT-5\.4 · High/);

  const rel = relatedModel({
    store: { items: [it] },
    children: new Map(),
    sub: null,
    sideOf: null,
    chat: "c1",
  });
  assert.equal(rel.agents[0]?.reasoningEffort, "high");
});

test("question history and collapsed preview show 'None selected' for explicit empty multi-select answers", () => {
  const it = {
    id: "qa-1",
    kind: "tool",
    name: "AskUserQuestion",
    args: JSON.stringify({ questions: [{ id: "q0", question: "Extras?", multiSelect: true }] }),
    output: JSON.stringify({ answers: { q0: [] } }),
  };
  assert.equal(questionAnswerPreview(it), "None selected");
  const body = toolBodyView(it, { type: "generic", tool: "AskUserQuestion" }, makeCtx(), () => 1);
  assert.ok(textsOf(body).includes("None selected"));
});

test("expanded bash command collapses past 4 lines with Show more/Show less and inline exit code", () => {
  const longCmd = "echo one\necho two\necho three\necho four\necho five\necho six";
  const it = {
    id: "b-long",
    kind: "tool",
    name: "Bash",
    status: "error",
    output: "failed here",
    outputTruncated: false,
    detail: { type: "bash", command: longCmd, exitCode: 2 },
  };
  const toggled: string[] = [];
  const collapsed = toolBodyView(it, it.detail, makeCtx({ toggle: (k: string) => toggled.push(k) }), () => 1);
  const toggleBtn = findById(collapsed, "cmd-toggle-b-long");
  assert.deepEqual(textsOf(toggleBtn), ["Show more"]);
  assert.deepEqual(textsOf(findById(collapsed, "cmd-exit-b-long")), ["exit 2"]);
  assert.ok(!textsOf(collapsed).includes("six"), "lines past 4 hidden while collapsed");
  toggleBtn._handlers.on_click({}, { stop_propagation() {} });
  assert.deepEqual(toggled, ["cmd:b-long"]);

  const expanded = toolBodyView(it, it.detail, makeCtx({ expanded: new Set(["cmd:b-long"]) }), () => 1);
  assert.deepEqual(textsOf(findById(expanded, "cmd-toggle-b-long")), ["Show less"]);
  assert.ok(textsOf(expanded).includes("six"), "all lines visible when expanded");
});
