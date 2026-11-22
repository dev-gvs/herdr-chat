// Claude Code's background work: `background_tasks_changed` is the whole live
// set after each change (a level, not edges: it replaces the last one), with
// nothing at startup. `task_started` adds what the set lacks: the tool call
// that started a task, and so whether a shell is a Monitor's.
import type { BackgroundTask, NormalizedEvent } from "../types.ts";

type Rec = Record<string, any>;

const SUBAGENTS = new Set(["local_agent", "remote_agent", "in_process_teammate"]);
/** The task types get_task_output reads: a shell or a Monitor. */
const READABLE = new Set(["local_bash", "monitor_mcp", "monitor_ws"]);

export class ClaudeBackground {
  private live: Rec[] = [];
  private seen = new Map<string, { at: number; callId?: string }>();

  /** A system record's `background` event, when it changes the list. `toolName`: the tool a call id belongs to. */
  onSystem(rec: Rec, toolName: (callId: string) => string | undefined): NormalizedEvent | null {
    if (rec.subtype === "background_tasks_changed" && Array.isArray(rec.tasks)) {
      this.live = rec.tasks.filter((t: Rec) => typeof t?.task_id === "string" && t.ambient !== true);
      const ids = new Set(this.live.map((t) => t.task_id));
      for (const id of this.seen.keys()) if (!ids.has(id)) this.seen.delete(id);
      for (const t of this.live) if (!this.seen.has(t.task_id)) this.seen.set(t.task_id, { at: Date.now() });
      return this.event(toolName);
    }
    if (rec.subtype === "task_started" && typeof rec.task_id === "string") {
      const s = this.seen.get(rec.task_id) ?? { at: Date.now() };
      if (typeof rec.tool_use_id === "string") s.callId = rec.tool_use_id;
      this.seen.set(rec.task_id, s);
      return this.live.some((t) => t.task_id === rec.task_id) ? this.event(toolName) : null;
    }
    return null;
  }

  /** A new process: its set starts empty. */
  reset(): NormalizedEvent {
    this.live = [];
    this.seen.clear();
    return { type: "background", tasks: [] };
  }

  private event(toolName: (callId: string) => string | undefined): NormalizedEvent {
    const tasks = this.live.map((t): BackgroundTask => {
      const s = this.seen.get(t.task_id);
      const type = String(t.task_type ?? "");
      const monitor = type.startsWith("monitor_") || (type === "local_bash" && s?.callId !== undefined && toolName(s.callId) === "Monitor");
      const kind = monitor ? "monitor" : type === "local_bash" ? "command" : SUBAGENTS.has(type) ? "subagent" : "background_task";
      const description = typeof t.description === "string" ? t.description.trim() : "";
      return {
        id: t.task_id, kind,
        ...(description ? { description } : {}),
        ...(t.awaited === true ? { awaited: true } : {}),
        ...(s ? { startedAt: s.at } : {}),
        ...(s?.callId ? { callId: s.callId } : {}),
        ...(READABLE.has(type) ? { output: true } : {}),
      };
    });
    return { type: "background", tasks };
  }
}
