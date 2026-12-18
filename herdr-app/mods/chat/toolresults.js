// Structured tool result renderers (T3 Code's V2ItemInspector, FileReadResult,
// FileSearchResults, ShellCommandBlock, CommandOutputPanel, QuestionAnswerHistory).
// Expanded details sit flush under the work row (frameless outer container);
// structured panels draw their own subtle surface frame where needed.

import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { tabular, alpha, codeLine, count, icon, plural, spans } from "./util.js";
import { diffView, outputBox } from "./rich.js";
import {
  buildSearchMatcher,
  highlightSearchText,
  parseQuestionHistory,
  parseSearchResults,
  parseStructuredArgs,
  parseWebResults,
  readRangeLabel,
  tokenizeShellCommand,
} from "./toolparse.js";

const MAX_LINES = 400;
const READ_MAX_H = 256; // max-h-64
const CMD_MAX_H = 320; // max-h-80
const SEARCH_MAX_H = 384; // max-h-96

function shortPath(path, cwd) {
  if (!path) return "";
  if (cwd && path.startsWith(cwd + "/")) return path.slice(cwd.length + 1);
  return path.replace(/^(\/Users\/[^/]+|[A-Za-z]:[\\/]Users[\\/][^\\/]+|\/home\/[^/]+)/, "~");
}

function asLines(text) {
  return String(text ?? "").replace(/\n$/, "").split("\n").map((l) => [{ text: l }]);
}

function frame(t) {
  return v_flex().w_full().rounded(8).border_1().border_color(alpha(t.border, 0.7)).bg(t.surface).overflow_hidden();
}

function clickablePath(id, path, line, c, { openDiff = null } = {}) {
  const t = c.t;
  const shown = shortPath(path, c.cwd);
  return div().id(id).min_w(0).truncate().font_family(c.mono).text_size(12).text_color(t.foreground)
    .cursor_pointer().hover((s) => s.text_color(t.accent).text_decoration_1()).tooltip(path)
    .on_click((_e, cx) => { cx.stop_propagation(); c.openFile?.(path, line ?? 1, cx); })
    .when(Boolean(c.openFileMenu), (e) => e.on_mouse_down("right", (ev, cx) => c.openFileMenu(id, ev, { path, line: line ?? 1, openDiff }, cx)))
    .child(shown);
}

const CMD_COLLAPSE_LINES = 4;

function commandHeaderEl(command, c, { id = null, exitCode = null, framed = false } = {}) {
  const t = c.t;
  const trimmed = String(command ?? "").replace(/\n$/, "");
  const lines = tokenizeShellCommand(trimmed);
  const cols = Math.max(40, Math.floor(((c.colW ?? 700) - 96) / 7.2));
  const visualLines = trimmed.split("\n").reduce((n, l) => n + Math.max(1, Math.ceil(l.length / cols)), 0);
  const cmdKey = id ? `cmd:${id}` : null;
  const canCollapse = Boolean(cmdKey && (lines.length > CMD_COLLAPSE_LINES || visualLines > CMD_COLLAPSE_LINES));
  const expanded = !canCollapse || Boolean(c.expanded?.has(cmdKey));
  const shown = expanded ? lines : lines.slice(0, CMD_COLLAPSE_LINES);
  const body = v_flex().flex_1().min_w(0)
    .child(v_flex().w_full().min_w(0)
      .when(!expanded, (e) => e.max_h(CMD_COLLAPSE_LINES * 18).overflow_hidden())
      .children(shown.map((l) => (l.length ? spans(l, t, t.foreground) : div().h(18).child(" ")))))
    .when(canCollapse, (e) => e.child(div().id(`cmd-toggle-${id}`).mt(4).text_size(11.5).text_color(t.muted).cursor_pointer()
      .hover((s) => s.text_color(t.foreground).text_decoration_1())
      .on_click((_e, cx) => { cx.stop_propagation(); c.toggle?.(cmdKey, cx); })
      .child(expanded ? "Show less" : "Show more")));
  return h_flex().gap(8).items_start().px(10).py(6)
    .when(framed, (e) => e.rounded(8).border_1().border_color(alpha(t.border, 0.55)).bg(t.surface))
    .when(!framed, (e) => e.bg(alpha(t.foreground, 0.05)))
    .font_family(c.mono).text_size(12).line_height("18px")
    .child(div().flex_none().text_color(t.dim).child("$"))
    .child(body)
    .when(exitCode != null && exitCode !== 0, (e) => e.child(div().id(id ? `cmd-exit-${id}` : "cmd-exit").flex_none().text_size(11.5).text_color(t.ansi1).child(`exit ${exitCode}`)));
}

// Syntax-highlighted shell command block (T3's ShellCommandBlock).
export function shellCommandBlock(command, c) {
  return commandHeaderEl(command, c, { framed: true });
}

function truncationBar(it, c) {
  const t = c.t;
  return h_flex().gap(8).text_size(11).text_color(t.dim).italic()
    .child("Earlier output not shown")
    .child(div().id(`more-${it.id}`).text_color(t.accent).cursor_pointer()
      .hover((s) => s.text_decoration_1()).on_click((_e, cx) => c.more(it.id, cx)).child("Show all"));
}

function bashBody(it, d, out, truncated, fullText, c) {
  const t = c.t;
  const hasHead = Boolean(d.command) || (d.exitCode != null && d.exitCode !== 0);
  let outputEl = null;
  if (out) {
    const lines = fullText == null && it.outputLines?.length ? it.outputLines : asLines(out);
    outputEl = v_flex().w_full().px(10).py(6).gap(4)
      .when(hasHead, (e) => e.border_t_1().border_color(alpha(t.border, 0.55)))
      .when(Boolean(truncated), (e) => e.child(truncationBar(it, c)))
      .child(outputBox(it.id, lines, c, { cap: MAX_LINES, maxH: CMD_MAX_H, color: t.muted }));
  } else if (it.status !== "running" && it.status !== "pending") {
    outputEl = div().w_full().px(10).py(6).text_size(11.5).text_color(t.dim).italic()
      .when(hasHead, (e) => e.border_t_1().border_color(alpha(t.border, 0.55)))
      .child("No output.");
  }
  return frame(t)
    .when(hasHead, (e) => e.child(commandHeaderEl(d.command ?? "", c, { id: it.id, exitCode: d.exitCode ?? null })))
    .children(outputEl ? [outputEl] : []);
}

function fileReadBody(it, d, out, truncated, fullText, c) {
  const t = c.t;
  let lines = out ? (fullText == null && it.outputLines?.length ? it.outputLines : asLines(out)) : [];
  if (lines.length > 1 && !lines[lines.length - 1]?.some?.((x) => x.text)) lines = lines.slice(0, -1);
  const lineCount = lines.length;
  const range = readRangeLabel(d, lineCount);
  const header = h_flex().w_full().px(10).py(6).gap(8).items_center().justify_between()
    .border_b_1().border_color(alpha(t.border, 0.6))
    .child(d.path ? clickablePath(`read-path-${it.id}`, d.path, d.offset ?? 1, c) : div().text_size(12).text_color(t.muted).child("File"))
    .when(Boolean(range), (e) => e.child(div().flex_none().font_family(c.mono).text_size(11).text_color(t.dim).child(range)));
  if (it.status === "error") {
    return frame(t).child(header)
      .child(div().px(10).py(8).text_size(12).text_color(t.ansi1).child(out || "Could not read file."));
  }
  if (!out) {
    return frame(t).child(header)
      .child(div().px(10).py(8).text_size(11.5).text_color(t.dim).italic().child(it.status === "running" ? "Reading…" : "Empty file."));
  }
  const numbered = !/^\s*\d+[\t│|:]/.test(lines[0]?.map?.((s) => s.text).join("") ?? "");
  return frame(t).child(header)
    .when(Boolean(truncated), (e) => e.child(div().px(10).pt(6).child(truncationBar(it, c))))
    .child(div().px(10).py(6).child(outputBox(it.id, lines, c, { first: numbered ? d.offset ?? 1 : null, cap: MAX_LINES, maxH: READ_MAX_H, color: t.foreground })));
}

function matchedLineEl(text, matcher, t, mono) {
  const parts = highlightSearchText(text, matcher);
  if (parts.length === 1 && !parts[0].hit) {
    return div().flex_1().min_w(0).font_family(mono).text_size(12).text_color(t.muted).child(text || " ");
  }
  return h_flex().flex_1().min_w(0).flex_wrap().font_family(mono).text_size(12).children(parts.map((p) =>
    p.hit
      ? div().rounded(3).px(2).bg(alpha(t.blocked, 0.24)).text_color(t.foreground).child(p.text)
      : div().text_color(t.muted).child(p.text)));
}

function fileSearchBody(it, d, out, truncated, c) {
  const t = c.t;
  const parsed = parseSearchResults(out);
  if (!parsed) return null;
  if (parsed.kind === "files") {
    return frame(t).child(v_flex().id(`search-files-${it.id}`).max_h(SEARCH_MAX_H).overflow_y_scroll().px(10).py(6).gap(3)
      .when(Boolean(truncated), (e) => e.child(truncationBar(it, c)))
      .children(parsed.groups.slice(0, 120).map((g, i) => clickablePath(`sr-file-${it.id}-${i}`, g.file, 1, c))));
  }
  const matcher = buildSearchMatcher(d.query);
  return frame(t).child(v_flex().id(`search-res-${it.id}`).max_h(SEARCH_MAX_H).overflow_y_scroll()
    .when(Boolean(truncated), (e) => e.child(div().px(10).py(6).border_b_1().border_color(alpha(t.border, 0.5)).child(truncationBar(it, c))))
    .children(parsed.groups.slice(0, 60).map((g, gi) => v_flex().w_full().px(10).py(6).gap(3)
      .when(gi > 0, (e) => e.border_t_1().border_color(alpha(t.border, 0.5)))
      .child(h_flex().w_full().gap(8).items_center().justify_between()
        .child(clickablePath(`sr-grp-${it.id}-${gi}`, g.file, g.lines[0]?.line ?? 1, c))
        .when(g.lines.length > 1, (e) => e.child(div().flex_none().font_family(c.mono).text_size(11).text_color(t.dim).child(plural(g.lines.length, "match", "matches")))))
      .children(g.lines.slice(0, 20).map((l, li) => h_flex().w_full().gap(8).items_start()
        .child(div().id(`sr-ln-${it.id}-${gi}-${li}`).flex_none().w(34).flex().justify_end().font_family(c.mono).text_size(11).text_color(alpha(t.dim, 0.7))
          .cursor_pointer().hover((s) => s.text_color(t.accent)).on_click((_e, cx) => { cx.stop_propagation(); c.openFile?.(g.file, l.line, cx); })
          .child(String(l.line)))
        .child(matchedLineEl(l.text, matcher, t, c.mono)))))));
}

function webSearchBody(it, d, out, c) {
  const t = c.t;
  const results = parseWebResults(out);
  if (!results.length) return null;
  return frame(t).child(v_flex().id(`web-res-${it.id}`).max_h(SEARCH_MAX_H).overflow_y_scroll()
    .children(results.map((r, i) => v_flex().id(`web-item-${it.id}-${i}`).w_full().px(10).py(7).gap(2)
      .when(i > 0, (e) => e.border_t_1().border_color(alpha(t.border, 0.5)))
      .cursor_pointer().hover((s) => s.bg(alpha(t.hover, 0.6)))
      .on_click((_e, cx) => { cx.stop_propagation(); c.openLink?.(r.url, cx); })
      .child(h_flex().w_full().gap(6).items_center()
        .child(icon("globe", 12).text_color(t.accent))
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).font_medium().text_color(t.foreground).child(r.title))
        .child(icon("corner-up-right", 11).text_color(t.dim)))
      .child(div().min_w(0).truncate().font_family(c.mono).text_size(11).text_color(t.dim).child(r.url))
      .when(Boolean(r.snippet), (e) => e.child(div().text_size(12).text_color(t.muted).child(r.snippet))))));
}

function structuredArgsView(entries, c) {
  const t = c.t;
  const colorOf = (kind) => (kind === "string" ? t.ansi2 : kind === "number" ? t.ansi4 : kind === "boolean" || kind === "null" ? t.ansi5 : t.muted);
  return v_flex().w_full().rounded(8).border_1().border_color(alpha(t.border, 0.55)).bg(alpha(t.surface, 0.65)).px(10).py(6).gap(4)
    .font_family(c.mono).text_size(12).line_height("18px")
    .children(entries.map((e) => h_flex().w_full().gap(10).items_start()
      .child(div().flex_none().text_color(t.dim).child(e.key))
      .child(div().flex_1().min_w(0).text_color(colorOf(e.kind)).child(e.value))));
}

function questionHistoryView(it, pairs, c) {
  const t = c.t;
  return frame(t).child(v_flex().px(10).py(8).gap(8).children(pairs.map((p, i) => v_flex().gap(2)
    .when(i > 0, (e) => e.pt(6).border_t_1().border_color(alpha(t.border, 0.5)))
    .child(div().text_size(12).text_color(t.muted).child(p.question))
    .child(div().text_size(12.5).font_medium().text_color(p.answer && !p.emptySelection ? t.foreground : t.dim).child(p.answer || "No answer recorded")))));
}

function textDiff(id, text, c) {
  const t = c.t;
  const rows = String(text ?? "").replace(/\n$/, "").split("\n").slice(0, MAX_LINES).map((line) => {
    const add = line.startsWith("+") && !line.startsWith("+++");
    const del = line.startsWith("-") && !line.startsWith("---");
    const hunk = line.startsWith("@@");
    const meta = line.startsWith("+++") || line.startsWith("---");
    const bg = add ? alpha(t.ansi2, 0.14) : del ? alpha(t.ansi1, 0.14) : hunk ? alpha(t.accent, 0.08) : null;
    const fg = add ? t.ansi2 : del ? t.ansi1 : hunk ? t.accent : meta ? t.dim : t.muted;
    return div().px(6).when(Boolean(bg), (e) => e.bg(bg)).text_color(fg).child(line || " ");
  });
  return v_flex().id(`tdiff-${id}`).w_full().max_h(CMD_MAX_H).overflow_y_scroll().font_family(c.mono).text_size(12).line_height("18px").children(rows);
}

/** Optional compact answer preview for collapsed AskUserQuestion rows. */
export function questionAnswerPreview(it) {
  const pairs = parseQuestionHistory(it.name, it.args, it.output);
  if (!pairs?.length) return null;
  const ans = pairs.map((p) => p.answer).filter(Boolean).join(" · ");
  return ans || null;
}

/** Render expanded body for any tool item. */
export function toolBodyView(it, d, c, lineOf) {
  const t = c.t;
  const fullText = c.full.get(it.id);
  const out = fullText ?? it.output ?? "";
  const truncated = it.outputTruncated && fullText == null;

  // Ask-user / question history
  const qa = parseQuestionHistory(it.name, it.args, out);
  if (qa) return questionHistoryView(it, qa, c);

  // Bash / command execution
  if (d.type === "bash") return bashBody(it, d, out, truncated, fullText, c);

  // File read
  if (d.type === "read") return fileReadBody(it, d, out, truncated, fullText, c);

  // File edit / change
  const isDiff = d.type === "edit" && (d.diffLines?.length || d.diff);
  if (d.type === "edit") {
    const added = d.added ?? null, removed = d.removed ?? null;
    const header = h_flex().w_full().px(10).py(6).gap(8).items_center().justify_between()
      .border_b_1().border_color(alpha(t.border, 0.6))
      .child(h_flex().min_w(0).gap(8).items_center()
        .when(Boolean(d.path), (e) => e.child(clickablePath(`edit-path-${it.id}`, d.path, lineOf(d), c)))
        .when(added != null || removed != null, (e) => h_flex().flex_none().gap(6).font_family(c.mono).text_size(11.5)
          .child(tabular(div()).text_color(t.ansi2).child(`+${added ?? 0}`))
          .child(tabular(div()).text_color(t.ansi1).child(`−${removed ?? 0}`))))
      .when(Boolean(d.path), (e) => e.child(h_flex().id(`edit-open-${it.id}`).flex_none().h(22).px(6).gap(4).items_center().rounded(6).cursor_pointer()
        .text_size(11.5).text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => { cx.stop_propagation(); c.openFile?.(d.path, lineOf(d), cx); })
        .child(icon("file-diff", 12)).child("Open file")));
    return frame(t).child(header).child(div().px(6).py(6)
      .child(isDiff ? (d.diffLines?.length ? diffView(it.id, d.diffLines, c) : textDiff(it.id, d.diff, c))
        : div().px(4).text_size(11.5).text_color(t.dim).italic().child(out || "No diff.")));
  }

  // File search (grep / find / glob)
  if (d.type === "search" && out) {
    const view = fileSearchBody(it, d, out, truncated, c);
    if (view) return view;
  }

  // Web search / fetch
  if ((d.type === "web" || /web_?search|search_?web|web_?fetch/i.test(it.name ?? "")) && out) {
    const view = webSearchBody(it, d, out, c);
    if (view) return view;
  }

  // Write tool: render real add-only diff when available, else byte summary
  if (d.type === "write" && (d.diffLines?.length || d.diff)) {
    const header = h_flex().w_full().px(10).py(6).gap(8).items_center().justify_between()
      .border_b_1().border_color(alpha(t.border, 0.6))
      .child(h_flex().min_w(0).gap(8).items_center()
        .when(Boolean(d.path), (e) => e.child(clickablePath(`write-path-${it.id}`, d.path, 1, c)))
        .when(d.added != null, (e) => tabular(div()).flex_none().font_family(c.mono).text_size(11.5).text_color(t.ansi2).child(`+${d.added}`)))
      .when(d.bytes != null, (e) => div().flex_none().text_size(11).text_color(t.dim).child(`${count(d.bytes)} bytes`));
    return frame(t).child(header).child(div().px(6).py(6)
      .child(d.diffLines?.length ? diffView(it.id, d.diffLines, c) : textDiff(it.id, d.diff, c)));
  }

  // Write / generic / fallback
  const parts = [];
  if (d.type === "write" && d.bytes != null) {
    parts.push(h_flex().gap(8).items_center()
      .when(Boolean(d.path), (e) => e.child(clickablePath(`write-path-${it.id}`, d.path, 1, c)))
      .child(div().text_size(11.5).text_color(t.dim).child(`${count(d.bytes)} bytes`)));
  }
  const argEntries = parseStructuredArgs(it.args);
  if (argEntries && (d.type === "generic" || !out)) {
    parts.push(structuredArgsView(argEntries, c));
  } else if (it.args && it.args !== "{}" && (d.type === "generic" || !out)) {
    parts.push(div().px(10).py(6).rounded(8).border_1().border_color(alpha(t.border, 0.55)).bg(alpha(t.surface, 0.65))
      .font_family(c.mono).text_size(12).line_height("18px").text_color(t.dim).child(it.args));
  }
  if (out) {
    const lines = fullText == null && it.outputLines?.length ? it.outputLines : asLines(out);
    parts.push(frame(t).px(10).py(6).gap(4)
      .when(Boolean(truncated), (e) => e.child(truncationBar(it, c)))
      .child(outputBox(it.id, lines, c, { cap: MAX_LINES, maxH: CMD_MAX_H, color: t.muted })));
  }
  if (!parts.length) {
    parts.push(div().text_size(11.5).text_color(t.dim).italic().child(it.status === "running" ? "Running…" : "No output."));
  }
  return v_flex().w_full().gap(6).children(parts);
}
