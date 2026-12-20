// Usage limits (protocol.md v3.8), as T3 Code shows them:
// - a chip in the composer footer with the tightest window's share left; a
//   click opens T3's limit windows (label, % left, a bar with the pace mark,
//   the pace icon, the time to the reset) above it. /usage-limits opens it too;
// - the recovery banner above the composer when a run stopped on a limit
//   (T3's UsageLimitRecoveryBanner): Resume at reset, Snooze until reset.
// `v` is the view (main.js); the host keeps the state and the timers.

import { div } from "gpui-kit";
import { v_flex, h_flex, Popover } from "gpui-base";
import { alpha, alertGlass, glass, icon } from "./util.js";

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;

const MODE = "herdr-chat:usage-mode";
export const usageMode = () => globalThis.localStorage?.getItem(MODE) === "used";
export function usageToggle(t) {
  const used = usageMode();
  return div().id("usage-mode").px(6).py(3).rounded(5).text_size(11.5).text_color(t.muted).cursor_pointer()
    .hover(s => s.bg(t.hover)).tooltip(used ? "Show remaining" : "Show used")
    .on_click((_, cx) => { localStorage.setItem(MODE, used ? "remaining" : "used"); cx.notify(); })
    .child(used ? "Used" : "Remaining");
}

export const remaining = (w) => Math.round(100 - Math.max(0, Math.min(100, w.usedPercent)));

function elapsedShare(w, now) {
  if (w.resetsAt == null || !w.windowDurationMins) return null;
  const len = w.windowDurationMins * MINUTE;
  return Math.max(0, Math.min(1, (len - (w.resetsAt - now)) / len));
}

// The bars show what's left, so an even pace sits at the time left.
export function paceLeft(w, now) {
  const e = elapsedShare(w, now);
  return e === null ? null : Math.round((1 - e) * 100);
}

export function paceOf(w, now) {
  const e = elapsedShare(w, now);
  if (e === null) return null;
  const gap = w.usedPercent - e * 100;
  return gap > 5 ? "ahead" : gap < -5 ? "under" : "on";
}

const PACE = {
  ahead: { icon: "trending-up", label: "Ahead of pace: spending faster than the window elapses" },
  on: { icon: "gauge", label: "On pace with the window" },
  under: { icon: "trending-down", label: "Under pace: headroom left for the rest of the window" },
};

export function duration(ms) {
  const r = Math.max(0, ms);
  const d = Math.floor(r / DAY), h = Math.floor((r % DAY) / HOUR), m = Math.floor((r % HOUR) / MINUTE);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

export function resetsIn(w, now) {
  if (w.resetsAt == null) return null;
  if (w.resetsAt <= now) return "resets now";
  if (w.resetsAt - now < MINUTE) return "Resets momentarily";
  return `resets in ${duration(w.resetsAt - now)}`;
}

const two = (n) => String(n).padStart(2, "0");
const clock = (d) => `${two(d.getHours())}:${two(d.getMinutes())}`;

// T3's formatUpcomingTimestamp: the time today, "tomorrow at", else the date.
export function upcoming(at, now = Date.now()) {
  const d = new Date(at), n = new Date(now);
  const day = (x) => Math.floor((Date.UTC(x.getFullYear(), x.getMonth(), x.getDate())) / DAY);
  const diff = day(d) - day(n);
  if (diff === 0) return clock(d);
  if (diff === 1) return `tomorrow at ${clock(d)}`;
  const date = d.toLocaleDateString(undefined, { month: "short", day: "numeric", ...(d.getFullYear() !== n.getFullYear() ? { year: "numeric" } : {}) });
  return `${date} ${clock(d)}`;
}

const tone = (left, t) => (left <= 0 ? t.ansi1 : left <= 20 ? t.blocked : t.muted);

// The footer chip: the window with the least left, or a muted check trigger for
// an agent that fetches limits only on click (`capabilities.limits`).
export function limitsChip(v, t, { tiny = false } = {}) {
  const s = v.store.state;
  const windows = s.limits?.windows ?? [];
  const onDemand = Boolean(s.capabilities?.limits);
  if (!windows.length && !onDemand) return null;
  const tight = windows.length ? windows.reduce((a, b) => (remaining(b) < remaining(a) ? b : a)) : null;
  const left = tight ? remaining(tight) : null;
  const color = left !== null ? tone(left, t) : t.muted;
  const percent = usageMode() ? 100 - left : left;
  const tip = tight ? `Usage limits · ${tight.label}: ${left}% left` : "Usage limits · click to check";
  const label = left !== null ? percent + "%" + (usageMode() ? " used" : "") : v.limitsLoading ? "…" : "Limits";
  const chip = h_flex().id("chip-limits").h(28).px(tiny ? 6 : 8).gap(5).items_center().rounded(8).flex_none().cursor_pointer()
    .text_size(11.5).text_color(color).hover((st) => st.bg(t.hover))
    .when(Boolean(v.limitsOpen), (e) => e.bg(t.hover))
    .tooltip(tip)
    .child(icon("gauge", 12.5))
    .when(!tiny, (e) => e.child(label));
  return Popover.new("limits").anchor("bottom_left").open(Boolean(v.limitsOpen))
    .on_open_change((open, cx) => v.setLimitsOpen(open, cx))
    .trigger(chip)
    .content(limitsPanel(v, t));
}

// T3's LimitWindows, compact: label and % left, the bar, pace and reset.
function limitsPanel(v, t) {
  const now = Date.now();
  const windows = v.store.state.limits?.windows ?? [];
  const loading = Boolean(v.limitsLoading);
  const error = v.limitsError ?? null;
  const accent = t.accent;
  const used = usageMode();
  const rows = windows.map((w) => {
    const left = remaining(w);
    const timeLeft = paceLeft(w, now);
    const value = used ? 100 - left : left;
    const mark = used && timeLeft != null ? 100 - timeLeft : timeLeft;
    const pace = paceOf(w, now);
    const reset = resetsIn(w, now);
    const tip = [timeLeft !== null ? `${left}% left · ${timeLeft}% of the window left` : `${left}% left`,
      timeLeft !== null ? "The line is where even spending would be." : null,
      w.resetsAt != null ? (reset ? `Resets ${upcoming(w.resetsAt, now)} · ${reset}` : `Resets ${upcoming(w.resetsAt, now)}`) : null].filter(Boolean).join("\n");
    const bar = div().id(`limit-bar-${w.id}`).relative().h(24).w(110).flex_none().tooltip(tip)
      .child(div().absolute().left(0).right(0).top(9).h(6).rounded(3).bg(t.raised))
      .when(value > 0, (e) => e.child(div().absolute().left(0).top(9).h(6).rounded(3).bg(left <= 20 ? tone(left, t) : accent).w(Math.max(3, (110 * value) / 100))))
      .when(timeLeft !== null, (e) => e.child(div().absolute().top(5).h(14).w(2).rounded(1).bg(t.foreground)
        .left(Math.max(2, Math.min(106, (110 * mark) / 100) - 1))));
    return h_flex().id(`limit-${w.id}`).h(26).gap(12).items_center()
      .child(h_flex().w(200).flex_none().gap(8).items_center().text_size(12)
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(w.label))
        .child(div().flex_none().font_medium().text_color(t.foreground).child(used ? `${value}% used` : `${left}% left`)))
      .child(bar)
      .child(h_flex().w(118).flex_none().gap(6).items_center().text_size(12).text_color(t.muted)
        .when(Boolean(pace), (e) => e.child(div().id(`limit-pace-${w.id}`).tooltip(PACE[pace].label).child(icon(PACE[pace].icon, 13))))
        .child(div().flex_1()).child(div().flex_none().child(reset ?? "")));
  });
  const emptyText = loading ? "Checking usage limits…" : error ? error : "No usage limits reported.";
  const meta = loading && windows.length ? "Refreshing…" : v.providerName();
  return v_flex().w(480).p(12).gap(6).rounded(10).border_1().border_color(t.border).bg(glass(t, t.popover, true)).shadow_md()
    .child(h_flex().gap(8).items_center().pb(2)
      .child(icon("gauge", 13).text_color(t.muted))
      .child(div().flex_1().text_size(12.5).font_medium().text_color(t.foreground).child("Usage limits"))
      .child(usageToggle(t)).child(div().text_size(11.5).text_color(t.dim).child(meta)))
    .when(rows.length > 0, (e) => e.children(rows))
    .when(!rows.length, (e) => e.child(div().id("limits-empty").py(4).text_size(12).text_color(error ? t.blocked : t.muted).child(emptyText)))
    .when(Boolean(rows.length && error), (e) => e.child(div().id("limits-error").pt(2).text_size(11.5).text_color(t.blocked).child(error)));
}

// The banner's words and schedule state, as T3 Code's: which description the
// deadline gets, and the resume and snooze labels. The dump reads it too.
export function recoveryWords(v) {
  const s = v.store.state;
  const stop = s.limitStop;
  if (!stop) return null;
  const now = Date.now();
  const canSchedule = stop.resetAt != null && stop.resetAt > stop.stoppedAt && !s.dialog;
  const resumes = canSchedule && stop.autoResume;
  const resetPassed = stop.resetAt != null && stop.resetAt <= now;
  const snoozed = stop.snoozed && !resetPassed;
  // T3 Code's three wordings: a scheduled resume not yet due says "Resumes",
  // a deadline passed says "Reset", a future one "Resets".
  const description = stop.resetAt == null ? "Reset time unavailable; retry manually"
    : `${resumes && !resetPassed ? "Resumes" : resetPassed ? "Reset" : "Resets"} ${upcoming(stop.resetAt, now)}`;
  return {
    canSchedule, resumes, resetPassed, snoozed, description,
    resumeLabel: resumes ? "Cancel auto-resume" : resetPassed ? "Resume now" : "Resume at reset",
    snoozeLabel: snoozed ? "Wake now" : "Snooze until reset",
  };
}

// The banner when the last run stopped on a usage limit. Null otherwise.
export function recoveryBanner(v, t) {
  const words = recoveryWords(v);
  if (!words) return null;
  const pending = Boolean(v.limitPending);
  const action = (id, label, disabled, what) => div().id(id).px(4).py(2).text_size(12).font_medium()
    .text_color(disabled ? t.dim : t.foreground)
    .when(!disabled, (e) => e.cursor_pointer().rounded(4).hover((x) => x.bg(t.hover)).on_click((_e, cx) => v.limitRecovery(what, cx)))
    .child(pending ? "Saving..." : label);
  const color = t.blocked;
  return h_flex().id("limit-banner").w_full().px(12).py(8).gap(10).items_center().rounded(10).border_1()
    .border_color(alpha(color, 0.35)).bg(alertGlass(t, color)).text_size(12.5)
    .child(icon("gauge", 14).text_color(color))
    .child(v_flex().flex_1().min_w(0)
      .child(div().font_medium().text_color(t.foreground).child("Usage limit reached"))
      .child(div().text_size(12).text_color(t.muted).child(words.description)))
    .when(words.canSchedule, (e) => e.child(h_flex().flex_none().gap(12).items_center()
      .child(action("limit-resume", words.resumeLabel, pending, { autoResume: !words.resumes }))
      .child(action("limit-snooze", words.snoozeLabel, pending || (!words.snoozed && words.resetPassed), { snooze: !words.snoozed }))));
}
