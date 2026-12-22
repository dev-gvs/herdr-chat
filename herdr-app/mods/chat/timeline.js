// The timeline's own scroller. Only the rows on screen (plus some margin)
// are built, as ordinary elements, so cards can have their own click and
// hover handlers (rows of the app's virtual lists can't). Each row's height
// is measured with on_size_change once drawn; unmeasured rows use an
// estimate. While sticky, the last row's bottom is pinned to the viewport's
// bottom (absolute bottom 0), so a growing streamed answer needs no second
// layout pass. Scrolling up unsticks; reaching the bottom sticks again.
// The composer floats over the viewport's bottom (main.js): `pad` reserves its
// height under the last row, so the end of the chat can scroll clear of it.
// A new row is drawn in the frame that makes room for it, with no fade: the
// rows above move at once, so a fade would show a blank hole first (#16).
//
// Every height and offset here is in layout px, the unit top() and bottom()
// take. What the window reports (on_size_change, a wheel's delta) is in window
// pt, layout px × the UI zoom: `scale()` (the mod's, util.js uiScale) converts
// each one where it's read (#28). A row's height in layout px doesn't change
// with the zoom (its text sizes are layout px), so a stored height stays right
// across a zoom change; the viewport's doesn't, so viewH is derived from its
// reported height at the current scale.

import { div } from "gpui-kit";
import { v_flex } from "gpui-base";
import { withA11y } from "./announcer.js";

const OVERSCAN = 400;
export const TURN_ANCHOR_OFFSET = 24; // T3 Code's CHAT_TIMELINE_ANCHOR_OFFSET
const EST = { user: 80, assistant: 120, thinking: 34, tool: 44, notice: 32, custom: 56, group: 40, footer: 32, activity: 38, switch: 34, proposed_plan: 200, mcp_sign_in: 120, secret_request: 180 };

export class Timeline {
  // scale(): window pt per layout px, read when a size or a wheel event comes in.
  constructor(id, scale) {
    this.id = id;
    this.scale = scale;
    this.heights = new Map();
    this.offsets = new Map();
    this.sticky = true;
    this.top = 0;
    this.total = 0;
    this.contentTotal = 0; // real height without new-turn spacer
    this.spaceFor = null;
    this.extraPad = 0;
    this.shown = [];
    this.viewPt = 0; // the viewport's height as reported (window pt)
    this.anchor = null; // history went in front: {rows: [{id, dy}] on screen then, laid: `laid` then}
    this.turnAnchor = null; // newly sent user row pinned at TURN_ANCHOR_OFFSET from top
    this.laid = null; // the last view()'s layout: {items, offs (layout px)}
    this.heightsSeen = null; // debug only (trace()): row id → [[ms, height]…], the heights it was measured at
  }

  get viewH() {
    return this.viewPt / this.scale();
  }

  get scrollHeight() {
    return this.contentTotal + this.extraPad;
  }

  get atEnd() {
    return this.sticky || this.top >= Math.max(0, this.scrollHeight - this.viewH) - 2;
  }

  h(r) {
    return this.heights.get(r.id) ?? r.est ?? EST[r.kind === "item" ? r.item.kind : r.kind] ?? 60;
  }

  // The wheel over the timeline, or over the composer floating on it (main.js `blocking`).
  wheel(e, cx) {
    const before = [this.top, this.sticky];
    this.scrollBy(e.delta.y / this.scale()); // window pt: the content follows the finger
    if (before[0] !== this.top || before[1] !== this.sticky) cx.notify();
  }

  scrub(y, height, cx) {
    this.motion = null;
    const max = Math.max(0, this.scrollHeight - this.viewH);
    const wasAtEnd = this.turnAnchor && this.atEnd;
    this.top = max * Math.max(0, Math.min(1, y / Math.max(1, this.viewH - height)));
    if (wasAtEnd && this.top >= max) return;
    this.turnAnchor = this.want = null;
    this.sticky = this.top >= max;
    if (this.sticky) this.toBottom();
    cx.notify();
  }

  scrollBy(dy) {
    this.motion = null;
    this.want = null;
    if (!dy) return;
    if (this.turnAnchor) {
      if (dy < 0 && this.atEnd) return;
      this.turnAnchor = null;
    }
    if (this.total <= this.viewH) {
      this.sticky = true;
      this.top = 0;
      return;
    }
    if (this.sticky && dy > 0) {
      this.sticky = false;
      this.top = Math.max(0, this.total - this.viewH);
    }
    if (this.sticky) return;
    this.top -= dy;
    if (this.top < 0) this.top = 0;
    if (dy < 0 && this.top >= this.total - this.viewH - 2) this.toBottom();
  }

  // Debug: the rows built, in order, each with its y in the viewport (layout px).
  rowsAt() {
    return [...this.offsets].map(([id, o]) => ({ id, y: Math.round(o - this.top) }));
  }

  trace(debug) {
    this.heightsSeen = debug.trace();
  }

  rowOffset(id) {
    return this.laid?.offs[this.laid.items.findIndex(item => item.id === id)];
  }

  animateTo(target, cx, follow = false) {
    const from = this.top;
    const to = Math.max(0, Math.min(target, this.contentTotal - this.viewH));
    const motion = this.motion = {};
    this.want = this.turnAnchor = this.anchor = null;
    this.spaceFor = null;
    this.extraPad = 0;
    this.sticky = false;
    if (this.reducedMotion) {
      this.motion = null;
      this.top = to;
      if (follow) this.toBottom();
      cx.notify();
      return;
    }
    cx.spawn(async ctx => {
      const start = Date.now();
      while (this.motion === motion) {
        const f = Math.min(1, (Date.now() - start) / 200);
        this.top = from + (to - from) * (1 - (1 - f) ** 3);
        if (f === 1) {
          this.motion = null;
          if (follow) this.toBottom();
        }
        ctx.notify();
        if (f === 1) break;
        await ctx.sleep(16);
      }
    });
  }

  toBottom() {
    this.motion = null;
    this.sticky = true;
    this.want = null;
    this.turnAnchor = null;
    this.spaceFor = null;
    this.extraPad = 0;
  }

  // Pin a newly sent user row near the top (24px) so reading space opens below as the answer streams.
  anchorTurn(id) {
    this.motion = null;
    if (!id) return;
    this.anchor = null;
    this.turnAnchor = { id };
    // Manual navigation stops positioning but still needs the same scroll range.
    this.spaceFor = id;
    this.sticky = false;
    this.want = null;
  }

  // Capture current reading position for cross-session restoration.
  snapshotPosition() {
    const id = this.firstShown();
    const off = id != null ? this.offsets.get(id) : undefined;
    return {
      rowId: id,
      offsetWithinRow: off !== undefined ? Math.max(0, this.top - off) : 0,
      scrollOffset: this.top,
      atEnd: this.atEnd,
      ...(this.spaceFor ? { spaceFor: this.spaceFor, pinned: Boolean(this.turnAnchor) } : {}),
    };
  }

  // Restore a previously remembered reading position.
  restorePosition(pos) {
    this.motion = null;
    if (pos?.pinned && pos.spaceFor) return this.anchorTurn(pos.spaceFor);
    if (!pos || pos.atEnd) return this.toBottom();
    this.sticky = false;
    this.turnAnchor = null;
    this.spaceFor = pos.spaceFor ?? null;
    this.extraPad = 0;
    if (pos.rowId) {
      this.want = { id: pos.rowId, frac: 0, at: -(pos.offsetWithinRow ?? 0), frames: 0, fallbackTop: pos.scrollOffset ?? 0 };
    } else {
      this.top = Math.max(0, pos.scrollOffset ?? 0);
    }
  }

  // Scrolls row `id` on screen, `frac` of the way down it `at` px from the top, else a third of the way
  // down (find: about where the match is in a long message). Held a few frames, as the rows above it
  // are measured.
  reveal(id, frac = 0, at = null) {
    this.motion = null;
    this.turnAnchor = this.spaceFor = null;
    this.extraPad = 0;
    this.want = { id, frac, at, frames: 0 };
  }

  // The first row on screen, by id.
  firstShown() {
    for (const id of this.shown) {
      const off = this.offsets.get(id);
      if (off !== undefined && off + (this.heights.get(id) ?? 0) > this.top) return id;
    }
    return this.shown[0] ?? null;
  }

  // Items were put in front (history): keep what's on screen where it is. The
  // next view() finds one of the rows shown now and puts it back at the same
  // y. (The items themselves don't say how much room they take: tools and
  // thinking fold into groups, and some items draw nothing.) When none of them
  // is left (all regrouped), top moves by as much as the first row that was
  // there before did: the estimated height of the new rows in front of it.
  prepended() {
    if (this.sticky) return;
    this.anchor = { rows: this.shown.map((id) => ({ id, dy: (this.offsets.get(id) ?? 0) - this.top })), laid: this.laid };
  }

  // The view's top after a prepend, laid out at `offs` now (null: leave it).
  anchored(items, offs) {
    const index = new Map(items.map((it, i) => [it.id, i]));
    const kept = this.anchor.rows.find((x) => index.has(x.id));
    if (kept) return offs[index.get(kept.id)] - kept.dy;
    const was = this.anchor.laid;
    if (!was) return null;
    const before = new Map(was.items.map((it, i) => [it.id, i]));
    const i = items.findIndex((it) => before.has(it.id));
    return i < 0 ? null : this.top + offs[i] - was.offs[before.get(items[i].id)];
  }

  // items: the rows (rows.js); row(r): its element; onNearTop(): page older
  // items; thumb: the scrollbar's color (drawn at the pane's edge while scrolled up);
  // pad: the room under the last row (layout px).
  view(items, row, { onNearTop = undefined, thumb = undefined, thumbHover = thumb, pad = 0, selected = null } = {}) {
    this.pad = pad;
    let total = 0;
    const offs = new Array(items.length);
    for (let i = 0; i < items.length; i++) {
      offs[i] = total;
      total += this.h(items[i]);
    }
    total += pad;
    this.contentTotal = total;
    let extraPad = 0;
    if (this.spaceFor) {
      const ai = items.findIndex((r) => r.id === this.spaceFor);
      if (ai >= 0) {
        const anchorOff = offs[ai];
        const afterH = total - anchorOff;
        if (anchorOff > TURN_ANCHOR_OFFSET) {
          extraPad = Math.max(0, (this.viewH - TURN_ANCHOR_OFFSET) - afterH);
        }
        if (this.turnAnchor) {
          this.top = Math.max(0, anchorOff - TURN_ANCHOR_OFFSET);
          this.sticky = false;
        }
      } else {
        this.turnAnchor = null;
      }
      if (!this.turnAnchor && !extraPad) this.spaceFor = null;
    }
    this.extraPad = extraPad;
    total += extraPad;
    this.total = total;
    if (this.anchor) {
      const top = this.sticky ? null : this.anchored(items, offs);
      if (top != null) this.top = top;
      this.anchor = null;
    }
    if (this.want) {
      const i = items.findIndex((r) => r.id === this.want.id);
      if (i < 0) {
        if (this.want.fallbackTop != null && total > this.viewH) {
          this.top = Math.max(0, Math.min(this.want.fallbackTop, total - this.viewH));
          this.sticky = this.top >= total - this.viewH - 2;
        }
        this.want = null;
      } else if (this.want.frames++ > 4) {
        this.want = null;
      } else if (total > this.viewH) {
        const y = offs[i] + this.want.frac * this.h(items[i]) - (this.want.at ?? this.viewH / 3);
        this.top = Math.max(0, Math.min(y, total - this.viewH));
        this.sticky = this.top >= total - this.viewH - 2;
      }
    }
    this.laid = { items, offs };
    const rows = [];
    let first, place;
    if (this.sticky || total <= this.viewH) {
      let used = 0;
      let i = items.length - 1;
      while (i >= 0 && used < this.viewH + OVERSCAN) used += this.h(items[i--]);
      first = i + 1;
      for (let k = first; k < items.length; k++) rows.push(k);
      this.top = Math.max(0, total - this.viewH);
      place = (e) => (total <= this.viewH ? e.top(0) : e.bottom(pad));
    } else {
      this.top = Math.max(0, Math.min(this.top, total - this.viewH));
      let i = 0;
      while (i < items.length && offs[i] + this.h(items[i]) < this.top - OVERSCAN) i++;
      while (i < items.length && offs[i] + this.h(items[i]) <= this.top) rows.push(i++);
      first = i;
      while (i < items.length && offs[i] < this.top + this.viewH + OVERSCAN) rows.push(i++);
      place = (e) => e.top((offs[first] ?? total - pad) - this.top);
    }
    this.offsets = new Map(rows.map((i) => [items[i].id, offs[i]]));
    this.shown = rows.map((i) => items[i].id);
    if (this.top < 300 && onNearTop && !this.sticky) onNearTop();
    else if (this.sticky && total < this.viewH && onNearTop) onNearTop();
    const measured = (it) => div().id(`row-${it.id}`).w_full().flex_none()
      .child(row(it)).on_size_change((s, cx) => {
      const h = s.height / this.scale();
      const old = this.heights.get(it.id);
      if (old !== undefined && Math.abs(old - h) < 0.01) return;
      const was = this.h(it); // the height it was laid out with: its last measure, else the estimate
      this.heights.set(it.id, h);
      this.heightsSeen?.add(it.id, Math.round(h));
      const dh = h - was;
      const off = this.offsets.get(it.id);
      if (off !== undefined) this.total += dh;
      // Only a row strictly above the viewport shifts what's on screen; a row straddling
      // `this.top` (e.g. a long streaming reply) grows downward without moving its visible
      // top. Rows after any resized row still shift their offsets (for same-frame callbacks
      // and prepend anchors).
      if (!this.sticky && off !== undefined) {
        if (off + was <= this.top) this.top = Math.max(0, this.top + dh);
        let after = false;
        for (const [id, o] of this.offsets) {
          if (after) this.offsets.set(id, o + dh);
          else if (id === it.id) after = true;
        }
      }
      // Sticky, a known row growing needs no redraw unless total just crossed viewH (top(0) → bottom(pad)).
      const crossed = off !== undefined && this.total - dh <= this.viewH && this.total > this.viewH;
      if (!this.sticky || old === undefined || crossed) cx.notify();
    });
    // Markdown can resize after a remount, before on_size_change can correct top.
    // Above the view, measure at full height without pushing the visible rows.
    const slot = (i) => v_flex().id(`slot-${items[i].id}`).w_full().flex_none()
      .when(i < first, (e) => e.h(0).overflow_hidden())
      .child(measured(items[i]));
    const children = rows.map(slot);
    // GPUI clears the native selection if its TextView disappears or changes ancestry.
    if (selected && !this.offsets.has(selected) && rows.length) {
      const i = items.findIndex((it) => it.id === selected);
      if (i >= 0) children.push(slot(i).absolute().left(0).top(offs[i] - (offs[first] ?? total - pad)));
    }
    return withA11y(div().id(this.id).relative().flex_1().min_h(0).w_full().overflow_hidden(), { role: "log", label: "Conversation" })
      .on_size_change((s, cx) => {
        if (s.height === this.viewPt) return;
        this.viewPt = s.height;
        cx.notify();
      })
      .on_scroll_wheel((e, cx) => this.wheel(e, cx))
      .child(place(v_flex().absolute().left(0).right(0)).children(children))
      .when(this.scrollHeight > this.viewH && this.viewH > 28 && Boolean(thumb), (e) => {
        const h = Math.max(28, this.viewH ** 2 / this.scrollHeight);
        const y = (this.viewH - h) * Math.min(1, this.top / (this.scrollHeight - this.viewH));
        const track = div().id("timeline-track").absolute().right(0).top(0).bottom(0).w(10).cursor_pointer()
          .on_mouse_down("left", (ev, cx) => {
            cx.stop_propagation();
            const local = ev.local_position.y / this.scale();
            const grab = local >= y && local <= y + h ? local - y : h / 2;
            this.drag = { origin: ev.position.y / this.scale() - local, grab };
            this.scrub(local - grab, h, cx);
          });
        const end = (_ev, cx) => {
          if (this.drag) { this.drag = null; cx.notify(); }
        };
        const move = (ev, cx) => {
          if (!this.drag) return;
          if ("pressed_button" in ev && ev.pressed_button !== "left") return end(ev, cx);
          this.scrub(ev.position.y / this.scale() - this.drag.origin - this.drag.grab, h, cx);
        };
        if (typeof e.on_window_mouse_move === "function" && typeof e.on_window_mouse_up === "function") {
          e = e.on_window_mouse_move(move).on_window_mouse_up("left", end);
        } else {
          e = e.on_mouse_move(move).on_mouse_up("left", end).on_hover((on, cx) => { if (!on) end(null, cx); });
        }
        return e.child(track.child(div().id("timeline-thumb").absolute().right(2).top(y).w(6).min_h(28).h(h).rounded(3)
          .bg(this.drag ? thumbHover : thumb).hover(s => s.bg(thumbHover))));
      });
  }
}
