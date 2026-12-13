// The selection toolbar (T3 Code's AssistantSelectionToolbar): text selected in
// an answer shows Cite and Ask in side chat beside it. The fork's TextView says
// what is selected (`on_selection_change`, rich.js `prose`); a Herdr without it
// keeps the clipboard's "Quote selection" (quote.js).
//
// - Placed as T3 places it: at the answers' left edge, above the selection, else
//   below it, inside the timeline. GPUI reports where the selection ended, not
//   its box, so "above" is above that line.
// - A TextView in a retained view (codeview.js) reports with that view's `cx`,
//   which can't redraw the chat: the chat's root redraws on the pointer's next
//   move or release over it (`pointer`).

import { div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { icon, uiScale } from "./util.js";
import { QUOTE_MAX, citationOf } from "./quote.js";

const GAP = 6; // T3's SELECTION_TOOLBAR_GAP
const MARGIN = 8; // T3's SELECTION_TOOLBAR_MARGIN
const BAR_H = 36;

export const canSelect = (el) => typeof el?.on_selection_change === "function";

export class SelectionBar {
  constructor(view) {
    this.v = view;
    this.sel = null;
    this.dirty = false;
    this.root = null; // the chat root's bounds, window px
    this.resets = new Map(); // item → how often its selection was taken (idOf)
  }

  // Cite and Ask take the selection, and T3 clears it then. A TextView keeps its selection while its
  // id stays, so the answer's views take a new one. Returns the answer's item.
  take() {
    const item = this.sel?.item;
    this.sel = null;
    if (item) this.resets.set(item, (this.resets.get(item) ?? 0) + 1);
    return item;
  }

  idOf(item, id) {
    const n = this.resets.get(item);
    return n ? `${id}~${n}` : id;
  }

  // From an answer's TextView: `s` null when its selection went.
  changed(item, view, s) {
    if (!s) {
      if (this.sel?.view !== view) return;
      this.sel = null;
    } else {
      const { offsets, top } = this.v.timeline;
      const rowY = (offsets.get(item) ?? 0) - top;
      this.sel = { item, view, text: s.text, position: s.position ?? null, rowY };
    }
    this.at = null;
    this.dirty = true;
    this.v.debug?.mark();
  }

  // The chat root's pointer move or release.
  pointer(e, cx) {
    if (e?.bounds) this.root = e.bounds;
    if (!this.dirty) return;
    this.dirty = false;
    cx.notify();
  }

  dismiss(cx) {
    if (!this.sel) return false;
    this.sel = null;
    this.v.debug?.mark();
    cx.notify();
    return true;
  }

  // The citation the selection makes, or null.
  citation() {
    const s = this.sel;
    const it = s ? this.v.store.get(s.item) : null;
    return it ? citationOf(it, s.text) : null;
  }

  anchorY() {
    const s = this.sel;
    const { offsets, top } = this.v.timeline;
    if (!s?.position || !this.root || !offsets.has(s.item)) return null;
    return (s.position.y - this.root.y) / uiScale() + offsets.get(s.item) - top - s.rowY;
  }

  shown() {
    const y = this.anchorY();
    return y != null && y >= 0 && y < this.v.timeline.viewH - this.v.overlayH() && !this.v.modalOpen();
  }

  // `left`: the answers' left edge; `bottom`: the floating overlay's height (layout px).
  view(t, { left, bottom, sideChat }) {
    if (!this.shown()) return null;
    const cite = this.citation();
    if (!cite) return null;
    const k = uiScale();
    const r = this.root;
    const y0 = this.anchorY();
    const line = 22;
    const maxTop = r.height / k - bottom - BAR_H - MARGIN;
    const above = y0 - line / 2 - GAP - BAR_H;
    const below = y0 + line / 2 + GAP;
    const top = Math.max(MARGIN, Math.min(maxTop, above >= MARGIN ? above : below));
    const long = cite.text.length > QUOTE_MAX;
    const button = (id, name, label, tip, fn) => h_flex().id(id).h(28).px(8).gap(6).items_center().rounded(6)
      .text_size(12.5).font_medium().text_color(long ? t.dim : t.foreground).tooltip(tip)
      .when(long, (e) => e.opacity(0.5))
      .when(!long, (e) => e.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => { cx.stop_propagation(); fn(cx); }))
      .child(icon(name, 14).text_color(t.muted)).child(label);
    const bar = h_flex().id("selection-bar").gap(2).p(3).rounded(8).border_1().border_color(t.border).bg(t.popover).shadow_lg()
      .child(button("selection-cite", "quote", long ? "Shorten selection" : "Cite", long ? "Selection is too long to cite" : "Cite selection in composer",
        (cx) => this.v.citeSelection(cite, cx)))
      .when(sideChat, (e) => e.child(button("selection-side", "messages-square", "Ask in side chat", "A new chat beside this one, from this conversation, citing the selection",
        (cx) => this.v.askInSideChat(cite, cx))));
    if (!this.at) this.v.debug?.mark();
    this.at = { x: r.x + Math.max(MARGIN, left) * k, y: r.y + top * k, scale: k };
    return div().absolute().top(top).left(Math.max(MARGIN, left)).child(bar);
  }

  dump() {
    return this.sel ? { item: this.sel.item, text: this.sel.text, shown: this.shown(), at: this.shown() ? this.at ?? null : null } : null;
  }
}
