import { uiSize } from "./appearance.js";
// The timeline minimap (T3 Code's TimelineMinimap): a strip per turn in the gutter left of the answers. The
// pointer over it previews the turn under it, a click goes there, and the arrows above and below it go to the
// turn before and after the one being read.
//
// - Its numbers are T3's (MessagesTimeline.logic): the rail is 8 px a turn, at most the timeline's height less
//   14.75rem, centered; strips closer than 5 px share one; the turn under the pointer is the nearest by
//   rounding; the strips beside it shrink like T3's fisheye.
// - Always shown in a gutter of 48 px or more, else only while the pointer is over its hit strip (T3 again).
// - Only the turns loaded: older history comes in as the timeline scrolls up to it.

import { clampLines } from "./textstyle.js";
import { div } from "gpui-kit";
import { h_flex, v_flex, TextView } from "gpui-base";
import { glassBorder, alpha, glass, icon, unwrapHc } from "./util.js";
import { plainLine } from "./plaintext.js";
import { parseSent, partText } from "./quote.js";

const MIN_ITEMS = 2;
const SPACING = 8;
const TARGET = 24; // where a turn gone to lands, layout px under the timeline's top
const MIN_MARK = 5;
const PERSISTENT = 48;
const HIT_LEFT = 32, HIT_MAX = 40, REACH = 14;
const RAIL_ROOM = 236; // T3's 14.75rem
const STRIP_W = 24;
const FISHEYE = [1, 0.667, 0.417, 0.333];
const CARD_W = 320;
const ANSWER_CHARS = 123; // three lines of 14 px text in the card
const NAV = 20;
const KEYS = "HerdrChatMinimap";
const ACTIONS = { up: "prev", down: "next", home: "first", end: "last", enter: "go", space: "go", escape: "leave" };

export function bindMinimapKeys(cx) {
  cx.bind_keys(Object.entries(ACTIONS).map(([keystroke, action]) => ({ keystroke, action: `herdrchat_minimap_${action}`, context: KEYS })));
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const topPct = (i, n) => (n <= 1 ? 0 : clamp(i, 0, n - 1) / (n - 1));
const markCount = (n, railH) => (railH <= 0 ? n : Math.min(n, Math.max(2, Math.floor(railH / MIN_MARK) + 1)));
const markOf = (i, n, marks) => (marks >= n ? i : Math.round((i / (n - 1)) * (marks - 1)));

export function hitStrip(gutter) {
  const g = Number.isFinite(gutter) ? Math.max(0, Math.floor(gutter)) : 0;
  if (g < HIT_LEFT + REACH) return { left: 0, width: Math.min(8, g) };
  return { left: HIT_LEFT, width: Math.min(HIT_MAX, g - HIT_LEFT) };
}

export const railHeight = (n, viewH) => Math.min(Math.max(1, (n - 1) * SPACING), Math.max(64, viewH - RAIL_ROOM));

export function previewText(text) {
  const badges = text.replace(/\[!\[([^\]]*)\]\([^)]*\)\]\([^)]*\)/g, "![$1](badge)")
    .replace(/(?:!\[[^\]]*\]\([^)]*\))+/g, group =>
      [...group.matchAll(/!\[([^\]]*)\]/g)].map(m => m[1]).filter(Boolean).join(" "));
  return plainLine(badges.replace(/^\s*\[\^[^\]]+\]:.*$/gm, "").replace(/\[\^[^\]]+\]/g, "")
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+\[X\]/gm, "[x]"));
}

function userLine(text) {
  const env = unwrapHc(text);
  if (env.from) return previewText(env.text);
  const sent = parseSent(text);
  return previewText(sent.parts.map(partText).join(" "));
}

function answerLines(text) {
  const line = plainLine(text);
  if (line.length <= ANSWER_CHARS) return line;
  const cut = line.slice(0, ANSWER_CHARS);
  const space = cut.lastIndexOf(" ");
  return `${space > ANSWER_CHARS * 0.7 ? cut.slice(0, space) : cut}…`;
}

// The turns as T3 derives them: each user message's row, and the last answer with text before the next one.
export function turns(rows, items) {
  const answer = new Map();
  let user = null;
  for (const it of items) {
    if (it.kind === "user") user = it.id;
    else if (user && it.kind === "assistant" && /\S/.test(it.text ?? "")) answer.set(user, it.text);
  }
  const out = [];
  rows.forEach((r, row) => {
    if (r.kind === "item" && r.item.kind === "user") out.push({ id: r.id, row, item: r.item, answer: answer.get(r.id) ?? null });
  });
  return out;
}

// The rows overlapping [a, b) (layout px), as a range of row indices.
function visibleRows(laid, h, a, b) {
  let start = null, end = null;
  for (let i = 0; i < laid.items.length; i++) {
    const top = laid.offs[i];
    if (top >= b) break;
    if (top + Math.max(1, h(laid.items[i])) > a) { start ??= i; end = i; }
  }
  return { start, end };
}

// T3's resolveTimelineMinimapCurrentIndex: the first user message in view, else the turn being read.
function currentOf(list, range) {
  if (range.start == null) return null;
  let before = null;
  for (let i = 0; i < list.length; i++) {
    if (list[i].row >= range.start) return list[i].row <= range.end ? i : before;
    before = i;
  }
  return before;
}

export class Minimap {
  constructor(view, focus) {
    this.v = view;
    this.focus = focus;
    this.active = null; // the turn previewed (pointer or keys), by index
    this.hovered = false;
    this.pressed = false; // the press began on the strip, so a drag over it scrubs
    this.list = [];
    this.current = null;
    this.atEnd = true;
    this.geo = null; // {left, top, width, height}: the rail in the timeline, layout px
  }

  // The state the last view() worked out, from the timeline's last layout.
  measure() {
    const tl = this.v.timeline;
    const laid = tl.laid;
    this.list = laid ? turns(laid.items, this.v.store.items) : [];
    if (!laid || this.list.length < MIN_ITEMS) return null;
    const h = (r) => tl.h(r);
    const bottom = tl.top + tl.viewH - (tl.pad ?? 0);
    const shown = visibleRows(laid, h, tl.top, bottom);
    this.current = currentOf(this.list, visibleRows(laid, h, tl.top + TARGET + 1, bottom));
    this.atEnd = tl.sticky || tl.total <= tl.viewH || tl.top >= tl.total - tl.viewH - 1;
    return shown;
  }

  go(i, cx) {
    const turn = this.list[i];
    if (!turn) return;
    const t = this.v.timeline;
    const offset = t.rowOffset?.(turn.id);
    if (offset != null && cx) t.animateTo(offset - TARGET, cx);
    else t.reveal(turn.id, 0, TARGET);
    this.v.debug?.mark();
    cx?.notify();
  }

  step(delta, cx) {
    if (!this.list.length) return;
    const base = this.active ?? this.current ?? 0;
    this.active = clamp(base + delta, 0, this.list.length - 1);
    cx.notify();
  }

  key(action, cx) {
    const n = this.list.length;
    if (action === "prev") this.step(-1, cx);
    else if (action === "next") this.step(1, cx);
    else if (action === "first") { this.active = 0; cx.notify(); }
    else if (action === "last") { this.active = n - 1; cx.notify(); }
    else if (action === "go") { if (this.active != null) this.go(this.active, cx); }
    else if (action === "leave") {
      if (this.active != null) { this.active = null; cx.notify(); } else this.v.focusInput();
    }
  }

  // The previous or next turn from the one being read (the arrows above and below the rail).
  neighbour(delta) {
    if (this.current == null) return null;
    if (delta > 0 && this.atEnd) return null;
    const i = this.current + delta;
    return i >= 0 && i < this.list.length ? i : null;
  }

  release(cx) {
    if (!this.passThrough && !this.pressed) return;
    this.pressed = false;
    if (this.passThrough) {
      this.hovered = this.passThrough = false;
      this.active = null;
    }
    cx.notify();
  }

  pointerAt(e) {
    if (!e?.bounds?.height || !this.geo || !this.list.length || !e.position) return null;
    const pad = (e.bounds.height * 4) / Math.max(1, this.geo.height + 8); // the hit area's 4 px above and below
    const y = (e.position.y - e.bounds.y - pad) / Math.max(1, e.bounds.height - 2 * pad);
    return Math.round(clamp(y, 0, 1) * (this.list.length - 1));
  }

  // gutter: the space left of the answers (layout px); viewH: the timeline's height.
  view(t, { gutter, viewH, header = 0 }) {
    header = Math.min(header, Math.max(0, viewH / 3));
    viewH += header;
    if (this.passThrough) return null;
    const shown = this.measure();
    if (!shown) { this.geo = null; return null; }
    const n = this.list.length;
    const hit = hitStrip(gutter);
    if (hit.width <= 0) { this.geo = null; return null; }
    const height = Math.min(railHeight(n, viewH), Math.max(1, viewH - 2 * (NAV + 8)));
    const top = (viewH - height) / 2 - header;
    this.geo = { left: hit.left, top, width: hit.width, height };
    const focused = this.focus?.is_focused() ?? false;
    if (!this.hovered && !focused && !this.pressed) this.active = null;
    else if (focused && !this.wasFocused && this.active == null) this.active = this.current ?? 0; // T3's onFocus
    this.wasFocused = focused;
    const active = this.active != null && this.active < n ? this.active : null;
    const visible = gutter >= PERSISTENT || this.hovered || focused || this.pressed;

    const marks = markCount(n, height);
    const inView = new Array(marks).fill(false);
    this.list.forEach((turn, i) => {
      const next = this.list[i + 1]?.row;
      if (shown.start != null && turn.row <= shown.end && (next === undefined || next > shown.start)) inView[markOf(i, n, marks)] = true;
    });
    this.inView = inView;
    const activeMark = active == null ? null : markOf(active, n, marks);
    const strips = inView.map((lit, m) => {
      const d = activeMark == null ? null : Math.abs(m - activeMark);
      const scale = d == null ? FISHEYE[3] : FISHEYE[Math.min(d, 3)];
      const color = lit ? alpha(t.foreground, 0.55) : alpha(t.muted, d === 0 ? 0.6 : 0.25);
      return div().id("mark-" + m).transition("width", { duration: this.v.appearance?.motion === false ? 0 : 150, easing: "ease-out" }).absolute().left(0).top(4 + topPct(m, marks) * height - 1).h(2).w(STRIP_W * scale).rounded(1).bg(color);
    });

    let rail = div().id("minimap-rail").transition("opacity", { duration: this.v.appearance?.motion === false ? 0 : 150, easing: "ease-out" }).opacity(visible ? 1 : 0).absolute().left(0).top(NAV + 6 - 4).w(hit.width).h(height + 8).cursor_pointer()
      .key_context(KEYS)
      .on_scroll_wheel((e, cx) => { cx.stop_propagation(); this.v.wheelTimeline(e, cx); })
      .on_mouse_down("left", (e, cx) => {
        this.pressed = true;
        this.active = this.pointerAt(e);
        cx.notify();
      })
      .on_mouse_up("left", () => { this.pressed = false; })
      .on_mouse_move((e, cx) => {
        if (e.pressed_button && !this.pressed && !this.passThrough) { this.passThrough = true; cx.notify(); return; }
        const i = this.pointerAt(e);
        if (i != null && i !== this.active) { this.active = i; if (this.pressed) this.v.timeline.reveal(this.list[i].id, 0, TARGET); cx.notify(); }
      })
      // T3 lets go of the keyboard focus after a click: the keys go back to the composer.
      .on_click((_e, cx) => {
        this.pressed = false;
        if (this.active != null) this.go(this.active, cx);
        this.v.focusInput();
      })
      .children(strips);
    if (this.pressed && typeof rail.on_window_mouse_move === "function") {
      rail = rail.on_window_mouse_move((e, cx) => {
        if (!this.pressed) return;
        if (e.pressed_button !== "left") return this.release(cx);
        const i = this.pointerAt(e);
        if (i == null || i === this.active) return;
        this.active = i;
        this.v.timeline.reveal(this.list[i].id, 0, TARGET);
        cx.notify();
      });
    }
    if (this.focus) {
      rail = rail.track_focus(this.focus).tab_stop(true);
      for (const action of new Set(Object.values(ACTIONS))) rail = rail.on_action(`herdrchat_minimap_${action}`, (_e, cx) => this.key(action, cx));
    }

    const nav = (delta) => {
      const to = this.neighbour(delta);
      const label = delta < 0 ? "Previous turn" : "Next turn";
      return h_flex().id(delta < 0 ? "minimap-prev" : "minimap-next").absolute().left(Math.max(0, 4 - NAV / 2))
        .top(delta < 0 ? 0 : NAV + 6 + height + 6).w(NAV).h(NAV).items_center().justify_center().rounded(5)
        .tooltip(label)
        .when(to == null, (e) => e.opacity(0.35))
        .when(to != null, (e) => e.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => { cx.stop_propagation(); this.go(to, cx); }))
        .child(icon(delta < 0 ? "chevron-up" : "chevron-down", 16).text_color(alpha(t.foreground, 0.9)));
    };

    const turn = active == null ? null : this.list[active];
    const card = turn ? (() => {
      const y = NAV + 6 + topPct(active, n) * height;
      const user = userLine(turn.item.text ?? "") || "User message";
      const summary = previewText(turn.answer ?? "");
      const escaped = summary.replace(/[\\`*_\[\]<>#~|]/g, "\\$&");
      const answer = summary ? clampLines(TextView.markdown(`map-${turn.id}`, escaped), 3, () => answerLines(summary)) : null;
      return div().absolute().left(HIT_LEFT).top(clamp(y - 100, NAV + 6 - top - header, Math.max(NAV + 6 - top - header, viewH - header - top + NAV + 6 - 200))).h(Math.min(200, viewH)).overflow_hidden().w(Math.min(CARD_W, Math.max(96, (this.v.width || 400) - hit.left - HIT_LEFT - 12))).flex().flex_col().justify_center()
        .child(v_flex().p(12).rounded(12).border_1().border_color(glassBorder(t)).bg(glass(t, t.popover, true)).shadow_lg()
          .child(div().text_size(uiSize(this.v, 14)).line_height("20px").font_medium().text_color(t.foreground).truncate().child(user))
          .when(Boolean(answer), (e) => e.child(div().mt(4).text_size(uiSize(this.v, 14)).line_height("20px").text_color(t.muted).child(answer))));
    })() : null;

    return div().id("minimap").absolute().left(hit.left).top(top - NAV - 6).w(Math.max(hit.width, 8)).h(height + 2 * (NAV + 6))
      .on_hover((on, cx) => {
        if (on === this.hovered) return;
        this.hovered = on;
        if (!on && !this.pressed) this.active = null;
        cx.notify();
      })
      .child(rail)
      .when(visible && (this.hovered || focused), (e) => e.child(nav(-1)).child(nav(1)))
      .children(card ? [card] : []);
  }

  dump() {
    if (!this.geo) return null;
    return { count: this.list.length, ids: this.list.map((x) => x.id), current: this.current, atEnd: this.atEnd, active: this.active,
      hovered: this.hovered, focused: this.focus?.is_focused() ?? false, inView: this.inView ?? [], geo: this.geo };
  }
}
