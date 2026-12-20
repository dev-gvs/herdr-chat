export const CODE_LANGUAGES = [
  ["", "Plain text"], ["asm", "Assembly"], ["bash", "Bash"], ["c", "C"], ["cpp", "C++"], ["csharp", "C#"],
  ["css", "CSS"], ["dart", "Dart"], ["diff", "Diff"], ["dockerfile", "Dockerfile"], ["elixir", "Elixir"],
  ["go", "Go"], ["graphql", "GraphQL"], ["haskell", "Haskell"], ["html", "HTML"], ["java", "Java"],
  ["javascript", "JavaScript"], ["json", "JSON"], ["jsx", "JSX"], ["kotlin", "Kotlin"], ["lua", "Lua"],
  ["markdown", "Markdown"], ["php", "PHP"], ["powershell", "PowerShell"], ["python", "Python"], ["r", "R"],
  ["ruby", "Ruby"], ["rust", "Rust"], ["scala", "Scala"], ["scss", "SCSS"], ["sql", "SQL"], ["svelte", "Svelte"],
  ["swift", "Swift"], ["systemverilog", "SystemVerilog"], ["toml", "TOML"], ["tsx", "TSX"],
  ["typescript", "TypeScript"], ["verilog", "Verilog"], ["vhdl", "VHDL"], ["vue", "Vue"], ["xml", "XML"],
  ["yaml", "YAML"], ["zig", "Zig"],
].map(([id, label]) => ({ id, label }));

const LANGUAGE_ALIASES = {
  assembly: "asm", cs: "csharp", "c++": "cpp", js: "javascript", md: "markdown", plaintext: "", py: "python",
  rb: "ruby", rs: "rust", s: "asm", sh: "bash", shell: "bash", sv: "systemverilog", "system-verilog": "systemverilog",
  text: "", ts: "typescript", txt: "", yml: "yaml", kt: "kotlin",
};

export function codeLanguageEntry(language) {
  const key = String(language ?? "").toLowerCase();
  const id = Object.hasOwn(LANGUAGE_ALIASES, key) ? LANGUAGE_ALIASES[key] : key;
  return CODE_LANGUAGES.find((e) => e.id === id) ?? null;
}

export function filterCodeLanguages(query, items = CODE_LANGUAGES) {
  const needle = String(query ?? "").trim().toLowerCase();
  if (!needle) return items;
  const aliased = items.find((e) => e.id === codeLanguageEntry(needle)?.id);
  const rest = items.filter((e) => e !== aliased && (e.label.toLowerCase().includes(needle) || e.id.includes(needle)));
  return aliased ? [aliased, ...rest] : rest;
}

function lineAt(value, pos) {
  const start = value.lastIndexOf("\n", pos - 1) + 1;
  const nl = value.indexOf("\n", pos);
  const end = nl === -1 ? value.length : nl;
  return { start, end, text: value.slice(start, end) };
}

const insideToken = (tokens, pos) => tokens.some((r) => pos > r.start && pos < r.end);
const overlapsToken = (tokens, start, end) => tokens.some((r) => r.start < end && r.end > start);

const OPENING_FENCE = /^( {0,3})(`{3,}|~{3,})([^`\n]*)$/;

function isClosingFence(line, fence) {
  const m = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
  return Boolean(m && m[1][0] === fence[0] && m[1].length >= fence.length);
}

export function fenceAround(value, lineStart, tokens = []) {
  let open = null;
  let at = 0;
  while (at < lineStart) {
    const nl = value.indexOf("\n", at);
    const end = nl === -1 ? value.length : nl;
    if (!insideToken(tokens, at)) {
      const line = value.slice(at, end);
      if (open) {
        if (isClosingFence(line, open.fence)) open = null;
      } else {
        const m = OPENING_FENCE.exec(line);
        if (m && !(m[2][0] === "`" && m[3].includes("`"))) open = { fence: m[2], start: at, info: m[3].trim() };
      }
    }
    if (nl === -1) break;
    at = nl + 1;
  }
  return open;
}

function closedAfter(value, from, fence) {
  let at = from;
  while (at < value.length) {
    const nl = value.indexOf("\n", at);
    const end = nl === -1 ? value.length : nl;
    if (isClosingFence(value.slice(at, end), fence)) return true;
    if (nl === -1) break;
    at = nl + 1;
  }
  return false;
}

export function languageQueryAt(value, cursor, tokens = []) {
  const line = lineAt(value, cursor);
  if (value.slice(cursor, line.end).trim()) return null;
  const m = /^( {0,3})(`{3,}|~{3,})([\w+#.-]*)$/.exec(value.slice(line.start, cursor));
  if (!m || overlapsToken(tokens, line.start, cursor) || fenceAround(value, line.start, tokens)) return null;
  const start = line.start + m[1].length + m[2].length;
  return { query: m[3], start, end: line.end, fence: m[2], indent: m[1] };
}

export function languageEdit(value, q, id) {
  if (closedAfter(value, q.end + 1, q.fence)) return { start: q.start, end: q.end, replacement: id, cursorAfter: q.start + id.length + 1 };
  return { start: q.start, end: q.end, replacement: `${id}\n\n${q.indent}${q.fence}`, cursorAfter: q.start + id.length + 1 };
}

const TASK_BOX = /^\[[ xX]\]((?:[ \t]+)|\s*$)/;

export function parseListMarker(line) {
  const indent = /^[ \t]*/.exec(line)[0];
  const rest = line.slice(indent.length);
  const ordered = /^(\d{1,9})([.)])((?:[ \t]+)|\s*$)/.exec(rest);
  if (ordered) {
    const space = ordered[3] ?? "";
    const box = space === "" ? null : TASK_BOX.exec(rest.slice(ordered[0].length));
    return {
      marker: { kind: "ordered", indent, numberText: ordered[1], delimiter: ordered[2], space: box ? box[1] ?? "" : space, task: box !== null },
      markerEnd: indent.length + ordered[0].length + (box?.[0].length ?? 0),
      contentColumn: contentColumn(indent, ordered[1].length + 1, space),
    };
  }
  const task = /^([-*+])(\s)\[[ xX]\]((?:[ \t]+)|\s*$)/.exec(rest);
  if (task) {
    return {
      marker: { kind: "task", indent, bullet: task[1], space: task[3] ?? "" },
      markerEnd: indent.length + task[0].length,
      contentColumn: contentColumn(indent, 1, task[2]),
    };
  }
  const bullet = /^([-*+])((?:[ \t]+)|\s*$)/.exec(rest);
  if (bullet) {
    const space = bullet[2] ?? "";
    return { marker: { kind: "bullet", indent, bullet: bullet[1], space }, markerEnd: indent.length + bullet[0].length, contentColumn: contentColumn(indent, 1, space) };
  }
  return null;
}

function contentColumn(indent, markerWidth, padding) {
  const end = indentWidth(indent) + markerWidth;
  const space = indentWidth(padding, end);
  return end + (space >= 1 && space <= 4 ? space : 1);
}

function indentWidth(line, from = 0) {
  let col = from;
  for (const ch of line) {
    if (ch === " ") col += 1;
    else if (ch === "\t") col += 4 - (col % 4);
    else break;
  }
  return col - from;
}

const MAX_ORDERED = 999_999_999; // CommonMark's nine digits

export function nextOrderedMarkerText(marker) {
  const num = marker.slice(0, -1);
  const next = String(Number.parseInt(num, 10) + 1).padStart(num.length, "0");
  return `${next.length <= 9 ? next : num}${marker.slice(-1)}`;
}

function nextMarkerText(m) {
  if (m.kind === "ordered") return `${m.indent}${nextOrderedMarkerText(`${m.numberText}${m.delimiter}`)} ${m.task ? "[ ] " : ""}`;
  if (m.kind === "task") return `${m.indent}${m.bullet} [ ] `;
  return `${m.indent}${m.bullet} `;
}

function renumberFollowing(value, afterLineEnd, marker, tokens, expected = Number.parseInt(marker.numberText, 10) + 2) {
  const base = indentWidth(marker.indent);
  const parts = [];
  let pos = afterLineEnd;
  let copied = afterLineEnd;
  while (pos < value.length && expected <= MAX_ORDERED) {
    const lineStart = pos + 1;
    const nl = value.indexOf("\n", lineStart);
    const lineEnd = nl === -1 ? value.length : nl;
    pos = lineEnd;
    if (insideToken(tokens, lineStart)) continue;
    const line = value.slice(lineStart, lineEnd);
    const width = indentWidth(line);
    if (line.trim() === "" || width < base) break;
    if (width > base) continue;
    const p = parseListMarker(line);
    if (p?.marker.kind !== "ordered" || p.marker.delimiter !== marker.delimiter) break;
    const cur = p.marker;
    const numStart = lineStart + cur.indent.length;
    const repl = cur.numberText.startsWith("0") ? String(expected).padStart(cur.numberText.length, "0") : String(expected);
    if (repl !== cur.numberText) {
      parts.push(value.slice(copied, numStart), repl);
      copied = numStart + cur.numberText.length;
    }
    expected += 1;
  }
  return parts.length ? { end: copied, text: parts.join("") } : null;
}

function* markersAbove(value, lineStart, tokens) {
  while (lineStart > 0) {
    const lineEnd = lineStart - 1;
    lineStart = value.lastIndexOf("\n", lineEnd - 1) + 1;
    while (insideToken(tokens, lineStart)) lineStart = value.lastIndexOf("\n", lineStart - 2) + 1;
    const p = parseListMarker(value.slice(lineStart, lineEnd));
    if (!p) return;
    yield p;
  }
}

function parentMarker(value, lineStart, marker, tokens) {
  const width = indentWidth(marker.indent);
  for (const above of markersAbove(value, lineStart, tokens)) if (indentWidth(above.marker.indent) < width) return above.marker;
  return null;
}

function nestedNumber(marker, prev) {
  if (marker.kind !== "ordered") return { replacedLength: 0, text: "" };
  const continues = prev?.kind === "ordered" && prev.delimiter === marker.delimiter;
  return { replacedLength: marker.numberText.length, text: continues ? nextOrderedMarkerText(`${prev.numberText}${marker.delimiter}`).slice(0, -1) : "1" };
}

export function listContinuation(value, cursor, tokens = [], { renumber = true } = {}) {
  const line = lineAt(value, cursor);
  const p = parseListMarker(line.text);
  if (!p || p.marker.space === "") return null;
  const markerEnd = line.start + p.markerEnd;
  if (cursor < markerEnd || insideToken(tokens, cursor)) return null;
  if (value.slice(markerEnd, line.end).trim() === "") {
    const parent = parentMarker(value, line.start, p.marker, tokens);
    const replacement = parent ? nextMarkerText(parent) : "";
    const cursorAfter = line.start + replacement.length;
    const end = Math.max(cursor, markerEnd);
    const re = renumber && parent?.kind === "ordered" ? renumberFollowing(value, line.end, parent, tokens) : null;
    if (re) return { start: line.start, end: re.end, replacement: replacement + value.slice(end, line.end) + re.text, cursorAfter };
    return { start: line.start, end, replacement, cursorAfter };
  }
  const insertion = `\n${nextMarkerText(p.marker)}`;
  const cursorAfter = cursor + insertion.length;
  if (renumber && p.marker.kind === "ordered") {
    const re = renumberFollowing(value, line.end, p.marker, tokens);
    if (re) return { start: cursor, end: re.end, replacement: insertion + value.slice(cursor, line.end) + re.text, cursorAfter };
  }
  return { start: cursor, end: cursor, replacement: insertion, cursorAfter };
}

export function listIndent(value, cursor, tokens = [], { renumber = true } = {}) {
  const line = lineAt(value, cursor);
  const p = parseListMarker(line.text);
  if (!p || insideToken(tokens, cursor)) return null;
  const { marker } = p;
  const width = indentWidth(marker.indent);
  let prev;
  for (const above of markersAbove(value, line.start, tokens)) {
    const w = indentWidth(above.marker.indent);
    if (w < width) break;
    if (w > width) {
      if (!prev || w < indentWidth(prev.indent)) prev = above.marker;
      continue;
    }
    const indent = prev?.indent ?? above.marker.indent + " ".repeat(above.contentColumn - w);
    const number = nestedNumber(marker, prev);
    const replacedEnd = line.start + marker.indent.length + number.replacedLength;
    const replacement = indent + number.text;
    const cursorAfter = cursor < replacedEnd ? line.start + indent.length : cursor - replacedEnd + line.start + replacement.length;
    const re = renumber && marker.kind === "ordered" ? renumberFollowing(value, line.end, marker, tokens, Number.parseInt(marker.numberText, 10)) : null;
    if (re) return { start: line.start, end: re.end, replacement: replacement + value.slice(replacedEnd, line.end) + re.text, cursorAfter };
    return { start: line.start, end: replacedEnd, replacement, cursorAfter };
  }
  return { start: line.start, end: line.start, replacement: "  ", cursorAfter: cursor + 2 };
}

export function listOutdent(value, cursor, tokens = [], { renumber = true } = {}) {
  const line = lineAt(value, cursor);
  const p = parseListMarker(line.text);
  if (!p?.marker.indent || insideToken(tokens, cursor)) return null;
  const { marker } = p;
  const parent = parentMarker(value, line.start, marker, tokens);
  const indent = parent?.indent ?? marker.indent.replace(/^(?:\t| {1,2})/, "");
  const continues = parent?.kind === "ordered" && marker.kind === "ordered" && parent.delimiter === marker.delimiter;
  const number = continues ? nestedNumber(marker, parent) : { replacedLength: 0, text: "" };
  const replacedEnd = line.start + marker.indent.length + number.replacedLength;
  const replacement = indent + number.text;
  const cursorAfter = cursor < replacedEnd ? line.start + indent.length : cursor - replacedEnd + line.start + replacement.length;
  const re = renumber && continues ? renumberFollowing(value, line.end, parent, tokens) : null;
  if (re) return { start: line.start, end: re.end, replacement: replacement + value.slice(replacedEnd, line.end) + re.text, cursorAfter };
  return { start: line.start, end: replacedEnd, replacement, cursorAfter };
}

export const isListLine = (value, cursor) => parseListMarker(lineAt(value, cursor).text) !== null;

const CODE_INDENT = "  ";

export const inCodeBlock = (value, cursor, tokens = []) => fenceAround(value, lineAt(value, cursor).start, tokens) !== null;

export function newlineEdit(value, cursor, tokens = [], opts = {}) {
  if (insideToken(tokens, cursor)) return null;
  const line = lineAt(value, cursor);
  const block = fenceAround(value, line.start, tokens);
  if (block) {
    if (cursor === line.end && isClosingFence(line.text, block.fence)) return null;
    const indent = /^[ \t]*/.exec(value.slice(line.start, cursor))[0];
    return indent ? { start: cursor, end: cursor, replacement: `\n${indent}`, cursorAfter: cursor + 1 + indent.length } : null;
  }
  const open = OPENING_FENCE.exec(line.text);
  if (open && cursor === line.end && !(open[2][0] === "`" && open[3].includes("`"))) {
    const close = closedAfter(value, line.end + 1, open[2]) ? "" : `\n${open[1]}${open[2]}`;
    return { start: cursor, end: cursor, replacement: `\n${close}`, cursorAfter: cursor + 1 };
  }
  return listContinuation(value, cursor, tokens, opts);
}

export function codeIndentEdit(value, start, end, dir) {
  if (start === end && dir === "in") return { start, end, replacement: CODE_INDENT, cursorAfter: start + CODE_INDENT.length };
  const from = value.lastIndexOf("\n", start - 1) + 1;
  const nl = value.indexOf("\n", Math.max(start, end - 1));
  const to = nl === -1 ? value.length : nl;
  const lines = value.slice(from, to).split("\n");
  const next = lines.map((l) => {
    if (dir === "in") return l.trim() ? CODE_INDENT + l : l;
    if (l.startsWith(CODE_INDENT)) return l.slice(CODE_INDENT.length);
    return l.startsWith("\t") || l.startsWith(" ") ? l.slice(1) : l;
  });
  const replacement = next.join("\n");
  if (replacement === lines.join("\n")) return null;
  const firstDelta = next[0].length - lines[0].length;
  return { start: from, end: to, replacement, cursorAfter: Math.max(from, start + firstDelta), selEnd: start === end ? null : end + replacement.length - (to - from) };
}

const INLINE = [
  { kind: "code", re: /(?<!`)`(?!`)([^`\n]+)`(?!`)/g },
  { kind: "boldItalic", re: /(?<![*\\])\*{3}(?![\s*])([^*\n]+?)(?<![\s\\])\*{3}(?!\*)/g },
  { kind: "bold", re: /(?<![*\\])\*\*(?![\s*])([^*\n]+?)(?<![\s\\])\*\*(?!\*)/g },
  { kind: "bold", re: /(?<![\w_\\])__(?![\s_])([^_\n]+?)(?<!\s)__(?![\w_])/g },
  { kind: "italic", re: /(?<![*\w\\])\*(?![\s*])([^*\n]+?)(?<![\s*\\])\*(?![*\w])/g },
  { kind: "italic", re: /(?<![\w_\\])_(?![\s_])([^_\n]+?)(?<![\s_])_(?![\w_])/g },
  { kind: "strike", re: /(?<![~\\])~~(?![\s~])([^~\n]+?)(?<!\s)~~(?!~)/g },
];
const HEADING = /^(#{1,6})[ \t]+(\S.*?)[ \t]*$/;
const TASK = /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+(\[[ xX]\])(?=[ \t])/;

function codeRanges(line) {
  return [...line.matchAll(INLINE[0].re)].map((m) => ({ start: m.index, end: m.index + m[0].length }));
}

/** @param {string} value @param {{ from?: number, to?: number, tokens?: { start: number, end: number }[] }} [opts] */
export function markdownSpans(value, { from = 0, to = value.length, tokens = [] } = {}) {
  const out = [];
  let at = value.lastIndexOf("\n", from - 1) + 1;
  let open = fenceAround(value, at, tokens);
  while (at <= to && at <= value.length) {
    const nl = value.indexOf("\n", at);
    const end = nl === -1 ? value.length : nl;
    const line = value.slice(at, end);
    if (open) {
      if (isClosingFence(line, open.fence)) open = null;
    } else {
      const fence = OPENING_FENCE.exec(line);
      if (fence && !(fence[2][0] === "`" && fence[3].includes("`"))) open = { fence: fence[2], start: at, info: fence[3].trim() };
      else out.push(...lineSpans(line, at));
    }
    if (nl === -1) break;
    at = nl + 1;
  }
  const taken = [...tokens];
  return out.filter((s) => {
    if (s.start < from || s.end > to || overlapsToken(taken, s.start, s.end)) return false;
    taken.push(s);
    return true;
  }).sort((a, b) => a.start - b.start);
}

function lineSpans(line, offset) {
  const quote = /^ {0,3}>[ \t]+(.+)$/.exec(line);
  if (quote) return [{ kind: "quote", start: offset, end: offset + line.length, inner: quote[1] }];
  if (/^ {0,3}(?:-{3,}|_{3,}|\*{3,})[ \t]*$/.test(line)) return [{ kind: "rule", start: offset, end: offset + line.length, inner: "" }];
  const h = HEADING.exec(line);
  if (h) return [{ kind: `h${h[1].length}`, start: offset, end: offset + line.replace(/[ \t]+$/, "").length, inner: h[2] }];
  const out = [];
  const task = TASK.exec(line);
  if (task) {
    const s = task[0].length - task[1].length;
    out.push({ kind: task[1] === "[ ]" ? "task" : "done", start: offset + s, end: offset + s + 3, inner: "" });
  }
  const code = codeRanges(line);
  const taken = out.map((s) => ({ start: s.start - offset, end: s.end - offset }));
  for (const m of line.matchAll(/(?<!!)\[([^\]\n]+)\]\(([^()\s]+)\)/g)) {
    const end = m.index + m[0].length;
    if ([...code, ...taken].some(r => r.start < end && r.end > m.index)) continue;
    out.push({ kind: "link", start: offset + m.index, end: offset + end, inner: m[1] });
    taken.push({ start: m.index, end });
  }
  for (const { kind, re } of INLINE) {
    for (const m of line.matchAll(re)) {
      const r = { start: m.index, end: m.index + m[0].length };
      if (taken.some((x) => x.start < r.end && x.end > r.start)) continue;
      if (kind !== "code" && code.some((c) => c.start < r.end && c.end > r.start)) continue;
      taken.push(r);
      out.push({ kind, start: offset + r.start, end: offset + r.end, inner: m[1] });
    }
  }
  return out;
}

export function spanEndingAt(value, cursor, tokens = []) {
  const from = value.lastIndexOf("\n", cursor - 1) + 1;
  return markdownSpans(value, { from, to: cursor, tokens }).find((s) => s.end === cursor && !s.kind.startsWith("h")) ?? null;
}

export function innerRange(kind, start, text) {
  if (kind === "quote") return { start: start + (/^ {0,3}>[ \t]+/.exec(text)?.[0].length ?? 0), end: start + text.length };
  if (kind === "link") return { start: start + 1, end: start + text.indexOf("](") };
  if (/^h\d$/.test(kind)) return { start: start + (/^#{1,6}[ \t]+/.exec(text)?.[0].length ?? 0), end: start + text.length };
  const mark = { code: 1, italic: 1, bold: 2, boldItalic: 3, strike: 2 }[kind] ?? 0;
  return { start: start + mark, end: start + text.length - mark };
}

export function toggleWrap(value, start, end, marker) {
  const n = marker.length;
  const sel = value.slice(start, end);
  if (start !== end && sel.length >= 2 * n && sel.startsWith(marker) && sel.endsWith(marker)) {
    const inner = sel.slice(n, -n);
    return { start, end, replacement: inner, selStart: start, selEnd: start + inner.length };
  }
  if (value.slice(start - n, start) === marker && value.slice(end, end + n) === marker) {
    return { start: start - n, end: end + n, replacement: sel, selStart: start - n, selEnd: end - n };
  }
  return { start, end, replacement: `${marker}${sel}${marker}`, selStart: start + n, selEnd: end + n };
}

export function activeFence(value, cursor, tokens = []) {
  const open = fenceAround(value, lineAt(value, cursor).start, tokens);
  if (!open) return null;
  const header = lineAt(value, open.start);
  const start = open.start + header.text.indexOf(open.fence) + open.fence.length;
  let at = header.end + 1;
  while (at < value.length) {
    const line = lineAt(value, at);
    if (isClosingFence(line.text, open.fence)) break;
    at = line.end + 1;
  }
  const closing = at < value.length ? lineAt(value, at) : null;
  return { from: open.start, fence: open.fence, closing, start, end: header.end, info: open.info, caret: Math.max(header.end + 1, at - 1) };
}
