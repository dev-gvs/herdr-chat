// Assistant text → render blocks (protocol.md "Block"): CommonMark fenced code
// (``` and ~~~, info strings, fences inside list items) split out of the prose.
// Pure; highlighting and mermaid rendering are added by render.ts.

import { readExtra } from "../herdr-app/mods/chat/mdextras.js";

export type MarkdownExtra =
  | { kind: "alert"; alertKind: "note" | "tip" | "important" | "warning" | "caution" | "insight"; title?: string; body: string }
  | { kind: "details"; summary: string; open: boolean; body: string }
  | { kind: "footnotes"; items: { id: string; label: string; body: string }[] };

export type RawBlock =
  | ({ type: "markdown"; text: string } & ({ kind?: undefined } | MarkdownExtra))
  | { type: "code"; title?: string; unclosed?: boolean; lang: string | null; code: string; open: boolean }
  | { type: "mermaid"; source: string; open: boolean };

const OPEN_RE = /^([ \t]*)(`{3,}|~{3,})(.*)$/;
const CLOSE_RE = /^([ \t]*)(`{3,}|~{3,})[ \t]*$/;
const LIST_RE = /^([ \t]*)([-*+]|\d{1,9}[.)])([ \t]+|$)/;

interface Fence {
  char: string;
  len: number;
  indent: number;
}

function width(ws: string): number {
  let n = 0;
  for (const c of ws) n += c === "\t" ? 4 - (n % 4) : 1;
  return n;
}

/** Removes up to `n` columns of leading whitespace. */
function dedent(line: string, n: number): string {
  let col = 0;
  let i = 0;
  while (i < line.length && col < n && (line[i] === " " || line[i] === "\t")) {
    col += line[i] === "\t" ? 4 - (col % 4) : 1;
    i++;
  }
  return line.slice(i);
}

function fenceInfo(info: string) {
  const filename = /^(?:(?:\/|(?:\.{1,2}\/)*)[\p{L}\p{N}_@][\p{L}\p{M}\p{N}_@./-]*\.[a-z0-9]+|Dockerfile|Makefile|Gemfile|Procfile)$/iu;
  const dotfile = /^(?:\/|(?:\.{1,2}\/)*)\.[\p{L}][\p{L}\p{M}\p{N}_.-]*$/u;
  const tokens = info.trim().split(/\s+/);
  const first = tokens[0]!;
  const lang = filename.test(first) || dotfile.test(first) || /^(?:title|file(?:name)?)=/i.test(first) ? null : langOf(info);
  for (const m of info.matchAll(/(?:^|\s)(?:title|file(?:name)?)=(?:"([^"]*)"|'([^']*)'|([^\s"']\S*))/gi)) {
    const title = (m[1] ?? m[2] ?? m[3])?.trim();
    if (title) return { lang, title };
  }
  const title = tokens.find(token => filename.test(token)) ?? tokens.find(token => dotfile.test(token));
  return title ? { lang, title } : { lang };
}

function langOf(info: string): string | null {
  const w = info.trim().split(/\s+/)[0] ?? "";
  const lang = w.replace(/^\{\.?/, "").replace(/[{}].*$/, "");
  return lang ? lang : null;
}

function isClose(line: string, f: Fence): boolean {
  const m = CLOSE_RE.exec(line);
  return !!m && m[2]![0] === f.char && m[2]!.length >= f.len && width(m[1]!) <= f.indent + 3;
}

/** A nested opening fence inside `parent`: same char, at least as long, non-empty info string, within closing indent. */
function nestedOpen(line: string, parent: Fence): Fence | null {
  const m = OPEN_RE.exec(line);
  if (!m) return null;
  const marker = m[2]!;
  const info = m[3]!;
  if (marker[0] !== parent.char || marker.length < parent.len) return null;
  if (!info.trim() || (marker[0] === "`" && info.includes("`"))) return null;
  const indent = width(m[1]!);
  if (indent > parent.indent + 3) return null;
  return { char: marker[0]!, len: marker.length, indent };
}

/** True when a plain CommonMark scan of `lines[from..]` ends inside an unclosed fence. */
function endsOpen(lines: string[], from: number): boolean {
  let f: Fence | null = null;
  let listCol = -1;
  for (let i = from; i < lines.length; i++) {
    const line = lines[i]!;
    if (f) {
      if (isClose(line, f)) f = null;
      continue;
    }
    const m = OPEN_RE.exec(line);
    if (m) {
      const indent = width(m[1]!);
      const marker = m[2]!;
      const info = m[3]!;
      const valid = !(marker[0] === "`" && info.includes("`"));
      const placed = indent <= 3 || (listCol >= 0 && indent >= listCol && indent <= listCol + 3);
      if (valid && placed) {
        f = { char: marker[0]!, len: marker.length, indent };
        continue;
      }
    }
    const li = LIST_RE.exec(line);
    if (li) listCol = width(li[1]!) + li[2]!.length + Math.max(1, width(li[3]!));
    else if (line.trim() && width(/^[ \t]*/.exec(line)![0]) === 0) listCol = -1;
  }
  return f !== null;
}

/**
 * Finds the closing line index for `outer` starting at `start`, or -1 if unclosed.
 * Models often wrap a prompt or markdown block in ```text / ```markdown and nest
 * ```lang ... ``` inside it instead of using a longer outer fence. When an inner
 * opener (with an info string) appears before the first plain closer, pair inner
 * fences so the outer block closes at its own fence instead of splitting mid-block.
 */
function findFenceClose(lines: string[], start: number, outer: Fence, streaming: boolean): number {
  let plain = -1;
  let sawNested = false;
  for (let i = start; i < lines.length; i++) {
    if (isClose(lines[i]!, outer)) {
      plain = i;
      break;
    }
    if (!sawNested && nestedOpen(lines[i]!, outer)) sawNested = true;
  }
  if (!sawNested || plain === -1) return plain;

  const stack: Fence[] = [];
  let nested = -1;
  for (let i = start; i < lines.length; i++) {
    const line = lines[i]!;
    const top = stack[stack.length - 1];
    if (top) {
      if (isClose(line, top)) {
        stack.pop();
        continue;
      }
      const sub = nestedOpen(line, top);
      if (sub) stack.push(sub);
      continue;
    }
    if (isClose(line, outer)) {
      nested = i;
      break;
    }
    const sub = nestedOpen(line, outer);
    if (sub) stack.push(sub);
  }

  if (nested === -1) return streaming ? -1 : plain;
  if (!streaming && endsOpen(lines, nested + 1) && !endsOpen(lines, plain + 1)) return plain;
  return nested;
}

/**
 * Splits markdown into prose and fenced blocks, in order. A fence that isn't
 * closed by the end of `text` is `open` while `streaming` (afterwards it
 * runs to the end, as in CommonMark).
 */
export function splitBlocks(text: string, streaming: boolean): RawBlock[] {
  const out: RawBlock[] = [];
  let md: string[] = [];
  // List context: the content column of the current list item, so an indented fence inside it counts.
  let listCol = -1;

  const flushMd = () => {
    while (md.length && !md[0]!.trim()) md.shift();
    while (md.length && !md[md.length - 1]!.trim()) md.pop();
    if (md.length) out.push({ type: "markdown", text: md.join("\n") });
    md = [];
  };
  const emitFence = (info: string, body: string[], missing: boolean) => {
    const meta = fenceInfo(info);
    const lang = meta.lang;
    const open = missing && streaming;
    const code = body.join("\n");
    if (lang?.toLowerCase() === "mermaid") out.push({ type: "mermaid", source: code, open });
    else out.push({ type: "code", ...meta, code, open, ...(missing && !streaming ? { unclosed: true } : {}) });
  };

  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const m = OPEN_RE.exec(line);
    if (m) {
      const indent = width(m[1]!);
      const marker = m[2]!;
      const info = m[3]!;
      const valid = !(marker[0] === "`" && info.includes("`"));
      const placed = indent <= 3 || (listCol >= 0 && indent >= listCol && indent <= listCol + 3);
      if (valid && placed) {
        flushMd();
        const outer: Fence = { char: marker[0]!, len: marker.length, indent };
        const close = findFenceClose(lines, i + 1, outer, streaming);
        const end = close === -1 ? lines.length : close;
        const body: string[] = [];
        for (let j = i + 1; j < end; j++) body.push(dedent(lines[j]!, indent));
        emitFence(info, body, close === -1);
        if (close === -1) break;
        i = close;
        continue;
      }
    }
    const extra = readExtra(lines, i);
    if (extra) {
      flushMd();
      out.push({ type: "markdown", text: lines.slice(i, extra.end).join("\n").trimEnd(), ...extra.block as MarkdownExtra });
      i = extra.end - 1;
      listCol = -1;
      continue;
    }
    md.push(line);
    const li = LIST_RE.exec(line);
    if (li) listCol = width(li[1]!) + li[2]!.length + Math.max(1, width(li[3]!));
    else if (line.trim() && width(/^[ \t]*/.exec(line)![0]) === 0) listCol = -1;
  }
  flushMd();
  return out;
}
