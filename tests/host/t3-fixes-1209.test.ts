// Fixes ported from T3 Code on 2026-12-09.
import { test } from "node:test";
import assert from "node:assert/strict";
import { idle } from "./harness.ts";
import { codexHost } from "../fake-codex/host.ts";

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
