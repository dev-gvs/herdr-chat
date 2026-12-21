import { div } from "gpui-kit";
import { v_flex, h_flex, Popover, TextareaState, Textarea } from "gpui-base";
import * as herdr from "herdr";
import { glass, alpha, icon, monoFont, uiScale } from "./util.js";
import { PLATFORM } from "./platform.js";
import { blocking } from "./overlay.js";
import { contextEntry, isContextToken, selectableTerminals, selectionText, terminalLabel } from "./context.js";

export const COMMENT_MAX = 8000; // t3code's ASSISTANT_CITATION_MAX_COMMENT_LENGTH
const KEYS = "HerdrChatComment";
const SAVE = "herdrchat_comment_save";
const SEND = "herdrchat_comment_send";
const CANCEL = "herdrchat_comment_cancel";
const W_COMMENT = 320; // t3code's popover width "md" (w-80)
const W_DETAILS = 384; // "lg" (w-96)
const GAP = 4;
const MARGIN = 8;

const ICONS = { terminal: "terminal", excerpt: "quote", result: "corner-up-right" };
const iconOf = (kind) => ICONS[kind] ?? "file-text";
const inkOf = (kind, t) => (kind === "terminal" ? t.ansi2 : t.foreground);

export function bindCommentKeys(cx) {
  cx.bind_keys([
    { keystroke: "enter", action: SAVE, context: `${KEYS} > Input` },
    { keystroke: PLATFORM.submitChord, action: SEND, context: `${KEYS} > Input` },
    { keystroke: "escape", action: CANCEL, context: KEYS },
    { keystroke: "escape", action: CANCEL, context: `${KEYS} > Input` },
  ]);
}

export const commentChanged = (draft, saved) => String(draft ?? "").trim() !== String(saved ?? "").trim();

export function dismissal(reason, draft, saved) {
  if (reason === "escape-key" || draft == null || !commentChanged(draft, saved)) return { kind: "close" };
  if (draft.length > COMMENT_MAX) return { kind: "keep-open" };
  return { kind: "commit", comment: draft };
}

export function contextChip(tok, t, entry) {
  if (!isContextToken(tok.token.id)) return null;
  const kind = entry?.kind ?? tok.token.id.split(":")[1];
  const ink = inkOf(kind, t);
  const h = Math.max(18, Math.min(22, Math.round(tok.line_height) - 2));
  return h_flex().h(h).max_w(260).px(6).gap(4).items_center().rounded(5).text_size(12.5).font_medium()
    .bg(alpha(ink, tok.selected ? 0.22 : 0.1)).text_color(ink)
    .child(icon(iconOf(kind), 11.5)).child(div().min_w(0).truncate().child(tok.token.label ?? kind));
}

const button = (id, label, t, { primary = false, outline = false, danger = false, disabled = false, hint = null, tip = null, onClick }) =>
  h_flex().id(id).h(24).px(7).gap(6).items_center().rounded(6).text_size(12).font_medium()
    .text_color(primary ? t.background : danger ? t.ansi1 : outline ? t.foreground : t.muted)
    .when(primary, (e) => e.bg(t.accent))
    .when(outline || danger, (e) => e.border_1().border_color(danger ? alpha(t.ansi1, 0.4) : t.border))
    .when(Boolean(tip), (e) => e.tooltip(tip))
    .when(disabled, (e) => e.opacity(0.5))
    .when(!disabled, (e) => e.cursor_pointer().hover((s) => (primary ? s.opacity(0.85) : s.bg(t.hover)))
      .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); }))
    .child(label)
    .when(Boolean(hint), (e) => e.child(div().text_color(primary ? alpha(t.background, 0.7) : t.dim).child(hint)));

const sendHint = PLATFORM.mac ? "⌘↵" : "Ctrl+↵";

export class ChipPopover {
  constructor({ quotes, composer, send, changed }) {
    this.quotes = quotes;
    this.composer = composer;
    this.send = send;
    this.changed = changed;
    this.open = null; // {kind: "comment"|"details", token, bounds}
    this.field = null;
    this.confirming = false;
  }

  tokenClick(e, cx) {
    const id = e?.token?.id;
    if (!id) return false;
    if (this.quotes.cited.has(id)) return this.show("comment", id, e.bounds, cx);
    if (this.quotes.contextOf(id)) return this.show("details", id, e.bounds, cx);
    return false;
  }

  show(kind, token, bounds, cx, { align = "right", source, rowY } = {}) {
    this.release();
    this.open = { kind, token, bounds, align, source, rowY };
    this.confirming = false;
    if (kind === "comment") {
      const saved = this.quotes.cited.get(token)?.comment ?? "";
      this.field = TextareaState.new({ placeholder: "Add an optional comment...", value: saved });
      this.field.set_auto_grow(3, 8);
      this.field.on("focus", (_e, cx) => { this.focused = true; this.changed?.(cx); });
      this.field.on("blur", (_e, cx) => { this.focused = false; this.changed?.(cx); });
      this.field.on("change", (_e, cx) => { this.confirming = false; this.changed?.(cx); cx.notify(); });
      this.field.set_selected_range?.({ start: saved.length, end: saved.length });
      this.field.focus();
      cx.timer?.after(0, () => this.field?.focus());
    }
    cx.notify();
    return true;
  }

  release() {
    this.field?.release?.();
    this.field = null;
  }

  close(cx, { refocus = true } = {}) {
    if (!this.open) return false;
    this.open = null;
    this.confirming = false;
    this.release();
    if (refocus) this.composer().focus();
    this.changed?.(cx);
    cx.notify();
    return true;
  }

  draft() {
    return this.field?.value() ?? "";
  }

  saved() {
    return this.open ? this.quotes.cited.get(this.open.token)?.comment ?? "" : "";
  }

  save(cx) {
    const text = this.draft();
    if (text.length > COMMENT_MAX) return false;
    if (!this.quotes.setComment(this.composer(), this.open.token, text)) return false;
    return this.close(cx);
  }

  saveAndSend(cx) {
    if (!this.save(cx)) return false;
    this.send?.(cx);
    return true;
  }

  cancel(cx) {
    if (this.confirming) { this.keepEditing(cx); return; }
    if (commentChanged(this.draft(), this.saved())) {
      this.confirming = true;
      cx.notify();
      return;
    }
    this.close(cx);
  }

  keepEditing(cx) {
    this.confirming = false;
    this.field?.focus();
    cx.notify();
  }

  outside(cx) {
    if (this.open?.kind !== "comment") return this.close(cx, { refocus: false });
    const d = dismissal("outside-press", this.draft(), this.saved());
    if (d.kind === "keep-open") return;
    if (d.kind === "commit") this.quotes.setComment(this.composer(), this.open.token, d.comment);
    this.close(cx, { refocus: false });
  }

  remove(cx) {
    this.quotes.removeToken(this.composer(), this.open.token);
    this.close(cx);
  }

  trackChip(token, trigger) {
    const open = this.open;
    if (!trigger || !open || open.source || open.token !== token || !trigger.on_window_mouse_move) return trigger;
    // The editor needs its own focus scope outside the textarea. A wrapped chip
    // can change lines even if the composer's overall height stays the same.
    return trigger.id("anchor-" + token).on_window_mouse_move(({ bounds }, cx) => {
      if (!bounds || this.open !== open) return;
      const prev = open.bounds;
      if (prev && ["x", "y", "width", "height"].every(k => Math.abs(prev[k] - bounds[k]) < .5)) return;
      open.bounds = bounds;
      open.anchor = null;
      cx.notify();
    });
  }

  view(t, root, timeline, overlay = 0) {
    const o = this.open;
    if (!o) return null;
    if (o.kind === "comment" && !this.quotes.cited.has(o.token)) return null;
    if (o.kind === "details" && !this.quotes.contextOf(o.token)) return null;
    const k = uiScale();
    const r = root ?? { x: 0, y: 0, width: 0, height: 0 };
    const width = Math.max(120, Math.min(o.kind === "comment" ? W_COMMENT : W_DETAILS, (r.width || 640) / k - 2 * MARGIN));
    const maxLeft = (r.width || 640) / k - width - MARGIN;
    if (!o.anchor) o.anchor = { x: r.x, y: r.y, height: r.height, overlay, scale: k };
    const anchor = o.anchor;
    const chipX = !o.source && o.bounds ? (o.bounds.x + o.bounds.width - anchor.x) / anchor.scale : null;
    const rawLeft = chipX != null ? chipX - width : o.align === "left" && o.bounds
      ? (o.bounds.x - r.x) / k
      : (o.bounds ? (o.bounds.x + o.bounds.width - r.x) / k : (r.width || 640) / k) - width;
    const left = Math.max(MARGIN, Math.min(rawLeft, maxLeft));
    const height = (r.height || 480) / k;
    const y = timeline?.offsets?.get(o.source);
    const offset = Number.isFinite(y) && Number.isFinite(o.rowY) ? y - timeline.top - o.rowY : 0;
    const top = chipX != null
      ? (o.bounds.y - anchor.y - anchor.height) / anchor.scale + height + anchor.overlay - overlay
      : (o.bounds ? (o.bounds.y - r.y) / k : height - 100) + offset;
    const bottom = top + (o.bounds?.height ?? 0) / k;
    const limit = Math.max(96, height - (o.source ? overlay : 0));
    const above = top >= Math.min(240, limit / 2) || top > limit - bottom;
    const edge = Math.max(MARGIN, Math.min(height - 96 - MARGIN, above
      ? height - Math.min(limit, top) + GAP : Math.max(0, bottom) + GAP));
    const card = o.kind === "comment" ? this.commentCard(t) : this.detailsCard(t);
    const backdrop = div().id("chip-popover-backdrop").absolute().top(0).left(0).size_full()
      .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); this.outside(cx); })
      .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.outside(cx); });
    return div().absolute().top(0).left(0).size_full()
      .child(backdrop)
      .child(blocking(v_flex().id("chip-popup").absolute().left(left).w(width)
        .when(above, e => e.bottom(edge)).when(!above, e => e.top(edge))
        .max_h(Math.max(96, height - edge - MARGIN)).overflow_y_scroll()
        .rounded(8).border_1().border_color(t.border).bg(glass(t)).shadow_lg().child(card)));
  }

  commentCard(t) {
    const text = this.draft();
    const tooLong = text.length > COMMENT_MAX;
    const field = Textarea.new(this.field).w_full().px(4).py(6).text_size(13).text_color(t.foreground).bg(alpha(t.background, 0));
    const row = this.confirming
      ? [div().mr_auto().text_size(12).text_color(t.muted).child("Discard your comment?"),
        h_flex().gap(8).child(button("comment-discard", "Discard", t, { danger: true, onClick: (cx) => this.close(cx) }))
          .child(button("comment-keep", "Keep editing", t, { primary: true, onClick: (cx) => this.keepEditing(cx) }))]
      : [h_flex().gap(6).items_center()
        .child(button("comment-cancel", "Cancel", t, { onClick: (cx) => this.cancel(cx) }))
        .child(button("comment-save", tooLong ? "Shorten comment" : "Save", t, { primary: true, disabled: tooLong, hint: tooLong ? null : "↵",
          tip: tooLong ? null : "Save to composer (↵)", onClick: (cx) => this.save(cx) }))
        .when(!tooLong && Boolean(this.send), (e) => e.child(button("comment-send", "Send", t, { outline: true, hint: sendHint,
          tip: `Save and send (${sendHint})`, onClick: (cx) => this.saveAndSend(cx) })))];
    return v_flex().id("comment-editor").key_context(KEYS).px(12).py(8)
      .on_action(SAVE, (_e, cx) => { if (!this.confirming) this.save(cx); })
      .on_action(SEND, (_e, cx) => { if (!this.confirming) this.saveAndSend(cx); })
      .on_action(CANCEL, (_e, cx) => this.cancel(cx))
      .child(field)
      .when(tooLong, (e) => e.child(div().pt(4).text_size(12).text_color(t.ansi1)
        .child(`Comments can contain up to ${COMMENT_MAX.toLocaleString("en-US")} characters.`)))
      .child(h_flex().mt(8).gap(8).flex_wrap().items_center().justify_end().children(row));
  }

  detailsCard(t) {
    const entry = this.quotes.contextOf(this.open.token);
    return v_flex().id("context-details").p(8).gap(8)
      .child(contextDetails(entry, t, "context-details"))
      .child(h_flex().justify_end().child(button("context-remove", "Remove", t, { outline: true, tip: "Remove from the message", onClick: (cx) => this.remove(cx) })));
  }

  dump() {
    return this.open ? { focused: this.focused, kind: this.open.kind, token: this.open.token, draft: this.open.kind === "comment" ? this.draft() : null, confirming: this.confirming, align: this.open.align ?? "right", bounds: this.open.bounds ?? null } : null;
  }
}

export function contextDetails(entry, t, id) {
  const lines = entry.lineStart == null ? null : entry.lineStart === entry.lineEnd ? `Line ${entry.lineStart}` : `Lines ${entry.lineStart}–${entry.lineEnd}`;
  const name = entry.title || (lines ? entry.label.replace(/ lines? \d+(-\d+)?$/, "") : entry.label);
  return v_flex().w_full().rounded(6).border_1().border_color(alpha(t.border, 0.7)).bg(alpha(t.background, 0.8)).overflow_hidden()
    .child(h_flex().px(12).py(8).gap(8).items_center().border_b_1().border_color(alpha(t.border, 0.7))
      .child(icon(iconOf(entry.kind), 14).text_color(entry.kind === "terminal" ? t.ansi2 : t.muted))
      .child(div().flex_1().min_w(0).truncate().text_size(13).font_medium().text_color(t.foreground).child(name))
      .when(Boolean(lines), (e) => e.child(div().flex_none().text_size(12).text_color(t.dim).child(lines))))
    .child(v_flex().id(`${id}-text`).max_h(320).overflow_y_scroll().p(12).bg(t.surface)
      .font_family(monoFont()).text_size(12).line_height("19px").text_color(t.foreground)
      .children(entry.text.split("\n").map((l) => div().whitespace_nowrap().child(l || " "))));
}

export function contextCard(id, entry, t) {
  const ink = inkOf(entry.kind, t);
  const chip = h_flex().id(`${id}-chip`).h(22).max_w(320).px(7).gap(5).items_center().rounded(6).cursor_pointer()
    .bg(alpha(ink, 0.1)).text_color(ink).text_size(12.5).font_medium().hover((s) => s.bg(alpha(ink, 0.18)))
    .child(icon(iconOf(entry.kind), 12)).child(div().min_w(0).truncate().child(entry.label));
  return h_flex().child(Popover.new(id).anchor("bottom_left").trigger(chip)
    .content(div().w(W_DETAILS).p(8).rounded(8).border_1().border_color(t.border).bg(glass(t)).shadow_lg()
      .child(contextDetails(entry, t, id))));
}

export function terminalSelections(tab = null) {
  if (typeof herdr.terminalRows !== "function" || typeof herdr.terminals !== "function") return [];
  return selectableTerminals(herdr.terminals(), herdr.panes?.() ?? [], tab);
}

export function takeTerminalSelection(s) {
  const got = selectionText(s, (from, count) => herdr.terminalRows(s.terminal, from, count));
  if (!got) return null;
  try { herdr.run("terminal.clear_selection", { terminal: s.terminal }); } catch {}
  return contextEntry({ kind: "terminal", label: terminalLabel(s.name, got.lineStart, got.lineEnd), title: s.name, terminal: s.terminal,
    text: got.text, lineStart: got.lineStart, lineEnd: got.lineEnd });
}

export function terminalOffer(t, { tab = null, add, flash }) {
  const s = terminalSelections(tab)[0];
  if (!s) return null;
  const rows = terminalLabel(s.name, s.start.row + 1, s.end.row + 1);
  return h_flex().id("terminal-offer").w_full().min_w(0).h(34).pl(12).pr(6).gap(8).items_center()
    .rounded(12).border_1().border_color(alpha(t.foreground, 0.07)).bg(t.surface).text_size(12.5)
    .child(icon("terminal", 13).text_color(t.ansi2))
    .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(`Selected in ${rows}`))
    .child(h_flex().id("terminal-offer-add").h(24).px(8).gap(5).flex_none().items_center().rounded(6).cursor_pointer()
      .text_color(t.foreground).hover((x) => x.bg(t.hover)).tooltip("Add the terminal selection to the message")
      .on_click((_e, cx) => {
        cx.stop_propagation();
        const entry = takeTerminalSelection(s);
        if (entry) add(entry, cx);
        else flash?.("The terminal selection is empty or no longer shown", cx);
      })
      .child(icon("plus", 12)).child("Add to chat"));
}
