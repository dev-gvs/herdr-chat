import { test } from "node:test";
import assert from "node:assert/strict";
import {
  codeIndentEdit, filterCodeLanguages, inCodeBlock, innerRange, languageEdit, languageQueryAt, listContinuation, listIndent, listOutdent,
  markdownSpans, newlineEdit, spanEndingAt, toggleWrap,
} from "../../herdr-app/mods/chat/composer-markdown.js";

type Edit = { start: number; end: number; replacement: string; cursorAfter: number } | null;

function apply(value: string, e: Edit) {
  assert.ok(e, "an edit");
  const out = value.slice(0, e.start) + e.replacement + value.slice(e.end);
  return out.slice(0, e.cursorAfter) + "|" + out.slice(e.cursorAfter);
}
const at = (s: string) => ({ value: s.replace("|", ""), cursor: s.indexOf("|") });

test("Shift+Enter continues a bullet, a task and a numbered list, renumbering the items below", () => {
  let { value, cursor } = at("- one|");
  assert.equal(apply(value, newlineEdit(value, cursor)), "- one\n- |");
  ({ value, cursor } = at("- [x] done|"));
  assert.equal(apply(value, newlineEdit(value, cursor)), "- [x] done\n- [ ] |", "a ticked task continues unticked");
  ({ value, cursor } = at("1. a|\n2. b\n3. c"));
  assert.equal(apply(value, newlineEdit(value, cursor)), "1. a\n2. |\n3. b\n4. c");
});

test("Shift+Enter on an empty item ends the list, or steps out to its parent", () => {
  let { value, cursor } = at("- one\n- |");
  assert.equal(apply(value, newlineEdit(value, cursor)), "- one\n|");
  ({ value, cursor } = at("1. a\n   - |"));
  assert.equal(apply(value, newlineEdit(value, cursor)), "1. a\n2. |");
});

test("a line that only looks like a list, or a caret inside a token, is a plain new line", () => {
  assert.equal(newlineEdit("-not a list", 11), null);
  assert.equal(newlineEdit("plain", 5), null);
  assert.equal(listContinuation("- see /skill:x", 10, [{ start: 6, end: 14 }]), null);
});

test("renumbering stops short of a token rather than flattening it", () => {
  const value = "1. a\n2. b `x`";
  const tokens = [{ start: 10, end: 13 }];
  const e = listContinuation(value, 4, tokens, { renumber: false });
  assert.equal(apply(value, e), "1. a\n2. |\n2. b `x`");
});

test("Tab nests a list item under the one above, Shift+Tab takes it back out", () => {
  let { value, cursor } = at("- a\n- b|");
  assert.equal(apply(value, listIndent(value, cursor)), "- a\n  - b|");
  ({ value, cursor } = at("1. a\n2. b|"));
  assert.equal(apply(value, listIndent(value, cursor)), "1. a\n   1. b|");
  ({ value, cursor } = at("- a\n  - b|"));
  assert.equal(apply(value, listOutdent(value, cursor)), "- a\n- b|");
  assert.equal(listOutdent("- top", 5), null, "nothing to outdent");
});

test("an opening fence gets its closing fence, and a code line keeps its indent", () => {
  let { value, cursor } = at("```ts|");
  assert.equal(apply(value, newlineEdit(value, cursor)), "```ts\n|\n```");
  ({ value, cursor } = at("```ts|\nx\n```"));
  assert.equal(apply(value, newlineEdit(value, cursor)), "```ts\n|\nx\n```", "already closed below: no second fence");
  ({ value, cursor } = at("```\n  indented|\n```"));
  assert.equal(apply(value, newlineEdit(value, cursor)), "```\n  indented\n  |\n```");
  ({ value, cursor } = at("```\n- not a list|\n```"));
  assert.equal(newlineEdit(value, cursor), null, "no list continuation inside code");
  assert.ok(inCodeBlock("```\ncode\n```", 6));
  assert.ok(!inCodeBlock("```\ncode\n```\nafter", 15));
});

test("Tab and Shift+Tab indent the selected code lines", () => {
  const value = "```\na\nb\n```";
  const e = codeIndentEdit(value, 4, 7, "in");
  assert.ok(e);
  assert.equal(value.slice(0, e.start) + e.replacement + value.slice(e.end), "```\n  a\n  b\n```");
  const back = codeIndentEdit("  a", 2, 2, "out");
  assert.ok(back);
  assert.equal(back.replacement, "a");
});

test("the language menu filters as a fence's language is typed, aliases first", () => {
  assert.deepEqual(languageQueryAt("```ty", 5), { query: "ty", start: 3, end: 5, fence: "```", indent: "" });
  assert.equal(languageQueryAt("```\nx\n```ty", 11), null, "a fence inside a block closes it");
  assert.equal(languageQueryAt("say ```ty", 9), null);
  assert.equal(filterCodeLanguages("ts")[0]?.id, "typescript");
  assert.equal(filterCodeLanguages("yml")[0]?.id, "yaml");
  assert.ok(filterCodeLanguages("script").some((e) => e.id === "javascript"));
  const q = languageQueryAt("```ty", 5);
  assert.equal(apply("```ty", languageEdit("```ty", q, "typescript")), "```typescript\n|\n```");
});

test("formatted spans: inline marks, headings and task boxes, none inside code", () => {
  const kinds = (s: string) => markdownSpans(s).map((x) => [x.kind, s.slice(x.start, x.end), x.inner]);
  assert.deepEqual(kinds("a **b** *c* `d` ~~e~~ __f__ _g_"), [
    ["bold", "**b**", "b"], ["italic", "*c*", "c"], ["code", "`d`", "d"], ["strike", "~~e~~", "e"], ["bold", "__f__", "f"], ["italic", "_g_", "g"],
  ]);
  assert.deepEqual(kinds("## Title  "), [["h2", "## Title", "Title"]]);
  assert.deepEqual(kinds("- [ ] todo\n- [x] done"), [["task", "[ ]", ""], ["done", "[x]", ""]]);
  assert.deepEqual(kinds("```\n**not bold**\n```"), []);
  assert.deepEqual(kinds("`**literal**`"), [["code", "`**literal**`", "**literal**"]]);
  assert.deepEqual(kinds("snake_case_name and 2 * 3 * 4"), [], "no italics in identifiers or arithmetic");
});

test("formatting skips what a token already covers", () => {
  assert.deepEqual(markdownSpans("**a** **b**", { tokens: [{ start: 0, end: 5 }] }).map((x) => x.inner), ["b"]);
});

test("a span closes when its last marker is typed, not before", () => {
  assert.equal(spanEndingAt("so **bold*", 10), null);
  assert.equal(spanEndingAt("so **bold**", 11)?.kind, "bold");
  assert.equal(spanEndingAt("# heading", 9), null, "a heading waits for its line to end");
});

test("revealing a token selects its text between the markers", () => {
  assert.deepEqual(innerRange("bold", 3, "**b**"), { start: 5, end: 6 });
  assert.deepEqual(innerRange("h2", 0, "## Title"), { start: 3, end: 8 });
});

test("Mod+B wraps the selection, or unwraps it when already wrapped", () => {
  assert.deepEqual(toggleWrap("a word", 2, 6, "**"), { start: 2, end: 6, replacement: "**word**", selStart: 4, selEnd: 8 });
  assert.deepEqual(toggleWrap("a **word**", 4, 8, "**"), { start: 2, end: 10, replacement: "word", selStart: 2, selEnd: 6 });
  assert.deepEqual(toggleWrap("a **word**", 2, 10, "**"), { start: 2, end: 10, replacement: "word", selStart: 2, selEnd: 6 });
  assert.deepEqual(toggleWrap("ab", 1, 1, "`"), { start: 1, end: 1, replacement: "``", selStart: 2, selEnd: 2 });
});
