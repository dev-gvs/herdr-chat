import { uiSize } from "./appearance.js";
// The changed-files card under a finished run's answer (T3 Code's
// ChangedFilesCard): "3 changed files +42 -17", a button that opens or shuts
// every folder, "Open diff", then the tree. Folders start shut. A click on a
// file opens the run's diff at that file (turndiff.js); Open diff, at the first.
// Folder state lives in the view's `expanded` set: `cf-all:<row>` for "all
// open", `cf-dir:<row>:<all>:<path>` for a folder turned the other way, so
// turning all of them resets each one, as in T3 Code.

import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { tabular, alpha, icon } from "./util.js";
import { buildTree, compactCount, folderPaths, grouped, treeRows } from "./changedtree.js";

const ROW_H = 28;

export function diffStat(s, c, size) {
  const { t, mono } = c;
  const font = uiSize(c, size);
  const aligned = size === 10;
  const cell = (sign, n, color) => {
    const label = sign + compactCount(n).replace(".", c.decimal ?? ".");
    return tabular(h_flex()).flex_none().justify_end().tooltip(sign + String(n)).text_color(color)
      .when(aligned && label.length < 5, e => e.child(div().opacity(0).child("0".repeat(5 - label.length))))
      .child(label);
  };
  return h_flex().flex_none().gap(aligned ? 8 : 4).font_family(mono).text_size(font)
    .child(cell("+", s.additions, t.diffAdd ?? t.ansi2))
    .child(cell("-", s.deletions, t.diffDelete ?? t.ansi1));
}

const nonZero = (s) => Boolean(s && (s.additions > 0 || s.deletions > 0));

// `ch`: {id, files, totals} (rows.js). c: the view's render context (cards.js).
export function changedCard(ch, c) {
  const t = c.t;
  const allKey = `cf-all:${ch.id}`;
  const all = c.expanded.has(allKey);
  const tree = buildTree(ch.files);
  const hasDirs = folderPaths(tree).length > 0;
  const dirKey = (path) => `cf-dir:${ch.id}:${all ? 1 : 0}:${path}`;
  const rows = treeRows(tree, (path) => all !== c.expanded.has(dirKey(path)));
  const mono = c.mono;
  const count = ch.totals.count;
  const ghost = (id, tip) => h_flex().id(id).flex_none().h(22).px(6).gap(4).items_center().rounded(6).cursor_pointer()
    .text_size(uiSize(c, 11.5)).text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(tip);

  const header = h_flex().h(36).px(12).gap(8).items_center().justify_between().border_b_1().border_color(alpha(t.border, 0.5))
    .child(h_flex().min_w(0).gap(12).items_center().text_size(uiSize(c, 12)).font_medium().text_color(t.foreground)
      .child(div().child(`${grouped(count)} changed file${count === 1 ? "" : "s"}`))
      .when(nonZero(ch.totals), (e) => e.child(diffStat(ch.totals, c, 12))))
    .child(h_flex().flex_none().gap(4).items_center()
      .when(hasDirs, (e) => e.child(ghost(`cf-all-${ch.id}`, all ? "Collapse all folders" : "Expand all folders").w(22).px(0).justify_center()
        .on_click((_e, cx) => {
          for (const k of [...c.expanded]) if (k.startsWith(`cf-dir:${ch.id}:`)) c.expanded.delete(k);
          c.toggle(allKey, cx);
        })
        .child(icon(all ? "chevrons-down-up" : "chevrons-up-down", 12))))
      .child(ghost(`cf-diff-${ch.id}`, "Open the full diff").on_click((_e, cx) => c.openTurnDiff(ch, ch.files[0]?.abs, cx))
        .child(icon("file-diff", 12)).when(c.colW >= 384, (e) => e.child("Open diff"))));

  const body = v_flex().p(8).children(rows.map(({ node, depth }) => {
    const pl = 8 + depth * 14;
    const base = h_flex().id(`cf-${ch.id}-${node.kind}-${node.path}`).h(ROW_H).w_full().pl(pl).pr(8).gap(8).items_center().rounded(6).cursor_pointer()
      .hover((s) => s.bg(alpha(t.hover, 0.6)));
    if (node.kind === "directory") {
      const open = all !== c.expanded.has(dirKey(node.path));
      return base.on_click((_e, cx) => c.toggle(dirKey(node.path), cx))
        .child(div().flex_none().text_color(alpha(t.muted, 0.7)).child(icon(open ? "chevron-down" : "chevron-right", 13)))
        .child(div().flex_none().text_color(alpha(t.muted, 0.75)).child(icon(open ? "folder" : "folder-closed", 13)))
        .child(div().min_w(0).truncate().font_family(mono).text_size(uiSize(c, 11)).text_color(alpha(t.muted, 0.9)).child(node.name))
        .when(nonZero(node.stat), (e) => e.child(div().flex_1()).child(diffStat(node.stat, c, 10)));
    }
    return base.tooltip(node.path).on_click((_e, cx) => c.openTurnDiff(ch, node.abs, cx))
      .when(Boolean(c.openFileMenu), (e) => e.on_mouse_down("right", (ev, cx) => c.openFileMenu(`cf-${ch.id}-${node.path}`, ev, {
        abs: node.abs, rel: node.path, line: node.line ?? 1, openDiff: (cx) => c.openTurnDiff(ch, node.abs, cx),
      }, cx)))
      .when(hasDirs || depth > 0, (e) => e.child(div().flex_none().w(13)))
      .child(div().flex_none().text_color(alpha(t.muted, 0.7)).child(icon("file", 13)))
      .child(div().min_w(0).truncate().font_family(mono).text_size(uiSize(c, 12)).text_color(alpha(t.foreground, 0.85)).child(node.name))
      .when(Boolean(node.stat), (e) => e.child(div().flex_1()).child(diffStat(node.stat, c, 10)));
  }));

  return div().pt(12).child(v_flex().id(`changed-${ch.id}`).w_full().rounded(8).bg(t.surface).border_1().border_color(alpha(t.border, 0.5))
    .child(header).child(body));
}
