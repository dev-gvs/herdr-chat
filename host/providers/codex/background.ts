// Codex's background work: the terminals a thread keeps running (a dev server
// the model started, a command that outlived its turn), from
// thread/backgroundTerminals/list. Nothing announces them, so this polls the
// list while a turn runs and while any is left, and stops them with
// thread/backgroundTerminals/terminate. Their output is what the commands
// streamed (item/commandExecution/outputDelta), by item.
import type { BackgroundTask, NormalizedEvent } from "../types.ts";

type Rec = Record<string, any>;

const POLL_MS = () => {
  const v = Number(process.env.HERDR_CHAT_CODEX_BG_POLL_MS);
  return Number.isFinite(v) && v > 0 ? v : 2000;
};
const TAIL = 64 * 1024;
const KEPT = 50;

export type CodexBackgroundHost = {
  request(method: string, params: Rec): Promise<Rec>;
  thread(): string | null;
  /** A turn is on: terminals may appear any moment. */
  busy(): boolean;
  emit(ev: NormalizedEvent): void;
  log(msg: string): void;
};

export class CodexBackground {
  private tasks: BackgroundTask[] = [];
  private seen = new Map<string, number>();
  private outputs = new Map<string, string>();
  private timer: NodeJS.Timeout | null = null;
  private unsupported = false;
  private h: CodexBackgroundHost;

  constructor(h: CodexBackgroundHost) {
    this.h = h;
  }

  /** Polls from now on, while a turn runs or a terminal is listed. */
  kick(): void {
    if (this.timer || this.unsupported) return;
    this.timer = setTimeout(() => void this.tick(), POLL_MS());
    this.timer.unref();
  }

  /** The app-server or thread went away: nothing of it runs any more. */
  reset(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.outputs.clear();
    this.seen.clear();
    if (this.tasks.length) {
      this.tasks = [];
      this.h.emit({ type: "background", tasks: [] });
    }
  }

  onDelta(itemId: unknown, delta: unknown): void {
    if (typeof itemId !== "string" || typeof delta !== "string") return;
    const text = (this.outputs.get(itemId) ?? "") + delta;
    this.outputs.delete(itemId);
    this.outputs.set(itemId, text.length > TAIL ? text.slice(-TAIL) : text);
    if (this.outputs.size > KEPT) this.outputs.delete(this.outputs.keys().next().value!);
  }

  output(processId: string): { text: string; truncated: boolean } {
    const item = this.tasks.find((t) => t.id === processId)?.callId;
    const text = item ? this.outputs.get(item) ?? "" : "";
    return { text, truncated: text.length >= TAIL };
  }

  async terminate(processId: string): Promise<void> {
    const thread = this.h.thread();
    if (!thread) throw new Error("Codex has no thread open");
    await this.h.request("thread/backgroundTerminals/terminate", { threadId: thread, processId });
    await this.refresh();
  }

  private async tick(): Promise<void> {
    this.timer = null;
    await this.refresh();
    if (this.h.busy() || this.tasks.length) this.kick();
  }

  async refresh(): Promise<void> {
    const thread = this.h.thread();
    if (!thread || this.unsupported) return;
    const data: Rec[] = [];
    try {
      let cursor: string | null = null;
      do {
        const r: Rec = await this.h.request("thread/backgroundTerminals/list", { threadId: thread, ...(cursor ? { cursor } : {}) });
        if (Array.isArray(r?.data)) data.push(...r.data);
        cursor = typeof r?.nextCursor === "string" ? r.nextCursor : null;
      } while (cursor && data.length < 500);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      // An app-server without the method: no background list for this chat.
      if (/method not found|unknown variant|-32601/i.test(msg)) this.unsupported = true;
      this.h.log(`thread/backgroundTerminals/list failed: ${msg}`);
      return;
    }
    if (thread !== this.h.thread()) return;
    const tasks = data.filter((t) => typeof t?.processId === "string").map((t): BackgroundTask => {
      const at = this.seen.get(t.processId) ?? Date.now();
      this.seen.set(t.processId, at);
      return {
        id: t.processId, kind: "command", startedAt: at, output: true,
        ...(typeof t.command === "string" && t.command ? { command: unwrapShell(t.command) } : {}),
        ...(typeof t.itemId === "string" ? { callId: t.itemId } : {}),
      };
    });
    if (JSON.stringify(tasks) === JSON.stringify(this.tasks)) return;
    this.tasks = tasks;
    this.h.emit({ type: "background", tasks });
  }
}

/** `/usr/bin/bash -lc 'npm run dev'` → `npm run dev`. */
function unwrapShell(cmd: string): string {
  const m = /^\S*\b(?:ba|z)?sh\s+-l?c\s+(['"])([\s\S]*)\1\s*$/.exec(cmd);
  return m ? m[2]!.replace(/'\\''/g, "'") : cmd;
}
