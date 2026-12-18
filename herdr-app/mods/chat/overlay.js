import * as kit from "gpui-kit";
// The floating composer's pieces (T3 Code's composer overlay, ChatView.tsx).
// The overlay sits over the timeline, so what it draws has to hide the rows
// under it, and the pointer over it must not reach them.

import { div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { icon, alpha } from "./util.js";

// A tinted card (a 7 % color over nothing) on the page's color, so the
// timeline doesn't show through it. GPUI has no backdrop blur for T3's glass.
export function solid(el, r, t) {
  return el ? div().w_full().rounded(r).bg(t.background).child(el) : null;
}

// T3's stack is pointer-events-auto over a pointer-events-none overlay. A GPUI
// element doesn't occlude what's under it: every handler whose box holds the
// pointer gets the event, the topmost first. So the stack takes the presses,
// the wheel and the pointer's moves (hovers, tooltips) once its own children
// have had them, and the rows under it never see them.
export function blocking(el, onWheel = undefined) {
  const stop = (_e, cx) => cx.stop_propagation();
  for (const b of ["left", "right", "middle"]) el = el.on_mouse_down(b, stop).on_mouse_up(b, stop);
  return el.on_scroll_wheel((e, cx) => { onWheel?.(e, cx); cx.stop_propagation(); }).on_mouse_move(stop).cursor_default();
}

export function fade(color, from, to, height, gradient = kit.linear_gradient ?? kit.Background?.linear_gradient) {
  const layer = div().h(height);
  if (typeof gradient === "function") {
    try {
      return layer.bg(gradient(180, alpha(color, from), alpha(color, to)));
    } catch {
      // Some hosts support gradients on paths only.
    }
  }
  return layer.flex().flex_col().children(Array.from({ length: 12 }, (_, i) =>
    div().h(height / 12).w_full().bg(alpha(color, from + (to - from) * i / 11))));
}

export function topFade(t) {
  return fade(t.bg ?? t.background, 1, 0, 24).absolute().top(0).left(0).right(10);
}

export function fileDragOverlay(t) {
  let frame = div().absolute();
  frame = typeof frame.inset === "function" ? frame.inset(8) : frame.top(8).bottom(8).left(8).right(8);
  frame = typeof frame.border_2 === "function" ? frame.border_2() : frame.border_1();
  if (typeof frame.border_dashed === "function") frame = frame.border_dashed();
  return frame.rounded(16).border_color(alpha(t.accent, 0.6)).bg(alpha(t.accent, 0.04))
    .flex().items_center().justify_center()
    .child(h_flex().items_center().gap(8).px(14).py(8).rounded_full().bg(t.popover).border_1().border_color(t.border)
      .child(icon("paperclip", 15).text_color(t.accent)).child("Drop files to attach"));
}
