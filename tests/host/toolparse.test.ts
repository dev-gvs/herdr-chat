import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildSearchMatcher,
  highlightSearchText,
  parseQuestionHistory,
  parseSearchResults,
  parseStructuredArgs,
  parseWebResults,
  readRangeLabel,
  tokenizeShellCommand,
} from "../../herdr-app/mods/chat/toolparse.js";

test("toolparse: readRangeLabel formats single and multi-line ranges", () => {
  assert.equal(readRangeLabel({ offset: 10, limit: 31 }, 31), "L10-40");
  assert.equal(readRangeLabel({ offset: 5 }, 1), "L5");
  assert.equal(readRangeLabel({}, 20), "L1-20");
  assert.equal(readRangeLabel({}, 0), null);
});

test("toolparse: parseSearchResults groups grep matches and file-only lists", () => {
  const grep = parseSearchResults("src/a.ts:12:const foo = 1;\nsrc/a.ts:24:return foo;\nsrc/b.ts:3:export foo;");
  assert.equal(grep?.kind, "matches");
  assert.equal(grep?.groups.length, 2);
  assert.equal(grep?.groups[0].file, "src/a.ts");
  assert.equal(grep?.groups[0].lines.length, 2);
  assert.deepEqual(grep?.groups[0].lines[0], { line: 12, text: "const foo = 1;" });

  const matcher = buildSearchMatcher("foo");
  const segs = highlightSearchText("const foo = 1;", matcher);
  assert.deepEqual(segs, [
    { text: "const ", hit: false },
    { text: "foo", hit: true },
    { text: " = 1;", hit: false },
  ]);

  const files = parseSearchResults("src/a.ts\nsrc/b.ts\nREADME.md");
  assert.equal(files?.kind, "files");
  assert.deepEqual(files?.groups.map((g) => g.file), ["src/a.ts", "src/b.ts", "README.md"]);
});

test("toolparse: parseWebResults extracts markdown links, JSON results and bare URLs", () => {
  const md = parseWebResults("- [Herdr Docs](https://herdr.dev/docs) — Native desktop terminal\n- [GPUI](https://gpui.rs)");
  assert.equal(md.length, 2);
  assert.deepEqual(md[0], { title: "Herdr Docs", url: "https://herdr.dev/docs", snippet: "Native desktop terminal" });

  const js = parseWebResults(JSON.stringify({ results: [{ title: "T3", url: "https://t3.codes", snippet: "Chat UI" }] }));
  assert.equal(js.length, 1);
  assert.equal(js[0]?.title, "T3");
});

test("toolparse: parseStructuredArgs, parseQuestionHistory and tokenizeShellCommand", () => {
  const args = parseStructuredArgs(JSON.stringify({ query: "hello", limit: 10, recursive: true }));
  assert.deepEqual(args, [
    { key: "query", value: "hello", kind: "string" },
    { key: "limit", value: "10", kind: "number" },
    { key: "recursive", value: "true", kind: "boolean" },
  ]);

  const qa = parseQuestionHistory(
    "AskUserQuestion",
    JSON.stringify({ questions: [{ question: "Which framework?" }] }),
    'User has answered your questions: "Which framework?"="GPUI"',
  );
  assert.deepEqual(qa, [{ question: "Which framework?", answer: "GPUI" }]);

  const qaEmpty = parseQuestionHistory(
    "AskUserQuestion",
    JSON.stringify({ questions: [
      { id: "q0", question: "Optional extras?", multiSelect: true },
      { id: "q1", question: "Missing answer?", multiSelect: false },
    ] }),
    JSON.stringify({ answers: { q0: [] } }),
  );
  assert.deepEqual(qaEmpty, [
    { question: "Optional extras?", answer: "None selected", emptySelection: true },
    { question: "Missing answer?", answer: "" },
  ]);

  const qaQuotedEmpty = parseQuestionHistory(
    "AskUserQuestion",
    JSON.stringify({ questions: [{ question: "Optional extras?", multiSelect: true }] }),
    'User has answered your questions: "Optional extras?"=""',
  );
  assert.deepEqual(qaQuotedEmpty, [{ question: "Optional extras?", answer: "None selected", emptySelection: true }]);

  const spans = tokenizeShellCommand('NODE_ENV=test npm test -- --grep "find" | head -n 5');
  assert.equal(spans.length, 1);
  assert.ok(spans[0]?.some((s) => s.text === "npm" && s.fg === "syn:title"));
  assert.ok(spans[0]?.some((s) => s.text === '"find"' && s.fg === "syn:string"));
  assert.ok(spans[0]?.some((s) => s.text === "|" && s.fg === "syn:keyword"));
});
