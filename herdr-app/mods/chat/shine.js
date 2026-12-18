import { View, div } from "gpui-kit";
import { uiScale } from "./util.js";

// Clip identical copies so the beam only lights glyphs. Retained views keep
// the 30 animation steps local to the labels currently in the viewport.
export class Shine extends View {
  init(props, cx) {
    this.update(props);
    cx.timer.every(73, cx => cx.notify());
  }
  update(props) { this.props = props; }
  render() {
    const { text, ink, muted } = this.props;
    const label = () => div().truncate().w_full().child(text);
    const w = this.width;
    const center = Math.floor(Date.now() % 2200 * 30 / 2200) / 29 * (w + 72) - 36;
    const el = div().relative().min_w(0).overflow_hidden().text_color(muted)
      .on_size_change((s, cx) => {
        const width = s.width / uiScale();
        if (width !== this.width) { this.width = width; cx.notify(); }
      }).child(label());
    if (w > 0) for (let i = -4; i <= 4; i++) {
      const x = Math.round(center) + i * 8 - 4;
      if (x + 8 <= 0 || x >= w) continue;
      el.child(div().absolute().left(x).top(0).bottom(0).w(8).overflow_hidden()
        .opacity(1 - Math.abs(i) / 4.5).text_color(ink)
        .child(div().absolute().left(-x).top(0).w(w).child(label())));
    }
    return el;
  }
}

export function syncShine(view, labels, cx) {
  const active = view.shineViews ??= new Map();
  view.pendingShine = labels;
  if (labels.size === active.size && [...labels].every(([k, p]) => active.get(k)?.key === p.key)) return;
  cx.spawn(async cx => {
    await cx.sleep(1);
    if (view.pendingShine !== labels) return;
    for (const [k, v] of active) if (!labels.has(k)) {
      v.entity.release();
      active.delete(k);
    }
    for (const [k, p] of labels) {
      const cur = active.get(k);
      if (!cur) active.set(k, { entity: cx.new(Shine, p), key: p.key });
      else if (cur.key !== p.key) { cur.entity.set_props(p); cur.key = p.key; }
    }
    cx.notify();
  });
}
