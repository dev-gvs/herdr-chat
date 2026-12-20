import { uiSize } from "./appearance.js";
// A questions card's answers and keys (Claude AskUserQuestion, Codex
// requestUserInput, an MCP form), made by DialogCard.sync for one dialog.
//
// The cursor `cur = {q, i}` is question q, row i: its options, then its Other
// field. It is only a highlight: `picked` and the Other fields hold the answers.
// On a single-select question a pick and Other text exclude each other, so the
// card always shows what it will send.

import { div } from "gpui-kit";
import { v_flex, h_flex, TextView, TextareaState, Textarea } from "gpui-base";
import { alpha, glass, icon } from "./util.js";
import { SPACE } from "./space.js";

export class QuestionsForm {
  constructor(questions, { onChange, focusComposer, scroll }) {
    this.questions = questions;
    this.collapsed = false;
    this.generation = 0;
    this.scroll = scroll;
    this.listH = 0; // the question list's height (window pt), for main.js dialogRoom
    this.onChange = onChange;
    this.focusComposer = focusComposer;
    this.picked = new Map(); // question id → Set of option labels
    this.files = new Map();
    this.mentions = new Map();
    this.others = new Map(); // question id → InputState ("Other")
    this.otherFocus = null; // the question id whose Other field has the keyboard
    questions.forEach((q, qi) => {
      this.picked.set(q.id, new Set());
      if (!q.allowOther) return;
      const f = TextareaState.new({ placeholder: !q.options?.length ? "Type your answer…" :
        q.multiSelect ? "Add another answer (optional)…" : "Type a different answer…" });
      f.set_auto_grow(2, 6);
      f.on("change", (_e, cx) => this.otherChanged(q, cx));
      f.on("focus", (_e, cx) => {
        this.otherFocus = q.id;
        this.cur = { q: qi, i: this.optionCount(q) };
        this.onChange?.(cx);
      });
      f.on("blur", (_e, cx) => {
        if (this.otherFocus === q.id) this.otherFocus = null;
        this.onChange?.(cx);
      });
      this.others.set(q.id, f);
    });
    this.cur = { q: 0, i: questions.length ? this.startRow(questions[0]) : 0 };
  }

  show(qi) {
    const q = this.questions[qi];
    if (!q) return;
    this.generation++;
    if (this.otherFocus != null) this.toComposer();
    this.cur = { q: qi, i: this.otherText(q) ? this.optionCount(q) : this.startRow(q) };
    this.scroll?.scroll_to_item(0);
    this.focusAnswer?.();
    this.onChange?.();
  }

  release() {
    this.generation++;
    for (const f of this.others.values()) f.release();
  }

  // A key on the card: "up", "down", "space", "enter" or "escape", from the
  // composer or (`inOther`: its question's index) from an Other field.
  // Returns the answers when the card is done.
  key(action, { inOther = null } = {}) {
    this.generation++;
    if (this.collapsed || this.disabled) return null;
    if (inOther != null) this.cur = { q: inOther, i: this.optionCount(this.questions[inOther]) };
    if (action === "up" || action === "down") this.move(action === "up" ? -1 : 1);
    else if (action === "space") this.space();
    else if (action === "escape") this.toComposer();
    else if (action === "enter") return this.enter(inOther != null);
    return null;
  }

  digit(n, cx) {
    this.pick(this.cur.q, n - 1, cx);
  }

  addThread(q, thread, cx) {
    if (!this.others.has(q.id) || !thread.detail || this.disabled) return;
    const refs = this.mentions.get(q.id) ?? [];
    if (!refs.some(r => r.detail === thread.detail)) this.mentions.set(q.id, [...refs, thread]);
    this.otherChanged(q, cx);
    this.focusOther(q);
    cx.notify();
  }

  addFiles(q, paths, cx) {
    if (!this.others.has(q.id)) return;
    this.files.set(q.id, [...new Set([...(this.files.get(q.id) ?? []), ...paths])]);
    this.otherChanged(q, cx);
    cx.notify();
  }

  setOther(qi, text) {
    const q = this.questions[qi];
    if (!q || !this.others.has(q.id)) return;
    this.others.get(q.id).set_value(text);
    this.otherChanged(q);
  }

  otherChanged(q, cx) {
    this.generation++;
    if (!q.multiSelect && this.otherText(q)) this.picked.get(q.id).clear();
    this.onChange?.(cx);
  }

  debugState() {
    return {
      picked: Object.fromEntries([...this.picked].map(([k, v]) => [k, [...v]])),
      others: Object.fromEntries([...this.others].map(([k, f]) => [k, f.value()])),
      cursor: this.cur, collapsed: this.collapsed,
      otherFocus: this.otherFocus,
      listH: this.listH,
    };
  }

  // What Enter does now: on an empty Other field, "type" (the field takes the
  // keyboard) or, from inside it, "back" (to the composer). Else it answers
  // the question, with option `choose` when there is one, then goes to the
  // "next" unanswered question or "submit"s the card.
  enterPlan(inField) {
    const q = this.questions[this.cur.q];
    if (!q) return { then: "submit", choose: null };
    const other = this.isOther(q, this.cur.i);
    if (other && !this.otherText(q)) return { then: inField ? "back" : "type", choose: null };
    const choose = other || (q.multiSelect && this.answered(q)) ? null : this.cur.i;
    const done = this.questions.every((x, j) => j === this.cur.q || this.answered(x));
    return { then: done ? "submit" : "next", choose };
  }

  enter(inField) {
    const plan = this.enterPlan(inField);
    const q = this.questions[this.cur.q];
    if (plan.then === "type") return this.focusOther(q), null;
    if (plan.then === "back") return this.toComposer(), null;
    if (plan.choose != null) this.setOrToggle(q, plan.choose);
    if (inField) this.toComposer();
    this.onChange?.();
    if (plan.then === "submit") return this.answers();
    this.advance();
    return null;
  }

  space() {
    const q = this.questions[this.cur.q];
    if (!q?.multiSelect) return;
    if (this.isOther(q, this.cur.i)) this.focusOther(q);
    else this.pick(this.cur.q, this.cur.i);
  }

  focusOther(q) {
    this.otherFocus = q.id;
    this.others.get(q.id).focus();
  }

  toComposer() {
    this.otherFocus = null;
    if (this.collapsed || !this.focus) this.focusComposer();
    else this.focus.focus();
  }

  pick(qi, n, cx) {
    if (this.collapsed || this.disabled) return;
    const q = this.questions[qi];
    if (!q?.options?.[n]) return;
    if (this.otherFocus != null) this.toComposer();
    this.setOrToggle(q, n);
    this.cur = { q: qi, i: n };
    const generation = ++this.generation;
    if (!q.multiSelect && qi + 1 < this.questions.length) {
      cx?.spawn(async ctx => {
        await ctx.sleep(200);
        if (generation !== this.generation || this.disabled || this.collapsed) return;
        this.show(qi + 1);
        ctx.notify();
      });
    }
    this.onChange?.();
  }

  setOrToggle(q, n) {
    const label = q.options[n].label;
    const set = this.picked.get(q.id);
    if (!q.multiSelect) {
      set.clear();
      if (this.otherText(q)) this.others.get(q.id).set_value("");
      this.files.delete(q.id);
      this.mentions.delete(q.id);
    }
    if (set.has(label)) set.delete(label); else set.add(label);
  }

  move(step) {
    const rows = Array.from({ length: this.rowCount(this.questions[this.cur.q]) }, (_, i) => ({ q: this.cur.q, i }));
    if (!rows.length) return;
    const at = rows.findIndex((r) => r.q === this.cur.q && r.i === this.cur.i);
    this.cur = rows[(at + step + rows.length) % rows.length];
  }

  advance() {
    const qs = this.questions;
    for (let k = 1; k < qs.length; k++) {
      const qi = (this.cur.q + k) % qs.length;
      if (!this.answered(qs[qi])) {
        this.show(qi);
        return;
      }
    }
  }

  startRow(q) {
    const opts = q.options ?? [];
    const picked = opts.findIndex((o) => this.picked.get(q.id).has(o.label));
    return picked >= 0 ? picked : Math.max(0, opts.findIndex((o) => o.recommended));
  }

  optionCount(q) {
    return q.options?.length ?? 0;
  }

  rowCount(q) {
    return this.optionCount(q) + (this.others.has(q.id) ? 1 : 0);
  }

  isOther(q, i) {
    return this.others.has(q.id) && i === this.optionCount(q);
  }

  otherText(q) {
    const refs = (this.files.get(q.id) ?? []).map(path => "@" + JSON.stringify(path));
    const threads = (this.mentions.get(q.id) ?? []).map(t => "@" + t.value + " (thread " + t.detail + ")");
    return [this.others.get(q.id)?.value().trim(), ...threads, ...refs].filter(Boolean).join("\n");
  }

  answered(q) {
    return this.picked.get(q.id).size > 0 || Boolean(this.otherText(q));
  }

  // {questionId: label | [labels]}, or null while one is unanswered.
  answers() {
    const out = {};
    for (const q of this.questions) {
      if (!this.answered(q)) return null;
      const other = this.otherText(q);
      const set = [...this.picked.get(q.id), ...(other ? [other] : [])];
      out[q.id] = q.multiSelect ? set : set[0];
    }
    return out;
  }

  hint() {
    const q = this.questions[this.cur.q];
    if (!q) return "Enter submits · Esc cancels";
    const typing = this.otherFocus != null;
    const plan = this.enterPlan(typing);
    const enter = { type: "Enter types an answer", back: "Enter goes back", submit: "Enter submits" }[plan.then] ?? (plan.choose == null ? "Enter next" : "Enter picks");
    if (typing) return `${enter} · Esc goes back`;
    const n = Math.min(this.optionCount(q), 9);
    return ["↑↓ move", q.multiSelect && "Space ticks", enter, n > 1 ? `1–${n} choose` : n === 1 && "1 chooses", "Esc cancels"].filter(Boolean).join(" · ");
  }

  view(t, answer, c, submitting) {
    const { room, stop, questionFocus, focusAnswer } = c;
    const disabled = submitting || c.offline;
    const compact = c.colW < 520;
    this.focus = questionFocus;
    this.focusAnswer = focusAnswer;
    this.disabled = disabled;
    const qs = this.questions;
    const qi = this.cur.q;
    const q = qs[qi];
    if (!q) return [];
    const last = qi === qs.length - 1;
    const ready = !disabled && (last ? this.answers() != null : this.answered(q));
    const block = () => {
      const set = this.picked.get(q.id);
      const current = qs.length > 1;
      const lit = i => i === this.cur.i;
      return v_flex().gap(6)
        .child(h_flex().id("question-toggle").gap(8).items_center().cursor_pointer()
          .on_click((_e, cx) => {
            this.collapsed = !this.collapsed;
            this.generation++;
            if (this.collapsed) this.toComposer();
            else focusAnswer();
            cx.notify();
          })
          .child(icon(this.collapsed ? "chevron-right" : "chevron-down", 14))
          .when(current, e => e.child(div().text_size(uiSize(c, 11)).text_color(t.muted).child(`${qi + 1} / ${qs.length}`)))
          .when(Boolean(q.header), (e) => e.child(div().flex_none().h(18).px(6).rounded(6).flex().items_center().text_size(uiSize(c, 10.5))
            .text_color(current ? t.accent : t.dim).bg(alpha(current ? t.accent : t.muted, 0.14)).child(q.header)))
          .child(div().flex_1().min_w(0).text_size(uiSize(c, 13)).text_color(t.foreground).when(this.collapsed, el => el.truncate()).child(q.question))
          .when(q.multiSelect, (e) => e.child(div().text_size(uiSize(c, 11)).text_color(t.dim).child("choose any"))))
        .when(!this.collapsed, row => row.child(v_flex().gap(4).children((q.options ?? []).map((o, i) => {
          const on = set.has(o.label);
          const mark = q.multiSelect
            ? div().flex_none().mt(2).size(compact ? 18 : 16).rounded(4).border_1().border_color(on ? t.accent : t.input).bg(on ? t.accent : alpha(t.background, 0))
              .flex().items_center().justify_center().child(on ? icon("check", 10).text_color(t.accent_foreground ?? t.background) : div())
            : div().flex_none().mt(2).size(compact ? 18 : 16).rounded_full().border_1().border_color(on ? t.accent : alpha(t.foreground, .55)).when(on, e => e.bg(t.accent))
              .flex().items_center().justify_center().child(on ? div().size(compact ? 8 : 6).rounded_full().bg(t.accent_foreground ?? t.background) : div());
          const button = h_flex().id(`dlg-q-${q.id}-${i}`).min_h(32).pl(compact ? 8 : 6).pr(6).py(6).gap(10).items_start().rounded(6)
            .when(lit(i), e => e.bg(alpha(t.foreground, 0.05))).cursor_pointer()
            .hover((s) => s.bg(t.hover)).on_click((_e, cx) => { this.pick(qi, i, cx); cx.notify(); })
            .child(mark)
            .child(v_flex().flex_1().min_w(0).gap(2)
              .child(div().text_size(uiSize(c, 14)).font_medium().text_color(on ? t.foreground : alpha(t.foreground, .7)).child(o.label))
              .when(Boolean(o.description), (e) => e.child(div().text_size(uiSize(c, 11)).text_color(t.muted).child(o.description))))
            .when(i < 9, (e) => e.child(div().flex_none().rounded(4).px(5).py(2).font_family(c.mono).bg(alpha(t.foreground, 0.06)).text_size(uiSize(c, 11)).text_color(t.dim).child((this.otherFocus ? "Alt+" : "") + (i + 1))));
          if (!o.preview) return button;
          return v_flex().gap(4).child(button).child(div().ml(32).mr(8).p(8).rounded(8).bg(t.background)
            .text_size(uiSize(c, 13)).text_color(t.muted).child(TextView.markdown(`option-${q.id}-${i}`, o.preview)));
        }))));
    };
    const editor = v_flex().min_w(0).rounded(12).bg(glass(t, t.surface))
        .children((this.mentions.get(q.id) ?? []).map((ref, i) => h_flex().id("answer-thread-" + i).px(12).py(4).gap(6).items_center()
          .cursor_pointer().tooltip("Remove " + ref.detail).on_click((_, cx) => {
            this.mentions.get(q.id).splice(i, 1);
            this.otherChanged(q, cx);
            cx.notify();
          }).child(icon("messages-square", 14)).child(div().truncate().text_size(uiSize(c, 12)).child(ref.label)).child(icon("x", 12))))
        .children((this.files.get(q.id) ?? []).map((path, i) => h_flex().id("answer-file-" + i).items_center().gap(6).px(12).py(4)
          .cursor_pointer().tooltip("Remove " + path).on_click((_, cx) => {
            this.files.get(q.id).splice(i, 1);
            this.otherChanged(q, cx);
            cx.notify();
          }).child(icon("paperclip", 14)).child(div().truncate().text_size(uiSize(c, 12)).child(path)).child(icon("x", 12))))
        .when(this.others.has(q.id), e => e.child(h_flex().gap(12).px(12).py(4).text_color(t.muted).text_size(uiSize(c, 12))
          .child(div().id("answer-attach").cursor_pointer().on_click((_, cx) => c.pickAnswerFiles(this, q, cx)).child("Attach files"))
          .child(div().id("answer-mention").cursor_pointer().on_click((_, cx) => c.mentionAnswer(this, q, cx)).child("@ Mention"))))
        .when(!this.others.has(q.id), e => e.child(div().px(12).py(8).text_color(t.muted).text_size(uiSize(c, 14)).child("Choose an option above")))
        .when(this.others.has(q.id), (e) => e.child(div().id(`dlg-other-${q.id}`).key_context("HerdrChatDialog")
          .on_key_down((ev, cx) => {
            if (!ev.modifiers.alt || !/^[1-9]$/.test(ev.key)) return;
            cx.stop_propagation();
            if (!ev.is_held) { this.digit(Number(ev.key), cx); cx.notify(); }
          })
          .on_action("herdrchat_dialog_enter", (_e, cx) => {
            const out = this.key("enter", { inOther: qi });
            if (out) answer("answers", out, cx);
            cx.notify();
          })
          .on_action("herdrchat_dialog_escape", (_e, cx) => { this.key("escape", { inOther: qi }); cx.notify(); })
          .child(Textarea.new(this.others.get(q.id)).w_full().px(16).py(10).rounded(12).border_1().border_color(this.otherFocus ? t.accent : t.input)
            .bg(alpha(t.background, 0)).when(Boolean(c.appearance?.composer?.family), e => e.font_family(c.appearance.composer.family)).text_size(c.appearance?.composer?.size ?? 14))));
    const panel = v_flex().id("dlg-questions").gap(SPACE.block).overflow_y_scroll()
      .track_focus(questionFocus)
      .on_key_down((ev, cx) => {
        if (this.disabled || this.collapsed || this.otherFocus || ev.modifiers.control || ev.modifiers.platform || ev.modifiers.alt) return;
        const action = ev.key === "return" ? "enter" : ev.key;
        if (q.options?.length && /^[1-9]$/.test(action)) {
          if (!ev.is_held) this.digit(Number(action), cx);
        } else if (action === "escape") answer("cancel", null, cx);
        else if (["up", "down", "space", "enter"].includes(action)) {
          const out = this.key(action);
          if (out) answer("answers", out, cx);
        } else if (ev.key_char && this.others.has(q.id)) {
          this.focusOther(q);
          this.others.get(q.id).replace(ev.key_char);
        } else return;
        cx.stop_propagation();
        cx.notify();
      })
      .when(room != null, (e) => e.max_h(room))
      .when(Boolean(this.scroll), (e) => e.track_scroll(this.scroll))
      .on_size_change((sz, cx) => { if (Math.abs(sz.height - this.listH) > 0.5) { this.listH = sz.height; cx.notify(); } })
      .child(block());
    if (this.collapsed) return [panel];
    return [panel, editor,
      h_flex().gap(10).items_center()
        .when(qi > 0, el => el.child(h_flex().id("dlg-prev").h(30).px(10).rounded(8).items_center().text_size(uiSize(c, 13)).cursor_pointer()
          .hover(s => s.bg(t.hover)).on_click((_e, cx) => { this.show(qi - 1); cx.notify(); }).child("Previous")))
        .child(h_flex().id("dlg-submit").h(30).px(14).items_center().rounded(10).cursor_pointer()
          .bg(ready ? t.solid : t.raised).text_color(ready ? t.solid_foreground : t.dim).text_size(uiSize(c, 12.5)).font_medium()
          .when(ready, el => el.hover(s => s.opacity(0.88)).on_click((_e, cx) => {
            if (last) answer("answers", this.answers(), cx);
            else { this.show(qi + 1); cx.notify(); }
          }))
          .child(submitting ? "Submitting…" : !last ? compact ? "Next" : "Next question" : compact ? "Submit" : qs.length > 1 ? "Submit answers" : "Submit answer"))
        .children(stop ? [stop] : [])
        .child(div().flex_1().min_w(0).text_size(uiSize(c, 11)).text_color(t.dim).child(compact ? "" : this.hint())),
    ];
  }
}
