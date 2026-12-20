// Claude Code's usage limits → `usage_limits` and `limit_reached` (T3 Code's
// claudeUsageLimits.ts and ClaudeAdapterV2's rate_limit_event handling).
// A `rate_limit_event` carries the window it is about (`rateLimitType`,
// `utilization` 0–1, `resetsAt` epoch s) and, in 2.1.x, `unifiedWindows` with
// each window's own; `get_usage` answers all of them (utilization 0–100),
// with a plan's per-model weekly windows (Fable on Max) only in `model_scoped`.
import type { NormalizedEvent, LimitWindow } from "../types.ts";

type Rec = Record<string, any>;

const SESSION_MINS = 5 * 60;
const WEEK_MINS = 7 * 24 * 60;
const WINDOWS: Record<string, Pick<LimitWindow, "kind" | "label" | "windowDurationMins">> = {
  five_hour: { kind: "session", label: "Session", windowDurationMins: SESSION_MINS },
  seven_day: { kind: "weekly", label: "Weekly", windowDurationMins: WEEK_MINS },
};
const NAMES: Record<string, string> = {
  five_hour: "5-hour", seven_day: "7-day", seven_day_opus: "7-day Opus", seven_day_sonnet: "7-day Sonnet",
  seven_day_overage_included: "7-day model", overage: "overage",
};
const MAX_WAIT_MS = 30 * 24 * 60 * 60 * 1000;

const epochMs = (s: unknown): number | undefined => (typeof s === "number" && Number.isFinite(s) && s > 0 ? s * 1000 : undefined);
const isoMs = (s: unknown): number | undefined => {
  const t = typeof s === "string" ? Date.parse(s) : NaN;
  return Number.isFinite(t) ? t : undefined;
};

function windowOf(id: string, usedPercent: number, resetsAt: number | undefined): LimitWindow | null {
  const w = WINDOWS[id];
  if (!w || !Number.isFinite(usedPercent)) return null;
  return { id, ...w, usedPercent, ...(resetsAt ? { resetsAt } : {}) };
}

/** The windows a `rate_limit_event`'s info reports. */
export function eventWindows(info: Rec): LimitWindow[] {
  const byId = new Map<string, LimitWindow>();
  const unified: Rec = info.unifiedWindows && typeof info.unifiedWindows === "object" ? info.unifiedWindows : {};
  for (const [id, u] of Object.entries(unified)) {
    if (typeof u?.utilization !== "number") continue;
    const w = windowOf(id, u.utilization * 100, epochMs(u.resetsAt));
    if (w) byId.set(id, w);
  }
  if (typeof info.rateLimitType === "string" && typeof info.utilization === "number") {
    const w = windowOf(info.rateLimitType, info.utilization * 100, epochMs(info.resetsAt));
    if (w) byId.set(w.id, w);
  }
  return [...byId.values()];
}

/** `get_usage`'s answer → windows; null when the account has no plan limits (an API key). */
export function usageWindows(r: Rec): LimitWindow[] | null {
  if (!r?.rate_limits_available || !r.rate_limits) return null;
  const out: LimitWindow[] = [];
  for (const id of Object.keys(WINDOWS)) {
    const w = r.rate_limits[id];
    if (typeof w?.utilization !== "number") continue;
    const win = windowOf(id, w.utilization, isoMs(w.resets_at));
    if (!win) continue;
    if (Array.isArray(w.members)) {
      win.members = w.members.flatMap((m: Rec) => {
        if (typeof m?.display_name !== "string" || !Number.isFinite(m.utilization)) return [];
        const at = isoMs(m.resets_at);
        return [{ label: m.display_name, usedPercent: m.utilization, ...(at ? { resetsAt: at } : {}) }];
      });
    }
    out.push(win);
  }
  const scoped: Rec[] = Array.isArray(r.rate_limits.model_scoped) ? r.rate_limits.model_scoped : [];
  for (const m of scoped) {
    const name = typeof m?.display_name === "string" ? m.display_name.trim() : "";
    if (!name || typeof m.utilization !== "number" || !Number.isFinite(m.utilization)) continue;
    const resetsAt = isoMs(m.resets_at);
    out.push({ id: `seven_day_model:${name.toLowerCase()}`, kind: "weekly", label: `Weekly · ${name}`, windowDurationMins: WEEK_MINS, usedPercent: m.utilization, ...(resetsAt ? { resetsAt } : {}) });
  }
  return out;
}

function waitText(ms: number): string {
  const total = Math.ceil(ms / 60_000);
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h === 0) return `${total}m`;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

/** The notice for a rejected request, in T3 Code's words. */
export function limitNotice(info: Rec, now: number): string {
  const label = typeof info.rateLimitType === "string" ? NAMES[info.rateLimitType] : undefined;
  const reset = epochMs(info.resetsAt);
  const wait = reset !== undefined && reset - now > 0 && reset - now <= MAX_WAIT_MS ? waitText(reset - now) : undefined;
  return `Claude usage limit reached. This turn is paused until the ${label ? `${label} ` : ""}limit resets${wait ? ` in ${wait}` : ""}.`;
}

/** A request the limit refused (overage that covers it doesn't count). */
export function blocked(info: Rec): boolean {
  const overage = info.overageStatus === "allowed" || info.overageStatus === "allowed_warning" || info.isUsingOverage === true || info.overageInUse === true;
  return info.status === "rejected" && !overage;
}

/**
 * A `rate_limit_event`: its windows, and, while a run is on and the limit
 * refused it, the stop with its reset and one notice per limit and reset.
 */
export function rateLimitEvents(info: Rec, running: boolean, announced: Set<string>, now = Date.now()): NormalizedEvent[] {
  const out: NormalizedEvent[] = [];
  const windows = eventWindows(info);
  if (windows.length) out.push({ type: "usage_limits", windows });
  if (running && blocked(info)) {
    out.push({ type: "limit_reached", resetAt: epochMs(info.resetsAt) ?? null });
    const key = `${info.rateLimitType ?? "unknown"}:${info.resetsAt ?? "unknown"}`;
    if (!announced.has(key)) {
      announced.add(key);
      out.push({ type: "notice", level: "warning", source: "host", text: limitNotice(info, now) });
    }
  }
  return out;
}

/** An answer the CLI wrote for a refused request (`error: "rate_limit"`): the stop, with the reset its info names. */
export function assistantLimit(rec: Rec): NormalizedEvent[] {
  if (rec.error !== "rate_limit") return [];
  const info: Rec = rec.api_error_params?.rate_limit_info ?? {};
  return [{ type: "limit_reached", resetAt: info.status === "rejected" ? epochMs(info.resetsAt) ?? null : null }];
}
