import { test } from "node:test";
import assert from "node:assert/strict";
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

const table: any = await import("../../herdr-app/mods/chat/mdtable.js");
const actions: any = await import("../../herdr-app/mods/chat/codeactions.js");
const rich: any = await import("../../herdr-app/mods/chat/rich.js");
const { CodeView, owners }: any = await import("../../herdr-app/mods/chat/codeview.js");
const menu: any = await import("../../herdr-app/mods/chat/tablemenu.js");

type Node = { _kind: string; _id: string | null; _children: Node[]; _texts: string[]; _on: Partial<Record<string, Function>>; _content: Node | null; _trigger: Node | null; _tip: string | null; _md?: string };
function all(n: Node | null, out: Node[] = []): Node[] {
  if (!n) return out;
  out.push(n);
  for (const c of n._children) all(c, out);
  all(n._trigger, out);
  all(n._content, out);
  return out;
}
const byId = (root: Node, id: string) => all(root).find((n) => n._id === id) ?? null;
const ids = (root: Node) => all(root).map((n) => n._id).filter(Boolean) as string[];
const T = new Proxy({}, { get: (_t, p) => `#${String(p)}` });
const ctx = (extra: Record<string, unknown> = {}) => ({
  t: T, mono: "mono", line: "#line", codeBg: "#bg", expanded: new Set(), copied: () => false, copy() {}, toggle() {}, owner: "vt", cwd: "/work/repo", ...extra,
});
const fakeCx = () => {
  const cx = { clip: null as string | null, notified: 0, write_to_clipboard(s: string) { cx.clip = s; }, notify() { cx.notified++; }, stop_propagation() {} };
  return cx;
};

const MD = [
  "Before the table.",
  "| Name | Size | Note |",
  "|:-----|-----:|:----:|",
  "| `a\\|b` | 1,024 | **bold**<br>two |",
  "| 中文 | 7 | say \"hi\" |",
  "",
  "After.",
].join("\n");

test("a top-level table is its own markdown chunk with its parsed source", () => {
  const parts = rich.mdChunks(MD);
  assert.deepEqual(parts.map((p: any) => Boolean(p.table)), [false, true, false]);
  const t = parts[1].table;
  assert.deepEqual(t.header, ["Name", "Size", "Note"]);
  assert.deepEqual(t.aligns, ["left", "right", "center"]);
  assert.equal(t.rows.length, 2);
  assert.equal(t.rows[0][0], "`a\\|b`");
  assert.ok(rich.mdChunks("```\n| a | b |\n|---|---|\n```").every((p: any) => !p.table));
  assert.ok(rich.mdChunks("    | a | b |\n    |---|---|").every((p: any) => !p.table));
  assert.ok(rich.mdChunks("| a | b |\n|---|").every((p: any) => !p.table));
});

test("the table copies as Markdown, CSV, HTML and aligned text for chat apps, as T3 serializes them", () => {
  const t = rich.mdChunks(MD)[1].table;
  assert.equal(table.toMarkdown(t), [
    "| Name | Size | Note |",
    "| :--- | ---: | :---: |",
    "| `a\\|b` | 1,024 | **bold**<br>two |",
    "| 中文 | 7 | say \"hi\" |",
  ].join("\n"));
  assert.equal(table.toCsv(t), ["Name,Size,Note", "a|b,\"1,024\",bold two", "中文,7,\"say \"\"hi\"\"\""].join("\n"));
  const html = table.toHtml(t);
  assert.match(html, /^<table dir="ltr" style="border-collapse:collapse">/);
  assert.match(html, /<th style="[^"]*font-weight:600;text-align:left">Name<\/th>/);
  assert.match(html, /<td style="[^"]*;text-align:right">1,024<\/td>/);
  assert.match(html, /<td style="[^"]*;text-align:center">bold<br>two<\/td>/);
  assert.match(html, /say &quot;hi&quot;/);
  assert.equal(table.toChat(t), [
    "```",
    "Name   Size    Note",
    "----  -----  --------",
    "a|b   1,024  bold two",
    "中文      7  say \"hi\"",
    "```",
  ].join("\n"));
  assert.match(table.toChat({ header: ["x"], aligns: [""], rows: [["a ``` b"]] }), /^````\n/);
  assert.match(table.toPngPage(t), /<body[^>]*background:#ffffff[^>]*><div style="max-width:100%;overflow-wrap:anywhere"><table/);
});

test("the menu lists T3's formats, PNG only where it can be made", () => {
  assert.deepEqual(menu.tableMenuItems(false).map((i: any) => i.label), ["Copy as Markdown", "Copy as CSV", "Copy as HTML", "Copy for chat apps"]);
  assert.equal(menu.tableMenuItems(true).at(-1).label, "Copy as PNG");
});

test("a table in an answer has a copy menu under it, in the chat's render and in a retained view", () => {
  owners.set("vt", { req: async () => ({}), flash() {}, cwd: "/work/repo" });
  const el = rich.markdown("md-a1-0", MD, undefined, { owner: "vt", t: T }) as Node;
  assert.ok(byId(el, "table-menu-md-a1-0-1"), ids(el).join(" "));
  assert.equal(byId(el, "table-copy-md-a1-0-1")!._tip, "Copy table");
  assert.ok(byId(el, "table-copy-md-a1-0-1-png"));
  assert.equal(byId(rich.markdown("pp", MD) as Node, "table-menu-pp-1"), null);
  const v = new (CodeView as any)();
  v.init({ owner: "vt", key: "a1:0", markdown: MD, id: "md-a1-0" }, { focus_handle: () => ({}) });
  assert.ok(byId(v.render() as Node, "table-menu-md-a1-0-1"));
});

test("picking a format copies it and shows the check", () => {
  const t = rich.mdChunks(MD)[1].table;
  const cx = fakeCx();
  menu.copyTable("vt", "md-x", t, "csv", cx);
  assert.equal(cx.clip, table.toCsv(t));
  assert.equal(owners.get("vt").lastCopy.format, "csv");
  const el = rich.markdown("md-x", "| a |\n| - |\n| 1 |", undefined, { owner: "vt", t: T }) as Node;
  assert.equal(byId(el, "table-copy-md-x")!._tip, "Copied");
});

test("only a finished one-line shell block can run in a terminal", () => {
  assert.equal(actions.runnableCommand("bash", "npm test", false), "npm test");
  assert.equal(actions.runnableCommand("Shell", "  ls -la  ", false), "ls -la");
  assert.equal(actions.runnableCommand("bash", "npm test", true), null, "streaming");
  assert.equal(actions.runnableCommand("python", "print(1)", false), null);
  assert.equal(actions.runnableCommand(null, "ls", false), null);
  assert.equal(actions.runnableCommand("sh", "cd a &&\nls", false), null, "two lines");
  assert.equal(actions.runnableCommand("sh", "make \\", false), null, "a continuation");
  assert.equal(actions.runnableCommand("sh", "rm x‮txt", false), null, "a bidi override");
  assert.equal(actions.runnableCommand("zsh", "   ", false), null);
});

test("Run opens a native terminal below the chat, in its folder, then hands it to the person's shell", () => {
  (globalThis as any).__runs.length = 0;
  assert.equal(actions.runInTerminal("fish", "echo hi", "/work/repo"), null);
  const [r] = (globalThis as any).__runs;
  assert.equal(r.name, "terminal.open");
  assert.equal(r.args.place, "down");
  assert.equal(r.args.folder, "/work/repo");
  const [sh, flag, script, arg0, shell, cmd] = r.args.argv;
  assert.deepEqual([sh, flag, arg0, shell, cmd], ["/bin/sh", "-c", "herdr-chat-run", "fish", "echo hi"]);
  assert.match(script, /exec "\$\{SHELL:-sh\}" -i$/);
  assert.equal(actions.runArgv("shell", "ls")[4], "", "shell: the person's own");
});

test("wrapped lines break after the last space that fits, else mid-word, and spans follow", () => {
  assert.deepEqual(actions.wrapRows(["hello world foo", "abcdefghij", ""], 8).map((r: any) => [r.r, r.c0, r.len, r.last]),
    [[0, 0, 6, false], [0, 6, 6, false], [0, 12, 3, true], [1, 0, 8, false], [1, 8, 2, true], [2, 0, 0, true]]);
  assert.equal(actions.wrapRows(["a".repeat(500)], Infinity).length, 1);
  assert.deepEqual(actions.sliceSpans([{ text: "abc", fg: "x" }, { text: "def" }], 2, 5), [{ text: "c", fg: "x" }, { text: "de" }]);
});

test("a code card has Wrap lines (on by default), and Run only for a finished shell command", () => {
  const card = (lang: string, code: string, open: boolean, c = ctx()) => rich.codeCard("i1:0", lang, code, null, open, c) as Node;
  const done = card("bash", "npm test", false);
  assert.equal(byId(done, "wrap-i1:0")!._tip, "Disable line wrap");
  assert.equal(byId(done, "run-i1:0")!._tip, "Run in terminal");
  assert.equal(byId(card("bash", "npm test", true), "run-i1:0"), null);
  assert.equal(byId(card("ts", "let a = 1", false), "run-i1:0"), null);
  const order = ids(done).filter((x) => /^(wrap|run|copy)-/.test(x));
  assert.deepEqual(order, ["wrap-i1:0", "run-i1:0", "copy-code:i1:0"]);
  const cx = fakeCx();
  byId(done, "wrap-i1:0")!._on.on_click!(null, cx);
  assert.equal(actions.isWrapped("vt", "i1:0"), false);
  assert.equal(cx.notified, 1);
  assert.equal(byId(card("bash", "npm test", false), "wrap-i1:0")!._tip, "Wrap lines");
  actions.toggleWrap("vt", "i1:0");
  (globalThis as any).__runs.length = 0;
  byId(card("bash", "npm test", false), "run-i1:0")!._on.on_click!(null, fakeCx());
  assert.equal((globalThis as any).__runs[0].args.folder, "/work/repo");
});

test("a retained code card wraps by its own rows, and a press maps to the line and column under it", () => {
  owners.set("vw", { cwd: "/w", copy() {}, toggle() {}, previewHtml() {}, debug: { mark() {} }, codeSel: new Map() });
  const v = new (CodeView as any)();
  const code = "alpha beta gamma\nxy";
  v.init({ owner: "vw", key: "w1:0", lang: "text", code, lines: null }, { focus_handle: () => ({ focus() {} }) });
  v.viewW = 24 + 10 * 7.5; // ten columns
  v.colW = 7.5;
  const body = v.body(code.split("\n").map((l: string) => [{ text: l }]), code.split("\n"), true, T) as Node;
  const content = all(body).find((n) => n._on.on_mouse_down && n._on.on_mouse_move)!;
  const rowsEl = content._children.at(-1)!;
  assert.equal(rowsEl._children.length, 3, "alpha beta | gamma | xy");
  assert.deepEqual(rowsEl._children.map((r) => r._texts.join("")), ["alpha ", "beta gamma", "xy"]);
  v.focus = { focus() {} };
  content._on.on_mouse_down!({ local_position: { x: 12 + 2 * 7.5, y: 8 + 1 * 19 + 5 }, click_count: 1 }, fakeCx());
  assert.deepEqual(v.sel.a, { r: 0, c: 8 });
  content._on.on_mouse_move!({ local_position: { x: 12 + 1 * 7.5, y: 8 + 2 * 19 + 5 } }, fakeCx());
  assert.equal(v.selected(code.split("\n")), "ta gamma\nx");
});

test("wrap boundaries preserve surrogate pairs", () => {
  const line = "a😀b";
  for (const width of [1, 2]) {
    const segments = actions.wrapRows([line], width).map(({ c0, len }: any) => line.slice(c0, c0 + len));
    assert.deepEqual(segments, ["a", "😀", "b"]);
  }
  assert.equal(actions.runnableCommand("constructor", "ls", false), null);
});

const { Marker, FindBar }: any = await import("../../herdr-app/mods/chat/findbar.js");
const { passageRange }: any = await import("../../herdr-app/mods/chat/passage.js");

test("Find paints UTF-16 ranges in each original Markdown chunk", () => {
  const marks = new Marker("hit", 2, ["idle", "active"]);
  const md = "# hit\n\n😀 `hit` [hit](url)\n\n| name |\n| --- |\n| **hit** |";
  const views = all(rich.markdown("test", md, null, { marks })).filter(n => n._kind === "TextView");
  assert.deepEqual(views.map((v: any) => v._ranges), [
    [[2, 5, "idle"]], [[4, 7, "idle"], [10, 13, "active"]], [[21, 24, "idle"]],
  ]);
  assert.equal(views.map(v => v._md).join("\n\n"), md);
});

test("Citation editor tint takes precedence over pulse and clears on close", () => {
  assert.deepEqual(passageRange("😀 a  b\nc", "a b c"), { start: 3, end: 9 });
  assert.deepEqual(passageRange("a  b a b", "a b"), { start: 5, end: 8 });
  const view: any = { chipPopover: {}, quotes: { cited: new Map([["q", { messageId: "a", text: "edit" }]]) } };
  const bar = new FindBar(view);
  bar.pulse = { id: "a", text: "jump", until: Date.now() + 1600 };
  const marker = () => bar.marker("a", "#112233");
  assert.equal(marker().tint.text, "jump");
  view.chipPopover.open = { kind: "comment", token: "q" };
  bar.pulse.until = 0;
  assert.equal(marker().tint.text, "edit");
  view.chipPopover.open = null;
  assert.equal(marker(), null);
});

test("Find preserves activity preferences and temporarily relaxes zen", () => {
  for (const visibility of ["showAll", "hideAll", "hideSuccessful", "zen"]) {
    const bar = new FindBar({ visibility });
    bar.open = true;
    assert.equal(bar.visibility, visibility === "zen" ? "hideAll" : visibility);
    bar.open = false;
    assert.equal(bar.visibility, visibility);
  }
});

test("Markdown preview masks frontmatter and keeps source available", () => {
  for (const sep of ["---", "+++"]) {
    const code = sep + "\nsecret\n" + sep + "\n# Title";
    assert.equal(actions.maskMarkdownFrontmatter(code), "   \n      \n   \n# Title");
    const it = { id: "a", blocks: [{ type: "code", lang: "MD", title: "guide.md", code }] };
    const c = ctx();
    const id = "md-preview-a:0";
    assert.equal(byId(rich.blocks(it, c), id)?._tip, "Show rendered markdown");
    c.expanded.add("preview:a:0");
    const view = rich.blocks(it, c);
    assert.equal(byId(view, id)?._tip, "Show markdown source");
    assert.ok(all(view).some(n => typeof n._md === "string" && n._md.includes("Title") && !n._md.includes("secret")));
    assert.equal(byId(rich.blocks({ ...it, streaming: true }, c), id), null);
  }
});

test("paging and Find reach plain lines beyond highlighted spans", () => {
  const code = Array.from({ length: 2103 }, (_, i) => String(i)).join("\n");
  const page = (find?: unknown) => actions.codePage("big", "block", code, [[]], true, 30, find);
  const seen = [];
  for (;;) {
    const current = page();
    seen.push(...current.visible);
    if (current.end === current.n) break;
    current.move(1);
  }
  assert.equal(seen.join("\n"), code);
  assert.equal(page({ byLine: new Map([[900, [{ active: true }]]]) }).start, 900);
  assert.equal(actions.runnableCommand("bash", "ls\r\n", false), "ls");
});
