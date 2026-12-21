// A finished block (code card, or markdown that's no longer the streaming
// tail) as a retained nested view (cx.new): it rebuilds
// only when its props change (set_props), not on every render of the chat,
// so a long answer streaming under a few big highlighted blocks stays cheap.
// Its clicks go back to the chat view that owns it (`owners`, by `owner` id).
//
// A code card's lines wrap (codeactions.js) or scroll sideways by their scrollbar only, and select
// with the mouse: drag (double-click a word, triple-click a line), ⌘C copies,
// Esc or a press elsewhere clears. The lines are monospace, so a point is a
// row, and so a line and a column: the column width is the widest row's width
// over its length.

import { View, div } from "gpui-kit";
import { v_flex, Scrollbar } from "gpui-base";
import { PLATFORM } from "./platform.js";
import { theme } from "herdr";
import { alpha, codeLine, uiScale } from "./util.js";
import { codeHeight } from "./appearance.js";
import { codeCard, markdown } from "./rich.js";
import { sliceSpans, wrapRows } from "./codeactions.js";

export const owners = new Map(); // owner id → the chat view (main.js)

const COPY = "herdrchat_code_copy", CLEAR = "herdrchat_code_clear";
const PAD_X = 14.4, PAD_Y = 12.8;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const before = (a, b) => a.r < b.r || (a.r === b.r && a.c <= b.c);
const WORD = /[\p{L}\p{N}_$]/u;
let seenColW = 7.5, seenViewW = 0;

// A code card's bindings in the app's keymap (keymap.js says when).
export function bindCodeKeys(cx) {
  cx.bind_keys([{ keystroke: "cmd-c", action: COPY, context: "HerdrChatCode" }, { keystroke: "ctrl-c", action: COPY, context: "HerdrChatCode" },
    { keystroke: "escape", action: CLEAR, context: "HerdrChatCode" }]);
}

export class CodeView extends View {
  init(props, cx) {
    this.p = props ?? {};
    if (this.p.markdown != null) return;
    this.focus = cx.focus_handle();
    this.sel = null; // {a, b}: where the press was and where the pointer is, as {r: line, c: column}
    this.dragging = false;
    this.linesW = 0; // the lines' own width (the widest row), layout px
    this.colW = 0; // one column's width, once measured
    this.viewW = 0; // the card's width, layout px
    owners.get(this.p.owner)?.codeSel?.set(this.p.key, this); // the E2E's chat.codesel command
  }

  update(props) {
    this.p = props ?? {};
  }

  // The selection as text (null when empty).
  selected(texts) {
    if (!this.sel) return null;
    const [s, e] = before(this.sel.a, this.sel.b) ? [this.sel.a, this.sel.b] : [this.sel.b, this.sel.a];
    if (s.r === e.r && s.c === e.c) return null;
    const out = [];
    for (let r = s.r; r <= e.r; r++) out.push((texts[r] ?? "").slice(r === s.r ? s.c : 0, r === e.r ? e.c : undefined));
    return out.join("\n");
  }

  // A redraw, and the chat's debug dump (main.js) rewritten with it.
  changed(cx) {
    cx.notify();
    owners.get(this.p.owner)?.debug?.mark();
  }

  clear(cx) {
    if (!this.sel) return;
    this.sel = null;
    this.dragging = false;
    this.changed(cx);
  }

  body(spans, texts, wrapped, t) {
    const LINE_H = codeHeight(this.p.appearance);
    const id = `code-${this.p.owner}-${this.p.key}`;
    // In layout px, like PAD_X and LINE_H: the measured widths and the pointer
    // come in window pt and are converted where they're read (util.js uiScale).
    const viewW = this.viewW || seenViewW;
    const guess = this.colW || seenColW;
    const rows = wrapRows(texts, wrapped && viewW > 0 ? Math.max(10, (viewW - 2 * PAD_X) / guess) : Infinity);
    const longest = rows.reduce((max, row) => Math.max(max, row.len), 1);
    const colW = this.linesW > 0 ? this.linesW / longest : guess;
    const at = (e) => {
      if (!e.local_position) return null;
      const k = uiScale();
      const p = { x: e.local_position.x / k, y: e.local_position.y / k };
      const row = rows[clamp(Math.floor((p.y - PAD_Y) / LINE_H), 0, rows.length - 1)];
      return { r: row.r, c: row.c0 + clamp(Math.round((p.x - PAD_X) / colW), 0, row.len) };
    };
    const word = (p) => {
      const s = texts[p.r] ?? "";
      let a = p.c, b = p.c;
      while (a > 0 && WORD.test(s[a - 1])) a--;
      while (b < s.length && WORD.test(s[b])) b++;
      return [{ r: p.r, c: a }, { r: p.r, c: b }];
    };
    const marks = [];
    if (this.sel) {
      const [s, e] = before(this.sel.a, this.sel.b) ? [this.sel.a, this.sel.b] : [this.sel.b, this.sel.a];
      rows.forEach((row, v) => {
        if (row.r < s.r || row.r > e.r) return;
        const c0 = row.r === s.r ? s.c : 0;
        const c1 = row.r === e.r ? e.c : (texts[row.r] ?? "").length + 1; // a line's end: its newline, one column
        const a = Math.max(c0, row.c0), b = Math.min(c1, row.c0 + row.len + (row.last ? 1 : 0));
        if (b > a) marks.push(div().absolute().top(PAD_Y + v * LINE_H).left(PAD_X + (a - row.c0) * colW).w((b - a) * colW).h(LINE_H).bg(t.selection ?? alpha(t.accent, 0.35)));
      });
    }
    const rendered = rows.map((row) => codeLine(row.c0 === 0 && row.last ? spans[row.r] : sliceSpans(spans[row.r], row.c0, row.c0 + row.len), t, t.fence_foreground ?? alpha(t.foreground, .9)));
    // The lines' content, at least as wide as the card: a press anywhere on it selects.
    const content = v_flex().relative().flex_none().items_start().min_w("100%").px(PAD_X).py(PAD_Y).cursor_text()
      .on_mouse_down("left", (e, cx) => {
        const p = at(e);
        if (!p) return;
        this.focus?.focus();
        if (e.click_count >= 3) this.sel = { a: { r: p.r, c: 0 }, b: { r: p.r, c: (texts[p.r] ?? "").length } };
        else if (e.click_count === 2) { const [a, b] = word(p); this.sel = { a, b }; }
        else if (e.modifiers?.shift && this.sel) this.sel = { a: this.sel.a, b: p };
        else this.sel = { a: p, b: p };
        this.dragging = e.click_count < 2;
        this.changed(cx);
      })
      .on_mouse_move((e, cx) => {
        if (!this.dragging || !this.sel) return;
        const p = at(e);
        if (!p || (p.r === this.sel.b.r && p.c === this.sel.b.c)) return;
        this.sel = { a: this.sel.a, b: p };
        this.changed(cx);
      })
      .on_mouse_up("left", () => { this.dragging = false; })
      .on_hover((on) => { if (!on) this.dragging = false; })
      // The wheel never moves the lines (up/down scrolls the chat: overflow_scroll on both axes
      // keeps GPUI from turning it sideways); a sideways swipe goes nowhere.
      .on_scroll_wheel((e, cx) => { if (Math.abs(e.delta.x) > Math.abs(e.delta.y)) cx.stop_propagation(); })
      .children(marks)
      .child(v_flex().flex_none().items_start().children(rendered)
        .on_size_change((sz, cx) => {
          const w = sz.width / uiScale();
          if (Math.abs(w - this.linesW) <= 0.5) return;
          this.linesW = w;
          if (w > 0) this.colW = seenColW = w / longest;
          this.changed(cx);
        }));
    const wide = !wrapped && this.linesW + 2 * PAD_X > this.viewW + 0.5 && this.viewW > 0;
    return div().relative().w_full().key_context("HerdrChatCode").track_focus(this.focus)
      .on_action(COPY, (_e, cx) => {
        const text = this.selected(texts);
        if (text != null) owners.get(this.p.owner)?.copySelection(text, cx);
      })
      .on_action(CLEAR, (_e, cx) => { this.clear(cx); owners.get(this.p.owner)?.focusInput(); })
      .on_mouse_down_out((_e, cx) => this.clear(cx))
      .child(v_flex().id(id).w_full().items_start().overflow_scroll()
        .on_size_change((sz, cx) => {
          const w = sz.width / uiScale();
          if (Math.abs(w - this.viewW) <= 0.5) return;
          this.viewW = seenViewW = w;
          this.changed(cx);
        })
        .child(content))
      .when(wide, (el) => el.pb(10).child(div().absolute().left(0).right(0).bottom(0).h(10).child(Scrollbar.horizontal(id).mode("always"))));
  }

  render() {
    const p = this.p;
    if (p.markdown != null) {
      const chat = () => owners.get(p.owner);
      return markdown(p.id, p.markdown, p.item ? (view, s) => chat()?.selection.changed(p.item, view, s) : undefined, {
        owner: p.owner, appearance: p.appearance, t: theme(), desktopIcons: chat()?.desktopIcons, tasks: chat()?.tasks, chunk: p.key, favicons: p.favicons,
        onLink: (url, cx) => chat()?.openLink(url, cx),
        onLinkMenu: (url, pos, cx) => chat()?.openLinkMenu(url, pos, cx),
      });
    }
    const t = theme();
    const key = p.key;
    const owner = () => owners.get(p.owner);
    const c = {
      t, appearance: p.appearance, mono: p.appearance?.code?.family ?? PLATFORM.mono, line: alpha(t.border, 0.7), codeBg: t.background, owner: p.owner,
      cwd: owner()?.cwd ?? owner()?.store?.state?.cwd ?? null,
      expanded: new Set(p.full ? [`code:${key}`] : []),
      copied: () => Boolean(p.copied),
      copy: (id, text, cx) => owner()?.copy(id, text, cx),
      previewHtml: (code, cx) => owner()?.previewHtml(code, cx),
      toggle: (id, cx) => owner()?.toggle(id, cx),
      codeBody: (spans, texts, wrapped, start) => {
        if (this.pageStart !== start) this.sel = null;
        this.pageStart = start;
        return this.body(spans, texts, wrapped, t);
      },
    };
    return codeCard(key, p.lang, p.code ?? "", p.lines, false, c, null, p.title, p.streaming);
  }
}
