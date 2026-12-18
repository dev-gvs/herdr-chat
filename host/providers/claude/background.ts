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
  private seen = new Map<string, { at: number; callId?: string; progress?: string; updatedAt?: number }>();

  /** A system record's `background` event, when it changes the list. `toolName`: the tool a call id belongs to. */
  onSystem(rec: Rec, toolName: (callId: string) => string | undefined): NormalizedEvent | null {
    if (rec.subtype === "background_tasks_changed" && Array.isArray(rec.tasks)) {
      this.live = rec.tasks.filter((t: Rec) => typeof t?.task_id === "string" && t.ambient !== true);
      const ids = new Set(this.live.map((t) => t.task_id));
      for (const id of this.seen.keys()) if (!ids.has(id)) this.seen.delete(id);
      for (const t of this.live) if (!this.seen.has(t.task_id)) this.seen.set(t.task_id, { at: Date.now() });
      return this.event(toolName);
    }
    if (rec.subtype === "task_progress" && typeof rec.task_id === "string" && typeof rec.description === "string") {
      const task = this.seen.get(rec.task_id) ?? { at: Date.now() };
      task.progress = rec.description;
      task.updatedAt = Date.now();
      if (typeof rec.tool_use_id === "string" && !task.callId) task.callId = rec.tool_use_id;
      this.seen.set(rec.task_id, task);
      return this.live.some((t) => t.task_id === rec.task_id) ? this.event(toolName) : null;
    }
    if (rec.subtype === "task_started" && typeof rec.task_id === "string") {
      const s = this.seen.get(rec.task_id) ?? { at: Date.now() };
      if (typeof rec.tool_use_id === "string") s.callId = rec.tool_use_id;
      this.seen.set(rec.task_id, s);
      return this.live.some((t) => t.task_id === rec.task_id) ? this.event(toolName) : null;
    }
    return null;
  }

  /** What was still running, as the note to the agent lists it: `<kind>: <label>`. */
  running(): string[] {
    const ev = this.event(() => undefined);
    return ev.type === "background" ? ev.tasks.map((t) => `${t.kind}: ${t.description ?? t.id}`) : [];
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
        ...(t.needsUserAction === true || t.needs_user_action === true || t.requires_user_action === true ||
          (kind === "command" || kind === "monitor") && /^(?:waiting for (?:you to |user (?:action|input|authentication))|please (?:sign in|log in|authenticate)\b)/i.test(s?.progress ?? description)
          ? { needsUserAction: true } : {}),
        ...(s?.progress ? { progress: s.progress, updatedAt: s.updatedAt } : {}),
        ...(s ? { startedAt: s.at } : {}),
        ...(s?.callId ? { callId: s.callId } : {}),
        ...(READABLE.has(type) ? { output: true } : {}),
      };
    });
    return { type: "background", tasks };
  }
}

const LOST_TAG = "background-work-lost";
const MAX_NOTE_ENTRIES = 10;

/**
 * The text block the next prompt leads with after Claude Code died with work
 * still running (T3 Code #40170, #30214): that work can't report back, and
 * without being told the agent would go on waiting for it.
 */
export function lostWorkNote(work: string[]): string {
  const omitted = work.length - MAX_NOTE_ENTRIES;
  return [
    `<${LOST_TAG}>`,
    "Note: the agent runtime process exited, and this background work was cancelled before it finished. It will not report back on its own, so resume or restart what you still need and wait for its result:",
    ...work.slice(0, MAX_NOTE_ENTRIES).map((w) => `- ${w}`),
    ...(omitted > 0 ? [`- and ${omitted} more`] : []),
    `</${LOST_TAG}>`,
  ].join("\n");
}

export function isLostWorkNote(text: string): boolean {
  return text.trimStart().startsWith(`<${LOST_TAG}>`);
}
