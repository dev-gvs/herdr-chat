// The review of an OpenSpec change behind a gate question (a questions dialog with `review`, host/specreview.ts):
// the change's files over the whole pane, comments on their sections, and the two decisions in a pinned footer.
// Neither decision has a key: Enter only ever types or answers a decision question.

import { uiSize } from "./appearance.js";
import { div } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle, TextareaState, Textarea } from "gpui-base";
import { alpha, glass, icon, plural } from "./util.js";
import { PLATFORM } from "./platform.js";
import { QuestionsForm } from "./questions.js";
import { proseBox } from "./cards.js";
import { diffView, markdown } from "./rich.js";
import { intraLineRanges } from "./diffmath.js";
import { DraftStore } from "./draftstore.js";

const GATE = { spec: "Spec review", plan: "Plan review", amend: "Spec amendment" };
const WHOLE = { file: null, key: "", heading: "", line: null };
const DELTA = /^(ADDED|MODIFIED|REMOVED|RENAMED) Requirements$/i;
const READING = 720; // the text's widest, layout px
const MARGIN = 28;
const RAIL = 212;
const RAIL_FROM = 900; // the pane width that has room for the outline
const same = (a, b) => a.file === b.file && a.key === b.key;

// "Requirement: X" and "Scenario: Y" as a kind and a name.
export function headingParts(s) {
  const m = /^(Requirement|Scenario):\s*(.+)$/i.exec(s.heading);
  return m ? { kind: m[1][0].toUpperCase() + m[1].slice(1).toLowerCase(), name: m[2] } : { kind: null, name: s.heading };
}

// A file as the title of its part: "Proposal", "shop/cart".
export function fileTitle(path) {
  const m = /^specs\/(.+)\/spec\.md$/.exec(path);
  if (m) return m[1];
  const name = path.replace(/\.md$/, "");
  return name[0].toUpperCase() + name.slice(1);
}

const STEP = /^\s*[-*]\s+\*\*(GIVEN|WHEN|THEN|AND|BUT)\*\*:?\s+(.*)$/i;

// A scenario's steps as { word, text }, or null when its body has anything else (it is drawn as markdown then).
export function scenarioSteps(body) {
  const steps = [];
  for (const l of body.split("\n")) {
    const m = STEP.exec(l);
    if (m) steps.push({ word: m[1].toUpperCase(), text: m[2] });
    else if (!l.trim()) continue;
    else if (steps.length && /^\s+[^\s\-*]/.test(l)) steps[steps.length - 1].text += ` ${l.trim()}`;
    else return null;
  }
  return steps.length ? steps : null;
}

// A changed section's diff as lines of text: { kind, word?, text, ranges? }, `ranges` the changed words. Null when it
// has code or a table.
export function diffRows(s) {
  const out = [];
  for (const l of s.diff ?? []) {
    const raw = (l.spans ?? []).map((x) => x.text ?? "").join("");
    if (/^\s*(```|~~~|\|)/.test(raw)) return null;
    if (l.kind === "hunk") { if (out.length) out.push({ kind: "hunk" }); continue; }
    if (!raw.trim()) continue;
    const heading = /^#{1,6}\s+(.*)$/.exec(raw);
    if (heading && l.kind === "ctx") continue;
    const step = STEP.exec(raw);
    out.push(step ? { kind: l.kind, word: step[1].toUpperCase(), text: step[2] } : { kind: l.kind, text: heading ? `**${headingParts({ heading: heading[1] }).name}**` : raw.trim() });
  }
  for (let i = 0; i < out.length; i++) {
    if (out[i].kind !== "del") continue;
    let a = i;
    while (out[a]?.kind === "del") a++;
    const dels = a - i;
    for (let k = 0; k < dels && out[a + k]?.kind === "add"; k++) {
      const r = intraLineRanges(out[i + k].text, out[a + k].text);
      if (r) { out[i + k].ranges = r.delRanges; out[a + k].ranges = r.addRanges; }
    }
    i = a - 1;
  }
  return out;
}

// The requirement a scenario is under, when "changes" shows the scenario without it.
export function orphanOf(row, rows, i) {
  if (headingParts(row.section).kind !== "Scenario") return null;
  const parent = row.section.path[row.section.path.length - 2];
  if (!parent) return null;
  for (let k = i - 1; k >= 0 && rows[k].kind === "section"; k--) {
    if (rows[k].section.path[rows[k].section.path.length - 1] === parent) return null;
    if (rows[k].section.path[rows[k].section.path.length - 2] === parent) return null;
  }
  return headingParts({ heading: parent }).name;
}

const outlined = (row, rows, i) => {
  const s = row.section;
  if (!s.level || DELTA.test(s.heading)) return false;
  return headingParts(s).kind === "Scenario" ? Boolean(orphanOf(row, rows, i)) : s.level <= 3;
};

// What the scroll area shows, in order: each file's header, then its sections. "changes" leaves the unchanged
// ones out.
export function reviewRows(review, mode) {
  const rows = [];
  for (const f of review?.files ?? []) {
    if (mode === "changes" && f.change === "same") continue;
    rows.push({ kind: "file", file: f });
    for (const s of f.sections) {
      if (mode === "changes" ? s.change !== "same" : s.change !== "removed") rows.push({ kind: "section", file: f, section: s });
    }
  }
  return rows;
}

const drafts = new DraftStore("review"); // by gate and change folder

export class SpecReviewPanel {
  // v: the view (main.js).
  constructor(v, cx) {
    this.v = v;
    this.focus = cx.focus_handle();
    this.scroll = ScrollHandle.new();
    this.railScroll = ScrollHandle.new();
    this.id = null;
    this.reset();
  }

  reset() {
    this.field?.release?.();
    this.form?.release();
    this.field = null;
    this.form = null;
    this.editing = null; // the target (file, key…) whose comment is being written
    this.comments = [];
    this.open = false;
    this.mode = null;
    this.at = 0;
    this.hover = null;
    this.heights = [];
    this.following = false;
    this.draftKey = null;
    this.draftSaved = null;
    this.sent = false;
  }

  dialog() {
    const d = this.v.visibleDialog();
    return d?.review && d.id === this.id ? d : null;
  }

  review() {
    return this.dialog()?.review ?? null;
  }

  shown() {
    return this.open && Boolean(this.dialog());
  }

  // Runs with the dialog on every state change (task or event context: fields are made here). True: it opened, or closed
  // while on screen, so the keyboard has to move.
  sync(dialog, cx) {
    const d = dialog?.review ? dialog : null;
    const moved = d ? d.id !== this.id : this.open;
    if ((d?.id ?? null) !== this.id) {
      if (this.sent && this.draftKey) drafts.put(this.draftKey, null);
      this.reset();
      this.id = d?.id ?? null;
      this.v.flashText = null; // an error of the review before it
      if (d) {
        this.open = true;
        this.scroll.scroll_to_item(0);
        const decisions = d.questions.slice(1);
        if (decisions.length) this.form = new QuestionsForm(decisions, { onChange: () => { this.saveDraft(); this.v.debug?.mark(); }, focusComposer: () => {} });
        for (const f of this.form?.others.values() ?? []) f.set_auto_grow(1, 6);
      }
    }
    if (d?.review.status === "ready" && !this.mode) {
      this.mode = this.hasChanges(d.review) ? "changes" : "full";
      const id = d.id;
      cx?.spawn(async (cx) => {
        const key = `${d.review.gate}:${d.review.dir}`;
        const saved = await drafts.get(key);
        if (this.id !== id) return;
        this.draftKey = key;
        if (saved) this.restoreDraft(saved);
        if (saved?.editing) this.v.focusInput();
        this.changed(cx);
      });
    }
    return moved;
  }

  restoreDraft(saved) {
    this.comments = [...(saved.comments ?? []).filter((x) => x?.text && !this.comments.some((y) => same(x, y))), ...this.comments];
    for (const q of this.form?.questions ?? []) {
      const labels = new Set((q.options ?? []).map((o) => o.label));
      const answer = saved.answers?.[q.question];
      for (const l of answer?.picked ?? []) if (labels.has(l)) this.form.picked.get(q.id).add(l);
      if (answer?.other) this.form.others.get(q.id)?.set_value(answer.other);
    }
    if (saved.editing && !this.editing) this.openEditor(saved.editing, saved.editing.text);
  }

  saveDraft() {
    if (!this.draftKey) return;
    this.sent = false;
    const answers = Object.fromEntries((this.form?.questions ?? []).map((q) => [q.question, { picked: [...this.form.picked.get(q.id)], other: this.form.otherText(q) }])
      .filter(([, x]) => x.picked.length || x.other));
    const editing = this.drafting() ? { ...this.editing, text: this.field.value() } : null;
    const draft = this.comments.length || editing || Object.keys(answers).length ? { comments: this.comments, editing, answers } : null;
    const text = JSON.stringify(draft);
    if (text === this.draftSaved) return;
    this.draftSaved = text;
    drafts.put(this.draftKey, draft);
  }

  hasChanges(r = this.review()) {
    return Boolean(r?.base) && r.files.some((f) => f.change !== "same");
  }

  // ---- acts -------------------------------------------------------------------------

  setOpen(open, cx) {
    this.open = open;
    if (open) this.focus.focus();
    else this.v.composer.focus();
    this.changed(cx);
  }

  setMode(mode, cx) {
    this.mode = mode;
    this.at = 0;
    this.heights = [];
    this.scroll.scroll_to_item(0);
    this.changed(cx);
  }

  changed(cx) {
    this.saveDraft();
    this.v.debug?.mark();
    cx?.notify();
  }

  go(i, cx) {
    const n = reviewRows(this.review(), this.mode).length + Number(Boolean(this.form));
    this.at = Math.max(0, Math.min(n - 1, i));
    // The handle scrolls as little as it can, so a jump down asks for the last row that still fits under the target.
    let to = this.at;
    const top = this.heights.slice(0, this.at).reduce((a, b) => a + (b ?? 0), 0);
    if (top > this.scroll.offset().y) for (let y = this.heights[to] ?? 0; to + 1 < n && (y += this.heights[to + 1] ?? Infinity) <= this.scroll.viewport_size().height;) to++;
    this.scroll.scroll_to_item(to);
    this.showInRail();
    this.changed(cx);
  }

  edit(target, cx) {
    if (this.busy()) return;
    this.keep();
    this.openEditor(target, this.comments.find((c) => same(c, target))?.text ?? "");
    this.field.focus();
    cx.timer?.after(0, () => this.field?.focus());
    this.changed(cx);
  }

  openEditor({ file, key, heading, line }, value) {
    this.editing = { file, key, heading, line };
    this.field = TextareaState.new({ placeholder: "What should change?", value });
    this.field.set_auto_grow(2, 10);
    this.field.on("change", (_e, cx) => this.changed(cx));
  }

  // The open editor's text becomes its section's comment; an emptied one deletes it.
  keep() {
    if (!this.editing) return;
    const text = this.field.value().trim();
    const at = this.comments.findIndex((c) => same(c, this.editing));
    if (!text) { if (at >= 0) this.comments.splice(at, 1); }
    else if (at >= 0) this.comments[at] = { ...this.comments[at], text };
    else this.comments.push({ ...this.editing, text });
    this.closeEditor();
  }

  closeEditor() {
    this.field?.release?.();
    this.field = null;
    this.editing = null;
  }

  finishEdit(save, cx) {
    if (save) this.keep(); else this.closeEditor();
    this.focus.focus();
    this.changed(cx);
  }

  remove(c, cx) {
    this.comments = this.comments.filter((x) => !same(x, c));
    this.changed(cx);
  }

  escape(cx) {
    if (this.editing) return this.finishEdit(false, cx);
    this.setOpen(false, cx);
  }

  busy() {
    return this.v.dialog.responding || this.v.conn.status !== "connected";
  }

  drafting() {
    return Boolean(this.field?.value().trim());
  }

  // Why Approve can't be pressed, or null.
  blocked() {
    const r = this.review();
    if (r?.status !== "ready") return "Nothing to approve yet";
    if (this.comments.length || this.drafting()) return "Send your comments with Request changes, or delete them";
    if (this.form && !this.form.answers()) return "Answer the decision questions first";
    if (this.busy()) return "Wait for the chat";
    return null;
  }

  approve(cx) {
    if (this.blocked()) return;
    this.sent = true;
    this.v.answer("review", { review: { action: "approve", revision: this.review().revision }, answers: this.form?.answers() ?? {} }, cx);
  }

  requestChanges(cx) {
    if (this.busy()) return;
    this.keep();
    if (!this.comments.length) return this.edit(WHOLE, cx);
    const answers = {};
    for (const q of this.form?.questions ?? []) {
      const picked = [...this.form.picked.get(q.id), this.form.otherText(q)].filter(Boolean);
      if (picked.length) answers[q.id] = q.multiSelect ? picked : picked[0];
    }
    // The text can have moved since a comment was written.
    const now = new Map((this.review().files ?? []).flatMap((file) => file.sections.map((section) => {
      const x = this.target({ file, section });
      return [`${x.file}\0${x.key}`, x];
    })));
    const comments = this.comments.map((x) => {
      const { file, heading, line } = now.get(`${x.file}\0${x.key}`) ?? x;
      return { file, heading, line, text: x.text };
    });
    this.saveDraft();
    this.sent = true;
    this.v.answer("review", { review: { action: "changes", comments }, answers }, cx);
  }

  // `chat.click:review:<what>`, for the tests: section targets by file and heading text.
  control(what, cx) {
    if (what === "open" || what === "hide") return this.setOpen(what === "open", cx);
    if (what === "full" || what === "changes") return this.setMode(what, cx);
    if (what === "approve") return this.approve(cx);
    if (what === "send") return this.requestChanges(cx);
    if (what === "decisions") return this.go(1e6, cx);
    if (what === "dismiss") return this.v.answer("cancel", null, cx);
    const pick = /^pick:(\d+):(\d+)$/.exec(what);
    if (pick) return this.form?.pick(+pick[1], +pick[2], cx);
    const m = /^(comment|go):([^:]+):(.*)$/.exec(what);
    const rows = reviewRows(this.review(), this.mode);
    const i = m ? rows.findIndex((r) => r.file.path === m[2] && (r.section?.heading ?? "") === m[3]) : -1;
    if (i < 0) return this.v.log(`review: nothing for ${what}`);
    if (m[1] === "go") return this.go(i, cx);
    this.go(i, cx);
    this.edit(this.target(rows[i]), cx);
  }

  target(row) {
    const s = row.section;
    return s ? { file: row.file.path, key: s.key, heading: `${s.change === "removed" ? "(removed) " : ""}${s.path.join(" > ")}`, line: s.change === "removed" ? null : s.line }
      : { file: row.file.path, key: "", heading: "", line: null };
  }

  // ---- view -------------------------------------------------------------------------

  // The card above the composer while the review is hidden: the way back, never a decision.
  card(d, t, c) {
    const n = this.comments.length;
    return h_flex().id("review-card").gap(8).pl(14).pr(8).py(8).items_center().rounded(14).border_1().border_color(alpha(t.blocked, 0.6)).bg(glass(t))
      .child(div().flex_1().min_w(0).truncate().text_size(uiSize(c, 13)).font_medium().child(d.title))
      .when(n > 0, (e) => e.child(div().text_size(uiSize(c, 12)).text_color(t.muted).child(plural(n, "comment"))))
      .child(this.button("review-dismiss", "Dismiss", t, c, { quiet: true, tip: "Close without a decision" }, (cx) => this.v.answer("cancel", null, cx)))
      .child(this.button("review-open", "Open review", t, c, { primary: true }, (cx) => this.setOpen(true, cx)));
  }

  button(id, label, t, c, { primary = false, quiet = false, off = null, tip = null, count = 0, small = false } = {}, fn) {
    return h_flex().id(id).flex_none().h(small ? 26 : 30).px(small ? 10 : quiet ? 10 : 14).gap(7).items_center().rounded(small ? 6 : 8).text_size(uiSize(c, small ? 12 : 13)).font_medium()
      .when(!quiet, (e) => e.border_1().border_color(primary ? t.solid : t.input))
      .bg(primary ? t.solid : alpha(t.background, 0)).text_color(primary ? t.solid_foreground : quiet ? t.muted : t.foreground)
      .when(Boolean(off ?? tip), (e) => e.tooltip(off ?? tip))
      .when(Boolean(off), (e) => e.opacity(0.4))
      .when(!off, (e) => e.cursor_pointer().hover((s) => (primary ? s.opacity(0.88) : s.bg(t.hover).text_color(t.foreground))).on_click((_e, cx) => fn(cx)))
      .child(label)
      .when(count > 0, (e) => e.child(div().min_w(18).h(18).px(5).rounded_full().flex().items_center().justify_center()
        .bg(alpha(primary ? t.solid_foreground : t.foreground, 0.14)).text_size(uiSize(c, 11)).child(String(count))));
  }

  view(t, c, height) {
    const d = this.dialog();
    const r = d.review;
    const paneW = this.v.width || READING;
    const rows = r.status === "ready" ? reviewRows(r, this.mode) : [];
    const rail = paneW >= RAIL_FROM && rows.length > 0;
    const width = Math.max(240, Math.min(READING, paneW - (rail ? RAIL : 0) - 2 * MARGIN));
    // MARGIN on both sides is part of each row: the change bar and the comment button are in it.
    const column = (el) => h_flex().w_full().justify_center().child(div().relative().w(width + 2 * MARGIN).min_w(0).px(MARGIN).child(el));
    const message = (title, text) => column(v_flex().pt(24).gap(6).child(div().text_size(uiSize(c, 15)).font_semibold().child(title))
      .child(div().text_size(uiSize(c, 13.5)).text_color(t.muted).child(text)));
    return v_flex().id("spec-review").absolute().top(0).bottom(0).left(0).right(0).bg(t.background).text_color(t.foreground)
      .track_focus(this.focus)
      .on_key_down((e, cx) => {
        const m = e.modifiers;
        if (this.editing || this.form?.otherFocus || m.control || m.platform || m.alt) return;
        const step = { down: 1, up: -1, pagedown: 5, pageup: -5, home: -1e6, end: 1e6 }[e.key];
        if (e.key === "escape") this.escape(cx);
        else if (step) this.go(this.at + step, cx);
        else return;
        cx.stop_propagation();
      })
      .child(this.header(d, r, t, c))
      .child(h_flex().flex_1().min_h(0).w_full().items_stretch()
        .children(rail ? [this.rail(rows, t, c)] : [])
        .child(v_flex().id("spec-review-scroll").flex_1().min_w(0).h_full().overflow_y_scroll().track_scroll(this.scroll).pb(56)
          .on_scroll_wheel((_e, cx) => this.follow(rows.length, cx))
          .when(r.status === "error", (e) => e.child(message("This change can't be shown", r.error)))
          .children(rows.map((row, i) => this.measured(i, column(row.kind === "file" ? this.fileHead(row, i, t, c) : this.section(row, i, rows, width, t, c)))))
          .children(this.form ? [this.measured(rows.length, column(this.decisions(t, c)))] : [])))
      .child(this.footer(d, t, c, height, rail, column));
  }

  // The rows' heights place a jump's target at the top and tell which row is being read.
  measured(i, el) {
    return div().id(`review-row-${i}`).flex_none().w_full().on_size_change((size) => { this.heights[i] = size.height; }).child(el);
  }

  showInRail() {
    const k = this.outline(reviewRows(this.review(), this.mode)).findIndex((x) => this.at >= x.i && this.at <= x.to);
    if (k >= 0) this.railScroll.scroll_to_item(k);
  }

  follow(n, cx) {
    if (this.following) return;
    this.following = true;
    cx.timer.after(60, (cx) => {
      this.following = false;
      if (!this.shown()) return;
      let y = 0, i = 0;
      const line = this.scroll.offset().y + 48;
      while (i < n - 1 && y + (this.heights[i] ?? 0) <= line) y += this.heights[i++] ?? 0;
      if (i === this.at) return;
      this.at = i;
      this.showInRail();
      this.changed(cx);
    });
  }

  header(d, r, t, c) {
    const ready = r.status === "ready";
    const since = r.base ? `${r.base.label}${r.base.at ? `, ${new Date(r.base.at).toLocaleString()}` : ""}` : null;
    const tab = (mode, label, tip) => h_flex().id(`review-${mode}`).h(22).px(10).items_center().rounded(6).cursor_pointer().text_size(uiSize(c, 12)).font_medium().tooltip(tip)
      .bg(alpha(t.foreground, this.mode === mode ? 0.1 : 0)).text_color(this.mode === mode ? t.foreground : t.muted)
      .hover((s) => s.text_color(t.foreground)).on_click((_e, cx) => this.setMode(mode, cx)).child(label);
    const note = (id, text, color) => h_flex().id(id).gap(8).items_start().px(16).pb(10).text_size(uiSize(c, 12.5)).text_color(t.foreground)
      .child(div().flex_none().pt(2).child(icon("triangle-alert", 13).text_color(color))).child(div().flex_1().min_w(0).child(text));
    return v_flex().flex_none().border_b_1().border_color(alpha(t.border, 0.7))
      .child(h_flex().h(44).pl(16).pr(10).gap(8).items_center()
        .child(div().id("review-title").min_w(0).truncate().text_size(uiSize(c, 13.5)).font_semibold().child(r.change ?? d.title)
          .when(ready, (e) => e.tooltip(`${r.branch ?? "detached HEAD"}\n${r.dir}`)))
        .child(div().flex_none().text_size(uiSize(c, 12.5)).text_color(t.muted).child(GATE[r.gate] ?? "Review"))
        .child(div().flex_1())
        .when(ready && Boolean(r.base) && !this.hasChanges(r), (e) => e.child(div().id("review-same").flex_none().text_size(uiSize(c, 12)).text_color(t.muted).tooltip(`Since ${since}`).child("No changes")))
        .when(ready && this.hasChanges(r), (e) => e.child(h_flex().flex_none().gap(2)
          .child(tab("changes", "Changes", `Since ${since}`)).child(tab("full", "Full text", "Everything, with the changes marked"))))
        .child(h_flex().id("review-hide").flex_none().size(26).items_center().justify_center().rounded(6).cursor_pointer().text_color(t.muted).tooltip("Back to chat (Esc)")
          .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => this.setOpen(false, cx)).child(icon("x", 14))))
      .when(Boolean(r.edited?.length), (e) => e.child(note("review-edited", `${r.edited.join(", ")} changed while you were reading, so it isn't approved yet.`, t.ansi1)))
      .children((r.warnings ?? []).map((w, i) => note(`review-warning-${i}`, w, t.ansi3)));
  }

  // The outline: files, then their requirements and main headings. An item covers the rows from `i` to `to`.
  outline(rows) {
    const items = [];
    rows.forEach((row, i) => {
      if (row.kind === "file") items.push({ i, file: true, label: fileTitle(row.file.path), to: i, commented: false });
      else if (outlined(row, rows, i)) items.push({ i, label: headingParts(row.section).name, change: this.mode === "full" ? row.section.change : null, to: i, commented: false });
      const item = items[items.length - 1];
      item.to = i;
      item.commented ||= this.comments.some((x) => same(x, this.target(row)));
    });
    if (this.form) items.push({ i: rows.length, file: true, label: "Decisions", to: rows.length, note: this.decided() });
    return items;
  }

  rail(rows, t, c) {
    const marks = { new: t.diffAdd ?? t.ansi2, removed: t.diffDelete ?? t.ansi1, changed: t.ansi3 };
    return v_flex().id("review-rail").flex_none().w(RAIL).h_full().overflow_y_scroll().track_scroll(this.railScroll).pl(8).pr(8).pt(16).pb(16).gap(1)
      .children(this.outline(rows).map((x, k) => {
        const active = this.at >= x.i && this.at <= x.to;
        return h_flex().id(`review-rail-${x.i}`).flex_none().h(26).pl(x.file ? 8 : 18).pr(8).gap(6).items_center().rounded(6).cursor_pointer()
          .when(x.file && k > 0, (e) => e.mt(14))
          .bg(alpha(t.foreground, active ? 0.07 : 0)).text_size(uiSize(c, 12.5)).text_color(active ? t.foreground : x.file ? alpha(t.foreground, 0.85) : t.muted)
          .when(x.file, (e) => e.font_medium())
          .hover((s) => s.text_color(t.foreground).bg(alpha(t.foreground, 0.05))).on_click((_e, cx) => this.go(x.i, cx))
          .child(div().flex_1().min_w(0).truncate().child(x.label))
          .when(Boolean(x.note), (e) => e.child(div().text_size(uiSize(c, 11.5)).text_color(t.muted).child(x.note)))
          .when(Boolean(marks[x.change]), (e) => e.child(div().flex_none().size(5).rounded_full().bg(marks[x.change])))
          .when(x.commented, (e) => e.child(icon("message", 11).text_color(t.accent)));
      }));
  }

  // A row's margins: the change bar on the left, the comment button on the right while the pointer is over the row.
  row(id, target, change, top, t, c, body) {
    const color = { new: t.diffAdd ?? t.ansi2, removed: t.diffDelete ?? t.ansi1, changed: t.ansi3 }[change];
    const has = this.comments.some((x) => same(x, target)) || (this.editing && same(this.editing, target));
    const on = this.hover === id && !has;
    return div().id(`review-${id}`).relative().mx(-MARGIN).px(MARGIN).pt(top)
      .on_hover((over, cx) => { if (over || this.hover === id) { this.hover = over ? id : null; cx.notify(); } })
      .when(Boolean(color), (e) => e.child(div().absolute().left(MARGIN - 14).top(top + 3).bottom(2).w(2).rounded_full().bg(color)))
      .child(body)
      .when(!has, (e) => e.child(h_flex().id(`review-add-${id}`).absolute().right(0).top(Math.max(0, top - 1)).size(24).items_center().justify_center().rounded(6)
        .cursor_pointer().text_color(t.muted).opacity(on ? 1 : 0).tooltip("Comment").hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => this.edit(target, cx)).child(icon("message", 14))));
  }

  fileHead(row, i, t, c) {
    const target = this.target(row);
    return this.row(`f${i}`, target, null, i ? 48 : 24, t, c, v_flex().gap(8)
      .child(div().id(`review-file-${i}`).text_size(uiSize(c, 20)).line_height(`${uiSize(c, 26)}px`).font_semibold().tooltip(row.file.path).child(fileTitle(row.file.path)))
      .children(this.thread(target, `f${i}`, t, c)));
  }

  section(row, i, rows, width, t, c) {
    const s = row.section;
    const target = this.target(row);
    const { kind, name } = headingParts(s);
    const scenario = kind === "Scenario";
    const diff = this.mode === "changes" && s.change === "changed";
    const before = rows[i - 1];
    const under = this.mode === "changes" ? orphanOf(row, rows, i) : null;
    const delta = DELTA.exec(s.heading);
    const top = before?.kind === "file" ? 16 : before && DELTA.test(before.section.heading) ? 10 : scenario && !under ? 18 : s.level === 0 ? 8 : s.level > 2 && !kind ? 20 : 30;
    const word = { new: "New", removed: "Removed" }[s.change];
    const heading = delta
      ? div().text_size(uiSize(c, 12)).font_medium().text_color(t.muted).child(`${delta[1][0].toUpperCase()}${delta[1].slice(1).toLowerCase()} requirements`)
      : div().flex_1().min_w(0).text_size(uiSize(c, scenario ? 14 : kind || s.level < 3 ? 16 : 14)).font_semibold()
        .text_color(scenario ? alpha(t.foreground, 0.85) : t.foreground).child(name);
    return this.row(`s${i}`, target, s.change, top, t, c, v_flex().gap(scenario ? 6 : 8)
      .children(under ? [div().text_size(uiSize(c, 12)).text_color(t.muted).child(under)] : [])
      .when(s.level > 0, (e) => e.child(h_flex().gap(8).items_center().child(heading)
        .when(Boolean(word), (b) => b.child(div().flex_none().text_size(uiSize(c, 12)).text_color(t.muted).child(word)))))
      .children(diff ? [this.changes(row, i, width, t, c)] : s.body.trim() ? [div().when(s.change === "removed", (e) => e.opacity(0.6)).child(this.body(row, i, t, c))] : [])
      .children(this.thread(target, `s${i}`, t, c)));
  }

  body(row, i, t, c) {
    const id = `${row.file.path}-${i}`;
    const steps = headingParts(row.section).kind === "Scenario" ? scenarioSteps(row.section.body) : null;
    if (!steps) return this.prose(id, row.section.body, t, c);
    return v_flex().gap(4).children(steps.map((x, k) => this.step(x.word, this.prose(`${id}-${k}`, x.text, t, c), t, c)));
  }

  step(word, text, t, c) {
    return h_flex().items_start().line_height(`${uiSize(c, 22.75)}px`)
      .child(div().flex_none().w(uiSize(c, 52)).text_size(uiSize(c, 13)).text_color(t.muted).child(word[0] + word.slice(1).toLowerCase()))
      .child(div().flex_1().min_w(0).child(text));
  }

  // A changed section reads as its text with the changed lines tinted. Code and tables need their lines together,
  // so they are drawn as a plain diff.
  changes(row, i, width, t, c) {
    const lines = diffRows(row.section);
    if (!lines) return diffView(`review-${i}`, row.section.diff ?? [], c, { cap: 5000, wrap: true, cols: Math.floor((width - 110) / 7.3) });
    const add = t.diffAdd ?? t.ansi2, del = t.diffDelete ?? t.ansi1;
    return v_flex().children(lines.map((l, k) => {
      if (l.kind === "hunk") return div().h(14).text_size(uiSize(c, 12)).text_color(t.dim).child("⋯");
      const color = l.kind === "add" ? add : l.kind === "del" ? del : null;
      const text = this.prose(`${row.file.path}-${i}-d${k}`, l.text, t, c, color && l.ranges ? { ranges: l.ranges, color: alpha(color, 0.32) } : null);
      return h_flex().items_start().px(6).mx(-6).py(2).when(Boolean(color), (e) => e.bg(alpha(color, 0.1)))
        .child(div().flex_none().w(16).line_height(`${uiSize(c, 22.75)}px`).text_size(uiSize(c, 13)).text_color(color ?? t.dim).child(l.kind === "add" ? "+" : l.kind === "del" ? "−" : ""))
        .child(div().flex_1().min_w(0).child(l.word ? this.step(l.word, text, t, c) : text));
    }));
  }

  prose(id, text, t, c, marked = null) {
    const marks = marked && { apply: (el) => marked.ranges.reduce((e, r) => (typeof e.highlight_range === "function" ? e.highlight_range(r.start, r.end, marked.color) : e), el) };
    return proseBox(c).min_w(0).child(markdown(`review-md-${this.id}-${this.mode}-${id}`, text, null, { appearance: c.appearance, t, linkify: false, onLink: c.openLink, marks }));
  }

  decided() {
    const qs = this.form.questions;
    return `${qs.filter((q) => this.form.answered(q)).length}/${qs.length}`;
  }

  // The other questions of the same call (decisions, consent), after the text they are about.
  decisions(t, c) {
    const f = this.form;
    return v_flex().id("review-decisions").pt(48).gap(24)
      .child(div().text_size(uiSize(c, 20)).line_height(`${uiSize(c, 26)}px`).font_semibold().child("Decisions"))
      .children(f.questions.map((q, qi) => v_flex().gap(4)
        .child(div().pb(4).text_size(uiSize(c, 14)).font_semibold().child(q.question))
        .children((q.options ?? []).map((o, i) => this.option(q, qi, o, i, t, c)))
        .when(f.others.has(q.id), (e) => e.child(div().pt(4).id(`review-other-${q.id}`).key_context("HerdrChatEditor")
          .on_action("herdrchat_dialog_enter", (_e, cx) => { this.focus.focus(); this.changed(cx); })
          .on_action("herdrchat_dialog_escape", (_e, cx) => { this.focus.focus(); this.changed(cx); })
          .child(Textarea.new(f.others.get(q.id)).w_full().px(12).py(7).rounded(8).border_1().border_color(f.otherFocus === q.id ? t.accent : t.input).bg(alpha(t.background, 0)).text_size(uiSize(c, 13.5)))))));
  }

  option(q, qi, o, i, t, c) {
    const on = this.form.picked.get(q.id).has(o.label);
    const mark = div().flex_none().mt(3).size(16).border_1().border_color(on ? t.accent : alpha(t.foreground, 0.4)).when(on, (e) => e.bg(t.accent)).flex().items_center().justify_center();
    const ink = t.accent_foreground ?? t.background;
    return h_flex().id(`review-option-${q.id}-${i}`).mx(-8).px(8).py(6).gap(10).items_start().rounded(8).cursor_pointer().bg(alpha(t.foreground, on ? 0.06 : 0)).hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { if (!this.busy()) { this.form.pick(qi, i); this.changed(cx); } })
      .child(q.multiSelect ? mark.rounded(4).when(on, (e) => e.child(icon("check", 10).text_color(ink))) : mark.rounded_full().when(on, (e) => e.child(div().size(6).rounded_full().bg(ink))))
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(div().text_size(uiSize(c, 14)).child(o.label))
        .when(Boolean(o.description), (e) => e.child(div().text_size(uiSize(c, 12.5)).text_color(t.muted).child(o.description)))
        .when(Boolean(o.preview), (e) => e.child(div().pt(4).child(this.prose(`option-${q.id}-${i}`, o.preview, t, c)))));
  }

  // A target's comment, or its open editor.
  thread(target, id, t, c) {
    if (this.editing && same(this.editing, target)) return [this.editor(t, c)];
    const saved = this.comments.find((x) => same(x, target));
    return saved ? [this.comment(saved, id, t, c)] : [];
  }

  comment(x, id, t, c, label = null) {
    return h_flex().id(`review-note-${id}`).gap(8).items_start().pl(12).pr(6).py(7).rounded(8).bg(alpha(t.accent, 0.1))
      .child(v_flex().id(`review-note-edit-${id}`).flex_1().min_w(0).gap(2).cursor_pointer().on_click((_e, cx) => this.edit(x, cx))
        .when(Boolean(label), (e) => e.child(div().text_size(uiSize(c, 12)).text_color(t.muted).child(label)))
        .children(x.text.split("\n").map((l) => div().min_h(20).text_size(uiSize(c, 13.5)).child(l))))
      .child(h_flex().id(`review-note-x-${id}`).flex_none().size(22).items_center().justify_center().rounded(6).cursor_pointer().text_color(t.dim).tooltip("Delete comment")
        .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => this.remove(x, cx)).child(icon("x", 12)));
  }

  editor(t, c) {
    return v_flex().id("review-editor").rounded(10).border_1().border_color(alpha(t.accent, 0.7)).bg(t.surface).key_context("HerdrChatEditor")
      .on_action("herdrchat_dialog_enter", (_e, cx) => this.finishEdit(true, cx))
      .on_action("herdrchat_dialog_escape", (_e, cx) => this.finishEdit(false, cx))
      .child(Textarea.new(this.field).w_full().px(12).pt(9).pb(2).bg(alpha(t.background, 0)).text_size(uiSize(c, 13.5)))
      .child(h_flex().px(8).pb(8).gap(4).items_center().justify_end()
        .child(this.button("review-comment-cancel", "Cancel", t, c, { quiet: true, small: true, tip: "Esc" }, (cx) => this.finishEdit(false, cx)))
        .child(this.button("review-comment-save", "Comment", t, c, { primary: true, small: true, tip: `${PLATFORM.mac ? "⌘" : "Ctrl+"}Enter`, off: this.drafting() ? null : "Write a comment first" }, (cx) => this.finishEdit(true, cx))));
  }

  footer(d, t, c, height, rail, column) {
    const n = this.comments.length;
    const shownKeys = reviewRows(this.review(), this.mode).map((row) => this.target(row));
    // Comments with no row on screen: on the whole change, or on a section this mode or the new text doesn't have.
    const loose = this.comments.filter((x) => !(this.editing && same(this.editing, x)) && !shownKeys.some((k) => same(k, x)));
    const looseEditor = this.editing && !shownKeys.some((k) => same(k, this.editing));
    const flash = this.review().edited?.length ? null : this.v.flashText?.text.replace(/^dialog_answer: /, "") ?? null;
    const left = this.form ? this.form.questions.filter((q) => !this.form.answered(q)).length : 0;
    const talking = n > 0 || this.drafting();
    return h_flex().id("review-footer").flex_none().w_full().py(12).border_t_1().border_color(alpha(t.border, 0.7))
      .children(rail ? [div().flex_none().w(RAIL)] : [])
      .child(v_flex().flex_1().min_w(0).gap(10)
        .when(loose.length > 0 || looseEditor, (e) => e.child(column(v_flex().id("review-loose").gap(6).max_h(Math.max(140, height * 0.3)).overflow_y_scroll()
          .children(loose.map((x, i) => this.comment(x, `l${i}`, t, c, x.file ? `${fileTitle(x.file)}${x.heading ? ` · ${headingParts({ heading: x.heading.split(" > ").pop() }).name}` : ""}` : "Whole change")))
          .children(looseEditor ? [this.editor(t, c)] : []))))
        // The decisions are on the left: the app's toasts cover the window's bottom right corner.
        .child(column(h_flex().gap(8).items_center()
          .child(this.button("review-approve", d.questions[0]?.options?.[0]?.label ?? "Approve", t, c, { primary: !talking, off: this.blocked() }, (cx) => this.approve(cx)))
          .child(this.button("review-changes", "Request changes", t, c, { primary: talking, count: n, off: this.busy() ? "Wait for the chat" : null }, (cx) => this.requestChanges(cx)))
          .child(div().flex_1())
          .when(Boolean(flash), (e) => e.child(div().id("review-flash").min_w(0).truncate().text_size(uiSize(c, 12.5)).text_color(t.blocked).tooltip(flash).child(flash)))
          .when(!flash && left > 0, (e) => e.child(this.button("review-left", `${plural(left, "decision")} left`, t, c, { quiet: true }, (cx) => this.go(1e6, cx)))))));
  }

  dump() {
    const d = this.dialog();
    if (!d) return null;
    const r = d.review;
    return {
      open: this.open, status: r.status, error: r.error ?? null, gate: r.gate ?? null, change: r.change ?? null, dir: r.dir ?? null, branch: r.branch ?? null, mode: this.mode,
      base: r.base ?? null, warnings: r.warnings ?? [], edited: r.edited ?? [], focused: this.focus.is_focused(),
      rows: r.status === "ready" ? reviewRows(r, this.mode).map((x) => (x.section ? `${x.file.path} · ${x.section.heading} · ${x.section.change}` : `${x.file.path} · ${x.file.change}`)) : [],
      comments: this.comments, editing: this.editing ? { ...this.editing, text: this.field.value() } : null, blocked: this.blocked(),
      decisions: this.form?.debugState() ?? null, scroll: this.scroll.offset?.() ?? null,
    };
  }
}
