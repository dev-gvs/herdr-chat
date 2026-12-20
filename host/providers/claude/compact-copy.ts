import { randomUUID } from "node:crypto";
import type { ClaudeProcess, ClaudeRecord } from "./process.ts";

export function copyTranscript(text: string, from: string, to: string): string {
  return text.split("\n").filter(line => line.trim()).map(line => {
    const record = JSON.parse(line);
    if (record.sessionId === from) record.sessionId = to;
    return JSON.stringify(record);
  }).join("\n") + "\n";
}

export async function compactCopy(p: ClaudeProcess): Promise<{ before: number; after: number; cost: number }> {
  await p.control({ subtype: "initialize" }, 30_000);
  await p.control({ subtype: "apply_flag_settings", settings: { precomputeCompactionEnabled: false } }, 10_000);
  return new Promise((resolve, reject) => {
    let notified = false;
    let boundary: ClaudeRecord | undefined;
    const timer = setTimeout(() => fail("Compaction timed out"), 180_000).unref();
    function fail(message: string) {
      clearTimeout(timer);
      reject(new Error(message));
    }
    p.onExit = () => fail("Claude left the copy");
    p.onRecord = r => {
      if (r.type === "control_request" || (r.type === "system" && (r.subtype === "task_started" || r.tasks?.length))) {
        return fail("Unexpected work on the copy");
      }
      if (r.type === "system" && r.subtype === "task_notification") notified = true;
      if (r.type === "system" && r.subtype === "compact_boundary") boundary = r.compact_metadata;
      if (r.type !== "result") return;
      if (r.is_error || r.subtype !== "success") return fail("Claude could not compact the copy");
      // A task notification can produce its own result before /compact finishes.
      if (r.origin?.kind === "task-notification" || (notified && !boundary)) { notified = false; return; }
      if (!boundary) return fail("Missing compaction boundary");
      const before = boundary.pre_tokens, after = boundary.post_tokens;
      if (!Number.isFinite(before) || !Number.isFinite(after) || after <= 0 || after >= before) return fail("Invalid compaction size");
      clearTimeout(timer);
      resolve({ before, after, cost: Number(r.total_cost_usd) || 0 });
    };
    if (!p.write({ type: "user", message: { role: "user", content: "/compact" }, parent_tool_use_id: null, uuid: randomUUID(), priority: "next" })) fail("Claude did not accept /compact");
  });
}
