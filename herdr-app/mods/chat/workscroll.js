// Virtualized, capped scroller for long expanded work groups (T3 Code's
// ExpandedWorkGroupEntries): caps height at min(288px, 50% viewport) +
// expanded-item allowance + 2-row overflow allowance, virtualizes visible rows,
// draws top/bottom scroll fades, remembers scroll position across close/reopen,
// and auto-follows live appends while at the bottom.

import { div } from "gpui-kit";
import { v_flex } from "gpui-base";
import { alpha, uiScale } from "./util.js";

export const WORK_ROW_EST = 28; // min-h-7
export const WORK_CAP_BASE = 288; // 18rem
export const WORK_ALLOWANCE = 56; // 2-row overflow allowance
const OVERSCAN = 140;

/** Pure layout & windowing calculation for a work group (unit-testable in Node). */
export function computeWorkWindow(items, state, { viewH = 800, expandedIds = null } = {}) {
  const n = items.length;
  const baseCap = Math.max(160, Math.min(WORK_CAP_BASE, Math.round((viewH || 800) * 0.5)));
  const offs = new Array(n);
  let total = 0;
  let extraExpanded = 0;
  for (let i = 0; i < n; i++) {
    offs[i] = total;
    const id = items[i].id;
    const h = state.heights.get(id) ?? WORK_ROW_EST;
    total += h;
    if (expandedIds?.has(id) && h > WORK_ROW_EST) {
      extraExpanded += Math.min(240, h - WORK_ROW_EST);
    }
  }
  const cap = Math.min(Math.max(baseCap, Math.round((viewH || 800) * 0.65)), baseCap + extraExpanded);
  const scrollable = total > cap + WORK_ALLOWANCE;
  if (!scrollable) {
    state.top = 0;
    state.follow = true;
    state.count = n;
    return { scrollable: false, cap: total, total, offs, first: 0, last: n, top: 0, maxTop: 0, topFade: false, bottomFade: false };
  }
  const maxTop = Math.max(0, total - cap);
  // Live append auto-follow: if new entries arrived while following the tail, stay at bottom.
  if (n > (state.count ?? n) && state.follow) state.top = maxTop;
  state.count = n;
  state.top = Math.max(0, Math.min(state.top ?? 0, maxTop));
  state.follow = state.top >= maxTop - 2;

  let first = 0;
  while (first < n && offs[first] + (state.heights.get(items[first].id) ?? WORK_ROW_EST) < state.top - OVERSCAN) first++;
  let last = first;
  while (last < n && offs[last] < state.top + cap + OVERSCAN) last++;
  return {
    scrollable: true,
    cap,
    total,
    offs,
    first,
    last,
    top: state.top,
    maxTop,
    topFade: state.top > 1,
    bottomFade: state.top < maxTop - 1,
  };
}

export function scrollWorkState(state, dy, maxTop) {
  if (maxTop <= 0) return false;
  const before = state.top ?? 0;
  const next = Math.max(0, Math.min(maxTop, before - dy));
  if (Math.abs(next - before) < 0.5) return false;
  state.top = next;
  state.follow = next >= maxTop - 2;
  return true;
}

function fadeBands(bg, edge) {
  const stops = edge === "top" ? [0.92, 0.65, 0.35, 0.12] : [0.12, 0.35, 0.65, 0.92];
  let el = v_flex().absolute().left(0).right(0).h(18).children(stops.map((a) => div().flex_1().bg(alpha(bg, a))));
  return edge === "top" ? el.top(0) : el.bottom(0);
}

export class WorkGroupScroller {
  constructor() {
    this.states = new Map(); // groupId -> { top, heights: Map, follow, count }
  }

  stateOf(id) {
    let s = this.states.get(id);
    if (!s) { s = { top: 0, heights: new Map(), follow: false, count: 0 }; this.states.set(id, s); }
    return s;
  }

  scrollBy(id, dy, viewH, items, expandedIds) {
    const s = this.stateOf(id);
    const w = computeWorkWindow(items, s, { viewH, expandedIds });
    if (!w.scrollable) return false;
    return scrollWorkState(s, dy, w.maxTop);
  }

  snapshot() {
    const out = [];
    for (const [id, s] of this.states) if (s.top > 0) out.push([id, Math.round(s.top)]);
    return out;
  }

  restore(entries) {
    this.states.clear();
    for (const [id, top] of entries ?? []) {
      this.states.set(id, { top: Number(top) || 0, heights: new Map(), follow: false, count: 0 });
    }
  }

  render(groupId, items, renderItem, c) {
    const t = c.t;
    const state = this.stateOf(groupId);
    const w = computeWorkWindow(items, state, { viewH: c.viewH ?? 800, expandedIds: c.expanded });
    if (!w.scrollable) {
      return v_flex().id(`grp-cards-${groupId}`).flex_none().pl(16)
        .children(items.map((m) => div().w_full().min_h(WORK_ROW_EST).child(renderItem(m))
          .on_size_change((sz) => {
            const h = sz.height / uiScale();
            if (Math.abs(h - (state.heights.get(m.id) ?? 0)) > 0.5) state.heights.set(m.id, h);
          })));
    }
    const visible = [];
    for (let i = w.first; i < w.last; i++) {
      const m = items[i];
      visible.push(div().id(`grp-item-${groupId}-${m.id}`).w_full().min_h(WORK_ROW_EST).flex_none()
        .child(renderItem(m))
        .on_size_change((sz, cx) => {
          const h = sz.height / uiScale();
          const prev = state.heights.get(m.id);
          if (prev !== undefined && Math.abs(h - prev) <= 0.5) return;
          state.heights.set(m.id, h);
          cx.notify();
        }));
    }
    const thumbH = Math.max(24, (w.cap * w.cap) / Math.max(1, w.total));
    const thumbY = ((w.cap - thumbH) * w.top) / Math.max(1, w.maxTop);
    return div().id(`grp-scroll-${groupId}`).relative().w_full().h(w.cap).overflow_hidden().pl(16)
      .on_scroll_wheel((e, cx) => {
        if (scrollWorkState(state, e.delta.y / uiScale(), w.maxTop)) {
          cx.stop_propagation();
          c.onGroupScroll?.();
          cx.notify();
        }
      })
      .child(v_flex().absolute().left(16).right(8).top((w.offs[w.first] ?? 0) - w.top).children(visible))
      .when(w.topFade, (e) => e.child(fadeBands(t.background, "top")))
      .when(w.bottomFade, (e) => e.child(fadeBands(t.background, "bottom")))
      .child(div().absolute().right(1).top(thumbY).w(4).h(thumbH).rounded(2).bg(alpha(t.muted, 0.32)));
  }

  dump() {
    const out = {};
    for (const [id, s] of this.states) {
      out[id] = { top: Math.round(s.top ?? 0), follow: Boolean(s.follow), count: s.count ?? 0 };
    }
    return out;
  }
}
