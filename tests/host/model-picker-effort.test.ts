import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

// Minimal stubs for gpui-kit / gpui-base / gpui-fps / herdr so ModelPicker and
// HerdrChat's pickerSource / chooseModel can be exercised directly in Node.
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
      const node = { _kind: kind, _id: null, _children: [], _texts: [], _handlers: {}, ...extra };
      const proxy = new Proxy(node, {
        get(t, p) {
          if (p in t) return t[p];
          if (p === "id") return (v) => { t._id = v; return proxy; };
          if (p === "on_hover" || p === "on_click") return (fn) => { t._handlers[p] = fn; return proxy; };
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
      "export const Popup = { new: (id, trigger) => make('Popup', { _id: id, _trigger: trigger }) };",
      "export const Popover = { new: (id) => make('Popover', { _id: id }) };",
      "export const InputState = { new: () => ({ on() {}, focus() {}, value: () => '', set_value() {}, selected_range: () => ({ start: 0, end: 0 }), set_selected_range() {}, replace() {} }) };",
      "export const Input = { new: () => make('Input') };",
      "export const TextareaState = { new: () => ({ on() {}, focus() {}, value: () => '', set_value() {}, set_auto_grow() {}, set_selected_range() {}, replace() {}, tokens: () => [] }) };",
      "export const Textarea = { new: () => make('Textarea') };",
      "export const TextView = { new: () => make('TextView') };",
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

const { ModelPicker } = await import("../../herdr-app/mods/chat/modelpicker.js");
const { default: HerdrChat } = await import("../../herdr-app/mods/chat/main.js");

const THEME = new Proxy({}, { get: () => "#888888" });

function findById(root: any, id: string): any {
  if (!root || typeof root !== "object") return null;
  if (root._id === id) return root;
  for (const child of root._children ?? []) {
    const found = findById(child, id);
    if (found) return found;
  }
  return null;
}

function collectTexts(root: any, out: string[] = []): string[] {
  if (!root || typeof root !== "object") return out;
  out.push(...(root._texts ?? []));
  for (const child of root._children ?? []) collectTexts(child, out);
  return out;
}

test("hovering other models or switching tabs never changes the docked Effort column (T3 parity)", () => {
  const agyModels = [
    { provider: "antigravity", id: "gemini-4-neon", name: "Gemini 4 Neon", enabled: true, efforts: ["low", "medium", "high", "xhigh"] },
    { provider: "antigravity", id: "orchestrator-neon", name: "Orchestrator (Neon)", enabled: true, efforts: ["low", "high"] },
  ];
  const claudeModels = [
    { provider: "anthropic", id: "opus-5-5", name: "Claude Opus 5.5", enabled: true, efforts: ["low", "medium", "high", "max"] },
  ];
  let active = { agent: "agy", model: "antigravity/gemini-4-neon" };
  let effortPick: any = null;
  const cx = { notify() {}, stop_propagation() {} };

  const src = {
    agents: () => [{ id: "agy", name: "Antigravity" }, { id: "claude", name: "Claude Code" }],
    models: (id: string) => ({ list: id === "agy" ? agyModels : claudeModels, note: null }),
    active: () => active,
    locked: () => null,
    effort: (sel: any) => (sel?.m?.efforts ? { levels: sel.m.efforts, current: "high", modelLabel: sel.m.name } : null),
    modes: () => null,
    modesPending: () => false,
    modelLabel: () => "Gemini 4 Neon",
    pick(agent: string, m: any) { active = { agent, model: `${m.provider}/${m.id}` }; },
    setEffort(level: string, _cx: any, sel: any) { effortPick = { level, model: sel?.m?.id }; },
    setMode() {},
    close() {},
  };

  const pk = new ModelPicker(src);
  let tree = pk.view(THEME, () => {}, { width: 700 });
  assert.deepEqual(pk.effortRows(), ["low", "medium", "high", "xhigh"]);
  assert.ok(collectTexts(findById(tree, "model-picker-effort")).includes("Gemini 4 Neon"));

  // Hover Orchestrator (Neon) while moving toward Effort: row highlight moves, Effort stays on Gemini 4 Neon.
  findById(tree, "pick-1")._handlers.on_hover(true, cx);
  assert.equal(pk.sel, 1);
  assert.deepEqual(pk.effortRows(), ["low", "medium", "high", "xhigh"]);
  tree = pk.view(THEME, () => {}, { width: 700 });
  assert.ok(collectTexts(findById(tree, "model-picker-effort")).includes("Gemini 4 Neon"));

  // Clicking Extra high applies to Gemini 4 Neon (the selected model), not the hovered row.
  findById(tree, "effort-3")._handlers.on_click({}, cx);
  assert.deepEqual(effortPick, { level: "xhigh", model: "gemini-4-neon" });

  // Switching rail tab to Claude Code still keeps Effort on the selected model until a Claude model is clicked.
  pk.selectTab("claude", cx);
  assert.deepEqual(pk.effortRows(), ["low", "medium", "high", "xhigh"]);

  // Clicking Claude Opus 5.5 selects it, keeps picker open, moves focus to Effort, and updates Effort levels immediately.
  tree = pk.view(THEME, () => {}, { width: 700 });
  findById(tree, "pick-0")._handlers.on_click({}, cx);
  assert.equal(pk.area, "effort");
  assert.deepEqual(pk.effortRows(), ["low", "medium", "high", "max"]);
  tree = pk.view(THEME, () => {}, { width: 700 });
  assert.ok(collectTexts(findById(tree, "model-picker-effort")).includes("Claude Opus 5.5"));
});

test("ArrowRight picks the highlighted model first and enters its Effort column (T3 parity)", () => {
  const models = [
    { provider: "antigravity", id: "gemini-4-neon", name: "Gemini 4 Neon", enabled: true, efforts: ["low", "high"] },
    { provider: "antigravity", id: "gemini-4-carbon", name: "Gemini 4 Carbon", enabled: true, efforts: ["low", "medium", "high", "xhigh"] },
  ];
  let active = { agent: "agy", model: "antigravity/gemini-4-neon" };
  const cx = { notify() {}, stop_propagation() {} };

  const pk = new ModelPicker({
    agents: () => [{ id: "agy", name: "Antigravity" }],
    models: () => ({ list: models, note: null }),
    active: () => active,
    locked: () => null,
    effort: (sel: any) => (sel?.m?.efforts ? { levels: sel.m.efforts, current: "high", modelLabel: sel.m.name } : null),
    modes: () => null,
    modesPending: () => false,
    modelLabel: () => "Gemini 4 Neon",
    pick(agent: string, m: any) { active = { agent, model: `${m.provider}/${m.id}` }; },
    setEffort() {},
    setMode() {},
    close() {},
  });

  pk.move(1);
  assert.equal(pk.sel, 1);
  assert.deepEqual(pk.effortRows(), ["low", "high"], "keyboard move alone does not switch Effort");

  pk.action("herdrchat_right", cx);
  assert.equal(active.model, "antigravity/gemini-4-carbon");
  assert.equal(pk.area, "effort");
  assert.deepEqual(pk.effortRows(), ["low", "medium", "high", "xhigh"]);
});

test("clicking another model on the same connected agent updates Effort optimistically and queues effort until set_model finishes", () => {
  const fired: Array<{ op: string; args: any; then?: (d: any, cx: any) => void }> = [];
  const neon = { provider: "antigravity", id: "gemini-4-neon", name: "Gemini 4 Neon", efforts: ["low", "high"], defaultEffort: "high" };
  const carbon = { provider: "antigravity", id: "gemini-4-carbon", name: "Gemini 4 Carbon", efforts: ["low", "medium", "high", "xhigh"], defaultEffort: "medium" };
  const chat = Object.assign(Object.create(HerdrChat.prototype), {
    sub: null,
    conn: { status: "connected", provider: "agy", started: { address: "t1", at: Date.now() }, o: { provider: "agy", model: "antigravity/gemini-4-neon", thinking: "high" } },
    store: {
      loaded: true, hasOlder: false, items: [], working: () => false,
      state: {
        phase: "idle", provider: "agy",
        model: { provider: "antigravity", id: "gemini-4-neon", name: "Gemini 4 Neon" },
        thinking: "high",
        capabilities: { thinkingLevels: ["low", "high"] },
        dialog: null, dialogsPending: 0, plan: null, editorText: null,
      },
    },
    dialog: { sync() {} },
    composer: { dialogKeys: false, askCard: null, menu: null },
    debug: { mark() {} },
    log() {},
    flash() {},
    fire(op: string, args: any, _cx: any, then?: (d: any, cx: any) => void) {
      fired.push({ op, args, then });
    },
  });

  const cx = { notify() {} };
  const src = chat.pickerSource();

  // Click Gemini 4 Carbon on the same connected agent.
  chat.chooseModel("agy", carbon, cx);
  assert.equal(fired.length, 1);
  assert.equal(fired[0]?.op, "set_model");
  assert.equal(chat.displayModel()?.id, "gemini-4-carbon");
  assert.deepEqual(src.effort({ agent: "agy", m: carbon })?.levels, ["low", "medium", "high", "xhigh"]);

  // User immediately clicks Extra high before set_model resolves: optimistic UI updates and waits for set_model.
  src.setEffort("xhigh", cx, { agent: "agy", m: carbon });
  assert.equal(chat.displayThinking(), "xhigh");
  assert.equal(fired.length, 1, "does not fire set_thinking against old model before set_model resolves");

  // set_model finishes: queued set_thinking fires for the new model.
  chat.store.state.model = { provider: "antigravity", id: "gemini-4-carbon", name: "Gemini 4 Carbon" };
  chat.store.state.thinking = "medium";
  fired[0]?.then?.({}, cx);
  assert.equal(fired.length, 2);
  assert.deepEqual([fired[1]?.op, fired[1]?.args], ["set_thinking", { level: "xhigh" }]);
});

test("a fifth selected model leaves all five choices visible when they fit", () => {
  const list = ["opus", "fable", "sonnet", "haiku", "claude-opus-5-5"].map(id => ({ id, provider: "anthropic", name: id }));
  const picker = new ModelPicker({
    agents: () => [{ id: "claude", name: "Claude Code" }],
    models: () => ({ list }),
    active: () => ({ agent: "claude", model: "anthropic/claude-opus-5-5" }),
    locked: () => "claude",
  });
  assert.equal(picker.sel, 4);
  assert.deepEqual(picker.windowOf(picker.rows(), 270), { start: 0, end: 5 });
});
