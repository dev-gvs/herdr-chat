// A proposed plan (item kind "proposed_plan", protocol.md v3.8): T3 Code's
// ProposedPlanCard. A "Plan" badge and the plan's title; a ⋯ menu with Copy to
// clipboard, Download as markdown (~/Downloads) and Save to workspace (a path
// in the chat's folder); the markdown,
// folded to its first 10 lines when long, with Expand plan / Collapse plan.

import { uiSize } from "./appearance.js";
import { fade } from "./overlay.js";
import { div } from "gpui-kit";
import { v_flex, h_flex, Popover, InputState, Input } from "gpui-base";
import { alpha, icon, message } from "./util.js";
import { markdown } from "./rich.js";

const HEADING = /^\s{0,3}#{1,6}\s+(.+)$/;

export function planTitle(text) {
  return /^\s{0,3}#{1,6}\s+(.+)$/m.exec(text)?.[1]?.trim() || null;
}

// The plan without its title heading (the header shows it), nor a leading "Summary" heading.
export function displayedPlan(text) {
  const lines = text.trimEnd().split(/\r?\n/);
  let start = lines[0] && HEADING.test(lines[0]) ? 1 : 0;
  while (lines[start]?.trim().length === 0) start++;
  if (HEADING.exec(lines[start] ?? "")?.[1]?.trim().toLowerCase() === "summary") {
    start++;
    while (lines[start]?.trim().length === 0) start++;
  }
  return lines.slice(start).join("\n");
}

export function collapsedPreview(text, maxLines = 10) {
  const lines = displayedPlan(text).trimEnd().split(/\r?\n/).map((l) => l.trimEnd());
  const out = [];
  let visible = 0, more = false;
  for (const l of lines) {
    if (l.trim() && visible >= maxLines) { more = true; break; }
    out.push(l);
    if (l.trim()) visible++;
  }
  while (out.length && !out[out.length - 1].trim()) out.pop();
  if (!out.length) return planTitle(text) ?? "Plan preview unavailable.";
  if (more) out.push("", "...");
  return out.join("\n");
}

export function planFilename(text) {
  const name = (planTitle(text) ?? "plan").toLowerCase().replace(/[`'".,!?()[\]{}]+/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return `${name || "plan"}.md`;
}

const exported = (text) => `${text.trimEnd()}\n`;

export class PlanCards {
  // v: the view (main.js): its `fire`, `copy`, `flash`, `cwd`, `debug`.
  constructor(v) {
    this.v = v;
    this.menu = null; // the card whose ⋯ menu is open
    this.save = null; // { id, field, saving }: the Save to workspace form
    this.last = new Map(); // card id → the path last saved to
    this.status = new Map(); // card id → what the last action did (the dump)
  }

  setMenu(id, open, cx) {
    this.menu = open ? id : this.menu === id ? null : this.menu;
    this.v.debug?.mark();
    cx.notify();
  }

  pick(what, it, cx) {
    this.menu = null;
    const v = this.v;
    if (what === "copy") {
      v.copy(`plan:${it.id}`, exported(it.text), cx);
      this.status.set(it.id, "copied");
    } else if (what === "download") {
      v.fire("save_plan", { item: it.id, to: "downloads" }, cx, (d) => {
        this.status.set(it.id, `downloaded ${d.path}`);
        v.flash(`Plan downloaded to ${d.path}`, cx);
      });
    } else if (what === "save") {
      if (!v.cwd) return v.flash("Workspace path is unavailable", cx);
      this.save?.field?.release?.();
      const field = InputState.new({ placeholder: planFilename(it.text), value: this.last.get(it.id) ?? planFilename(it.text) });
      this.save = { id: it.id, field, saving: false };
      field.focus();
    }
    v.debug?.mark();
    cx.notify();
  }

  cancelSave(cx) {
    if (this.save?.saving) return;
    this.save?.field?.release?.();
    this.save = null;
    this.v.composer?.focus();
    cx.notify();
  }

  submitSave(it, cx) {
    const s = this.save;
    if (!s || s.saving) return;
    const path = s.field.value().trim();
    if (!path) return this.v.flash("Enter a workspace path", cx);
    s.saving = true;
    this.last.set(it.id, path);
    cx.spawn(async (cx) => {
      try {
        const d = await this.v.req("save_plan", { item: it.id, path }, cx);
        this.status.set(it.id, `saved ${d.path}`);
        s.saving = false;
        if (this.save === s) this.cancelSave(cx);
        this.v.flash(`Plan saved to workspace: ${path}`, cx);
      } catch (e) {
        s.saving = false;
        this.v.flash(`Could not save plan: ${message(e)}`, cx);
      }
      this.v.debug?.mark();
      cx.notify();
    });
    cx.notify();
  }

  view(it, c) {
    const t = c.t;
    const text = it.text ?? "";
    const title = planTitle(text) ?? "Proposed plan";
    const canCollapse = text.length > 900 || text.split("\n").length > 20;
    const expanded = c.expanded.has(`plan:${it.id}`);
    const collapsed = canCollapse && !expanded;
    const body = collapsed ? collapsedPreview(text) : displayedPlan(text);
    const copied = c.copied(`plan:${it.id}`);
    const item = (id, label, fn, disabled = false) => h_flex().id(id).h(28).px(8).items_center().rounded(6).text_size(uiSize(c, 12.5))
      .text_color(disabled ? t.dim : t.foreground)
      .when(!disabled, (e) => e.cursor_pointer().hover((s) => s.bg(t.hover)).on_click(fn)).child(label);
    const menu = Popover.new(`plan-menu-${it.id}`).anchor("top_right").open(this.menu === it.id)
      .on_open_change((open, cx) => this.setMenu(it.id, open, cx))
      .trigger(h_flex().id(`plan-actions-${it.id}`).w(24).h(24).items_center().justify_center().rounded(6).border_1().border_color(t.input)
        .cursor_pointer().text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip("Plan actions").child(icon("more", 16)))
      .content(v_flex().w(200).p(4).gap(1).rounded(10).border_1().border_color(t.border).bg(t.popover).shadow_md()
        .child(item(`plan-copy-${it.id}`, copied ? "Copied!" : "Copy to clipboard", (_e, cx) => this.pick("copy", it, cx)))
        .child(item(`plan-download-${it.id}`, "Download as markdown", (_e, cx) => this.pick("download", it, cx)))
        .child(item(`plan-save-${it.id}`, "Save to workspace", (_e, cx) => this.pick("save", it, cx), !c.cwd || Boolean(this.save?.saving))));
    const head = h_flex().flex_wrap().gap(12).items_center()
      .child(h_flex().flex_1().min_w(0).gap(8).items_center()
        .child(div().flex_none().px(8).py(1).rounded(6).bg(t.raised).text_size(uiSize(c, 11.5)).font_medium().text_color(t.foreground).child("Plan"))
        .child(div().flex_1().min_w(0).truncate().text_size(uiSize(c, 14)).font_medium().text_color(t.foreground).tooltip(title).child(title)))
      .when(!it.streaming, (e) => e.child(menu));
    const marks = c.find?.(it.id);
    const id = `pp-${it.id}${collapsed ? "-c" : ""}`;
    const hiddenHeading = expanded && marks && text.slice(0, text.trimEnd().length - body.length)
      .toLowerCase().includes(marks.query.toLowerCase());
    const content = hiddenHeading ? text : body;
    const md = div().relative().mt(16).text_size(uiSize(c, 14)).line_height(uiSize(c, 22) + "px")
      .when(collapsed, (e) => e.max_h(416).overflow_hidden())
      .child(markdown(c.selId?.(it.id, id) ?? id, content || " ", c.selected?.(it), { marks,
        appearance: c.appearance, tasks: c.tasks, chunk: `plan:${it.id}`, owner: c.owner, t, onLink: c.openLink, onLinkMenu: c.openLinkMenu, headingOffset: 3,
      }))
      .when(collapsed, (e) => e.child(div().absolute().left(0).right(0).bottom(0).h(96).flex().flex_col()
        .child(fade(t.surface, 0, 0.8, 48))
        .child(fade(t.surface, 0.8, 0.95, 48))));
    const toggle = canCollapse ? h_flex().mt(16).justify_center()
      .child(h_flex().id(`plan-toggle-${it.id}`).h(28).px(12).items_center().rounded(7).border_1().border_color(t.input).cursor_pointer()
        .text_size(uiSize(c, 12.5)).text_color(t.foreground).hover((s) => s.bg(t.hover)).on_click((_e, cx) => c.toggle(`plan:${it.id}`, cx))
        .child(expanded ? "Collapse plan" : "Expand plan")) : null;
    return v_flex().id(`plan-${it.id}`).rounded(16).border_1().border_color(alpha(t.border, 0.8)).bg(alpha(t.surface, 0.7)).py(c.colW >= 640 ? 20 : 16).px(c.colW >= 640 ? 20 : 16)
      .child(head).child(md).children(toggle ? [toggle] : []);
  }

  saveForm(it, c) {
    const t = c.t;
    const s = this.save;
    const btn = (id, label, primary, fn) => h_flex().id(id).h(28).px(12).items_center().rounded(7).cursor_pointer()
      .border_1().border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised)
      .text_color(primary ? t.solid_foreground : t.foreground).text_size(uiSize(c, 12.5)).font_medium()
      .hover((x) => x.opacity(0.88)).on_click(fn).child(label);
    return v_flex().id("plan-save-panel").w_full().max_w(576).max_h(Math.max(140, c.viewH - 32)).overflow_y_scroll().p(20).gap(12).rounded(10).border_1().border_color(t.border).bg(t.popover)
      .child(div().text_size(uiSize(c, 13)).font_semibold().text_color(t.foreground).child("Save plan to workspace"))
      .child(h_flex().gap(4).flex_wrap().text_size(uiSize(c, 12)).text_color(t.muted).child("Enter a path relative to")
        .child(div().font_family(c.mono).text_color(t.foreground).child(c.cwd ?? "the workspace")).child("."))
      .child(div().text_size(uiSize(c, 12)).font_medium().text_color(t.foreground).child("Workspace path"))
      .child(div().id(`plan-path-${it.id}`).key_context("HerdrChatDialog")
        .on_action("herdrchat_dialog_enter", (_e, cx) => this.submitSave(it, cx))
        .on_action("herdrchat_dialog_escape", (_e, cx) => this.cancelSave(cx))
        .child(Input.new(s.field).h(30).px(8).rounded(7).border_1().border_color(t.input).bg(t.background).text_size(uiSize(c, 12.5))))
      .child(h_flex().gap(8).justify_end()
        .child(btn(`plan-save-cancel-${it.id}`, "Cancel", false, (_e, cx) => this.cancelSave(cx)))
        .child(btn(`plan-save-ok-${it.id}`, s.saving ? "Saving..." : "Save", true, (_e, cx) => this.submitSave(it, cx))));
  }

  dump() {
    return { menu: this.menu, save: this.save ? { id: this.save.id, value: this.save.field.value(), saving: this.save.saving } : null, status: Object.fromEntries(this.status) };
  }
}
