import { test } from "node:test";
import assert from "node:assert/strict";
import { splitBlocks } from "../../host/blocks.ts";
import { findInItems } from "../../host/find.ts";
import "./gpui-stub.ts";

const rich: any = await import("../../herdr-app/mods/chat/rich.js");
const { Marker }: any = await import("../../herdr-app/mods/chat/findbar.js");
const t = { foreground: "#eeeeee", background: "#222222", border: "#333333", muted: "#999999" };
function render(text: string, owner = "one", marks?: any, streaming = false) {
  const blocks = splitBlocks(text, streaming).map(b => b.type === "markdown" ? { type: b.type, text: b.text } : b);
  const root = rich.blocks({ id: "a", text, blocks, streaming }, { t, owner, find: () => marks });
  const walk = (el: any): any[] => [el, ...el._children.flatMap(walk)];
  return walk(root);
}

test("alerts require a marker line and preserve Markdown after hard breaks", () => {
  for (const alertKind of ["note", "tip", "important", "warning", "caution"]) {
    const text = "> [!" + alertKind.toUpperCase() + "]  \n> **first**\n>\n> second";
    assert.deepEqual(splitBlocks(text, false), [{ type: "markdown", text, kind: "alert", alertKind, body: "**first**\n\nsecond" }]);
    assert.ok(render(text).some(n => n._md === "**first**"));
  }
  assert.deepEqual(splitBlocks("> [!NOTE] inline", false), [{ type: "markdown", text: "> [!NOTE] inline" }]);
});

test("Insight ends at matching indentation outside code or at EOF", () => {
  const text = "`★ Insight ───`\n~~~\n───\n~~~\nbody";
  for (const suffix of ["", "\n`───`\nafter"]) {
    assert.deepEqual(splitBlocks(text + suffix, true)[0], { type: "markdown", text: text + (suffix ? "\n`───`" : ""),
      kind: "alert", alertKind: "insight", body: "~~~\n───\n~~~\nbody" });
  }
});

test("details toggle per owner, Find reveals only the active body and highlights it", () => {
  const text = "<details><summary>hit</summary>\nhidden hit\n</details>\nlast hit";
  const hasBody = (nodes: any[]) => nodes.find(n => n._md === "hidden hit");
  const click = () => render(text).find(n => n._id === "details-a:0")._on.on_click({}, { notify() {} });
  assert.ok(!hasBody(render(text)));
  click();
  assert.ok(hasBody(render(text)));
  assert.ok(!hasBody(render(text, "two")));
  click();
  assert.equal(findInItems([{ kind: "assistant", id: "a", text, streaming: false } as any], "hit").total, 3);
  const marker = (i: number) => new Marker("hit", i, ["idle", "active"]);
  const last = marker(2);
  assert.ok(!hasBody(render(text, "one", last)));
  assert.equal(last.n, 3);
  assert.deepEqual(hasBody(render(text, "one", marker(1)))._ranges, [[7, 10, "active"]]);
  assert.ok(hasBody(render(text)));
  assert.ok(render("<details open>body</details>", "three").some(n => n._md === "Details"));
});

test("footnotes preserve references and group continuation lines", () => {
  const text = "Read[^x]\n\n[^x]: first\n    continuation\n\n[^2]: second";
  const b: any = splitBlocks(text, false)[1];
  assert.equal(b.kind, "footnotes");
  assert.deepEqual(b.items, [{ id: "x", label: "x", body: "first\ncontinuation" }, { id: "2", label: "2", body: "second" }]);
  assert.ok(render(text).some(n => n._md === "Read[x](herdr-note://x)"));
});

test("fade runs on new streaming prose only", async () => {
  const name = "gpui-base";
  const { TextView } = await import(name);
  const original = TextView.markdown;
  const calls: any[] = [];
  TextView.markdown = (...args: any[]) => {
    const tv = original(...args);
    tv.stream_fade = (...params: any[]) => { calls.push(params); return tv; };
    return tv;
  };
  try {
    render("a", "fade", null, true);
    render("a", "fade", null, true);
    render("ab", "fade", null, true);
    render("abc", "fade");
    render("abc", "fade");
    assert.deepEqual(calls, Array(2).fill([600, { stagger_ms: 30, easing: "ease_out" }]));
  } finally { TextView.markdown = original; }
});

test("a one-word footnote does not reappear as a link definition during Find", () => {
  const marks = new Marker("Footnote", 0, ["idle", "active"]);
  rich.blocks({ id: "refs", blocks: [
    { type: "markdown", text: "Read[^1]", defs: "[^1]: <Footnote>" },
    { type: "markdown", text: "[^1]: Footnote" },
  ] }, { t, find: () => marks });
  assert.equal(marks.n, 1);
});

test("an unsplit disclosure from an older host keeps the trailing answer", () => {
  const text = "<details>one</details>\n\ntwo";
  const root = rich.blocks({ id: "legacy", text }, { t });
  const includes = (n: any): boolean => (typeof n._md === "string" && n._md.includes("two")) || n._children.some(includes);
  assert.ok(includes(root));
});
