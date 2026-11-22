// Usage limits (protocol.md v3.8), as T3 Code shows them: the account's
// windows with their pace (`state.limits`), and the recovery of a run that
// stopped on a limit (`state.limitStop`): resume at the reset, or snooze until
// it. Provider-neutral: adapters report `usage_limits` and `limit_reached`.
import type { LimitWindow } from "./providers/types.ts";

export type { LimitWindow };

export type UsageLimits = { windows: LimitWindow[]; checkedAt: number };

/**
 * The last run stopped on a usage limit. `resetAt`: when it lifts (epoch ms;
 * null: unknown, so nothing can be scheduled). `autoResume`: the host sends
 * RESUME_TEXT then. `snoozed`: Herdr isn't told the chat needs you until then.
 */
export type LimitStop = { resetAt: number | null; stoppedAt: number; autoResume: boolean; snoozed: boolean };

/** T3 Code's continuation message. */
export const RESUME_TEXT = "Continue where you left off.";

const ORDER: Record<LimitWindow["kind"], number> = { session: 0, weekly: 1, monthly: 2 };

type Hooks = {
  set(patch: { limits?: UsageLimits | null; limitStop?: LimitStop | null }): void;
  /** The reset came with auto-resume on: continue the chat. */
  resume(): void;
  /** What Herdr's status says about the stopped chat: needs you (`error`), not yet (`idle`), or reset (`done`). */
  attention(state: "idle" | "error" | "done", msg: string): void;
  log(msg: string): void;
};

export class LimitKeeper {
  limits: UsageLimits | null = null;
  stop: LimitStop | null = null;
  /** Resets reported during the current run (null: one without a time). */
  private reached: (number | null)[] = [];
  private timer: NodeJS.Timeout | null = null;
  private hooks: Hooks;
  private now: () => number;

  constructor(hooks: Hooks, now: () => number = Date.now) {
    this.hooks = hooks;
    this.now = now;
  }

  /** Each window replaces the one with its id; the rest stay (Claude Code reports one at a time). */
  update(windows: LimitWindow[]): void {
    const byId = new Map((this.limits?.windows ?? []).map((w) => [w.id, w]));
    for (const w of windows) byId.set(w.id, { ...w, usedPercent: Math.max(0, Math.min(100, w.usedPercent)) });
    const list = [...byId.values()].sort((a, b) => ORDER[a.kind] - ORDER[b.kind]);
    this.limits = { windows: list, checkedAt: this.now() };
    this.hooks.set({ limits: this.limits });
  }

  limitReached(resetAt: number | null): void {
    this.reached.push(resetAt);
  }

  /** A run began: it supersedes the stopped one. */
  runStarted(): void {
    this.reached = [];
    if (this.stop) this.clear();
  }

  /** The run ended. One that hit a limit and wasn't stopped by you leaves a recovery. */
  runSettled(aborted: boolean): void {
    const reached = this.reached;
    this.reached = [];
    if (aborted || !reached.length) return;
    const known = reached.filter((x): x is number => x !== null);
    // The latest reset: the run can go on only once every limit it hit has lifted.
    const resetAt = known.length ? Math.max(...known) : null;
    this.clear();
    this.stop = { resetAt, stoppedAt: this.now(), autoResume: false, snoozed: false };
    this.hooks.set({ limitStop: { ...this.stop } });
  }

  /** `limit_recovery`: turn auto-resume or the snooze on or off. */
  change(args: { autoResume?: boolean; snooze?: boolean }): LimitStop {
    const s = this.stop;
    if (!s) throw new Error("No run is stopped on a usage limit.");
    // As T3 Code: a reset not after the stop can't be waited for.
    if (s.resetAt === null || s.resetAt <= s.stoppedAt) throw new Error("The reset time is unknown; retry manually.");
    const now = this.now();
    if (args.snooze === true && !s.snoozed && s.resetAt <= now) throw new Error("The reset time has passed. Retry the thread manually.");
    if (typeof args.autoResume === "boolean") s.autoResume = args.autoResume;
    if (typeof args.snooze === "boolean" && args.snooze !== s.snoozed) {
      s.snoozed = args.snooze;
      this.hooks.attention(s.snoozed ? "idle" : "error", "Usage limit reached");
    }
    this.arm();
    this.hooks.set({ limitStop: { ...s } });
    return { ...s };
  }

  /** Another session: its stop isn't this one's. The windows are the account's, so they stay. */
  reset(): void {
    this.reached = [];
    if (this.stop) this.clear();
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private clear(): void {
    this.dispose();
    this.stop = null;
    this.hooks.set({ limitStop: null });
  }

  private arm(): void {
    this.dispose();
    const s = this.stop;
    if (!s || s.resetAt === null || (!s.autoResume && !s.snoozed)) return;
    const wait = Math.max(0, s.resetAt - this.now());
    this.timer = setTimeout(() => this.fire(), Math.min(wait, 2 ** 31 - 1));
    this.timer.unref?.();
  }

  private fire(): void {
    this.timer = null;
    const s = this.stop;
    if (!s || s.resetAt === null) return;
    // A long wait is cut to setTimeout's limit, or a sleeping machine woke early: wait on.
    if (s.resetAt > this.now()) return this.arm();
    if (s.autoResume) {
      this.hooks.log("usage limit reset: resuming");
      this.hooks.resume();
      return;
    }
    if (s.snoozed) {
      s.snoozed = false;
      this.hooks.set({ limitStop: { ...s } });
      this.hooks.attention("done", "Usage limit reset");
    }
  }
}
