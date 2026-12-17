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

export function collectTexts(root: any, out: string[] = []): string[] {
  if (!root || typeof root !== "object") return out;
  out.push(...(root._texts ?? []));
  for (const child of [root._trigger, root._content, ...(root._children ?? [])]) collectTexts(child, out);
  return out;
}
