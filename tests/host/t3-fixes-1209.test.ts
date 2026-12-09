// Fixes ported from T3 Code on 2026-12-09.
import { test } from "node:test";
import assert from "node:assert/strict";
import { idle } from "./harness.ts";
import { codexHost } from "../fake-codex/host.ts";
import { buildRows } from "../../herdr-app/mods/chat/rows.js";

test("codex: a hook's warning on a run that completed shows as a notice", async () => {
  // Shape from codex-cli 0.174.0 for a UserPromptSubmit hook printing {"systemMessage": …}.
  const hook = (id: string, status: string, entries: unknown[]) => ({
    method: "hook/completed",
    params: {
      threadId: "{thread}", turnId: "{turn}",
      run: { id, eventName: "userPromptSubmit", handlerType: "command", executionMode: "sync", scope: "turn", sourcePath: "/w/.codex/hooks.json", source: "project", displayOrder: 0, status, statusMessage: null, startedAt: 1, completedAt: 1, durationMs: 16, entries },
    },
  });
  const scenario = {
    prompts: [{
      match: "^work", steps: [
        { emit: [hook("user-prompt-submit:0", "completed", [{ kind: "warning", text: "Test hook warning" }]), hook("user-prompt-submit:1", "completed", [])] },
        { text: "Done." },
      ],
    }],
  };
  const h = await codexHost({ name: "cx-hook-warning", scenario });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    await c.req("send", { text: "work" });
    await c.waitFor((x) => idle(x) && x.items.some((i: any) => i.kind === "assistant" && i.text === "Done."), 10_000, "the reply");
    const notices = c.items.filter((i: any) => i.kind === "notice" && /hook/.test(i.text)).map((i: any) => [i.level, i.text]);
    assert.deepEqual(notices, [["warning", "userPromptSubmit hook (project): Test hook warning"]]);
  } finally {
    await h.stop();
  }
});

let n = 0;
const user = (text: string) => ({ id: `u${++n}`, kind: "user", ts: n, text, images: 0 });
const reply = (text: string, extra = {}) => ({ id: `a${++n}`, kind: "assistant", ts: n, text, streaming: false, stopReason: "stop", ...extra });
const tool = (name: string, status = "done") => ({ id: `x${++n}`, kind: "tool", ts: n, toolCallId: `c${n}`, name, title: name, status, args: "{}", output: "", outputTruncated: false, detail: { type: "generic", tool: name } });
const shown = (items: any[], isOpen = (_id: string) => false) =>
  buildRows(items, { cwd: "/", phase: "idle" }, isOpen).flatMap((r: any) =>
    r.kind === "item" ? [r.item.kind === "tool" ? `${r.item.name}:${r.item.status}` : r.item.kind === "assistant" ? `A: ${r.item.text}` : r.item.kind]
      : r.kind === "group" ? [`group(${r.items.map((i: any) => `${i.name}:${i.status}`).join(",")})`]
        : r.kind === "fold" ? [r.open ? "fold(open)" : "fold"] : []);

test("a run whose work failed folds; a failed step after its last reply stays on screen", () => {
  const before = [user("Fix it"), tool("Bash", "error"), tool("Read"), reply("Fixed.")];
  assert.deepEqual(shown(before), ["user", "fold", "A: Fixed."], "a failure before the answer folds with the rest");
  const open = shown(before, () => true);
  assert.deepEqual(open, ["user", "fold(open)", "group(Bash:error,Read:done)", "A: Fixed."], "opened, the failed step shows");
  const trailing = [user("Check"), tool("Read"), reply("Running the final checks."), tool("Bash"), tool("Bash", "error")];
  assert.deepEqual(shown(trailing), ["user", "fold", "A: Running the final checks.", "Bash:error"], "the failed trailing step stays, the finished one folds");
  const failedTurn = [user("Go"), tool("Bash", "error"), reply("", { stopReason: "error", error: "Overloaded" })];
  assert.equal(shown(failedTurn).filter((r) => r === "fold").length, 1, "a failed turn's work can be collapsed");
});
