// Inline runs need word wrapping around custom cells until every image is ready.

import * as kit from "gpui-kit";
import { div } from "gpui-kit";
import { inlineMarkdown } from "./linkchips.js";
import * as base from "gpui-base";
import { v_flex, h_flex, TextView } from "gpui-base";
import { alpha, icon } from "./util.js";
import { imageCell, imagesRow, gallery, mediaSource } from "./mdimages.js";
import { linkifyMarkdownFiles } from "./mdlinks.js";
import { markdown, prose } from "./rich.js";

const SPACE = 4; // a space between words at the chat's 13 px text

const CODE = /(`+)[\s\S]*?\1/y;
const LINK = /!?\[(?:[^\]\\]|\\.)*\](?:\((?:[^()\s\\]|\\.|\([^()]*\))*(?:\s+(?:"[^"]*"|'[^']*'))?\)|\[(?:[^\]\\]|\\.)*\])?/y;
const TAG = /<[^>\n]*>/y;
const DELIM = /\*+|_+|~~/y;

const MARK_OPEN = /^<mark\b[^>]*>$/i;
const MARK_CLOSE = /^<\/mark>$/i;

// Inline markdown as the pieces drawn one view each: {text, space} (space: whitespace before it).
export function words(md) {
  const out = [];
  const open = []; // { o, c } stack for emphasis delimiters and <mark> spans
  let word = null;
  let space = false;
  const begin = () => {
    if (word) return;
    word = { text: "", pre: open.map((x) => x.o).join(""), space };
    space = false;
  };
  const end = () => {
    if (!word) return;
    if (word.text) out.push({ text: word.pre + word.text + [...open].reverse().map((x) => x.c).join(""), space: word.space });
    word = null;
  };
  const whole = (re, i) => {
    re.lastIndex = i;
    const m = re.exec(md);
    return m && m[0].length ? m[0] : null;
  };
  let i = 0;
  while (i < md.length) {
    const ch = md[i];
    if (/\s/.test(ch)) {
      end();
      space = true;
      i++;
      continue;
    }
    begin();
    let run = ch === "\\" ? md.slice(i, i + 2) : ch === "`" ? whole(CODE, i) ?? /^`+/.exec(md.slice(i))[0]
      : ch === "[" || (ch === "!" && md[i + 1] === "[") ? whole(LINK, i) : ch === "<" ? whole(TAG, i) : null;
    if (run && ch === "<") {
      if (MARK_OPEN.test(run)) open.push({ o: run, c: "</mark>" });
      else if (MARK_CLOSE.test(run)) {
        for (let k = open.length - 1; k >= 0; k--) {
          if (open[k].c === "</mark>") { open.splice(k, 1); break; }
        }
      }
    }
    if (!run && (ch === "*" || ch === "_" || ch === "~")) {
      const d = whole(DELIM, i);
      if (d) {
        const before = md[i - 1] ?? " ", after = md[i + d.length] ?? " ";
        // snake_case and a lone ~ are text; a run closes the one open like it, or opens before a word.
        const intraword = d[0] === "_" && /\w/.test(before) && /\w/.test(after);
        if (!intraword && open[open.length - 1]?.o === d && !/\s/.test(before)) open.pop();
        else if (!intraword && !/\s/.test(after)) open.push({ o: d, c: d });
        run = d;
      }
    }
    run ??= ch;
    word.text += run;
    i += run.length;
  }
  end();
  return out;
}

// Inline parts (text, images, hard breaks) wrapping as one paragraph.
// `lead`: an element the run starts with (a list item's marker, so it sits on the first line as a bullet does).
function inlineRun(key, parts, it, c, defs, lead = null, marks = null) {
  if (typeof TextView.markdown(key, "x").image_max_size === "function") {
    const run = inlineMarkdown(key, parts, linkifyMarkdownFiles);
    if (run) {
      const open = (im, cx) => {
        const items = gallery(it, c.cwd);
        let index = items.findIndex(g => g.im === im);
        if (index < 0) index = items.push({ ...im, name: im.alt, source: mediaSource(im, im, c.cwd) }) - 1;
        const g = items[index];
        c.enlarge(g.path, g.size ?? c.svgSize?.(g.path), cx, { items, index });
      };
      const click = (url, cx) => run.images.has(url) ? open(run.images.get(url), cx) : c.openLink?.(url, cx);
      const menu = (url, pos, cx) => {
        const im = run.images.get(url);
        if (!im) return c.openLinkMenu?.(url, pos, cx);
        c.openLinkMenu(url, pos, cx, { ...mediaSource(im, im, c.cwd), gallery: ctx => open(im, ctx) });
      };
      const view = prose(c.selId?.(it.id, key) ?? key, run.text + defs, c.selected?.(it), click, menu, marks, c);
      if (typeof view.image_max_size === "function") view.image_max_size(480, 480);
      return lead ? h_flex().items_start().child(lead).child(div().flex_1().min_w(0).child(view)) : view;
    }
  }
  const els = lead ? [lead] : [];
  let k = 0;
  let space = false;
  for (const p of parts) {
    if (p.t === "br") {
      els.push(div().w_full().h(0));
      space = false;
    } else if (p.t === "image") {
      const cell = imageCell(`mdimg-${key}-${k++}`, p.image, false, it, c);
      if (cell) els.push(div().flex_none().when(space, (e) => e.ml(SPACE)).child(cell));
      space = false;
    } else {
      const marked = p.text;
      const ws = words(linkifyMarkdownFiles(marked));
      ws.forEach((w, j) => {
        els.push(div().flex_none().when(w.space && (j > 0 || space || els.length > (lead ? 1 : 0)), (e) => e.ml(SPACE))
          .child(prose(`${key}-w${els.length}`, w.text.includes("[") ? w.text + defs : w.text, null, c.openLink, c.openLinkMenu, marks, c)));
      });
      space = /\s$/.test(p.text);
    }
  }
  return h_flex().flex_wrap().items_end().min_w(0).children(els);
}

function cellView(key, parts, it, c, defs, marks) {
  if (parts.every((p) => p.t === "md")) {
    const raw = parts.map((p) => p.text).join("") || " ";
    return prose(key, linkifyMarkdownFiles(raw) + defs, null, c.openLink, c.openLinkMenu, marks, c);
  }
  return inlineRun(key, parts, it, c, defs, null, marks);
}



function table(key, n, it, c, defs, marks) {
  const t = c.t;
  const justify = (a, e) => (a === "center" ? e.justify_center() : a === "right" ? e.justify_end() : e);
  const row = (cells, r, head) => h_flex().w_full().items_stretch().border_b_1().border_color(alpha(t.border, 0.6))
    .children(cells.map((parts, k) => justify(n.align[k], h_flex().flex_1().min_w(0).max_w(384).items_start().pl(k ? 12 : 0).pr(k + 1 < cells.length ? 12 : 0).py(head ? 8.8 : 7.2)
      .when(head, (e) => e.font_semibold().text_color(t.foreground)))
      .child(cellView(`${key}-c${r}-${k}`, parts, it, c, defs, marks))));
  const id = "table-" + c.owner + "-" + key;
  const min = n.head.length * 96;
  const gradient = kit.Background?.linear_gradient ?? kit.linear_gradient;
  const content = v_flex().w_full().min_w(min)
    .children([row(n.head, 0, true), ...n.rows.map((cells, r) => row(cells, r + 1, false))]);
  const scroll = div().id(id).w_full();
  if (typeof scroll.overflow_x_scrollbar === "function") scroll.overflow_x_scrollbar();
  else scroll.overflow_x_scroll();
  if (!c.tableScrolls || typeof gradient !== "function") return scroll.child(content);
  const handle = c.tableScrolls.get(id);
  if (!handle) return scroll.on_size_change((_size, cx) => {
    if (c.tableScrolls.has(id)) return;
    if (c.tableScrolls.size >= 256) c.tableScrolls.delete(c.tableScrolls.keys().next().value);
    c.tableScrolls.set(id, base.ScrollHandle.new());
    cx.notify();
  }).child(content);
  const x = handle.offset().x;
  const remaining = handle.content_size().width - handle.viewport_size().width - x;
  scroll.track_scroll(handle).child(content)
    .on_mouse_move((e, cx) => { if (e.pressed_button) cx.notify(); })
    .on_mouse_up("left", (_, cx) => cx.notify()).on_scroll_wheel((_e, cx) => cx.timer.after(16, ctx => ctx.notify()))
    .on_size_change((_s, cx) => cx.notify());
  const edge = angle => div().absolute().top(0).bottom(6).w(20).bg(gradient(angle, alpha(t.background, 0), t.background));
  return div().relative().min_w(0).child(scroll)
    .when(x > 1, el => el.child(edge(270).left(0)))
    .when(remaining > 1, el => el.child(edge(90).right(0)));
}

function nodes(key, list, it, c, marks, defs) {
  const t = c.t;
  return v_flex().min_w(0).gap(10.4).children(list.map((n, i) => {
    const k = `${key}-${i}`;
    if (n.t === "md") return markdown(`md-${k}`, n.text + defs, null, { appearance: c.appearance, streaming: c.streaming, marks, tasks: c.tasks, chunk: k, favicons: c.favicons, owner: c.owner, t: c.t, onLink: c.openLink, onLinkMenu: c.openLinkMenu });
    if (n.t === "images") return imagesRow(k, n, it, c);
    if (n.t === "inline") return inlineRun(k, n.parts, it, c, defs, null, marks);
    if (n.t === "quote") return h_flex().items_stretch().min_w(0)
      .child(div().flex_none().w(2).bg(alpha(t.foreground, 0.35)))
      .child(div().flex_1().min_w(0).pl(12.8).child(nodes(k, n.nodes, it, c, marks, defs)));
    if (n.t === "table") return table(k, n, it, c, defs, marks);
    if (n.t !== "list") return null;
    const digits = n.items.reduce((max, { marker }) => Math.max(max, /^\d+/.exec(marker)?.[0].length ?? 0), 0);
    const gutter = Math.max(20, (digits + 1) * (c.appearance?.prose?.size ?? 14) * 0.6);
    return v_flex().gap(4).min_w(0).children(n.items.map((item, j) => {
      const w = gutter;
      const marker = div().flex_none().w(w).pr(6).text_color(t.muted).child(item.checked === undefined ? item.marker
        : div().mt(3).w(13).h(13).rounded(3).border_1().border_color(item.checked ? t.accent : t.border).flex().items_center().justify_center()
          .when(item.checked, (e) => e.bg(t.accent).child(icon("check", 10).text_color(t.background))));
      const [first, ...rest] = item.nodes;
      // A first line that holds an image is as tall as it: the marker goes in that line, at its foot.
      if (first?.t === "inline") return v_flex().gap(8).min_w(0)
        .child(inlineRun(`${k}-${j}-0`, first.parts, it, c, defs, marker, marks))
        .when(rest.length > 0, (e) => e.child(div().pl(w).child(nodes(`${k}-${j}r`, rest, it, c, marks, defs))));
      return h_flex().items_start().min_w(0).child(marker)
        .child(div().flex_1().min_w(0).child(nodes(`${k}-${j}`, item.nodes, it, c, marks, defs)));
    }));
  }).filter(Boolean));
}

// A `tree` block. `marks`: find's marker (findbar.js), its count kept to the host's for the whole block.
export function treeView(key, b, it, c, marks) {
  const n0 = marks?.n;
  const el = nodes(`tree-${key}`, b.nodes ?? [], it, { ...c, favicons: b.favicons }, marks, b.defs ? `\n\n${b.defs}` : "");
  if (marks) {
    marks.n = n0;
    marks.skip(b.text ?? "");
  }
  return el;
}
