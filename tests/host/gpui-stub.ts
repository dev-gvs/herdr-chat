import { register } from "node:module";

const loader = `
export async function resolve(specifier, context, next) {
  if (["gpui-kit", "gpui-base", "herdr"].includes(specifier)) {
    return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(stub(specifier)) };
  }
  return next(specifier, context);
}
function stub(name) {
  const el = \`
    function make(kind, extra = {}) {
      const node = { _kind: kind, _id: null, _children: [], _texts: [], _on: {}, _content: null, _trigger: null, _tip: null, ...extra };
      const proxy = new Proxy(node, {
        get(t, p) {
          if (p in t) return t[p];
          if (["link_chip","reveal_range","image_max_size"].includes(p)) return (...args) => { (t["_"+p] ??= []).push(args); return proxy; };
          if (p === "highlight_range") return (...args) => { (t._ranges ??= []).push(args); return proxy; };
          if (p === "id") return (v) => { t._id = v; return proxy; };
          if (p === "tooltip") return (v) => { t._tip = v; return proxy; };
          if (p === "content") return (c) => { t._content = c; return proxy; };
          if (p === "trigger") return (c) => { t._trigger = c; return proxy; };
          if (p === "child") return (c) => { if (typeof c === "string" || typeof c === "number") t._texts.push(String(c)); else if (c) t._children.push(c); return proxy; };
          if (p === "children") return (cs) => { for (const c of cs ?? []) { if (typeof c === "string" || typeof c === "number") t._texts.push(String(c)); else if (c) t._children.push(c); } return proxy; };
          if (p === "when") return (cond, fn) => (cond ? fn(proxy) : proxy);
          if (typeof p === "string" && p.startsWith("on_")) return (...a) => { t._on[p] = a[a.length - 1]; return proxy; };
          return () => proxy;
        },
      });
      return proxy;
    }
  \`;
  if (name === "gpui-kit") return el + "export class View {} export const div = () => make('div'); export const svg = (p) => make('svg', { _path: p }); export const image = (p) => make('image', { _path: p });";
  if (name === "gpui-base") {
    return el + [
      "export const InputState = {}, Input = {};",
      "export const v_flex = () => make('v_flex');",
      "export const h_flex = () => make('h_flex');",
      "export const Popover = { new: (id) => make('Popover', { _id: id }) };",
      "export const Popup = { new: (id, trigger) => make('Popup', { _id: id, _trigger: trigger }) };",
      "export const TextView = { markdown: (id, text) => make('TextView', { _id: id, _md: text }) };",
      "export const Scrollbar = { horizontal: () => make('Scrollbar') };",
    ].join("\\n");
  }
  return [
    "globalThis.__runs = [];",
    "export const run = (name, args) => { globalThis.__runs.push({ name, args }); return null; };",
    "export const exec = async () => ({ code: 0, stdout: '', stderr: '' });",
    "export const pickFolder = async () => null;",
    "export const appHome = () => '/tmp';",
    "export const settings = () => ({ ui_scale: 1 });",
    "export const theme = () => new Proxy({}, { get: (_t, p) => '#' + String(p) });",
  ].join("\\n");
}
`;
register("data:text/javascript," + encodeURIComponent(loader));
