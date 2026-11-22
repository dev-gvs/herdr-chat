// Background work (T3 Code's backgroundWorkNowItem and BackgroundWorkDetails):
// a strip above the composer while the agent has shells, monitors or subagents
// running in the background (state.background, protocol v3.8), also after the
// turn ends. Its row says what runs, for how long, with Details (the list, each
// one's command and live output, Open subagent and Stop) and Stop (all of them).

import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { alpha, icon } from "./util.js";
import { outputBox } from "./rich.js";

const KINDS = {
  subagent: { order: 0, one: "subagent", many: "subagents" },
  command: { order: 1, one: "command", many: "commands" },
  monitor: { order: 2, one: "monitor", many: "monitors" },
  background_task: { order: 3, one: "background task", many: "background tasks" },
};
const kindOf = (k) => KINDS[k] ?? KINDS.background_task;
const OUTPUT_LINES = 200;

// Commands and monitors are as often a dev server as a wait, so they hold the
// run only when the agent awaits them (T3's backgroundWorkHoldsCompletion).
export const holds = (tasks) => tasks.some((x) => x.awaited === true || x.kind === "subagent" || x.kind === "background_task");

const oneLine = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
const subagentTitle = (d) => oneLine(d).replace(/^\[[^\]]*\]\s*/, "");

/** The strip's words: T3's presentPendingBackgroundWork. */
export function presentBackground(tasks) {
  if (!tasks?.length) return null;
  const waiting = holds(tasks);
  const items = tasks.map((x) => {
    const d = x.description?.trim();
    const label = d ? (x.kind === "subagent" ? subagentTitle(d) : oneLine(d)) : x.command ? oneLine(x.command) : "";
    return { task: x, label: label || kindOf(x.kind).one, command: !d && Boolean(x.command) };
  }).sort((a, b) => kindOf(a.task.kind).order - kindOf(b.task.kind).order);
  if (items.length === 1) {
    const [only] = items;
    const noun = kindOf(only.task.kind).one;
    const article = noun === "background task" ? "a background task" : `a ${noun}`;
    const title = only.label !== noun ? `${waiting ? "Waiting" : "Running"} · ${only.label}` : waiting ? `Waiting on ${article}` : `Running ${article}`;
    return { title, items, waiting };
  }
  const counts = new Map();
  for (const it of items) counts.set(it.task.kind, (counts.get(it.task.kind) ?? 0) + 1);
  const parts = [...counts].map(([k, n]) => `${n} ${n === 1 ? kindOf(k).one : kindOf(k).many}`);
  const groups = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0];
  return { title: waiting ? `Waiting on ${groups}` : `Running ${groups}`, items, waiting };
}

// "4s", "1m 03s", "1h 02m": T3's formatDuration at a second's grain.
export function elapsed(ms) {
  const s = Math.max(1, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, "0")}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

function inlineButton(id, label, t, onClick, { muted = false, disabled = false } = {}) {
  return div().id(id).flex_none().text_size(12).text_color(disabled ? t.dim : muted ? t.muted : t.accent)
    .when(!disabled, (e) => e.cursor_pointer().hover((s) => s.text_decoration_1()).on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); }))
    .child(label);
}

export class BackgroundWork {
  // `v`: the view (main.js): store, fire, flash, control, rows, timeline, expanded.
  constructor(v) {
    this.v = v;
    this.open = false;
    this.outputs = new Map(); // task id → {text, truncated}
    this.stopping = new Set(); // task ids, "*" for Stop
    this.polling = false;
  }

  tasks() {
    return this.v.store.state.background ?? [];
  }

  // Every second while something runs: the elapsed time, and the Details' output.
  tick(cx) {
    const tasks = this.tasks();
    if (!tasks.length) {
      const was = this.open || this.outputs.size || this.stopping.size;
      this.open = false;
      this.outputs.clear();
      this.stopping.clear();
      if (was) cx.notify();
      return;
    }
    const ids = new Set(tasks.map((x) => x.id));
    for (const id of [...this.stopping]) if (id !== "*" && !ids.has(id)) this.stopping.delete(id);
    for (const id of [...this.outputs.keys()]) if (!ids.has(id)) this.outputs.delete(id);
    if (this.open) this.poll(tasks.filter((x) => x.output), cx);
    cx.notify();
  }

  poll(tasks, cx) {
    if (this.polling || !tasks.length) return;
    this.polling = true;
    cx.spawn(async (cx) => {
      try {
        for (const x of tasks) {
          try {
            this.outputs.set(x.id, await this.v.req("background_output", { task: x.id }, cx));
          } catch {}
        }
      } finally {
        this.polling = false;
      }
      cx.notify();
    });
  }

  // chat.click names: bg:details, bg:stop, bg:stop:<task>, bg:open:<task>.
  control(name, cx) {
    if (name === "bg:details") {
      this.open = !this.open;
      if (this.open) this.poll(this.tasks().filter((x) => x.output), cx);
      return cx.notify();
    }
    if (name === "bg:stop" || name.startsWith("bg:stop:")) {
      const id = name.slice(8) || null;
      const key = id ?? "*";
      if (this.stopping.has(key)) return;
      this.stopping.add(key);
      cx.notify();
      this.v.fire("background_stop", id ? { task: id } : {}, cx, (_d, cx) => {
        if (!id) this.stopping.delete("*");
        cx.notify();
      });
      // A failed stop: Stop works again.
      cx.spawn(async (cx) => { await cx.sleep(10_000); if (this.stopping.delete(key)) cx.notify(); });
      return;
    }
    if (name.startsWith("bg:open:")) return this.openTask(name.slice(8), cx);
  }

  // Open subagent: its card in the timeline, opened, scrolled to.
  openTask(id, cx) {
    const item = this.tasks().find((x) => x.id === id)?.item;
    const v = this.v;
    const row = item ? (v.rows ?? []).find((r) => r.id === item || r.items?.some((x) => x.id === item)) : null;
    if (!row) return v.flash("Its card isn't on screen: open the run it's in", cx);
    if (row.kind === "group" && !v.groups.get(row.id)) v.toggle(row.id, cx);
    if (!v.expanded.has(item)) v.toggle(item, cx);
    this.open = false;
    v.timeline.reveal(row.id);
    cx.notify();
  }

  view(t, c) {
    const tasks = this.tasks();
    const p = presentBackground(tasks);
    if (!p) return null;
    const only = p.items.length === 1 ? p.items[0] : null;
    const allCommands = p.items.every((x) => x.task.kind !== "subagent");
    const started = only?.task.startedAt ?? null;
    const stopAll = this.stopping.has("*");
    const description = only ? null : p.items.map((x) => x.label).join(", ");
    const head = h_flex().id("bg-strip").min_h(28).px(10).py(4).gap(8).items_center().text_size(12)
      .child(icon(allCommands ? "terminal" : "circle-dashed", 12).text_color(t.dim))
      .child(div().flex_none().max_w(only ? 10000 : 260).truncate().text_color(t.foreground)
        .when(Boolean(only?.command), (e) => e.font_family(c.mono)).child(p.title))
      .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(description ?? ""))
      .children(started ? [div().flex_none().text_color(t.dim).child(elapsed(c.now - started))] : [])
      .child(inlineButton("bg-details", "Details", t, (cx) => this.control("bg:details", cx)))
      .child(inlineButton("bg-stop", stopAll ? "Stopping..." : "Stop", t, (cx) => this.control("bg:stop", cx), { disabled: stopAll }));
    return v_flex().w_full().rounded(10).border_1().border_color(t.border).bg(t.surface).overflow_hidden()
      .when(this.open, (e) => e.child(this.details(p, t, c)))
      .child(head);
  }

  // T3's "Background work" dialog, as the plan strip's open list.
  details(p, t, c) {
    const sections = p.items.map(({ task: x }) => {
      const desc = x.description?.trim();
      const title = desc && desc !== x.command?.trim() ? desc : x.command ? "Command" : kindOf(x.kind).one;
      const out = this.outputs.get(x.id);
      const lines = out?.text ? out.text.replace(/\n$/, "").split("\n").map((l) => [{ text: l }]) : null;
      const stopping = this.stopping.has(x.id) || this.stopping.has("*");
      return v_flex().id(`bg-task-${x.id}`).gap(6).text_size(12.5)
        .child(h_flex().gap(12).items_center()
          .child(div().flex_1().min_w(0).truncate().font_medium().text_color(t.foreground).child(title))
          .child(div().flex_none().text_size(11.5).text_color(t.muted).child(holds([x]) ? "Waiting" : "Running")))
        .children(x.command ? [div().rounded(6).border_1().border_color(t.border).bg(alpha(t.foreground, 0.03)).p(8)
          .font_family(c.mono).text_size(12).text_color(alpha(t.foreground, 0.85)).child(x.command)] : [])
        .children(lines ? [div().max_h(200).overflow_y_scroll().child(outputBox(`bg-${x.id}`, lines, c, { cap: OUTPUT_LINES }))] : [])
        .child(h_flex().gap(12).items_center()
          .children(x.kind === "subagent" && x.item ? [inlineButton(`bg-open-${x.id}`, "Open subagent", t, (cx) => this.control(`bg:open:${x.id}`, cx))] : [])
          .child(inlineButton(`bg-stop-${x.id}`, stopping ? "Stopping..." : "Stop", t, (cx) => this.control(`bg:stop:${x.id}`, cx), { muted: true, disabled: stopping })));
    });
    return v_flex().id("bg-details-list").max_h(360).overflow_y_scroll().px(12).py(10).gap(14).border_b_1().border_color(alpha(t.border, 0.6))
      .child(div().text_size(13).font_medium().text_color(t.foreground).child("Background work"))
      .children(sections);
  }
}
