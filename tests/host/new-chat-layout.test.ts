import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

// Minimal stubs for gpui-kit / gpui-base / gpui-fps / herdr so the chat mod's
// layout, chrome and model picker can be exercised directly in Node.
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
      const node = { _kind: kind, _id: null, _anchor: null, _absolute: false, _children: [], _content: null, _texts: [], ...extra };
      const proxy = new Proxy(node, {
        get(t, p) {
          if (p in t) return t[p];
          if (p === "id") return (v) => { t._id = v; return proxy; };
          if (p === "anchor") return (v) => { t._anchor = v; return proxy; };
          if (p === "absolute") return () => { t._absolute = true; return proxy; };
          if (p === "content") return (c) => { t._content = c; return proxy; };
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
    return el + "export class View {} export const div = () => make('div'); export const svg = (p) => make('svg', { _path: p }); export const image = (p) => make('image', { _path: p }); export const canvas = () => make('canvas');";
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
    "export const settings = () => ({ dark: true, ui_scale: 1 });",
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

// Minimal localStorage for modelpicker.js favorites.
(globalThis as any).localStorage = { getItem: () => null, setItem() {} };

const { footerControls } = await import("../../herdr-app/mods/chat/chrome.js");
const { ModelPicker } = await import("../../herdr-app/mods/chat/modelpicker.js");
const { default: HerdrChat } = await import("../../herdr-app/mods/chat/main.js");

const THEME = new Proxy({}, { get: () => "#888888" });

function findNode(root: any, pred: (n: any) => boolean): any {
  if (!root || typeof root !== "object") return null;
  if (pred(root)) return root;
  for (const child of [root._trigger, root._content, ...(root._children ?? [])]) {
    const found = findNode(child, pred);
    if (found) return found;
  }
  return null;
}

function collectTexts(root: any, out: string[] = []): string[] {
  if (!root || typeof root !== "object") return out;
  out.push(...(root._texts ?? []));
  for (const child of [root._trigger, root._content, ...(root._children ?? [])]) collectTexts(child, out);
  return out;
}

test("model picker popup anchors bottom_right and shows optimistic picked model/effort while starting", () => {
  const picker = { kind: "model", view: () => ({ _kind: "picker" }) };
  const pending = { agent: "agy", provider: "antigravity", id: "gemini-4-neon", name: "Gemini 4 Neon", efforts: ["low", "medium", "high", "xhigh"], thinking: "high" };
  const view = {
    store: { state: { phase: "starting", model: null, thinking: null, capabilities: null, usage: null, statuses: [] } },
    picker,
    undecided: () => false,
    providerId: () => "agy",
    displayModel: () => pending,
    displayThinking: () => pending.thinking,
    colW: () => 752,
    visibleStatuses: () => [],
    hiddenStatuses: () => [],
    control() {},
    action() {},
    outside() {},
  };
  const el = footerControls(view, THEME, { width: 700 });
  const popup = findNode(el, (n) => n._kind === "Popup" && n._id === "model-picker-anchor");
  assert.ok(popup, "model picker popup rendered");
  assert.equal(popup._anchor, "bottom_right", "popup right edge pinned to right-aligned trigger");
  const texts = collectTexts(popup._trigger);
  assert.ok(texts.includes("Gemini 4 Neon"), `trigger shows picked model name, got: ${texts.join(", ")}`);
  assert.ok(texts.includes("High"), `trigger shows optimistic effort level, got: ${texts.join(", ")}`);
});

test("ModelPicker reserves footer height across undecided -> starting -> connected so body never jumps", () => {
  let modes: any = null;
  let pending = true;
  const src = {
    agents: () => [{ id: "agy", name: "Antigravity" }],
    models: () => ({ list: [{ provider: "antigravity", id: "gemini-4-neon", name: "Gemini 4 Neon", enabled: true, efforts: ["low", "medium", "high"] }], note: null }),
    active: () => ({ agent: "agy", model: "antigravity/gemini-4-neon" }),
    locked: () => null,
    effort: () => ({ levels: ["low", "medium", "high"], current: "high", modelLabel: "Gemini 4 Neon" }),
    modes: () => modes,
    modesPending: () => pending,
    modelLabel: () => "Gemini 4 Neon",
    pick() {},
    setEffort() {},
    setMode() {},
    close() {},
  };

  const pk = new ModelPicker(src);
  const cardBefore = pk.view(THEME, () => {}, { width: 700 });
  assert.equal(cardBefore._children.length, 2, "reserves footer slot while undecided/starting");

  // Host connects and permission modes arrive: child count (body + footer) stays identical.
  pending = false;
  modes = { modes: [{ id: "default", label: "Ask" }, { id: "yolo", label: "YOLO" }], current: "default" };
  const cardAfter = pk.view(THEME, () => {}, { width: 700 });
  assert.equal(cardAfter._children.length, 2, "footer becomes interactive in place with no extra row");
  assert.ok(findNode(cardAfter, (n) => n._id === "model-picker-modes"), "permissions trigger rendered once modes arrive");

  // On a connected agent without permission modes (e.g. Pi), no footer is reserved.
  const noModesPk = new ModelPicker({ ...src, modes: () => null, modesPending: () => false });
  const piCard = noModesPk.view(THEME, () => {}, { width: 700 });
  assert.equal(piCard._children.length, 1, "agent without modes renders no footer");
});

test("isEmpty stays true while starting a chat chosen from undecided, and false for reopened sessions", () => {
  const fakeChat = (overrides: Record<string, any>) => Object.assign(Object.create(HerdrChat.prototype), {
    sub: null,
    conn: { status: "undecided", entry: null, entryRead: true, o: { session: null, handOver: null, handoff: false, chosen: false } },
    store: { loaded: false, hasOlder: false, items: [], working: () => false },
    ...overrides,
  });

  const undecided = fakeChat({});
  assert.equal(undecided.isEmpty(), true, "undecided new chat is empty");

  // User picks a model: status leaves undecided before the host sends its first snapshot.
  undecided.conn.status = "starting";
  undecided.conn.o.chosen = true;
  assert.equal(undecided.isEmpty(), true, "starting a picked model keeps empty layout instead of jumping to bottom");

  // Reopened chat with an existing session stays non-empty until snapshot loads.
  const resumed = fakeChat({
    conn: { status: "starting", entry: { sessionFile: "/tmp/s.jsonl" }, entryRead: true, o: { session: "/tmp/s.jsonl", handOver: null, handoff: false, chosen: false } },
  });
  assert.equal(resumed.isEmpty(), false, "resumed session waits for loaded snapshot before claiming empty");
});

test("empty-state starting banner renders as an absolute overlay so the centered composer never shifts", () => {
  const chat = Object.assign(Object.create(HerdrChat.prototype), {
    sub: null,
    cwd: "/home/test/project",
    homeDir: "/home/test",
    widthPt: 1000,
    heightPt: 800,
    chipPopover: { view: () => null },
    fileMenu: { view: () => null },
    announcer: { detailText: "", statusText: "" },
    timeline: { viewH: 800 },
    selection: { root: null },
    expanded: new Set(),
    full: new Map(),
    copiedAt: new Map(),
    groups: new Map(),
    groupAnims: new Map(),
    codeViews: new Map(),
    planCards: {},
    mcpCards: {},
    media: {},
    picker: null,
    flashText: null,
    rewindAsk: null,
    conn: { status: "starting", error: null, welcome: null, entry: null, entryRead: true, o: { session: null, handOver: null, handoff: false, chosen: true }, provider: "agy" },
    store: {
      loaded: false, hasOlder: false, items: [], working: () => false,
      state: { phase: "starting", cwd: "/home/test/project", model: null, thinking: null, capabilities: null, widgets: [], statuses: [], queue: { steering: [], followUp: [] }, dialog: null, dialogsPending: 0, plan: null, usage: null, git: null },
    },
    find: { watch() {}, bar: () => null, open: false },
    childApprovals: { view: () => null },
    bgWork: { view: () => null },
    quotes: { banner: () => null, clipCitation: () => null },
    dialog: { view: () => null },
    composer: { value: "", menu: null, view: () => ({ _kind: "composer" }) },
    updater: { bar: () => null },
    debug: { mark() {} },
    visibleStatuses: () => [],
    hiddenStatuses: () => [],
  });

  const tree = chat.renderChat({});
  // Root has only the relative empty wrapper in flow (no banner sibling before it).
  const inFlow = tree._children.filter((n: { _absolute: boolean }) => !n._absolute);
  assert.equal(inFlow.length, 1, "no in-flow banner pushing the centered empty wrapper down");
  const wrapper = inFlow[0];
  assert.equal(wrapper._children.length, 2, "empty wrapper holds centered content + absolute banner overlay");
  assert.equal(wrapper._children[0]._absolute, false, "centered empty content is in-flow");
  assert.equal(wrapper._children[1]._absolute, true, "starting banner overlays the top of the empty pane");
  assert.ok(collectTexts(wrapper._children[1]).some((s) => s.includes("Starting Antigravity")), "overlay contains starting banner text");
});

test("effort picked while starting a chosen model updates optimistic UI and fires once ready", () => {
  const fired: Array<[string, any]> = [];
  const conn = {
    status: "undecided",
    provider: null as string | null,
    started: { address: "t1", at: Date.now() },
    o: { provider: null as string | null, model: null as string | null, thinking: null as string | null, chosen: false, session: null, handOver: null, handoff: false },
    choose(provider: string, model: string | null, { thinking = null } = {}) {
      this.o.provider = provider;
      this.o.model = model;
      this.o.thinking = thinking;
      this.o.chosen = true;
      this.provider = provider;
      if (this.status === "undecided") this.status = "starting";
    },
  };
  const chat = Object.assign(Object.create(HerdrChat.prototype), {
    sub: null,
    conn,
    store: {
      loaded: false, hasOlder: false, items: [], working: () => false,
      state: { phase: "starting", provider: null, model: null, thinking: null, capabilities: null, dialog: null, dialogsPending: 0, plan: null, editorText: null },
    },
    dialog: { sync() {} },
    composer: { dialogKeys: false, askCard: null, menu: null },
    debug: { mark() {} },
    log() {},
    flash() {},
    fire(op: string, args: any) { fired.push([op, args]); },
  });

  const cx = { notify() {} };
  const model = { provider: "antigravity", id: "gemini-4-neon", name: "Gemini 4 Neon", efforts: ["low", "medium", "high", "xhigh"], defaultEffort: "high" };
  chat.chooseModel("agy", model, cx);
  assert.equal(conn.status, "starting", "choose moves immediately out of undecided");
  assert.equal(chat.displayModel()?.name, "Gemini 4 Neon");
  assert.equal(chat.displayThinking(), "high");

  // User picks a different effort while agy is still starting.
  const src = chat.pickerSource();
  src.setEffort("xhigh", cx, { agent: "agy", m: model });
  assert.equal(chat.displayThinking(), "xhigh");
  assert.equal(fired.length, 0, "does not fire before the host is ready");

  // Host connects and finishes starting on high: afterState sends the pending xhigh selection.
  conn.status = "connected";
  chat.store.loaded = true;
  chat.store.state = {
    ...chat.store.state,
    phase: "idle",
    provider: "agy",
    model: { provider: "antigravity", id: "gemini-4-neon", name: "Gemini 4 Neon" },
    thinking: "high",
    capabilities: { thinkingLevels: ["low", "medium", "high", "xhigh"] },
  };
  chat.afterState(cx);
  assert.deepEqual(fired, [["set_thinking", { level: "xhigh" }]]);
});

