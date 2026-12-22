// The review of an OpenSpec change behind a gate question (a questions dialog with `review`, host/specreview.ts).
// The change's files are rows at the end of the conversation, drawn as one card like a proposed plan's, with
// comments on their sections. The decisions are in a card above the composer, and what the composer sends
// meanwhile is a comment on the whole change. No key approves.

import { uiSize } from "./appearance.js";
import { div } from "gpui-kit";
import { v_flex, h_flex, Popover, TextareaState, Textarea } from "gpui-base";
import { alertGlass, alpha, icon, plural } from "./util.js";
import { PLATFORM } from "./platform.js";
import { QuestionsForm } from "./questions.js";
import { proseBox } from "./cards.js";
import { diffView, markdown } from "./rich.js";
import { intraLineRanges } from "./diffmath.js";
import { DraftStore } from "./draftstore.js";

const GATE = { spec: ["Spec", "Spec review"], plan: ["Plan", "Plan review"], amend: ["Amendment", "Spec amendment"] };
const TOP = 12; // the card's top border is this far under its first row's top: clear of the timeline's fade
const READ_AT = 72; // the row this far under the timeline's top is the one being read
const DELTA = /^(ADDED|MODIFIED|REMOVED|RENAMED) Requirements$/i;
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

const sourceName = (from) => (!from ? "nothing" : from.kind === "spec" ? "the current spec" : from.name);

const outlined = (row, rows, i) => {
  const s = row.section;
  if (!s.level || DELTA.test(s.heading)) return false;
  return headingParts(s).kind === "Scenario" ? Boolean(orphanOf(row, rows, i)) : s.level <= 3;
};

// About how tall a section is, layout px, until it is drawn once.
const guess = (row, perLine) => {
  const text = row.section?.body ?? "";
  return 56 + 24 * text.split("\n").reduce((n, l) => n + Math.ceil(l.length / perLine), 0);
};

const at = (file, s) => `${file.path}\0${s.key}`;

// The text, in order: each file's header, then its sections. "changes" leaves the unchanged ones out. In "full" a
// modified requirement is its difference from the text it replaces (`row.against`), unless `whole` has it.
export function reviewRows(review, mode, whole = new Set()) {
  const rows = [];
  for (const f of review?.files ?? []) {
    if (mode === "changes" && f.change === "same") continue;
    rows.push({ kind: "file", file: f });
    let covered = 0; // the next sections that a modified requirement's rows already show
    for (const s of f.sections) {
      if (mode === "changes" ? s.change === "same" : s.change === "removed" || covered-- > 0) continue;
      covered = 0;
      const parts = mode === "full" && !whole.has(at(f, s)) ? s.replaces?.sections ?? [] : [];
      if (!parts.length) { rows.push({ kind: "section", file: f, section: s, replaces: mode === "full" ? s.replaces : null }); continue; }
      parts.forEach((p, i) => { if (!i || p.change !== "same") rows.push({ kind: "section", file: f, section: p, against: true, replaces: i ? null : s.replaces }); });
      covered = parts.filter((p) => p.change !== "removed").length - 1;
    }
  }
  return rows;
}

const drafts = new DraftStore("review"); // by gate and change folder

export class SpecReviewPanel {
  // v: the view (main.js).
  constructor(v) {
    this.v = v;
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
    this.mode = null;
    this.whole = new Set(); // the modified requirements shown as their full text
    this.list = []; // the rows on screen order (rows())
    this.above = null; // how many rows of the conversation are above them
    this.outlineOpen = false;
    this.hover = null;
    this.before = ""; // the composer's text when the review came
    this.draftKey = null;
    this.draftSaved = null;
    this.sent = false;
    this.said = false; // the composer's text went with it
  }

  dialog() {
    const d = this.v.visibleDialog();
    return d?.review && d.id === this.id ? d : null;
  }

  review() {
    return this.dialog()?.review ?? null;
  }

  // The review has the keyboard: a comment or a decision's own answer is being typed.
  typing() {
    return Boolean(this.dialog() && (this.field || this.form?.otherFocus));
  }

  // Runs with the dialog on every state change (task or event context: fields are made here). True: a review came or
  // went, so the keyboard may have to move.
  sync(dialog, cx) {
    const d = dialog?.review ? dialog : null;
    const moved = (d?.id ?? null) !== this.id;
    if (moved) {
      if (this.sent) {
        if (this.draftKey) drafts.put(this.draftKey, null);
        if (this.said) { this.v.quotes.clear(); this.v.composer.clear(); }
      }
      if (this.id) this.v.timeline.toBottom();
      this.reset();
      this.id = d?.id ?? null;
      this.v.flashText = null; // an error of the review before it
      if (d) {
        this.before = this.v.composer.value;
        const decisions = d.questions.slice(1);
        if (decisions.length) this.form = new QuestionsForm(decisions, { onChange: () => { this.saveDraft(); this.v.debug?.mark(); }, focusComposer: () => {} });
        for (const f of this.form?.others.values() ?? []) f.set_auto_grow(1, 6);
      }
    }
    if (d?.review.status === "ready" && !this.mode) {
      this.mode = this.hasChanges(d.review) ? "changes" : "full";
      this.v.timeline.reveal(this.rowId("head"), 0, 0);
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

  setMode(mode, cx) {
    this.mode = mode;
    this.v.timeline.reveal(this.rowId("head"), 0, 0);
    this.changed(cx);
  }

  toggleWhole(row, cx) {
    const k = at(row.file, row.section);
    if (!this.whole.delete(k)) this.whole.add(k);
    this.changed(cx);
  }

  changed(cx) {
    this.saveDraft();
    this.v.debug?.mark();
    cx?.notify();
  }

  // To row i of the text; past its end, to the decisions.
  go(i, cx) {
    this.outlineOpen = false;
    const row = this.texts()[i];
    this.v.timeline.reveal(row ? this.rowId(i) : this.rowId("decisions"), 0, i ? -4 : 0);
    // The timeline settles after a few frames, and the card says what is being read.
    cx?.timer?.after(60, (cx) => this.changed(cx));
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
    this.v.composer.focus();
    this.changed(cx);
  }

  remove(c, cx) {
    this.comments = this.comments.filter((x) => !same(x, c));
    this.changed(cx);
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

  // The composer has something about the change. A draft from before the review is not about it.
  noted() {
    const c = this.v.composer;
    return Boolean(c.chips.length || (c.value.trim() && c.value !== this.before));
  }

  requestChanges(cx) {
    if (this.busy()) return;
    this.keep();
    if (this.noted()) return this.v.send(cx);
    if (this.comments.length) return this.send("", [], cx);
    this.v.composer.focus();
    this.v.flash("Say what should change, here or on a section", cx);
  }

  // Sends the comments back, with the composer's text as one on the whole change.
  send(text, files, cx) {
    if (this.busy()) return;
    this.keep();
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
    const whole = [text, ...files.map((f) => `@${JSON.stringify(f)}`)].filter(Boolean).join("\n");
    if (whole) comments.push({ file: null, heading: "", line: null, text: whole });
    this.saveDraft();
    this.sent = true;
    this.said = Boolean(whole);
    this.v.answer("review", { review: { action: "changes", comments }, answers }, cx);
  }

  // The host refused the answer: everything is still here to send again.
  failed() {
    this.sent = this.said = false;
  }

  // `chat.click:review:<what>`, for the tests: section targets by file and heading text.
  control(what, cx) {
    if (what === "full" || what === "changes") return this.setMode(what, cx);
    if (what === "approve") return this.approve(cx);
    if (what === "send") return this.requestChanges(cx);
    if (what === "outline") { this.outlineOpen = !this.outlineOpen; return this.changed(cx); }
    if (what === "decisions") return this.go(1e6, cx);
    if (what === "dismiss") return this.v.answer("cancel", null, cx);
    const pick = /^pick:(\d+):(\d+)$/.exec(what);
    if (pick) return this.form?.pick(+pick[1], +pick[2], cx);
    const m = /^(comment|go|whole):([^:]+):(.*)$/.exec(what);
    const rows = this.texts();
    const i = m ? rows.findIndex((r) => r.file.path === m[2] && (r.section?.heading ?? "") === m[3]) : -1;
    if (i < 0) return this.v.log(`review: nothing for ${what}`);
    if (m[1] === "go") return this.go(i, cx);
    if (m[1] === "whole") return this.toggleWhole(rows[i], cx);
    this.go(i, cx);
    this.edit(this.target(rows[i]), cx);
  }

  target(row) {
    const s = row.section;
    return s ? { file: row.file.path, key: s.key, heading: `${s.change === "removed" ? "(removed) " : ""}${s.path.join(" > ")}`, line: s.change === "removed" ? null : s.line }
      : { file: row.file.path, key: "", heading: "", line: null };
  }

  // ---- view -------------------------------------------------------------------------

  texts() {
    const r = this.review();
    return r?.status === "ready" ? reviewRows(r, this.mode, this.whole) : [];
  }

  rowId(k) {
    return `review:${this.id}:${this.mode}:${k}`;
  }

  // The review as rows of the timeline, `above` the conversation's before them.
  rows(above, c) {
    const d = this.dialog();
    if (!d) return [];
    if (this.above !== null && this.above !== above) this.v.timeline.prepended();
    this.above = above;
    const texts = this.texts();
    const perLine = Math.max(20, (c.colW - 2 * this.pad(c)) / 7.2);
    this.list = [
      { part: "head", id: this.rowId("head") },
      ...texts.map((row, i) => ({ part: "text", id: this.rowId(i), row, i, est: guess(row, perLine) })),
      ...(this.loose(texts).length ? [{ part: "loose", id: this.rowId("loose") }] : []),
      ...(this.form && texts.length ? [{ part: "decisions", id: this.rowId("decisions"), est: 200 }] : []),
    ].map((x) => ({ ...x, kind: "review" }));
    this.list[this.list.length - 1].last = true;
    this.shownTexts = texts;
    return this.list;
  }

  // The card's side padding: the change bar and the comment button are in it.
  pad(c) {
    return c.colW >= 640 ? 32 : 26;
  }

  // One row of the card: the rows touch, so each draws its part of the border.
  rowView(x, t, c) {
    const d = this.dialog();
    if (!d) return div();
    const first = x.part === "head";
    const body = first ? this.head(d, t, c) : x.part === "text" ? this.text(x, t, c) : x.part === "loose" ? this.looseNotes(t, c) : this.decisions(t, c);
    return div().when(first, (e) => e.pt(TOP)).child(div().w_full().px(this.pad(c)).bg(alpha(t.surface, 0.7)).border_color(alpha(t.border, 0.8)).border_l_1().border_r_1()
      .when(first, (e) => e.border_t_1().rounded_t(16)).when(Boolean(x.last), (e) => e.border_b_1().rounded_b(16).pb(28))
      .child(body));
  }

  text({ row, i }, t, c) {
    return row.kind === "file" ? this.fileHead(row, i, t, c) : this.section(row, i, this.shownTexts, c.colW - 2 * this.pad(c), t, c);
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

  head(d, t, c) {
    const r = d.review;
    const ready = r.status === "ready";
    const since = r.base ? `${r.base.label}${r.base.at ? `, ${new Date(r.base.at).toLocaleString()}` : ""}` : null;
    const tab = (mode, label, tip) => h_flex().id(`review-${mode}`).h(24).px(10).items_center().rounded(6).cursor_pointer().text_size(uiSize(c, 12)).font_medium().tooltip(tip)
      .bg(alpha(t.foreground, this.mode === mode ? 0.1 : 0)).text_color(this.mode === mode ? t.foreground : t.muted)
      .hover((s) => s.text_color(t.foreground)).on_click((_e, cx) => this.setMode(mode, cx)).child(label);
    return v_flex().id("review-head").pt(16).gap(12)
      .child(h_flex().gap(8).items_center().min_h(24)
        .child(div().flex_none().px(8).py(1).rounded(6).bg(t.raised).text_size(uiSize(c, 11.5)).font_medium().child((GATE[r.gate] ?? ["Review"])[0]))
        .child(div().id("review-title").flex_1().min_w(0).truncate().text_size(uiSize(c, 14)).font_medium().child(r.change ?? d.title)
          .when(ready, (e) => e.tooltip(`${r.branch ?? "detached HEAD"}\n${r.dir}`)))
        .when(ready && Boolean(r.base) && !this.hasChanges(r), (e) => e.child(div().id("review-same").flex_none().text_size(uiSize(c, 12)).text_color(t.muted).tooltip(`Since ${since}`).child("No changes")))
        .when(ready && this.hasChanges(r), (e) => e.child(h_flex().flex_none().gap(2)
          .child(tab("changes", "Changes", `Since ${since}`)).child(tab("full", "All", "The whole change, with what is new since then marked")))))
      .children((r.warnings ?? []).map((w, i) => this.note(`review-warning-${i}`, w, t.ansi3, t, c)))
      .when(r.status === "error", (e) => e.child(this.note("review-error", r.error, t.ansi1, t, c)));
  }

  note(id, text, color, t, c) {
    return h_flex().id(id).gap(8).items_start().text_size(uiSize(c, 12.5)).text_color(t.foreground)
      .child(div().flex_none().pt(2).child(icon("alert", 13).text_color(color))).child(div().flex_1().min_w(0).child(text));
  }

  // The row being read, by the timeline's last layout.
  reading() {
    const { laid, top } = this.v.timeline;
    let at = 0;
    laid?.items.forEach((x, k) => {
      if (x.kind !== "review" || laid.offs[k] > top + READ_AT) return;
      if (x.part === "text") at = x.i;
      else if (x.part === "decisions") at = this.shownTexts.length;
    });
    return at;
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

  contents(rows, at, t, c) {
    const marks = { new: t.diffAdd ?? t.ansi2, removed: t.diffDelete ?? t.ansi1, changed: t.ansi3 };
    const file = at >= rows.length ? "Decisions" : fileTitle(rows[at].file.path);
    const list = () => v_flex().id("review-outline").w(Math.min(320, c.colW - 24)).max_h(Math.max(160, Math.min(440, this.v.timeline.viewH - 180))).overflow_y_scroll()
      .p(6).gap(1).rounded(12).border_1().border_color(t.border).bg(t.popover).shadow_lg()
      .children(this.outline(rows).map((x, k) => {
        const active = at >= x.i && at <= x.to;
        return h_flex().id(`review-outline-${x.i}`).flex_none().h(28).pl(x.file ? 8 : 20).pr(8).gap(6).items_center().rounded(6).cursor_pointer()
          .when(x.file && k > 0, (e) => e.mt(6))
          .bg(alpha(t.foreground, active ? 0.07 : 0)).text_size(uiSize(c, 12.5)).text_color(active || x.file ? t.foreground : t.muted)
          .when(x.file, (e) => e.font_medium())
          .hover((s) => s.text_color(t.foreground).bg(t.hover)).on_click((_e, cx) => this.go(x.i, cx))
          .child(div().flex_1().min_w(0).truncate().child(x.label))
          .when(Boolean(x.note), (e) => e.child(div().text_size(uiSize(c, 11.5)).text_color(t.muted).child(x.note)))
          .when(Boolean(marks[x.change]), (e) => e.child(div().flex_none().size(5).rounded_full().bg(marks[x.change])))
          .when(x.commented, (e) => e.child(icon("message", 11).text_color(t.accent)));
      }));
    return Popover.new("review-contents").anchor("bottom_left").open(this.outlineOpen)
      .on_open_change((on, cx) => { this.outlineOpen = on; this.changed(cx); })
      .trigger(h_flex().id("review-contents-button").min_w(0).h(28).px(8).gap(5).items_center().rounded(7).cursor_pointer().text_size(uiSize(c, 12.5)).text_color(t.muted)
        .bg(alpha(t.foreground, this.outlineOpen ? 0.08 : 0)).tooltip("Contents").hover((s) => s.bg(t.hover).text_color(t.foreground))
        .child(div().min_w(0).truncate().child(file)).child(icon("chevron-down", 12)))
      .content(this.outlineOpen ? list() : div());
  }

  // A section in its margins: the change bar on the left, the comment button on the right while the pointer is over it.
  row(id, target, change, top, t, c, body) {
    const color = { new: t.diffAdd ?? t.ansi2, removed: t.diffDelete ?? t.ansi1, changed: t.ansi3 }[change];
    const has = this.comments.some((x) => same(x, target)) || (this.editing && same(this.editing, target));
    const on = this.hover === id && !has;
    const pad = this.pad(c);
    return div().id(`review-${id}`).relative().mx(-pad).px(pad).pt(top)
      .on_hover((over, cx) => { if (over || this.hover === id) { this.hover = over ? id : null; cx.notify(); } })
      .when(Boolean(color), (e) => e.child(div().absolute().left(pad - 14).top(top + 3).bottom(2).w(2).rounded_full().bg(color)))
      .child(body)
      .when(!has, (e) => e.child(h_flex().id(`review-add-${id}`).absolute().right(2).top(Math.max(0, top - 1)).size(24).items_center().justify_center().rounded(6)
        .cursor_pointer().text_color(t.muted).opacity(on ? 1 : 0).tooltip("Comment").hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => this.edit(target, cx)).child(icon("message", 14))));
  }

  fileHead(row, i, t, c) {
    const target = this.target(row);
    return this.row(`f${i}`, target, null, i ? 44 : 20, t, c, v_flex().gap(8)
      .child(div().id(`review-file-${i}`).text_size(uiSize(c, 20)).line_height(`${uiSize(c, 26)}px`).font_semibold().tooltip(row.file.path).child(fileTitle(row.file.path)))
      .children(this.thread(target, `f${i}`, t, c)));
  }

  section(row, i, rows, width, t, c) {
    const s = row.section;
    const target = this.target(row);
    const { kind, name } = headingParts(s);
    const scenario = kind === "Scenario";
    const diff = (this.mode === "changes" || row.against) && s.change === "changed";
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
      .children(row.replaces ? [this.replaced(row, i, t, c)] : [])
      .children(diff ? [this.changes(row, i, width, t, c)] : s.body.trim() ? [div().when(s.change === "removed", (e) => e.opacity(0.6)).child(this.body(row, i, t, c))] : [])
      .children(this.thread(target, `s${i}`, t, c)));
  }

  // Under a modified requirement: what it is compared with, and the way to its full text.
  replaced(row, i, t, c) {
    const { from, also, sections } = row.replaces;
    const kept = sections.filter((s) => s.change === "same" && headingParts(s).kind === "Scenario").length;
    const line = !from ? "No earlier text found"
      : !row.against ? "Full text"
      : [sections.every((s) => s.change === "same") ? `Same as ${sourceName(from)}` : `Compared with ${sourceName(from)}`, ...(kept ? [`${plural(kept, "unchanged scenario")} hidden`] : [])].join(" · ");
    return v_flex().gap(4).text_size(uiSize(c, 12)).text_color(t.muted)
      .child(h_flex().gap(10).items_center()
        .child(div().id(`review-from-${i}`).min_w(0).truncate().when(!from, (e) => e.text_color(t.ansi3)).tooltip(from ? line : "Neither openspec/specs nor another active change has this requirement").child(line))
        .when(Boolean(from), (e) => e.child(div().id(`review-whole-${i}`).flex_none().cursor_pointer().text_color(t.foreground).hover((s) => s.underline())
          .on_click((_e, cx) => this.toggleWhole(row, cx)).child(row.against ? "Show full text" : "Show changes"))))
      .children(also.length ? [this.note(`review-also-${i}`, `Also changed in ${also.join(", ")}`, t.ansi3, t, c)] : []);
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
    return v_flex().id("review-decisions").pt(44).gap(24)
      .child(div().text_size(uiSize(c, 20)).line_height(`${uiSize(c, 26)}px`).font_semibold().child("Decisions"))
      .children(f.questions.map((q, qi) => v_flex().gap(4)
        .child(div().pb(4).text_size(uiSize(c, 14)).font_semibold().child(q.question))
        .children((q.options ?? []).map((o, i) => this.option(q, qi, o, i, t, c)))
        .when(f.others.has(q.id), (e) => e.child(div().pt(4).id(`review-other-${q.id}`).key_context("HerdrChatEditor")
          .on_action("herdrchat_dialog_enter", (_e, cx) => { this.v.composer.focus(); this.changed(cx); })
          .on_action("herdrchat_dialog_escape", (_e, cx) => { this.v.composer.focus(); this.changed(cx); })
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

  // Comments with no section on screen: on the whole change, or on one that this mode or the new text doesn't have.
  loose(texts) {
    const on = new Set(texts.map((row) => { const x = this.target(row); return `${x.file}\0${x.key}`; }));
    const out = [...this.comments.filter((x) => !(this.editing && same(this.editing, x))), ...(this.editing ? [this.editing] : [])];
    return out.filter((x) => !on.has(`${x.file}\0${x.key}`));
  }

  looseNotes(t, c) {
    return v_flex().id("review-loose").pt(32).gap(6).children(this.loose(this.shownTexts).map((x, i) => (x === this.editing ? this.editor(t, c)
      : this.comment(x, `l${i}`, t, c, x.file ? `${fileTitle(x.file)}${x.heading ? ` · ${headingParts({ heading: x.heading.split(" > ").pop() }).name}` : ""}` : "Whole change"))));
  }

  // The card above the composer: where the reader is, and the decisions.
  card(d, t, c) {
    const r = d.review;
    const texts = this.shownTexts ?? [];
    const n = this.comments.length + Number(this.drafting() && !this.comments.some((x) => same(x, this.editing)));
    const flash = r.edited?.length ? `${r.edited.join(", ")} changed while you were reading, so it isn't approved yet.` : null;
    const left = this.form ? this.form.questions.filter((q) => !this.form.answered(q)).length : 0;
    const talking = n > 0 || this.noted();
    const narrow = c.colW < 560;
    return v_flex().id("review-card").gap(8).pl(14).pr(8).py(8).rounded(14).border_1().border_color(alpha(t.blocked, 0.7)).bg(alertGlass(t, t.blocked)).shadow_md()
      .when(Boolean(flash), (e) => e.child(div().pt(2).child(this.note("review-edited", flash, t.ansi1, t, c))))
      .child(h_flex().gap(6).items_center()
        .when(!narrow || !texts.length, (e) => e.child(div().flex_none().text_size(uiSize(c, 13)).font_semibold().child((GATE[r.gate] ?? [])[1] ?? "Review")))
        .children(texts.length ? [this.contents(texts, this.reading(), t, c)] : [])
        .child(div().flex_1())
        .when(left > 0 && !narrow, (e) => e.child(this.button("review-left", `${plural(left, "decision")} left`, t, c, { quiet: true }, (cx) => this.go(1e6, cx))))
        .child(this.button("review-changes", "Request changes", t, c, { primary: talking, count: n, off: this.busy() ? "Wait for the chat" : null }, (cx) => this.requestChanges(cx)))
        .child(this.button("review-approve", d.questions[0]?.options?.[0]?.label ?? "Approve", t, c, { primary: !talking, off: this.blocked() }, (cx) => this.approve(cx)))
        .child(h_flex().id("review-dismiss").flex_none().size(28).items_center().justify_center().rounded(7).cursor_pointer().text_color(t.dim).tooltip("Close without a decision")
          .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => this.v.answer("cancel", null, cx)).child(icon("x", 13))));
  }

  dump() {
    const d = this.dialog();
    if (!d) return null;
    const r = d.review;
    return {
      status: r.status, error: r.error ?? null, gate: r.gate ?? null, change: r.change ?? null, dir: r.dir ?? null, branch: r.branch ?? null, mode: this.mode,
      base: r.base ?? null, warnings: r.warnings ?? [], edited: r.edited ?? [], reading: this.reading(), outline: this.outlineOpen,
      rows: r.status === "ready" ? this.texts().map((x) => (x.section ? `${x.file.path} · ${x.section.heading} · ${x.section.change}${x.replaces ? ` · ${sourceName(x.replaces.from)}` : ""}` : `${x.file.path} · ${x.file.change}`)) : [],
      comments: this.comments, editing: this.editing ? { ...this.editing, text: this.field.value() } : null, blocked: this.blocked(),
      decisions: this.form?.debugState() ?? null,
    };
  }
}
