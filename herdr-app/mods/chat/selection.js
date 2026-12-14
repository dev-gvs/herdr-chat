// The selection toolbar (T3 Code's AssistantSelectionToolbar): text selected in
// an answer shows Cite and Ask in side chat beside it. The fork's TextView says
// what is selected (`on_selection_change`, rich.js `prose`); a Herdr without it
// keeps the clipboard's "Quote selection" (quote.js).
//
// - Placed as T3 places it: at the answers' left edge, above the selection's
//   first line, else below its last line, clamped inside the visible timeline.
//   Falls back to the pointer end point (`s.position`) on older Herdr builds
//   without `TextViewSelection.bounds`.
// - A TextView in a retained view (codeview.js) reports with that view's `cx`,
//   which can't redraw the chat: the chat's root redraws on the pointer's next
//   move or release over it (`pointer`).

import { div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { alpha, icon, uiScale } from "./util.js";
import { QUOTE_MAX, citationOf } from "./quote.js";
import { withKey } from "./shortcuts.js";

const GAP = 6; // T3's SELECTION_TOOLBAR_GAP
const MARGIN = 8; // T3's SELECTION_TOOLBAR_MARGIN
const BAR_H = 36;
const SELECTION_KEYS = "HerdrChatSelection";
export const SELECTION_READY_KEY = "HerdrChatSelectionReady";

export const canSelect = (el) => typeof el?.on_selection_change === "function";

export function bindSelectionKeys(cx) {
  cx.bind_keys([
    { keystroke: "tab", action: "herdrchat_sel_focus", context: SELECTION_READY_KEY },
    { keystroke: "escape", action: "herdrchat_sel_dismiss", context: SELECTION_READY_KEY },
    { keystroke: "left", action: "herdrchat_sel_prev", context: SELECTION_KEYS },
    { keystroke: "shift-tab", action: "herdrchat_sel_prev", context: SELECTION_KEYS },
    { keystroke: "right", action: "herdrchat_sel_next", context: SELECTION_KEYS },
    { keystroke: "tab", action: "herdrchat_sel_next", context: SELECTION_KEYS },
    { keystroke: "enter", action: "herdrchat_sel_activate", context: SELECTION_KEYS },
    { keystroke: "space", action: "herdrchat_sel_activate", context: SELECTION_KEYS },
    { keystroke: "escape", action: "herdrchat_sel_dismiss", context: SELECTION_KEYS },
  ]);
}

/** T3's resolveSelectionToolbarPosition: above first line, else below last line, else viewport top. */
export function resolveToolbarPosition({ bounds, selection, anchorLeft, size }) {
  const minLeft = bounds.left + MARGIN;
  const maxLeft = Math.max(minLeft, bounds.right - MARGIN - size.width);
  const minTop = bounds.top + MARGIN;
  const maxTop = bounds.bottom - MARGIN - size.height;
  const above = Math.max(selection.top, bounds.top) - GAP - size.height;
  const below = Math.min(selection.bottom, bounds.bottom) + GAP;
  return {
    x: Math.max(minLeft, Math.min(anchorLeft, maxLeft)),
    y: above >= minTop ? above : below <= maxTop ? below : minTop,
  };
}

export class SelectionBar {
  constructor(view, focus = null) {
    this.v = view;
    this.focus = focus;
    this.sel = null;
    this.parts = new Map(); // viewId → per-TextView selection part (multi-paragraph selections span views)
    this.dirty = false;
    this.root = null; // the chat root's bounds, window px
    this.resets = new Map(); // item → how often its selection was taken (idOf)
    this.barSize = { w: 200, h: BAR_H };
    this.focusIndex = 0;
    this.sideChat = false;
    this.lastAnchor = null;
  }

  // Cite and Ask take the selection, and T3 clears it then. A TextView keeps its selection while its
  // id stays, so the answer's views take a new one. Returns the answer's item.
  take() {
    const item = this.sel?.item;
    this.sel = null;
    this.parts.clear();
    this.at = null;
    this.lastAnchor = null;
    this.focusIndex = 0;
    if (item) this.resets.set(item, (this.resets.get(item) ?? 0) + 1);
    return item;
  }

  idOf(item, id) {
    const n = this.resets.get(item);
    return n ? `${id}~${n}` : id;
  }

  // Combine all active TextView parts for the selected answer into one bounding rect and passage.
  rebuild() {
    if (!this.parts.size) { this.sel = null; return; }
    const list = [...this.parts.values()].sort((a, b) => (a.bounds?.y ?? a.position?.y ?? 0) - (b.bounds?.y ?? b.position?.y ?? 0));
    const first = list[0];
    const last = list.at(-1);
    let bounds = null;
    for (const p of list) {
      if (!p.bounds) continue;
      if (!bounds) bounds = { ...p.bounds };
      else {
        const x = Math.min(bounds.x, p.bounds.x);
        const y = Math.min(bounds.y, p.bounds.y);
        const r = Math.max(bounds.x + bounds.width, p.bounds.x + p.bounds.width);
        const b = Math.max(bounds.y + bounds.height, p.bounds.y + p.bounds.height);
        bounds = { x, y, width: r - x, height: b - y };
      }
    }
    this.sel = {
      item: first.item,
      view: last.view,
      text: list.map((p) => p.text).join("\n\n"),
      position: last.position ?? first.position ?? null,
      bounds,
      firstLine: first.firstLine ?? first.bounds ?? null,
      lastLine: last.lastLine ?? last.bounds ?? null,
      rowY: first.rowY,
    };
  }

  // From an answer's TextView: `s` null when its selection went.
  changed(item, view, s) {
    if (!s) {
      if (!this.parts.delete(view)) return;
    } else {
      for (const [k, v] of this.parts) if (v.item !== item) this.parts.delete(k);
      const { offsets, top } = this.v.timeline;
      const rowY = (offsets.get(item) ?? 0) - top;
      this.parts.set(view, {
        item, view, text: s.text,
        position: s.position ?? null,
        bounds: s.bounds ?? null,
        firstLine: s.first_line ?? null,
        lastLine: s.last_line ?? null,
        rowY,
      });
    }
    this.rebuild();
    this.at = null;
    this.focusIndex = 0;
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

  dismiss(cx, { refocus = false } = {}) {
    if (!this.sel) return false;
    const wasFocused = this.focused();
    this.sel = null;
    this.parts.clear();
    this.at = null;
    this.focusIndex = 0;
    if (refocus || wasFocused) this.v.focusInput?.();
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

  tooLong() {
    const cite = this.citation();
    return !cite || cite.text.length > QUOTE_MAX;
  }

  focused() {
    return Boolean(this.focus?.is_focused?.());
  }

  actions() {
    if (this.tooLong()) return [];
    return this.sideChat ? ["cite", "side"] : ["cite"];
  }

  canFocus() {
    return this.shown() && !this.tooLong() && !this.focused();
  }

  focusFirst(cx) {
    if (!this.shown() || !this.actions().length || !this.focus) return false;
    this.focusIndex = 0;
    this.focus.focus();
    this.v.debug?.mark();
    cx.notify();
    return true;
  }

  step(delta, cx) {
    const list = this.actions();
    if (!list.length) return;
    this.focusIndex = (this.focusIndex + delta + list.length) % list.length;
    this.v.debug?.mark();
    cx.notify();
  }

  activate(cx) {
    const list = this.actions();
    const id = list[Math.min(this.focusIndex, list.length - 1)];
    const cite = this.citation();
    if (!id || !cite || cite.text.length > QUOTE_MAX) return;
    if (id === "cite") this.v.citeSelection(cite, cx);
    else if (id === "side") this.v.askInSideChat(cite, cx);
  }

  // Selection rect in chat layout pixels, tracking timeline scroll.
  rect() {
    const s = this.sel;
    const { offsets, top } = this.v.timeline;
    if (!s || !this.root || !offsets.has(s.item)) return null;
    const k = uiScale();
    const dy = offsets.get(s.item) - top - s.rowY;
    if (s.bounds) {
      const topY = (s.bounds.y - this.root.y) / k + dy;
      const bottomY = (s.bounds.y + s.bounds.height - this.root.y) / k + dy;
      return { left: (s.bounds.x - this.root.x) / k, top: topY, bottom: bottomY, width: s.bounds.width / k, height: bottomY - topY };
    }
    if (!s.position) return null;
    const y0 = (s.position.y - this.root.y) / k + dy;
    const x0 = (s.position.x - this.root.x) / k;
    return { left: x0, top: y0 - 11, bottom: y0 + 11, width: 1, height: 22 };
  }

  // Selection rect in logical window pixels for anchoring the comment editor.
  anchorBounds() {
    const r = this.rect();
    if (!r || !this.root) return null;
    const k = uiScale();
    return {
      x: this.root.x + r.left * k,
      y: this.root.y + r.top * k,
      width: Math.max(1, r.width * k),
      height: Math.max(1, r.height * k),
    };
  }

  shown() {
    const r = this.rect();
    if (!r || this.v.modalOpen()) return false;
    const viewBottom = this.v.timeline.viewH - this.v.overlayH();
    return r.bottom > 0 && r.top < viewBottom;
  }

  // `left`: the answers' left edge; `bottom`: the floating overlay's height (layout px).
  view(t, { left, bottom, sideChat }) {
    this.sideChat = Boolean(sideChat);
    if (!this.shown()) return null;
    const cite = this.citation();
    if (!cite) return null;
    const k = uiScale();
    const root = this.root;
    const selRect = this.rect();
    const anchor = this.anchorBounds();
    this.lastAnchor = anchor;
    const bounds = { left: 0, top: 0, right: root.width / k, bottom: root.height / k - bottom };
    const maxW = Math.max(120, bounds.right - bounds.left - 2 * MARGIN);
    const pos = resolveToolbarPosition({
      bounds,
      selection: { top: selRect.top, bottom: selRect.bottom },
      anchorLeft: left,
      size: { width: Math.min(this.barSize.w, maxW), height: this.barSize.h },
    });
    const long = cite.text.length > QUOTE_MAX;
    const isFocused = this.focused();
    const activeIndex = Math.min(this.focusIndex, sideChat ? 1 : 0);
    const button = (id, idx, name, label, tip, fn) => {
      const ring = isFocused && !long && activeIndex === idx;
      return h_flex().id(id).h(28).px(8).gap(6).items_center().rounded(6)
        .border_1().border_color(ring ? t.accent : alpha(t.border, 0))
        .when(ring, (e) => e.bg(t.hover))
        .text_size(12.5).font_medium().text_color(long ? t.dim : t.foreground).tooltip(tip)
        .when(long, (e) => e.opacity(0.5))
        .when(!long, (e) => e.cursor_pointer().hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => { cx.stop_propagation(); fn(cx); }))
        .child(icon(name, 14).text_color(t.muted)).child(label);
    };
    let bar = h_flex().id("selection-bar").flex_wrap().max_w(maxW).gap(2).p(3)
      .rounded(8).border_1().border_color(t.border).bg(t.popover).shadow_lg()
      .key_context(SELECTION_KEYS)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_size_change((sz, cx) => {
        const w = sz.width / k, h = sz.height / k;
        if (Math.abs(w - this.barSize.w) > 0.5 || Math.abs(h - this.barSize.h) > 0.5) {
          this.barSize = { w, h };
          cx.notify();
        }
      })
      .child(button("selection-cite", 0, "quote", long ? "Shorten selection" : "Cite",
        long ? "Selection is too long to cite" : withKey("Cite selection in composer", "citeSelection"),
        (cx) => this.v.citeSelection(cite, cx, anchor)))
      .when(sideChat, (e) => e.child(button("selection-side", 1, "messages-square", "Ask in side chat",
        "A new chat beside this one, from this conversation, citing the selection",
        (cx) => this.v.askInSideChat(cite, cx))));
    if (this.focus) {
      bar = bar.track_focus(this.focus)
        .on_action("herdrchat_sel_prev", (_e, cx) => this.step(-1, cx))
        .on_action("herdrchat_sel_next", (_e, cx) => this.step(1, cx))
        .on_action("herdrchat_sel_activate", (_e, cx) => this.activate(cx))
        .on_action("herdrchat_sel_dismiss", (_e, cx) => this.dismiss(cx, { refocus: true }));
    }
    if (!this.at) this.v.debug?.mark();
    this.at = { x: root.x + pos.x * k, y: root.y + pos.y * k, scale: k };
    return div().absolute().top(pos.y).left(pos.x).child(bar);
  }

  dump() {
    if (!this.sel) return null;
    const shown = this.shown();
    return {
      item: this.sel.item,
      text: this.sel.text,
      shown,
      at: shown ? this.at ?? null : null,
      rect: this.rect(),
      hasNativeBounds: Boolean(this.sel.bounds),
      focused: this.focused(),
      focusIndex: this.focused() ? this.focusIndex : null,
    };
  }
}
