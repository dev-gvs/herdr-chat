// `!command`s (protocol v3.8 `shell`): a message that starts with `!` runs as
// the person's shell command in the chat's folder, not as a prompt. The
// composer marks the mode (a green edge, a Shell chip, the hint); the command
// lands in the timeline as a shell block: the command, its exit code and time,
// and what it printed. The agent sees it on its next turn.

import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { alpha, duration, icon, spinner } from "./util.js";
import { outputBox } from "./rich.js";

const MAX_LINES = 400;

/** The command a composer text runs, or null when it isn't one (no `!`, or the agent has no shell). */
export function shellCommandOf(text, state) {
  if (!state?.capabilities?.shell) return null;
  const m = /^\s*!([\s\S]*)$/.exec(text ?? "");
  return m ? m[1].trim() : null;
}

/** The composer is in shell mode. */
export const shellMode = (text, state) => shellCommandOf(text, state) !== null;

export const SHELL_HINT = "Runs in the chat's folder · the agent sees the output next turn";

// The footer's mode chip: "›_ Shell · <folder>".
export function shellChip(v, t) {
  const cwd = (v.store.state.cwd || v.cwd || "").replace(/\/+$/, "");
  const name = cwd.slice(cwd.lastIndexOf("/") + 1);
  return h_flex().id("shell-chip").flex_none().h(28).px(8).gap(6).items_center().rounded(8).text_size(12).text_color(t.ansi2)
    .tooltip(cwd || "The chat's folder")
    .child(icon("terminal", 13)).child(div().child(name ? `Shell · ${name}` : "Shell"));
}

// A `!command` in the timeline: a card with the command on top and its output below.
// A click on the header folds the output away.
export function shellCard(it, c) {
  const t = c.t;
  const d = it.detail ?? {};
  const running = it.status === "running" || it.status === "pending";
  const folded = c.expanded.has(it.id);
  const code = d.exitCode;
  const failed = it.status === "error";
  const status = running ? "running" : [code != null ? `exit ${code}` : failed ? "failed" : null, it.durationMs != null ? duration(it.durationMs) : null].filter(Boolean).join(" · ");
  const head = h_flex().id(`shell-${it.id}`).min_h(30).px(12).gap(8).items_center().text_size(12).cursor_pointer()
    .hover((s) => s.bg(alpha(t.foreground, 0.03)))
    .on_click((_e, cx) => c.toggle(it.id, cx))
    .child(icon("terminal", 13).text_color(t.dim))
    .child(div().flex_1().min_w(0).truncate().font_family(c.mono).text_size(12.5).text_color(t.foreground).child(d.command ?? it.title ?? ""))
    .child(running ? spinner(11, t.working) : div().flex_none().text_color(failed ? t.ansi1 : t.dim).child(status));
  const full = c.full.get(it.id);
  const text = full ?? it.output ?? "";
  const lines = !folded && text ? (full == null && it.outputLines?.length ? it.outputLines : text.replace(/\n$/, "").split("\n").map((l) => [{ text: l }])) : null;
  const body = lines ? v_flex().border_t_1().border_color(c.line).px(12).py(8).gap(6)
    .when(it.outputTruncated && full == null, (e) => e.child(h_flex().gap(8).text_size(11).text_color(t.dim).child("… earlier output")
      .child(div().id(`shell-more-${it.id}`).text_color(t.accent).cursor_pointer().on_click((_e, cx) => c.more(it.id, cx)).child("Show all"))))
    .child(outputBox(it.id, lines, c, { cap: MAX_LINES, color: t.muted })) : null;
  return v_flex().w_full().my(4).rounded(10).border_1().border_color(t.border).bg(t.surface).overflow_hidden()
    .child(head).children(body ? [body] : []);
}
