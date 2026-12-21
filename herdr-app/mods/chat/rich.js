// Rich content (visual-v2.md §3): an assistant message's blocks (markdown,
// highlighted code cards, mermaid diagrams), diffs with a line-number
// gutter, highlighted file excerpts and ANSI-colored command output.
// The host splits and highlights (protocol.md v2 `Block`, `syn:` spans);
// without blocks a message is one markdown block, as in v1.

import { fileColor, fenceGlyph } from "./fileicons.js";
import { codeHeight, remPx, uiSize } from "./appearance.js";
import { div, image } from "gpui-kit";
import { appHome, settings } from "herdr";
import { v_flex, h_flex, TextView } from "gpui-base";
import { alpha, codeLine, homeRel, icon, plural, spinner } from "./util.js";
import { proseStyle, taskSource, taskToggle } from "./textstyle.js";
import { SPACE } from "./space.js";
import { imagesRow } from "./mdimages.js";
import { applyLinkChips } from "./linkchips.js";
import { readExtra, extraView, nestedBlocks } from "./mdextras.js";
import { treeView } from "./mdtree.js";
import { splitTables } from "./mdtable.js";
import { tableWithMenu } from "./tablemenu.js";
import { codePage, maskMarkdownFrontmatter, isWrapped, runInTerminal, runnableCommand, sliceSpans, toggleWrap, wrapRows } from "./codeactions.js";
import { owners } from "./codeview.js";
import { linkifyMarkdownFiles } from "./mdlinks.js";
import { applyIgnoreWhitespace, applyIntraLine, buildSplitRows } from "./diffmath.js";

const streamLengths = new Map();
export const CODE_CAP = 30; // lines shown before "Show all N lines"
export const LINE_H = 19;

// `onSelect(viewId, selection, cx)`: what the person selects in it (selection.js), where the app reports it.
// `onLink(url, cx)`: intercepts clicks on local file links and web URLs where TextView supports it.
export const prose = (id, text, onSelect, onLink = null, onLinkMenu = null, marks = null, opts = null, index = 0) => {
  const key = JSON.stringify([opts?.chunk, index]);
  text = taskSource(text, opts?.tasks?.get(key));
  const references = new Map();
  let anchor = opts?.noteAnchor;
  if (opts?.notes?.size && text.includes("[^")) {
    text = text.replace(/`+[^\n`]*`+|\\\[|\[\^([^\]\s]+)\](?!:)/g, (raw, name) => {
      if (!name || !opts.notes.has(name)) return raw;
      const url = "herdr-note://" + encodeURIComponent(name);
      references.set(url, name);
      opts.noteRefs.set(name, { id, name });
      return "[" + name.replace(/[\\[\]]/g, "\\$&") + "](" + url + ")";
    });
    if (opts.noteJump?.id === id) {
      const name = opts.noteJump.name;
      const index = text.indexOf("](herdr-note://" + encodeURIComponent(name) + ")");
      if (index >= 0) anchor = Math.max(0, index - name.length);
    }
  }
  let el = TextView.markdown(id, text).selectable(true);
  if (anchor != null && typeof el.reveal_range === "function") el = el.reveal_range(anchor, anchor + 1, opts.revealNote);
  if (marks) el = marks.apply(el, text, md => TextView.markdown(id, md).selectable(true));
  if (opts?.t && typeof el.text_style === "function") el = el.text_style(proseStyle(opts.t, opts));
  el = taskToggle(el, text, opts?.tasks, key);
  if (onSelect && typeof el.on_selection_change === "function") el = el.on_selection_change((s, cx) => onSelect(id, s, cx));
  if ((onLink || references.size) && typeof el.on_link_click === "function") el = el.on_link_click((url, cx) => {
    if (!references.has(url)) return onLink?.(url, cx);
    const name = references.get(url);
    opts.noteRefs.set(name, { id, name });
    opts.jumpNote?.({ name }, cx);
  });
  if (onLinkMenu && typeof el.on_link_context_menu === "function") el = el.on_link_context_menu((url, pos, cx) => { if (!references.has(url)) onLinkMenu(url, pos, cx); });
  if (opts?.streaming === true && opts?.appearance?.motion !== false && typeof el.stream_fade === "function") {
    const identity = JSON.stringify([opts.owner, opts.chunk, id, index]);
    if (streamLengths.get(identity) !== text.length) {
      if (streamLengths.size >= 2048) streamLengths.delete(streamLengths.keys().next().value);
      streamLengths.set(identity, text.length);
      el = el.stream_fade(600, { stagger_ms: 30, easing: "ease_out" });
    }
  }
  return applyLinkChips(el, text, opts);
};

// Keep reference definitions in the same Markdown document as their links.
const FENCE = /^\s*(`{3,}|~{3,})/;
const HEADING = /^ {0,3}#{1,6}(\s|$)/;
const LIST = /^ {0,3}([-*+]|\d{1,9}[.)])(\s|$)/;
const REFDEF = /^ {0,3}\[[^\]]+\]:\s/m;
export function mdChunks(text) {
  if (REFDEF.test(text)) return [{ text, heading: false, table: null }];
  const out = [];
  let cur = [], fence = null, blank = false;
  const push = () => {
    if (cur.length) for (const p of splitTables(cur.join("\n"))) out.push({ text: p.text, heading: false, table: p.table });
    cur = [];
  };
  for (const line of text.split("\n")) {
    if (fence) {
      cur.push(line);
      const f = FENCE.exec(line);
      if (f && f[1][0] === fence[0] && f[1].length >= fence.length && !line.trim().slice(f[1].length).trim()) fence = null;
      continue;
    }
    if (!line.trim()) { blank = cur.length > 0; continue; }
    if (HEADING.test(line)) { push(); out.push({ text: line, heading: true, table: null }); blank = false; continue; }
    if (blank) {
      if (LIST.test(cur[0]) && (LIST.test(line) || /^\s/.test(line))) cur.push("");
      else push();
      blank = false;
    }
    const f = FENCE.exec(line);
    if (f) fence = f[1];
    cur.push(line);
  }
  push();
  return out.length ? out : [{ text: " ", heading: false, table: null }];
}

// The space above a piece of an answer, after `prev` (null: the first).
const above = (heading, prev, appearance) => {
  if (prev == null) return 0;
  const rem = remPx(appearance);
  return (heading ? SPACE.headingAbove : prev.heading ? SPACE.headingBelow : SPACE.block) * rem / 16;
};

export function markdown(id, text, onSelect, opts) {
  const src = opts?.linkify === false ? (text || " ") : linkifyMarkdownFiles(text || " ");
  const parts = mdChunks(src);
  for (const p of parts) {
    if (p.heading && opts?.headingOffset) {
      p.text = p.text.replace(/^( {0,3})(#{1,6})(?=\s|$)/, (_, indent, hashes) =>
        indent + "#".repeat(Math.min(6, hashes.length + opts.headingOffset)));
    }
  }
  const onLink = opts?.onLink ?? null;
  const onLinkMenu = opts?.onLinkMenu ?? null;
  const piece = (p, pid, index = 0) => {
    const view = prose(pid, p.text, onSelect, onLink, onLinkMenu, opts?.marks, opts, index);
    return p.table ? tableWithMenu(pid, p.table, view, opts) : view;
  };
  if (parts.length === 1) return piece(parts[0], id);
  return v_flex().min_w(0).children(parts.map((p, j) => div().pt(above(p.heading, parts[j - 1], opts?.appearance)).child(piece(p, `${id}-${j}`, j))));
}

// Whether a block starts or ends with a heading (for the space around it).
function edges(b) {
  if (b.type !== "markdown") return { first: false, last: false };
  const lines = (b.text ?? "").split("\n").filter((l) => l.trim());
  return { first: HEADING.test(lines[0] ?? ""), last: HEADING.test(lines[lines.length - 1] ?? "") };
}

// An assistant message's body (an `images` block: mdimages.js).
export function blocks(it, c) {
  c = { ...c, streaming: it.streaming === true };
  const list = it.blocks?.length ? it.blocks : [{ type: "markdown", text: it.text ?? "" }];
  const notes = new Set();
  for (const b of list) if (b.type === "markdown" && b.text?.includes("[^")) {
    for (const item of (b.kind === "footnotes" ? b : readExtra(b.text.split("\n"), 0)?.block)?.items ?? []) notes.add(item.id);
  }
  const noteJump = c.noteJump?.item === it.id ? c.noteJump : null;
  c = { ...c, notes, noteRefs: new Map(), noteJump, noteTarget: noteJump?.name,
    jumpNote: (dest, cx) => c.navigateNote?.(it.id, dest, cx) };
  const marks = c.find?.(it.id); // find in chat (findbar.js): the matches in prose marked, those in code counted
  let prev = null;
  return v_flex().min_w(0).children(list.map((b, i) => {
    const key = `${it.id}:${i}`;
    const e = edges(b);
    const gap = above(e.first, prev && { heading: prev.last }, c.appearance);
    prev = e;
    let el;
    // Single-word footnotes also match the media parser's link definition syntax.
    const defs = b.defs?.split("\n").filter(line => !line.startsWith("[^")).join("\n");
    let extra = b.type === "markdown" && b.kind ? b : null;
    if (!extra && b.type === "markdown" && /^ {0,3}[>`★<\[]/.test(b.text)) {
      const lines = b.text.trimEnd().split("\n");
      const parsed = readExtra(lines, 0);
      // Older hosts may include the prose after a disclosure in the same block.
      if (parsed?.end === lines.length) extra = parsed.block;
    }
    if (extra) {
      const draw = (block, path, depth) => {
        const render = (part, text) => {
          const chunk = path + "-" + part;
          if (part === "body" && depth < 16) {
            const pieces = nestedBlocks(text);
            if (pieces.some(p => p.kind)) return v_flex().min_w(0).gap(6).children(pieces.map((p, j) =>
              p.kind ? draw(p, chunk + j, depth + 1) : render("part-" + j, p.text)));
          }
          const target = part.startsWith("label-") && noteJump && !noteJump.id && text === noteJump.name;
          return markdown(c.selId?.(it.id, chunk) ?? chunk, text, c.selected?.(it),
            { ...c, marks, chunk, noteAnchor: target ? 0 : null, favicons: b.favicons, onLink: c.openLink, onLinkMenu: c.openLinkMenu });
        };
        return extraView(path, block, { ...c, depth }, marks, render, { div, h_flex, v_flex, alpha, icon });
      };
      el = draw(extra, key, 0);
    } else if (b.type === "code") {
      const preview = !b.open && !b.unclosed && !it.streaming && /^(markdown|md)$/i.test(b.lang) && c.expanded.has(`preview:${key}`);
      const find = preview ? null : marks?.codeHighlights(b.code ?? "") ?? null;
      const rendered = preview ? markdown(c.selId?.(it.id, `preview-${key}`) ?? `preview-${key}`, maskMarkdownFrontmatter(b.code ?? "", marks), c.selected?.(it),
        { owner: c.owner, t: c.t, onLink: c.openLink, onLinkMenu: c.openLinkMenu }) : null;
      el = (!preview && !b.open && !find && c.codeView?.(key)) ||
        codeCard(key, b.lang, b.code ?? "", b.lines, b.open, c, find, b.title, it.streaming || b.unclosed, rendered);
    } else if (b.type === "mermaid") el = mermaid(key, b, c, marks);
    else if (b.type === "images") {
      marks?.skip(b.text ?? ""); // the host counts the images' markdown as prose (find.ts)
      el = imagesRow(key, b, it, c);
    } else if (b.type === "tree") el = treeView(key, { ...b, defs }, it, c, marks);
    else {
      const md = b.text;
      // The retained view draws the block's own text, so a block with marks is drawn here instead.
      el = (!marks && !c.streaming && !notes.size && c.codeView?.(key)) || markdown(c.selId ? c.selId(it.id, `md-${it.id}-${i}`) : `md-${it.id}-${i}`, md + (defs ? `\n\n${defs}` : ""), c.selected?.(it), { ...c, streaming: c.streaming, marks, tasks: c.tasks, chunk: key, favicons: b.favicons, owner: c.owner, t: c.t, onLink: c.openLink, onLinkMenu: c.openLinkMenu });
    }
    if (c.blockFades?.has(key)) el = div().id("fade-" + key).opacity(c.blockFades.get(key) ? 1 : 0.1)
      .transition("opacity", { duration: 600, easing: "ease-out" }).child(el);
    return div().pt(extra?.kind === "footnotes" ? 0 : gap).child(el);
  }));
}

export function copyButton(id, text, c, { size = 12, label = null } = {}) {
  const t = c.t;
  const done = c.copied(id);
  return h_flex().id(`copy-${id}`).h(24).when(Boolean(label), (e) => e.px(6).gap(5)).when(!label, (e) => e.w(24).justify_center()).items_center().rounded(6).cursor_pointer()
    .text_size(uiSize(c, 11.5)).text_color(done ? t.accent : t.dim).hover((s) => s.bg(t.hover).text_color(done ? t.accent : t.foreground))
    .tooltip(done ? "Copied" : id.startsWith("code:") ? "Copy code" : "Copy").on_click((_e, cx) => c.copy(id, text, cx))
    .child(icon(done ? "check" : "copy", uiSize(c, size))).when(Boolean(label), (e) => e.child(done ? "Copied" : label));
}

const HTML = /^html?$/i;

// An HTML block's Preview (T3 Code's HTML render, drawn by the host: htmlpreview.ts).
function previewButton(key, code, c) {
  const t = c.t;
  return h_flex().id(`preview-${key}`).h(24).px(6).gap(5).items_center().rounded(6).cursor_pointer()
    .text_size(uiSize(c, 11.5)).text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
    .tooltip("Show the page as it renders").on_click((_e, cx) => c.previewHtml(code, cx))
    .child(icon("eye", uiSize(c, 12))).child("Preview");
}

function iconButton(id, name, tip, on, c, onClick) {
  const t = c.t;
  return h_flex().id(id).w(24).h(24).flex_none().items_center().justify_center().rounded(6).cursor_pointer()
    .text_color(on ? t.foreground : t.dim).when(on, (e) => e.bg(t.secondary ?? t.hover))
    .hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(tip).on_click(onClick).child(icon(name, uiSize(c, 12)));
}

const wrapButton = (key, wrapped, c) => iconButton(`wrap-${key}`, "wrap-text", wrapped ? "Disable line wrap" : "Wrap lines", wrapped, c,
  (_e, cx) => { toggleWrap(c.owner, key); cx.notify(); });

const runButton = (key, lang, command, c) => iconButton(`run-${key}`, "play", "Run in terminal", false, c, (_e, cx) => {
  const chat = owners.get(c.owner);
  const error = runInTerminal(lang, command, c.cwd ?? chat?.cwd ?? chat?.store?.state?.cwd ?? null);
  if (chat) chat.lastRun = { key, command, error };
  if (error) chat?.flash?.(`Could not open a terminal: ${error}`, cx);
});

export function applyCodeHighlights(lines, find, offset = 0) {
  if (!find?.byLine?.size) return lines;
  const [idleBg, activeBg] = find.colors;
  return lines.map((spans, lineIdx) => {
    const ranges = find.byLine.get(lineIdx + offset);
    if (!ranges?.length) return spans;
    const out = [];
    let pos = 0;
    for (const s of spans) {
      const text = s.text ?? "";
      const end = pos + text.length;
      let cur = pos;
      for (const r of ranges) {
        if (r.end <= cur) continue;
        if (r.start >= end) break;
        if (r.start > cur) out.push({ ...s, text: text.slice(cur - pos, r.start - pos) });
        const hs = Math.max(cur, r.start);
        const he = Math.min(end, r.end);
        if (he > hs) out.push({ ...s, text: text.slice(hs - pos, he - pos), bg: r.active ? activeBg : idleBg });
        cur = he;
      }
      if (cur < end) out.push({ ...s, text: text.slice(cur - pos, end - pos) });
      pos = end;
    }
    return out;
  });
}

export function codeCard(key, lang, code, lines, open, c, find = null, title = null, streaming = false, rendered = null) {
  const t = c.t;
  const full = c.expanded.has(`code:${key}`);
  const { n, start, end, visible: texts, spans, move, reset } = codePage(c.owner, key, code, lines, full, CODE_CAP, find);
  const highlighted = applyCodeHighlights(spans, find, start);
  const wrapped = isWrapped(c.owner, key);
  // A closing fence consumes the final newline in splitBlocks.
  const command = runnableCommand(lang, code + "\n", open || streaming);
  const label = title || lang || "text";
  const dark = settings()?.dark !== false;
  const glyph = fenceGlyph(lang, title);
  const head = h_flex().h(30).pt(6).pl(12).pr(6).gap(6).items_center().text_color(alpha(t.fence_foreground ?? t.foreground, .72))
    .when(!!glyph, el => el.child(icon(glyph, uiSize(c, 14)).text_color(fileColor(glyph, dark) ?? t.muted)))
    .child(div().id(`lang-${key}`).flex_1().min_w(0).truncate().font_family(c.mono).text_size(uiSize(c, 11)).tooltip(label).child(label))
    .when(Boolean(open), (e) => e.child(spinner(11, t.dim)))
    .child(h_flex().flex_none().gap(2).items_center()
      .when(!open && !streaming && /^(md|markdown)$/i.test(lang), e => e.child(iconButton(`md-preview-${key}`,
        rendered ? "code" : "eye", rendered ? "Show markdown source" : "Show rendered markdown", !!rendered, c,
        (_e, cx) => c.toggle(`preview:${key}`, cx))))
      .when(!rendered, e => e.child(wrapButton(key, wrapped, c)))
      .when(Boolean(command), (e) => e.child(runButton(key, lang, command, c)))
      .when(!open && HTML.test(lang ?? "") && Boolean(c.previewHtml), (e) => e.child(previewButton(key, code, c)))
      .child(copyButton(`code:${key}`, code, c)));
  const cols = wrapped && c.colW ? Math.max(10, Math.floor((c.colW - 30.8) / (0.6 * (c.appearance?.code?.size ?? 14)))) : Infinity;
  const body = rendered ? div().px(12).py(8).child(rendered) : (c.codeBody ? c.codeBody(highlighted, texts, wrapped, start)
    : wrapped ? v_flex().px(14.4).py(12.8).overflow_hidden().children(wrapRows(texts, cols).map((row) =>
        codeLine(row.c0 === 0 && row.last ? highlighted[row.r] : sliceSpans(highlighted[row.r], row.c0, row.c0 + row.len), t, t.fence_foreground ?? alpha(t.foreground, .9))))
      : v_flex().px(14.4).py(12.8).overflow_hidden().children(highlighted.map((l) => codeLine(l, t, t.fence_foreground ?? alpha(t.foreground, .9)))))
    .font_family(c.mono).text_size(c.appearance?.code?.size ?? 14).line_height(`${codeHeight(c.appearance)}px`).text_color(t.fence_foreground ?? alpha(t.foreground, .9));
  const pageButton = (delta, label) => h_flex().id(`page-${key}-${delta}`).cursor_pointer().px(6)
    .hover(s => s.text_color(t.foreground)).on_click((_e, cx) => { move(delta); cx.notify(); }).child(label);
  const foot = !rendered && n > CODE_CAP
    ? h_flex().h(28).px(12).items_center().gap(6).border_t_1().border_color(c.line).text_size(uiSize(c, 11.5)).text_color(t.muted)
      .when(full && n > end - start, e => e.child(`${start + 1}–${end} of ${n}`)
        .when(start > 0, row => row.child(pageButton(-1, "Previous")))
        .when(end < n, row => row.child(pageButton(1, "Show more"))))
      .child(h_flex().id(`code-more-${key}`).items_center().gap(6).cursor_pointer().hover(s => s.text_color(t.foreground))
        .on_click((_e, cx) => { reset(); c.toggle(`code:${key}`, cx); })
        .child(icon(full ? "chevron-up" : "chevron-down", 12)).child(full ? "Show less" : `Show all ${n} lines`))
    : null;
  const card = v_flex().w_full().rounded(8).overflow_hidden().border_1().border_color(t.fence_foreground ? t.border : alpha(t.border, dark ? 0 : .7))
    .bg(t.fence ?? (dark ? alpha(t.input ?? t.raised ?? t.background, .32) : t.raised ?? c.codeBg));
  return card
    .when(!c.hideCodeHeader, e => e.child(head)).child(body).children(foot ? [foot] : []);
}

function mermaid(key, b, c, marks) {
  const t = c.t;
  const src = c.expanded.has(`src:${key}`);
  const fallback = b.open || (!b.svg && !b.ascii?.length);
  const find = fallback || src ? (marks?.codeHighlights(b.source ?? "") ?? null) : (marks?.skip(b.source ?? ""), null);
  if (fallback) return codeCard(key, "mermaid", b.source ?? "", null, b.open, c, find);
  const rel = b.svg ? homeRel(b.svg, appHome()) : null;
  const size = rel ? c.svgSize(b.svg) : null;
  const head = h_flex().h(26).gap(4).items_center().justify_end()
    .child(div().flex_1().min_w(0).truncate().text_size(uiSize(c, 11.5)).text_color(t.dim).child(b.error && !rel ? "mermaid · shown as text" : ""))
    .child(h_flex().id(`src-${key}`).h(22).px(6).gap(5).items_center().rounded(6).cursor_pointer().text_size(uiSize(c, 11.5)).text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => c.toggle(`src:${key}`, cx))
      .child(icon(src ? "eye" : "code", 12)).child(src ? "Show diagram" : "Show code"))
    .when(Boolean(rel) && !src, (e) => e.child(h_flex().id(`zoom-${key}`).h(22).px(6).items_center().rounded(6).cursor_pointer().text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip("Enlarge").on_click((_e, cx) => c.enlarge(b.svg, size, cx))
      .child(icon("maximize", 12))))
    .child(copyButton(`code:${key}`, b.source ?? "", c));
  let body;
  if (src) body = codeCard(`${key}:src`, "mermaid", b.source ?? "", null, false, { ...c, hideCodeHeader: true }, find);
  else if (rel) {
    // Fit the column: the SVG's own aspect ratio once known (else a guess).
    const w = Math.min(c.colW - 30.8, size?.w ?? 600);
    const h = size ? Math.round((w * size.h) / size.w) : 260;
    // On hover a ⤢ at the top right says a click opens the zoomable viewer (the click is the body's).
    body = div().id(`svg-${key}`).relative().p(12).flex().justify_center().cursor_pointer().on_click((_e, cx) => c.enlarge(b.svg, size, cx))
      .on_hover((on, cx) => c.setSvgHover(key, on, cx))
      .child(image(rel).w(w).h(Math.min(h, 640)))
      .when(c.svgHover === key, (e) => e.child(div().absolute().top(8).right(8).w(26).h(26).flex().items_center().justify_center()
        .rounded(6).bg(alpha(t.popover, 0.92)).border_1().border_color(t.input).text_size(14).text_color(t.foreground).child("⤢")));
  } else {
    body = v_flex().id(`ascii-${key}`).px(12).py(8).overflow_hidden().font_family(c.mono).text_size(c.appearance?.code?.size ?? 14).line_height(`${codeHeight(c.appearance)}px`)
      .children(b.ascii.map((l) => codeLine(l, t, alpha(t.foreground, .9))));
  }
  return v_flex().w_full().min_w(0).gap(4).child(head).child(body);

}

// Styled lines (tool output, file excerpts) in a mono box, with an optional
// line-number gutter starting at `first`.
export function outputBox(key, lines, c, { first = null, cap = 400, maxH = null, color } = {}) {
  const t = c.t;
  if (lines.length > 1 && !lines[lines.length - 1]?.some?.((x) => x.text)) lines = lines.slice(0, -1);
  const n = lines.length;
  const from = Math.max(0, n - cap);
  const shown = lines.slice(from);
  const gutterW = first != null ? Math.max(2, String(first + n).length) * 7.6 + 14 : 0;
  const rows = shown.map((l, i) => {
    const line = codeLine(l, t, color ?? t.muted);
    if (first == null) return line;
    return h_flex().flex_none().child(div().flex_none().w(gutterW).pr(10).text_color(t.dim).opacity(0.7).flex().justify_end().child(String(first + from + i)))
      .child(line);
  });
  let box = v_flex().id(`out-${key}`).w_full().font_family(c.mono).text_size(12).line_height(`${LINE_H - 1}px`);
  box = maxH ? box.max_h(maxH).overflow_scroll() : box.overflow_x_scroll();
  return box
    .when(from > 0, (e) => e.child(div().text_size(11).text_color(t.dim).child(`… ${plural(from, "earlier line")}`)))
    .children(rows);
}

// diffLines (protocol v2): gutter with old/new numbers, +/− tints, intra-line highlights,
// unified or split view, optional line wrap and ignore-whitespace filtering.
export function diffView(key, lines, c, { cap = 600, mode = "unified", wrap = false, ignoreWs = false, intra = true, cols = 88 } = {}) {
  const t = c.t;
  let shown = lines.filter((l) => l.kind !== "meta").slice(0, cap);
  if (ignoreWs) shown = applyIgnoreWhitespace(shown, true);
  if (intra) shown = applyIntraLine(shown, alpha((t.diffDelete ?? t.ansi1), 0.34), alpha((t.diffAdd ?? t.ansi2), 0.34));
  const maxN = Math.max(...shown.map((l) => Math.max(l.old ?? 0, l.new ?? 0)), 9);
  const nw = String(maxN).length * 7.4 + 8;

  const renderSpans = (spans, colCap) => {
    if (!wrap) return codeLine(spans, t, t.foreground);
    const text = (spans ?? []).map((s) => s.text ?? "").join("");
    const wrapped = wrapRows([text], Math.max(16, colCap));
    if (wrapped.length <= 1) return codeLine(spans, t, t.foreground);
    return v_flex().min_w(0).children(wrapped.map((row) =>
      codeLine(row.c0 === 0 && row.last ? spans : sliceSpans(spans, row.c0, row.c0 + row.len), t, alpha(t.foreground, .9))));
  };

  if (mode === "split") {
    const pairs = buildSplitRows(shown);
    const halfCols = Math.max(18, Math.floor((cols - 8) / 2));
    const cell = (l, side) => {
      if (!l) return div().flex_1().min_w(0).bg(alpha(t.muted, 0.04));
      const add = l.kind === "add", del = l.kind === "del";
      const tint = add ? alpha((t.diffAdd ?? t.ansi2), 0.13) : del ? alpha((t.diffDelete ?? t.ansi1), 0.13) : null;
      const num = side === "left" ? l.old : l.new;
      return h_flex().flex_1().min_w(0).items_start().when(Boolean(tint), (e) => e.bg(tint))
        .child(div().flex_none().w(nw).pr(6).flex().justify_end().text_color(t.dim).opacity(0.75).child(num != null ? String(num) : ""))
        .child(div().flex_none().w(14).text_color(add ? (t.diffAdd ?? t.ansi2) : del ? (t.diffDelete ?? t.ansi1) : t.dim).child(add ? "+" : del ? "−" : " "))
        .child(div().flex_1().min_w(0).overflow_hidden().child(renderSpans(l.spans, halfCols)));
    };
    const rows = pairs.map((p) => {
      if (p.kind === "hunk") {
        return h_flex().flex_none().h(LINE_H + 3).items_center().px(8).bg(alpha(t.ansi4, 0.07)).text_color(t.dim)
          .child(codeLine(p.line.spans, t, t.dim));
      }
      return h_flex().flex_none().w_full().items_stretch()
        .child(cell(p.left, "left"))
        .child(div().flex_none().w(1).bg(alpha(t.border, 0.5)))
        .child(cell(p.right, "right"));
    });
    return v_flex().id(`diff-${key}`).w_full().rounded(6).overflow_hidden().bg(c.codeBg).py(4)
      .font_family(c.mono).text_size(12).line_height(`${LINE_H}px`)
      .children(rows)
      .when(lines.length > cap, (e) => e.child(div().px(8).text_size(11).text_color(t.dim).child(`… ${plural(lines.length - cap, "more line")}`)));
  }

  const rows = shown.map((l) => {
    if (l.kind === "hunk" || l.kind === "meta") {
      return h_flex().flex_none().h(LINE_H + 3).items_center().px(8).bg(alpha(t.ansi4, 0.07)).text_color(t.dim)
        .child(codeLine(l.spans, t, t.dim));
    }
    const add = l.kind === "add", del = l.kind === "del";
    const tint = add ? alpha((t.diffAdd ?? t.ansi2), 0.13) : del ? alpha((t.diffDelete ?? t.ansi1), 0.13) : null;
    let row = h_flex().flex_none().min_w_full().items_start()
      .child(div().flex_none().w(nw).pr(6).flex().justify_end().text_color(t.dim).opacity(0.75).child(l.old != null && !add ? String(l.old) : ""))
      .child(div().flex_none().w(nw).pr(6).flex().justify_end().text_color(t.dim).opacity(0.75).child(l.new != null && !del ? String(l.new) : ""))
      .child(div().flex_none().w(16).text_color(add ? (t.diffAdd ?? t.ansi2) : del ? (t.diffDelete ?? t.ansi1) : t.dim).child(add ? "+" : del ? "−" : " "))
      .child(wrap ? div().flex_1().min_w(0).child(renderSpans(l.spans, cols)) : codeLine(l.spans, t, t.foreground));
    if (tint) row = row.bg(tint);
    return row;
  });
  let box = v_flex().id(`diff-${key}`).w_full().rounded(6).overflow_hidden().bg(c.codeBg).py(4)
    .font_family(c.mono).text_size(12).line_height(`${LINE_H}px`);
  if (!wrap) box = box.overflow_x_scroll();
  return box
    .children(rows)
    .when(lines.length > cap, (e) => e.child(div().px(8).text_size(11).text_color(t.dim).child(`… ${plural(lines.length - cap, "more line")}`)));
}

// A unified diff as text (v1 hosts): +/− tints only.
export function textDiff(key, text, c, opts = {}) {
  const lines = (text ?? "").replace(/\n$/, "").split("\n").slice(0, opts.cap ?? 600);
  let o = null, n = null;
  const dl = lines.map((l) => {
    const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(l);
    if (m) { o = Number(m[1]); n = Number(m[2]); return { kind: "hunk", spans: [{ text: l }] }; }
    if (l.startsWith("+++") || l.startsWith("---")) return { kind: "meta", spans: [{ text: l }] };
    if (l.startsWith("+")) return { kind: "add", new: n != null ? n++ : null, spans: [{ text: l.slice(1) }] };
    if (l.startsWith("-")) return { kind: "del", old: o != null ? o++ : null, spans: [{ text: l.slice(1) }] };
    const r = { kind: "ctx", old: o != null ? o++ : null, new: n != null ? n++ : null, spans: [{ text: l.replace(/^ /, "") }] };
    return r;
  });
  return diffView(key, dl, c, opts);
}
