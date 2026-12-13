const FENCE = /^\s*(`{3,}|~{3,})/;
const DELIM_CELL = /^\s*:?-+:?\s*$/;

export function splitRow(line) {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  const cells = [];
  let cur = "";
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "\\" && s[i + 1] === "|") { cur += "\\|"; i++; continue; }
    if (s[i] === "|") { cells.push(cur.trim()); cur = ""; continue; }
    cur += s[i];
  }
  cells.push(cur.trim());
  return cells;
}

const hasPipe = (line) => /(^|[^\\])\|/.test(line);
const topLevel = (line) => !/^( {4}|\t)/.test(line);

function delimiter(line) {
  if (!hasPipe(line)) return null;
  const cells = splitRow(line);
  if (!cells.every((c) => DELIM_CELL.test(c))) return null;
  return cells.map((c) => {
    const l = c.startsWith(":"), r = c.endsWith(":");
    return l && r ? "center" : r ? "right" : l ? "left" : "";
  });
}

export function splitTables(text) {
  const lines = text.split("\n");
  const out = [];
  let cur = [], fence = null;
  const push = () => { if (cur.length) out.push({ text: cur.join("\n"), table: null }); cur = []; };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (fence) {
      cur.push(line);
      const f = FENCE.exec(line);
      if (f && f[1][0] === fence[0] && f[1].length >= fence.length) fence = null;
      continue;
    }
    const f = FENCE.exec(line);
    if (f) { fence = f[1]; cur.push(line); continue; }
    const aligns = i + 1 < lines.length && topLevel(line) && hasPipe(line) ? delimiter(lines[i + 1]) : null;
    const header = aligns ? splitRow(line) : null;
    if (!aligns || header.length !== aligns.length) { cur.push(line); continue; }
    push();
    const rows = [];
    let j = i + 2;
    for (; j < lines.length && lines[j].trim() && topLevel(lines[j]) && hasPipe(lines[j]); j++) rows.push(splitRow(lines[j]));
    out.push({ text: lines.slice(i, j).join("\n"), table: { header, aligns, rows } });
    i = j - 1;
  }
  push();
  return out;
}

const fit = (cells, n) => Array.from({ length: n }, (_, k) => cells[k] ?? "");
const BR = /<br\s*\/?>/gi;

export function cellText(md) {
  return md
    .replace(BR, "\n")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/<((?:https?|mailto):[^>\s]+)>/g, "$1")
    .replace(/(`+)([\s\S]*?[^`])\1(?!`)/g, (_m, _t, code) => code.trim().replace(/\\\|/g, "\u0000"))
    .replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, "$2")
    .replace(/~~(?=\S)([\s\S]*?\S)~~/g, "$1")
    .replace(/(^|[^\w*])\*(?=\S)([^*]*?\S)\*(?!\w)/g, "$1$2")
    .replace(/(^|[^\w_])_(?=\S)([^_]*?\S)_(?!\w)/g, "$1$2")
    .replace(/\\([!-/:-@[-`{-~])/g, "$1")
    .replace(/\u0000/g, "|");
}

const grid = (t) => {
  const n = t.header.length;
  return [fit(t.header, n), ...t.rows.map((r) => fit(r, n))];
};

export function toMarkdown(t) {
  const [head, ...body] = grid(t);
  const marks = t.aligns.map((a) => (a === "left" ? ":---" : a === "center" ? ":---:" : a === "right" ? "---:" : "---"));
  return [head, marks, ...body].map((r) => `| ${r.join(" | ")} |`).join("\n");
}

function csvCell(value) {
  const v = value.replace(/\s+/g, " ").trim();
  return /[",\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v;
}

export function toCsv(t) {
  return grid(t).map((r) => r.map((c) => csvCell(cellText(c))).join(",")).join("\n");
}

const TABLE_STYLE = "border-collapse:collapse";
const CELL_STYLE = "border:1px solid #d0d7de;padding:6px 12px;vertical-align:top";
const HEADER_STYLE = `${CELL_STYLE};background-color:#f6f8fa;color:#1f2328;font-weight:600`;

const escapeHtml = (s) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

export function toHtml(t) {
  const [head, ...body] = grid(t);
  const cell = (tag, md, k) => {
    const align = t.aligns[k] || (tag === "th" ? "left" : "");
    const style = `${tag === "th" ? HEADER_STYLE : CELL_STYLE}${align ? `;text-align:${align}` : ""}`;
    return `<${tag} style="${style}">${escapeHtml(cellText(md).replace(/\s*\n\s*/g, "\n").trim()).replaceAll("\n", "<br>")}</${tag}>`;
  };
  const row = (r, tag) => `    <tr>${r.map((c, k) => cell(tag, c, k)).join("")}</tr>`;
  const lines = [`<table dir="ltr" style="${TABLE_STYLE}">`, "  <thead>", row(head, "th"), "  </thead>"];
  if (body.length) lines.push("  <tbody>", ...body.map((r) => row(r, "td")), "  </tbody>");
  lines.push("</table>");
  return lines.join("\n");
}

const WIDE = /\p{Emoji_Presentation}|️|\p{Regional_Indicator}|⃣|[ᄀ-ᅟ⺀-〩〮-゘゛-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦\u{16fe0}-\u{16fe3}\u{16ff0}-\u{191d2}\u{1aff0}-\u{1b2fb}\u{20000}-\u{2fffd}\u{30000}-\u{3fffd}]/u;
let graphemes;
export function monoWidth(text) {
  if (!globalThis.Intl?.Segmenter) {
    let width = 0;
    for (const ch of text) if (!/\p{Mark}|\p{Cf}/u.test(ch)) width += WIDE.test(ch) ? 2 : 1;
    return width;
  }
  graphemes ??= new Intl.Segmenter(undefined, { granularity: "grapheme" });
  let w = 0;
  for (const { segment } of graphemes.segment(text)) w += WIDE.test(segment) ? 2 : 1;
  return w;
}

function pad(text, width, align) {
  const gap = width - monoWidth(text);
  if (align === "right") return " ".repeat(gap) + text;
  if (align === "center") { const l = Math.floor(gap / 2); return " ".repeat(l) + text + " ".repeat(gap - l); }
  return text + " ".repeat(gap);
}

function fenceFor(text) {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((s) => s.length));
  return "`".repeat(Math.max(3, longest + 1));
}

export function toChat(t) {
  const texts = grid(t).map((r) => r.map((c) => cellText(c).replace(/\s+/g, " ").trim()));
  const widths = t.header.map((_, k) => Math.max(1, ...texts.map((r) => monoWidth(r[k]))));
  const line = (r) => widths.map((w, k) => pad(r[k], w, t.aligns[k])).join("  ").trimEnd();
  const [head, ...body] = texts;
  const aligned = [line(head), widths.map((w) => "-".repeat(w)).join("  "), ...body.map(line)].join("\n");
  const fence = fenceFor(aligned);
  return `${fence}\n${aligned}\n${fence}`;
}

export function toPngPage(t) {
  return `<!doctype html><html><head><meta charset="utf-8"></head>`
    + `<body style="margin:16px;background:#ffffff;color:#1f2328;font:14px/1.45 -apple-system,BlinkMacSystemFont,'Segoe UI',system-ui,sans-serif">`
    + `<div style="max-width:100%;overflow-wrap:anywhere">${toHtml(t)}</div></body></html>`;
}

export const FORMATS = [
  { id: "markdown", label: "Copy as Markdown", text: toMarkdown },
  { id: "csv", label: "Copy as CSV", text: toCsv },
  { id: "html", label: "Copy as HTML", text: toHtml },
  { id: "chat", label: "Copy for chat apps", text: toChat },
];
