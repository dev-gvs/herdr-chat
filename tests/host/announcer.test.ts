import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ACTIVITY_GAP_MS,
  MESSAGE_HOLD_MAX_MS,
  ThreadAnnouncer,
  asOneAnnouncement,
  holdAfter,
} from "../../herdr-app/mods/chat/announcer.js";

test("announcer: holdAfter clamps between 2s and 15s at 50ms per char", () => {
  assert.equal(holdAfter("hi"), ACTIVITY_GAP_MS);
  assert.equal(holdAfter("a".repeat(100)), 5_000);
  assert.equal(holdAfter("a".repeat(500)), MESSAGE_HOLD_MAX_MS);
  assert.equal(asOneAnnouncement(["Claude said: Done", "Needs approval"]), "Claude said: Done. Needs approval");
});

test("announcer: seeds without replaying history, spaces activity by 2s, and holds activity during message speech", () => {
  let clock = 10_000;
  const timers: { at: number; fn: () => void }[] = [];
  const ann = new ThreadAnnouncer({
    now: () => clock,
    schedule: (ms, fn) => timers.push({ at: clock + ms, fn }),
  });

  // Initial seed must not replay old assistant replies.
  ann.seed("s1", [{ id: "a0", kind: "assistant", text: "Old reply", streaming: false }], { phase: "idle" });
  assert.equal(ann.history.length, 0);

  // Start working: status announces Working, quietUntil += 2000ms, so first step waits 2000ms.
  const r1 = ann.observe({ sessionKey: "s1", items: [], state: { phase: "working" }, speaker: "Claude", activityLabel: "Thinking" });
  assert.equal(r1.status, "Working");
  assert.equal(r1.detail, null);
  assert.equal(ann.waiting?.label, "Thinking");

  // Rapid intermediate step supersedes waiting step before 2s elapses.
  clock += 500;
  ann.observe({ sessionKey: "s1", items: [], state: { phase: "working" }, speaker: "Claude", activityLabel: "Read src/a.ts" });
  assert.equal(ann.waiting?.label, "Read src/a.ts");

  // Advance past the 2s gap and fire pending timer -> latest step speaks.
  clock += 1_600;
  for (const t of timers.splice(0)) if (t.at <= clock) t.fn();
  assert.equal(ann.detailText, "Read src/a.ts");

  // Completed assistant response combines with status into one announcement and holds activity for 50ms/char.
  const reply = "x".repeat(120);
  const r2 = ann.observe({
    sessionKey: "s1",
    items: [{ id: "a1", kind: "assistant", text: reply, streaming: false }],
    state: { phase: "idle" },
    speaker: "Claude",
  });
  assert.ok(r2.detail?.startsWith("Claude said:"));
  assert.ok(r2.detail?.endsWith("Response finished"));
  assert.ok(ann.quietUntil >= clock + 6_000, "holds activity during speech");
});
