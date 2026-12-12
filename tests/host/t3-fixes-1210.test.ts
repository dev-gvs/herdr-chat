// Fixes ported from T3 Code on 2026-12-10.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildRows, findStart } from "../../herdr-app/mods/chat/rows.js";
import { plainLine } from "../../herdr-app/mods/chat/plaintext.js";

let n = 0;
const user = (text: string) => ({ id: `u${++n}`, kind: "user", ts: n, text, images: 0 });
const reply = (text: string, extra = {}) => ({ id: `a${++n}`, kind: "assistant", ts: n, text, streaming: false, stopReason: "stop", usage: { output: 1 }, durationMs: 1000, ...extra });
const tool = (name: string, status = "done") => ({ id: `x${++n}`, kind: "tool", ts: n, toolCallId: `c${n}`, name, title: name, status, args: "{}", output: "", outputTruncated: false, detail: { type: "generic", tool: name } });

test("find starts at the row on screen: a fold's first step, else the row after a footer", () => {
  const items = [
    user("first"), reply("first answer"),
    user("second"), tool("Read"), reply("looking"), tool("Bash"), reply("second answer"),
    user("third"), reply("Running the checks."), tool("Bash", "error"),
    user("fourth"), reply("fourth answer"),
  ];
  const rows = buildRows(items, { cwd: "/", phase: "idle" });
  const at = (id: string | null) => items.findIndex((it) => it.id === id);
  const second = rows.findIndex((r: any) => r.kind === "item" && r.item.text === "second");
  const fold = rows[second + 1];
  assert.ok(fold);
  assert.equal(fold.kind, "fold");
  assert.equal(findStart(rows, fold.id), items[3]!.id, "a fold on top: its first folded step, not the chat's first match");
  assert.ok(at(findStart(rows, fold.id)) > at(items[2]!.id), "after the turn above it");
  const footer = rows.find((r: any) => r.kind === "footer");
  assert.ok(footer, "a run ending on a failed step has its footer on a row of its own");
  assert.equal(findStart(rows, footer.id), items[10]!.id, "a footer on top: the next message, not the answer above it");
  assert.equal(findStart(rows, rows[0]!.id), items[0]!.id);
  assert.equal(findStart(rows, "gone"), null);
});

test("an agent card's header shows a Markdown prompt as its words", () => {
  const prompt = "## Task\n**Fix** the *failing* test in `snake_case.ts`\n- see [docs](https://a.dev)";
  assert.equal(plainLine(prompt), "Task Fix the failing test in snake_case.ts see docs");
  for (const literal of [
    "The parser treats # as a comment marker.",
    "Issue #12: 2 * 3 * 4 = 24 and a*b*c",
    "Matched src/**/*.ts and test/**/*.ts, then *.ts,*.js",
    "Renamed my_var_name in __init__.py and _private_ones",
  ]) assert.equal(plainLine(literal), literal);
  assert.equal(plainLine("**Added** `__init__.py` under `src/**/*.ts`"), "Added __init__.py under src/**/*.ts");
  assert.equal(plainLine(""), "");
});
