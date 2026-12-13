import { test } from "node:test";
import assert from "node:assert/strict";
import { buildRows } from "../../herdr-app/mods/chat/rows.js";
import { userSegments } from "../../host/find.ts";

test("activity filters keep failed tools, shell commands and the final answer", () => {
  const tool = (status: string, shell = false) => ({
    id: shell ? "shell" : status, kind: "tool", name: "Bash", status, shell, detail: { type: "generic" },
  });
  const items = [
    { id: "u", kind: "user", text: "start" },
    { id: "note", kind: "assistant", text: "Investigating" },
    tool("done"), tool("running"), tool("error"), tool("declined"), tool("done", true),
    { id: "answer", kind: "assistant", text: "Finished" },
  ];
  const visible = (mode: string) => buildRows(items, { cwd: "/", phase: "idle" }, () => false, mode)
    .flatMap((r: any) => r.kind === "item" ? [r.item.id] : r.kind === "group" ? r.items.map((it: any) => it.id) : []);
  assert.deepEqual(visible("hideSuccessful"), ["u", "note", "running", "error", "declined", "shell", "answer"]);
  assert.deepEqual(visible("hideAll"), ["u", "note", "error", "declined", "shell", "answer"]);
  assert.deepEqual(visible("zen"), ["u", "error", "declined", "shell", "answer"]);
});

test("find skips context and citation markers without joining words across chips", () => {
  assert.deepEqual(userSegments("one[context-1]two[assistant-quote-2]three\n<herdr_context>hidden</herdr_context>"), ["one", "two", "three"]);
});
