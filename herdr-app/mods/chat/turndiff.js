// A run's per-turn diff in a dialog over the window (T3 Code's DiffPanel, opened
// from the changed-files card, changed.js): collapsible file-tree sidebar,
// unified/split toggle, intra-line word highlights, wrap & ignore-whitespace
// toggles, per-file collapse / collapse-all, copy relative path, and open in editor.

import { div } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle } from "gpui-base";
import { diffTheme } from "./appearance.js";
import { closeOverlay, nextCommand, props, theme, settings } from "herdr";
import { Debug } from "./debug.js";
import { diffView, textDiff } from "./rich.js";
import { openFile } from "./files.js";
import { tabular, alpha, icon, monoFont, plural, uiScale } from "./util.js";
import { buildTree, compactCount, treeRows } from "./changedtree.js";

const CAP = 2000; // lines drawn per edit
const SIDEBAR_W = 240;

export class TurnDiff {
  // p: {files: [{path, abs, stat, edits: [{diffLines?, diff?, wrote?}]}], focus: abs path, open: {cwd, tab, space}}
  constructor(p, cx) {
    this.p = p;
    this.files = p.files ?? [];
    this.focus = cx.focus_handle();
    this.appearance = p.appearance;
    this.scroll = ScrollHandle.new();
    this.opened = null;
    this.mode = "unified"; // "unified" | "split"
    this.wrap = false;
    this.ignoreWs = false;
    this.sidebar = this.files.length > 1;
    this.collapsed = new Set(); // file paths collapsed
    this.closedDirs = new Set();
    this.copied = null; // path recently copied
    this.widthPt = 0;
    this.activeFile = p.focus ?? this.files[0]?.abs ?? null;
    this.debug = new Debug(cx, "turndiff", () => ({
      turndiff: {
        files: this.files.map((f) => f.path),
        focus: this.activeFile,
        mode: this.mode,
        wrap: this.wrap,
        ignoreWs: this.ignoreWs,
        sidebar: this.sidebar,
        collapsed: [...this.collapsed],
        copied: this.copied,
        opened: this.opened,
        error: this.error ?? null,
      },
    }));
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
        else if (c === "turndiff:mode:split") this.mode = "split";
        else if (c === "turndiff:mode:unified") this.mode = "unified";
        else if (c === "turndiff:wrap") this.wrap = !this.wrap;
        else if (c === "turndiff:ws") this.ignoreWs = !this.ignoreWs;
        else if (c === "turndiff:sidebar") this.sidebar = !this.sidebar;
        else if (c === "turndiff:collapse-all") this.toggleAll();
        else if (c.startsWith("turndiff:collapse:")) {
          const f = this.files[Number(c.slice(18))];
          if (f) this.toggleFile(f.path);
        } else if (c.startsWith("turndiff:copy:")) {
          const f = this.files[Number(c.slice(14))];
          if (f) this.copyPath(f.path, cx);
        } else if (c.startsWith("turndiff:jump:")) {
          const i = Number(c.slice(14));
          if (this.files[i]) this.jumpTo(i);
        }
        this.debug.mark();
        cx.notify();
      }
    });
  }

  toggleFile(path) {
    if (this.collapsed.has(path)) this.collapsed.delete(path);
    else this.collapsed.add(path);
  }

  allCollapsed() {
    return this.files.length > 0 && this.files.every((f) => this.collapsed.has(f.path));
  }

  toggleAll() {
    if (this.allCollapsed()) this.collapsed.clear();
    else for (const f of this.files) this.collapsed.add(f.path);
  }

  jumpTo(i) {
    const f = this.files[i];
    if (!f) return;
    this.activeFile = f.abs;
    this.collapsed.delete(f.path);
    this.scroll.scroll_to_item(i);
  }

  copyPath(path, cx) {
    cx.write_to_clipboard(path);
    this.copied = path;
    cx.notify();
    cx.spawn(async (cx) => {
      await cx.sleep(1500);
      if (this.copied === path) {
        this.copied = null;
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
    const t = diffTheme(theme(), this.appearance, settings()?.dark !== false);
    const c = { t, appearance: this.appearance, mono: this.appearance?.code?.family ?? monoFont(), codeBg: t.background, line: alpha(t.border, 0.7) };
    const totals = this.files.reduce((a, f) => ({ additions: a.additions + (f.stat?.additions ?? 0), deletions: a.deletions + (f.stat?.deletions ?? 0) }), { additions: 0, deletions: 0 });
    const stat = (s, size) => h_flex().flex_none().gap(size === 10 ? 8 : 4).font_family(c.mono).text_size(size)
      .child(tabular(div()).when(size === 10, e => e.w(30).text_right()).text_color(t.diffAdd ?? t.ansi2).child(`+${compactCount(s.additions)}`))
      .child(tabular(div()).when(size === 10, e => e.w(30).text_right()).text_color(t.diffDelete ?? t.ansi1).child(`-${compactCount(s.deletions)}`));

    const paneW = Math.max(480, (this.widthPt ? this.widthPt / uiScale() : 1000) - (this.sidebar ? SIDEBAR_W + 44 : 32));
    const cols = Math.max(40, Math.floor((paneW - 96) / 7.5));
    const diffOpts = { cap: CAP, mode: this.mode, wrap: this.wrap, ignoreWs: this.ignoreWs, intra: true, cols };

    const sections = this.files.map((f, i) => {
      const closed = this.collapsed.has(f.path);
      const isCopied = this.copied === f.path;
      const edits = closed ? [] : f.edits.map((e, k) => {
        const key = `td-${i}-${k}`;
        if (e.diffLines?.length) return diffView(key, e.diffLines, c, diffOpts);
        if (e.diff) return textDiff(key, e.diff, c, diffOpts);
        return div().px(10).py(8).text_size(12).text_color(t.dim).child(e.wrote ?? "Changed (no diff)");
      });
      const head = h_flex().id(`td-head-${i}`).h(34).px(10).gap(6).items_center()
        .bg(t.surface).when(!closed, (e) => e.border_b_1().border_color(alpha(t.border, 0.6)))
        .child(h_flex().id(`td-toggle-${i}`).w(22).h(22).flex_none().items_center().justify_center().rounded(5).cursor_pointer()
          .text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
          .tooltip(closed ? "Expand file" : "Collapse file")
          .on_click((_e, cx) => { this.toggleFile(f.path); this.debug.mark(); cx.notify(); })
          .child(icon(closed ? "chevron-right" : "chevron-down", 13)))
        .child(div().flex_none().text_color(alpha(t.muted, 0.75)).child(icon("file", 13)))
        .child(div().id(`td-path-${i}`).min_w(0).truncate().font_family(c.mono).text_size(12.5).text_color(t.foreground).cursor_pointer()
          .hover((s) => s.text_color(t.accent).text_decoration_1()).tooltip(`Open ${f.abs}`)
          .on_click((_e, cx) => this.open(f, cx)).child(f.path))
        .child(h_flex().id(`td-copy-${i}`).w(22).h(22).flex_none().items_center().justify_center().rounded(5).cursor_pointer()
          .text_color(isCopied ? t.ansi2 : t.dim).hover((s) => s.bg(t.hover).text_color(isCopied ? t.ansi2 : t.foreground))
          .tooltip(isCopied ? "Copied relative path" : "Copy relative path")
          .on_click((_e, cx) => { cx.stop_propagation(); this.copyPath(f.path, cx); })
          .child(icon(isCopied ? "check" : "copy", 12)))
        .child(div().flex_1())
        .children(f.stat ? [stat(f.stat, 11.5)] : []);
      return div().id(`td-file-${i}`).w_full().pb(14)
        .child(v_flex().w_full().rounded(8).overflow_hidden().border_1().border_color(alpha(t.border, 0.7))
          .child(head).children(edits));
    });

    const toggleBtn = (id, label, ic, active, tip, fn) => h_flex().id(id).flex_none().h(26).px(8).gap(5).items_center().rounded(6).cursor_pointer()
      .text_size(12).border_1().border_color(active ? alpha(t.accent, 0.5) : t.border)
      .bg(active ? alpha(t.accent, 0.14) : t.surface).text_color(active ? t.foreground : t.muted)
      .hover((s) => s.bg(active ? alpha(t.accent, 0.2) : t.hover).text_color(t.foreground))
      .tooltip(tip).on_click((_e, cx) => { fn(cx); this.debug.mark(); cx.notify(); })
      .when(Boolean(ic), (e) => e.child(icon(ic, 12)))
      .when(Boolean(label), (e) => e.child(label));

    const segBtn = (id, label, active, fn) => h_flex().id(id).flex_none().h(24).px(9).items_center().rounded(5).cursor_pointer()
      .text_size(12).font_medium().bg(active ? t.raised ?? t.hover : alpha(t.background, 0))
      .text_color(active ? t.foreground : t.muted).hover((s) => s.text_color(t.foreground))
      .on_click((_e, cx) => { fn(cx); this.debug.mark(); cx.notify(); }).child(label);

    const modeSeg = h_flex().flex_none().p(1).gap(1).rounded(7).border_1().border_color(t.border).bg(t.surface)
      .child(segBtn("td-mode-unified", "Unified", this.mode === "unified", () => { this.mode = "unified"; }))
      .child(segBtn("td-mode-split", "Split", this.mode === "split", () => { this.mode = "split"; }));

    const allClosed = this.allCollapsed();
    const toolbar = h_flex().flex_none().gap(8).items_center()
      .when(this.files.length > 1, (e) => e.child(toggleBtn("td-sidebar", null, "panel", this.sidebar, this.sidebar ? "Hide file tree" : "Show file tree", () => { this.sidebar = !this.sidebar; })))
      .child(div().text_size(13).font_medium().text_color(t.foreground).child(plural(this.files.length, "changed file")))
      .child(stat(totals, 12))
      .child(div().flex_1())
      .child(modeSeg)
      .child(toggleBtn("td-wrap", "Wrap", "wrap-text", this.wrap, this.wrap ? "Disable line wrap" : "Wrap long lines", () => { this.wrap = !this.wrap; }))
      .child(toggleBtn("td-ws", "Ignore WS", null, this.ignoreWs, this.ignoreWs ? "Show whitespace changes" : "Ignore whitespace-only changes", () => { this.ignoreWs = !this.ignoreWs; }))
      .child(toggleBtn("td-collapse-all", allClosed ? "Expand all" : "Collapse all", allClosed ? "chevrons-up-down" : "chevrons-down-up", false, allClosed ? "Expand all files" : "Collapse all files", () => this.toggleAll()))
      .child(toggleBtn("turndiff-close", "Close · Esc", null, false, "Close (Esc)", () => closeOverlay(props()?.overlay)));

    let sidebarEl = null;
    if (this.sidebar && this.files.length > 0) {
      const tree = buildTree(this.files);
      const tRows = treeRows(tree, (p) => !this.closedDirs.has(p));
      const idxByAbs = new Map(this.files.map((f, i) => [f.abs, i]));
      sidebarEl = v_flex().id("td-tree").flex_none().w(SIDEBAR_W).h_full().overflow_y_scroll().pr(8).border_r_1().border_color(alpha(t.border, 0.6))
        .children(tRows.map(({ node, depth }) => {
          const pl = 6 + depth * 12;
          if (node.kind === "directory") {
            const open = !this.closedDirs.has(node.path);
            return h_flex().id(`td-dir-${node.path}`).w_full().h(26).pl(pl).pr(6).gap(6).items_center().rounded(6).cursor_pointer()
              .hover((s) => s.bg(alpha(t.hover, 0.6)))
              .on_click((_e, cx) => {
                if (open) this.closedDirs.add(node.path); else this.closedDirs.delete(node.path);
                cx.notify();
              })
              .child(icon(open ? "chevron-down" : "chevron-right", 12).text_color(t.dim))
              .child(icon(open ? "folder" : "folder-closed", 12).text_color(t.dim))
              .child(div().min_w(0).truncate().font_family(c.mono).text_size(11.5).text_color(t.muted).child(node.name));
          }
          const fi = idxByAbs.get(node.abs) ?? 0;
          const active = this.activeFile === node.abs;
          return h_flex().id(`td-tree-f-${fi}`).w_full().h(26).pl(pl + 12).pr(6).gap(6).items_center().rounded(6).cursor_pointer()
            .when(active, (e) => e.bg(t.selected ?? alpha(t.hover, 0.8)))
            .hover((s) => s.bg(alpha(t.hover, 0.6))).tooltip(node.path)
            .on_click((_e, cx) => { this.jumpTo(fi); this.debug.mark(); cx.notify(); })
            .child(icon("file", 12).text_color(active ? t.foreground : t.dim))
            .child(div().flex_1().min_w(0).truncate().font_family(c.mono).text_size(11.5).text_color(active ? t.foreground : t.muted).child(node.name))
            .when(Boolean(node.stat), (e) => e.child(stat(node.stat, 10)));
        }));
    }

    return v_flex().id("turndiff").size_full().bg(t.background).p(16).gap(12)
      .track_focus(this.focus)
      .on_size_change((sz, cx) => { if (Math.abs(sz.width - this.widthPt) > 1) { this.widthPt = sz.width; cx.notify(); } })
      .child(toolbar)
      .child(h_flex().flex_1().min_h(0).gap(12)
        .children(sidebarEl ? [sidebarEl] : [])
        .child(v_flex().id("turndiff-files").flex_1().min_w(0).h_full().overflow_y_scroll().track_scroll(this.scroll).pr(6).children(sections)));
  }
}
