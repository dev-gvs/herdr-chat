// A run's diff in a dialog over the window (T3 Code's turn diff panel, opened
// from the changed-files card, changed.js): every file the run changed, each
// with its edits' diffs in order, scrolled to the file that was clicked. A
// file's path opens it in the editor (files.js). Esc (the app's) or Close shuts it.
// The chat view (main.js openTurnDiff) hands it the diffs as props: an overlay
// is its own view and has no connection to the host.
// Its debug dump is debug/turndiff.json; `chat.turndiff:open:<i>` opens file i.

import { div } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle } from "gpui-base";
import { closeOverlay, nextCommand, props, theme } from "herdr";
import { Debug } from "./debug.js";
import { diffView, textDiff } from "./rich.js";
import { openFile } from "./files.js";
import { alpha, icon, monoFont, plural } from "./util.js";
import { compactCount } from "./changedtree.js";

const CAP = 2000; // lines drawn per edit

export class TurnDiff {
  // p: {files: [{path, abs, stat, edits: [{diffLines?, diff?, wrote?}]}], focus: abs path, open: {cwd, tab, space}}
  constructor(p, cx) {
    this.p = p;
    this.files = p.files ?? [];
    this.focus = cx.focus_handle();
    this.scroll = ScrollHandle.new();
    this.opened = null;
    this.debug = new Debug(cx, "turndiff", () => ({ turndiff: { files: this.files.map((f) => f.path), focus: this.p.focus ?? null, opened: this.opened, error: this.error ?? null } }));
    const at = Math.max(0, this.files.findIndex((f) => f.abs === p.focus));
    cx.spawn(async (cx) => {
      await cx.sleep(30);
      this.focus.focus();
      this.scroll.scroll_to_item(at);
      cx.notify();
    });
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "focus") this.focus.focus();
        else if (c.startsWith("turndiff:open:")) this.open(this.files[Number(c.slice(14))], cx);
        this.debug.mark();
        cx.notify();
      }
    });
  }

  open(f, cx) {
    if (!f) return;
    this.opened = f.abs;
    const o = this.p.open ?? {};
    cx.spawn(async (cx) => {
      try {
        await openFile({ path: f.abs, line: f.line ?? 1, cwd: o.cwd, tab: o.tab, space: o.space });
      } catch (e) {
        this.error = String(e?.message ?? e);
      }
      this.debug.mark();
      cx.notify();
    });
  }

  render(cx) {
    const t = theme();
    const c = { t, mono: monoFont(), codeBg: t.background, line: alpha(t.border, 0.7) };
    const totals = this.files.reduce((a, f) => ({ additions: a.additions + (f.stat?.additions ?? 0), deletions: a.deletions + (f.stat?.deletions ?? 0) }), { additions: 0, deletions: 0 });
    const stat = (s, size) => h_flex().flex_none().gap(6).font_family(c.mono).text_size(size)
      .child(div().text_color(t.ansi2).child(`+${compactCount(s.additions)}`))
      .child(div().text_color(t.ansi1).child(`-${compactCount(s.deletions)}`));
    const sections = this.files.map((f, i) => {
      const edits = f.edits.map((e, k) => {
        const key = `td-${i}-${k}`;
        if (e.diffLines?.length) return diffView(key, e.diffLines, c, { cap: CAP });
        if (e.diff) return textDiff(key, e.diff, c);
        return div().px(10).py(6).text_size(12).text_color(t.dim).child(e.wrote ?? "Changed (no diff)");
      });
      return v_flex().id(`td-file-${i}`).w_full().gap(6).pb(18)
        .child(h_flex().h(30).gap(8).items_center()
          .child(div().flex_none().text_color(alpha(t.muted, 0.7)).child(icon("file", 14)))
          .child(div().id(`td-path-${i}`).min_w(0).truncate().font_family(c.mono).text_size(12.5).text_color(t.foreground).cursor_pointer()
            .hover((s) => s.underline()).tooltip(`Open ${f.abs}`).on_click((_e, cx) => this.open(f, cx)).child(f.path))
          .child(div().flex_1())
          .children(f.stat ? [stat(f.stat, 11.5)] : []))
        .children(edits);
    });
    const btn = (id, label, tip, fn) => h_flex().id(id).flex_none().h(26).px(10).items_center().rounded(6).cursor_pointer()
      .text_size(12).text_color(t.muted).border_1().border_color(t.border).hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(tip).on_click((_e, cx) => fn(cx)).child(label);
    return v_flex().id("turndiff").size_full().bg(t.background).p(16).gap(12)
      .track_focus(this.focus)
      .child(h_flex().flex_none().gap(12).items_center()
        .child(div().text_size(13).font_medium().text_color(t.foreground).child(plural(this.files.length, "changed file")))
        .child(stat(totals, 12.5))
        .child(div().flex_1())
        .child(btn("turndiff-close", "Close · Esc", "Close (Esc)", () => closeOverlay(props()?.overlay))))
      .child(v_flex().id("turndiff-files").flex_1().min_h(0).overflow_y_scroll().track_scroll(this.scroll).pr(8).children(sections));
  }
}
