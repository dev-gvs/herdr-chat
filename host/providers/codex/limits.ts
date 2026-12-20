// Codex's rate limits → `usage_limits` and the reset of a turn that failed on
// one (T3 Code's codexUsageLimits.ts). `primary` and `secondary` are positions,
// not kinds: their `windowDurationMins` says which (5 h, a week; a free plan's
// primary is monthly). `resetsAt` is epoch seconds.
import type { LimitWindow } from "../types.ts";

type Rec = Record<string, any>;

const SESSION_MINS = 5 * 60;
const WEEK_MINS = 7 * 24 * 60;
const MONTH_MINS = 30 * 24 * 60;

const kindFor = (mins: number): LimitWindow["kind"] => (mins >= MONTH_MINS ? "monthly" : mins >= WEEK_MINS ? "weekly" : "session");
const LABEL: Record<LimitWindow["kind"], string> = { session: "Session", weekly: "Weekly", monthly: "Monthly" };
const epochMs = (s: unknown): number | undefined => (typeof s === "number" && Number.isFinite(s) && s > 0 ? s * 1000 : undefined);

/** A rate-limit snapshot's windows: the plan's own (limit id `codex`), not a model's. */
export function snapshotWindows(snap: Rec | null | undefined): LimitWindow[] {
  if (!snap || (snap.limitId && snap.limitId !== "codex")) return [];
  const monthly = snap.planType === "free" || snap.planType === "go";
  const out: LimitWindow[] = [];
  for (const [id, w, fallback] of [["primary", snap.primary, monthly ? MONTH_MINS : SESSION_MINS], ["secondary", snap.secondary, WEEK_MINS]] as const) {
    if (!w || typeof w.usedPercent !== "number" || !Number.isFinite(w.usedPercent)) continue;
    const mins = typeof w.windowDurationMins === "number" ? w.windowDurationMins : fallback;
    const kind = kindFor(mins);
    const resetsAt = epochMs(w.resetsAt);
    const members = (Array.isArray(w.members) ? w.members : []).flatMap((m: Rec) => {
      if (typeof m?.label !== "string" || !Number.isFinite(m.usedPercent)) return [];
      const at = epochMs(m.resetsAt);
      return [{ label: m.label, usedPercent: m.usedPercent, ...(at ? { resetsAt: at } : {}) }];
    });
    out.push({ id, kind, label: LABEL[kind], usedPercent: w.usedPercent, windowDurationMins: mins,
      ...(members.length ? { members } : {}), ...(resetsAt ? { resetsAt } : {}) });
  }
  const ind = snap.individualLimit;
  if (ind && typeof ind.remainingPercent === "number") {
    const resetsAt = epochMs(ind.resetsAt);
    out.push({ id: "individual", kind: "monthly", label: "Monthly credit limit", usedPercent: 100 - ind.remainingPercent, ...(resetsAt ? { resetsAt } : {}) });
  }
  return out;
}

/** A turn's error is a usage limit: `usageLimitExceeded`, `rateLimitExceeded`, or an HTTP 429. */
export function isUsageLimit(error: Rec | null | undefined): boolean {
  const info = error?.codexErrorInfo;
  if (info === "usageLimitExceeded" || info === "rateLimitExceeded") return true;
  const detail = info && typeof info === "object" ? (Object.values(info)[0] as Rec | undefined) : undefined;
  return detail?.httpStatusCode === 429;
}

const RESET_TEXT = /[Tt]ry again at (?:([A-Z][a-z]{2}) (\d{1,2})(?:st|nd|rd|th), (\d{4}) )?(\d{1,2}):(\d{2}) ([AP]M)\./;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * When the limit lifts: the latest reset of the windows that are full, else the
 * time Codex wrote into the message ("Try again at 3:05 PM."), in this machine's
 * time, which is Codex's own. Null when neither says.
 */
export function resetAt(windows: LimitWindow[], message: string | undefined, failedAt = Date.now()): number | null {
  const full = windows.filter((w) => w.usedPercent >= 100);
  if (full.length && full.every((w) => w.resetsAt !== undefined)) return Math.max(...full.map((w) => w.resetsAt!));
  const m = message ? RESET_TEXT.exec(message) : null;
  if (!m) return null;
  let hour = Number(m[4]) % 12;
  if (m[6] === "PM") hour += 12;
  const at = new Date(failedAt);
  if (m[1]) at.setFullYear(Number(m[3]), MONTHS.indexOf(m[1]), Number(m[2]));
  at.setHours(hour, Number(m[5]), 0, 0);
  // A bare time is the next one to come.
  if (!m[1] && at.getTime() <= failedAt) at.setDate(at.getDate() + 1);
  return at.getTime() > failedAt ? at.getTime() : null;
}
