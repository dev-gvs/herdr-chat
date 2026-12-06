// Antigravity's account quota (`agy usage --json`) → `usage_limits` windows.
// `agy acp` does not expose 5h/weekly quota yet, so the adapter runs the
// official read-only `agy usage --json` subcommand on demand (never at startup,
// never on a timer). Requires CLI 1.5.24+ (1.5.22 added `agy usage`, 1.5.24
// fixed startup auto-resume of unrelated conversations).
import type { LimitWindow } from "../types.ts";

type Rec = Record<string, any>;

export const AGY_USAGE_MIN_VERSION = "1.5.24";

const HOUR_MINS = 60;
const DAY_MINS = 24 * HOUR_MINS;
const SESSION_MINS = 5 * HOUR_MINS;
const WEEK_MINS = 7 * DAY_MINS;
const MONTH_MINS = 30 * DAY_MINS;

/** Semver `a >= b` on the numeric prefix (e.g. "1.5.25-test" >= "1.5.24"). */
export function supportsUsage(version: string | null | undefined): boolean {
  if (!version) return false;
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
  if (!m) return false;
  const cur = [Number(m[1]), Number(m[2]), Number(m[3])];
  const min = AGY_USAGE_MIN_VERSION.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if (cur[i]! !== min[i]!) return cur[i]! > min[i]!;
  }
  return true;
}

function isoMs(s: unknown): number | undefined {
  if (typeof s !== "string" || !s) return undefined;
  const t = Date.parse(s);
  // Unused/100% buckets report Unix epoch 1970-01-01T00:00:00Z (0): omit so UI doesn't say "resets now".
  return Number.isFinite(t) && t > 0 ? t : undefined;
}

function shortGroup(name: string): string {
  return name.trim().replace(/\s+models$/i, "").replace(/\s+and\s+/i, "/");
}

function windowSpec(win: string): { kind: LimitWindow["kind"]; baseLabel: string; windowDurationMins?: number } {
  const key = win.trim().toLowerCase();
  if (key === "5h") return { kind: "session", baseLabel: "Session", windowDurationMins: SESSION_MINS };
  if (key === "weekly") return { kind: "weekly", baseLabel: "Weekly", windowDurationMins: WEEK_MINS };
  if (key === "monthly") return { kind: "monthly", baseLabel: "Monthly", windowDurationMins: MONTH_MINS };
  const hm = /^(\d+)h$/.exec(key);
  if (hm) {
    const hours = Number(hm[1]);
    return { kind: hours >= 24 * 7 ? "weekly" : "session", baseLabel: `${hours}h`, windowDurationMins: hours * HOUR_MINS };
  }
  const dm = /^(\d+)d$/.exec(key);
  if (dm) {
    const days = Number(dm[1]);
    return { kind: days >= 28 ? "monthly" : days >= 7 ? "weekly" : "session", baseLabel: `${days}d`, windowDurationMins: days * DAY_MINS };
  }
  return { kind: "session", baseLabel: win.trim() || "Session" };
}

/** Maps a parsed `agy usage --json` payload to `LimitWindow[]`. */
export function usageWindows(rec: Rec | null | undefined): LimitWindow[] {
  const groups: Rec[] = Array.isArray(rec?.command?.data?.groups) ? rec.command.data.groups : [];
  const multiGroup = groups.length > 1;
  const out: LimitWindow[] = [];
  for (let gi = 0; gi < groups.length; gi++) {
    const g = groups[gi] as Rec;
    const gName = typeof g?.name === "string" ? shortGroup(g.name) : "";
    const buckets: Rec[] = Array.isArray(g?.buckets) ? g.buckets : [];
    for (let bi = 0; bi < buckets.length; bi++) {
      const b = buckets[bi] as Rec;
      if (typeof b?.remaining_fraction !== "number" || !Number.isFinite(b.remaining_fraction)) continue;
      const spec = windowSpec(typeof b.window === "string" ? b.window : "");
      const id = typeof b.id === "string" && b.id.trim() ? b.id.trim() : `agy-${gi}-${bi}`;
      const label = multiGroup && gName ? `${spec.baseLabel} · ${gName}` : spec.baseLabel;
      const usedPercent = Math.max(0, Math.min(100, (1 - b.remaining_fraction) * 100));
      const resetsAt = isoMs(b.reset_time);
      out.push({
        id,
        kind: spec.kind,
        label,
        usedPercent,
        ...(spec.windowDurationMins ? { windowDurationMins: spec.windowDurationMins } : {}),
        ...(resetsAt !== undefined ? { resetsAt } : {}),
      });
    }
  }
  return out;
}

/** Parses stdout from `agy usage --json`. Throws a concise error on failure payloads or malformed JSON. */
export function parseUsageJson(raw: string): LimitWindow[] {
  const text = raw.trim();
  if (!text) throw new Error("Antigravity returned no usage data.");
  let rec: Rec;
  try {
    rec = JSON.parse(text) as Rec;
  } catch {
    // Fallback if a stray log line preceded the JSON object.
    const line = text.split("\n").map((l) => l.trim()).reverse().find((l) => l.startsWith("{") && l.endsWith("}"));
    if (!line) throw new Error("Could not parse Antigravity usage output.");
    try {
      rec = JSON.parse(line) as Rec;
    } catch {
      throw new Error("Could not parse Antigravity usage output.");
    }
  }
  if (typeof rec?.status === "string" && rec.status.toUpperCase() !== "SUCCESS") {
    const detail = [rec.error, rec.message, rec.response].find((x) => typeof x === "string" && x.trim()) as string | undefined;
    throw new Error(detail?.trim() || `Antigravity usage failed (${rec.status}).`);
  }
  return usageWindows(rec);
}
