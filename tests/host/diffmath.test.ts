import { test } from "node:test";
import assert from "node:assert/strict";
import { diffFromWrite } from "../../host/tools.ts";
import {
  applyIgnoreWhitespace,
  applyIntraLine,
  buildSplitRows,
  intraLineRanges,
} from "../../herdr-app/mods/chat/diffmath.js";

test("diffmath: intraLineRanges highlights only the changed token spans", () => {
  const r = intraLineRanges("export const a = 1;", "export const a = 2;");
  assert.ok(r);
  assert.deepEqual(r.delRanges, [{ start: 17, end: 18 }]);
  assert.deepEqual(r.addRanges, [{ start: 17, end: 18 }]);

  const lines = [
    { kind: "del", old: 1, spans: [{ text: "const x = 1;" }] },
    { kind: "add", new: 1, spans: [{ text: "const x = 42;" }] },
  ];
  const marked = applyIntraLine(lines, "#del", "#add");
  assert.ok(marked[0]?.spans.some((s: any) => s.text === "1" && s.bg === "#del"));
  assert.ok(marked[1]?.spans.some((s: any) => s.text === "42" && s.bg === "#add"));
});

test("diffmath: applyIgnoreWhitespace collapses whitespace-only del/add pairs into ctx", () => {
  const lines = [
    { kind: "del", old: 1, spans: [{ text: "  const a = 1;" }] },
    { kind: "add", new: 1, spans: [{ text: "    const a = 1;" }] },
    { kind: "del", old: 2, spans: [{ text: "return a;" }] },
    { kind: "add", new: 2, spans: [{ text: "return a + 1;" }] },
  ];
  const filtered = applyIgnoreWhitespace(lines, true);
  assert.equal(filtered[0]?.kind, "ctx");
  assert.equal(filtered[1]?.kind, "del");
  assert.equal(filtered[2]?.kind, "add");
});

test("diffmath: buildSplitRows aligns del/add runs side by side", () => {
  const lines = [
    { kind: "hunk", spans: [{ text: "@@ -1,2 +1,3 @@" }] },
    { kind: "ctx", old: 1, new: 1, spans: [{ text: "a" }] },
    { kind: "del", old: 2, spans: [{ text: "b" }] },
    { kind: "add", new: 2, spans: [{ text: "b1" }] },
    { kind: "add", new: 3, spans: [{ text: "b2" }] },
  ];
  const rows = buildSplitRows(lines);
  assert.equal(rows.length, 4);
  assert.equal(rows[0]?.kind, "hunk");
  assert.equal(rows[1]?.left?.old, 1);
  assert.equal(rows[1]?.right?.new, 1);
  assert.equal(rows[2]?.left?.old, 2);
  assert.equal(rows[2]?.right?.new, 2);
  assert.equal(rows[3]?.left, null);
  assert.equal(rows[3]?.right?.new, 3);
});

test("tools: diffFromWrite synthesizes a unified add-only diff for newly written files", () => {
  const d = diffFromWrite("docs/notes.md", "# Notes\n\nOne.\n");
  assert.ok(d?.includes("--- /dev/null\n+++ docs/notes.md\n@@ -0,0 +1,3 @@\n+# Notes\n+\n+One."));
});
