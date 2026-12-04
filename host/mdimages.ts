// Images in an answer's markdown (protocol.md "v3.12 (fork): images in answers").
// The mod's markdown view lays out a box for an image but never paints it, from
// any source, so markdown that holds images is taken apart here and the mod
// draws the images itself:
//   - a paragraph that is only images (with space, <br> and wrapper tags between) is an `images` block;
//   - any other place that holds one (a sentence, a list, a quote, a table) is a `tree` block: that
//     piece of markdown as nodes, its text still markdown, its images and their places in the flow.
// Images are `![alt](src "title")`, a linked `[![alt](src)](href)`, the reference forms
// `![alt][ref]`, `![alt][]` and `![alt]` (resolved with the whole answer's definitions), and raw `<img>`.
// Pure; render.ts resolves each source to a file (media.ts).

export type MdImage = {
  /** As written (a reference resolved): a URL, a path, a data: URI. */
  src: string;
  alt: string;
  title?: string;
  /** The link around a linked image. */
  href?: string;
  /** An `<img>`'s width/height attributes, in px. */
  width?: number;
  height?: number;
};

/** A run of text and images that wrap together, as one paragraph. `br`: a hard line break. */
export type InlineOf<I> = { t: "md"; text: string } | { t: "image"; image: I } | { t: "br" };
export type Align = "left" | "center" | "right" | null;
/** Markdown that holds images, as nodes; `I`: an image (the wire's adds its file). */
export type TreeOf<I> =
  | { t: "md"; text: string }
  | { t: "images"; standalone: boolean; images: I[] }
  | { t: "inline"; parts: InlineOf<I>[] }
  /** `marker`: "•", or an ordered item's own ("3.", "4)"). `checked`: a task item's box. */
  | { t: "list"; items: { marker: string; checked?: boolean; nodes: TreeOf<I>[] }[] }
  | { t: "quote"; nodes: TreeOf<I>[] }
  | { t: "table"; align: Align[]; head: InlineOf<I>[][]; rows: InlineOf<I>[][][] };
export type Inline = InlineOf<MdImage>;
export type MdNode = TreeOf<MdImage>;
type ListItem = { marker: string; checked?: boolean; nodes: MdNode[] };

export type ImageSplit =
  | { type: "markdown"; text: string }
  /** `text`: the source the run came from. `standalone`: the paragraph is this one image and nothing else (T3 Code's `data-standalone`). */
  | { type: "images"; text: string; standalone: boolean; images: MdImage[] }
  /** `text`: the markdown the nodes came from. */
  | { type: "tree"; text: string; nodes: MdNode[] };

/** Link reference definitions, by normalized label. */
export type Defs = Map<string, { url: string; title?: string }>;

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const LIST_ITEM = /^( {0,3})([-*+]|\d{1,9}[.)])([ \t]+|$)/;
const QUOTE = /^ {0,3}>/;
const HEADING = /^ {0,3}#{1,6}(\s|$)/;
const INDENTED = /^( {4,}|\t)/;
const TABLE_DELIM = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const DEF = /^ {0,3}\[((?:[^\]\\\n]|\\.){1,999})\]:[ \t]*(<[^>\n]*>|\S+)(?:[ \t]+("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\((?:[^)\\]|\\.)*\)))?[ \t]*$/;

const TITLE = String.raw`(?:\s+("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'))?`;
const DEST = String.raw`(<[^>\n]*>|(?:[^\s()\\]|\\.|\((?:[^\s()\\]|\\.)*\))+)`;
const INLINE_IMAGE = new RegExp(String.raw`!\[((?:[^\]\\\n]|\\.)*)\]\(\s*${DEST}${TITLE}\s*\)`, "y");
const REF_IMAGE = /!\[((?:[^\]\\\n]|\\.)*)\](?:\[((?:[^\]\\\n]|\\.)*)\])?/y;
const LINK_TAIL = new RegExp(String.raw`\]\(\s*${DEST}(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)`, "y");
const LINK_REF_TAIL = /\]\[((?:[^\]\\\n]|\\.)*)\]/y;
const A_IMG = /<a\b([^>]*)>\s*(<img\b[^>]*>)\s*<\/a>/iy;
const IMG = /<img\b[^>]*>/iy;
const CODE = /(`+)[\s\S]*?\1/y;
// What may sit around images in a paragraph that is only images: space, <br>, and wrapper tags.
const WRAPPER = /^(\s|<br\s*\/?>|<\/?(p|div|center|picture|span|figure)\b[^>]*>|<source\b[^>]*>|&nbsp;)*$/i;
const HARD_BREAK = /<br\s*\/?>|(?: {2,}|\\)\n/gi;

function unescape(s: string): string {
  return s.replace(/\\([!-/:-@[-`{-~])/g, "$1");
}

function destination(raw: string): string {
  return raw.startsWith("<") ? raw.slice(1, -1) : unescape(raw);
}

/** CommonMark's label matching: case and inner space don't count. */
export function label(s: string): string {
  return s.trim().replace(/\s+/g, " ").toLowerCase();
}

/** The link reference definitions in an answer, outside code fences. The first of a label wins. */
export function linkDefs(text: string): Defs {
  const out: Defs = new Map();
  if (!text.includes("]:")) return out;
  let fence: string | null = null;
  for (const line of text.split("\n")) {
    const f = FENCE.exec(line);
    if (fence) {
      if (f && f[1]![0] === fence[0] && f[1]!.length >= fence.length && !line.trim().slice(f[1]!.length).trim()) fence = null;
      continue;
    }
    if (f) {
      fence = f[1]!;
      continue;
    }
    const m = DEF.exec(line.replace(/^ {0,3}>\s?/, ""));
    if (!m) continue;
    const key = label(unescape(m[1]!));
    if (!key || out.has(key)) continue;
    const def: { url: string; title?: string } = { url: destination(m[2]!) };
    if (m[3]) def.title = unescape(m[3].slice(1, -1));
    out.set(key, def);
  }
  return out;
}

function attr(tag: string, name: string): string | undefined {
  const m = new RegExp(String.raw`\s${name}\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))`, "i").exec(tag);
  const v = m ? m[1] ?? m[2] ?? m[3] : undefined;
  return v === undefined ? undefined : entities(v);
}

function entities(s: string): string {
  return s.replace(/&(amp|lt|gt|quot|#39|apos);/g, (_, e: string) => ({ amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", apos: "'" })[e]!);
}

// An authored width/height: a positive number of px ("400", "400px"); a percentage or another unit is ignored, as T3 Code does.
function px(v: string | undefined): number | undefined {
  if (v === undefined) return undefined;
  const n = Number(v.trim().replace(/px$/i, ""));
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

function imgTag(tag: string, href?: string): MdImage | null {
  const src = attr(tag, "src");
  if (!src) return null;
  const out: MdImage = { src, alt: attr(tag, "alt") ?? "" };
  const title = attr(tag, "title");
  if (title) out.title = title;
  if (href) out.href = href;
  const w = px(attr(tag, "width"));
  const h = px(attr(tag, "height"));
  if (w) out.width = w;
  if (h) out.height = h;
  return out;
}

type Token = { image: MdImage; from: number; to: number };

/** A `![…]` image at `i`, inline or by reference: the image and where it ends. */
function imageAt(p: string, i: number, defs: Defs): { image: MdImage; end: number } | null {
  INLINE_IMAGE.lastIndex = i;
  let m = INLINE_IMAGE.exec(p);
  if (m) {
    const image: MdImage = { src: destination(m[2]!), alt: unescape(m[1]!) };
    if (m[3]) image.title = unescape(m[3].slice(1, -1));
    return { image, end: i + m[0].length };
  }
  REF_IMAGE.lastIndex = i;
  m = REF_IMAGE.exec(p);
  if (!m) return null;
  // A shortcut `![alt]` followed by `(` is a broken inline image, not a reference.
  if (m[2] === undefined && p[i + m[0].length] === "(") return null;
  const def = defs.get(label(unescape(m[2] || m[1]!)));
  if (!def) return null;
  const image: MdImage = { src: def.url, alt: unescape(m[1]!) };
  if (def.title) image.title = def.title;
  return { image, end: i + m[0].length };
}

/** A linked image `[<image>](href)` or `[<image>][ref]` at `i` (a `[`). */
function linkedAt(p: string, i: number, defs: Defs): { image: MdImage; end: number } | null {
  let j = i + 1;
  while (p[j] === " " || p[j] === "\t" || p[j] === "\n") j++;
  if (p[j] !== "!") return null;
  const inner = imageAt(p, j, defs);
  if (!inner) return null;
  j = inner.end;
  while (p[j] === " " || p[j] === "\t" || p[j] === "\n") j++;
  LINK_TAIL.lastIndex = j;
  const m = LINK_TAIL.exec(p);
  if (m) return { image: { ...inner.image, href: destination(m[1]!) }, end: j + m[0].length };
  LINK_REF_TAIL.lastIndex = j;
  const r = LINK_REF_TAIL.exec(p);
  const def = r ? defs.get(label(unescape(r[1] || p.slice(i + 1, j)))) : undefined;
  if (r && def) return { image: { ...inner.image, href: def.url }, end: j + r[0].length };
  return null;
}

/** The images in some markdown, outside code spans and backslash escapes. */
function scan(p: string, defs: Defs): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < p.length) {
    const c = p[i]!;
    if (c === "\\") {
      i += 2;
      continue;
    }
    if (c === "`") {
      CODE.lastIndex = i;
      const m = CODE.exec(p);
      if (m) {
        i += m[0].length;
        continue;
      }
      // An unclosed run of backticks is literal.
      while (p[i] === "`") i++;
      continue;
    }
    let hit: { image: MdImage; end: number } | null = null;
    if (c === "[") hit = linkedAt(p, i, defs);
    else if (c === "!") hit = imageAt(p, i, defs);
    else if (c === "<") {
      A_IMG.lastIndex = i;
      let m = A_IMG.exec(p);
      const a = m ? imgTag(m[2]!, attr(m[1]!, "href")) : null;
      if (m && a) hit = { image: a, end: i + m[0].length };
      else {
        IMG.lastIndex = i;
        m = IMG.exec(p);
        const b = m ? imgTag(m[0]) : null;
        if (m && b) hit = { image: b, end: i + m[0].length };
      }
    }
    if (hit) {
      out.push({ image: hit.image, from: i, to: hit.end });
      i = hit.end;
    } else i++;
  }
  return out;
}

const hasImageSyntax = (text: string) => /!\[|<img\b/i.test(text);

// ---- block structure ---------------------------------------------------------------------

type Chunk = { text: string; prose: boolean; fenced: boolean };

// The blank-line separated chunks of some markdown: plain prose (where images are looked for at the top
// level) or not; a chunk with a code fence is left whole.
function chunks(text: string): Chunk[] {
  const out: Chunk[] = [];
  let cur: string[] = [];
  let prose = true;
  let fenced = false;
  let fence: string | null = null;
  const push = () => {
    if (cur.length) out.push({ text: cur.join("\n"), prose, fenced });
    cur = [];
    prose = true;
    fenced = false;
  };
  for (const line of text.split("\n")) {
    if (fence) {
      cur.push(line);
      const f = FENCE.exec(line);
      if (f && f[1]![0] === fence[0] && f[1]!.length >= fence.length && !line.trim().slice(f[1]!.length).trim()) fence = null;
      continue;
    }
    if (!line.trim()) {
      push();
      continue;
    }
    const f = FENCE.exec(line);
    if (f) {
      fence = f[1]!;
      prose = false;
      fenced = true;
    }
    // Indentation matters only on a chunk's first line: later ones may be indented continuations.
    if (cur.length ? notProse(line.trimStart()) : notProse(line)) prose = false;
    cur.push(line);
  }
  push();
  return out;
}

function notProse(line: string): boolean {
  return LIST_ITEM.test(line) || QUOTE.test(line) || /^ {0,3}\|/.test(line) || /^\s*\|.*\|\s*$/.test(line) || HEADING.test(line) || INDENTED.test(line);
}

const cellCount = (line: string) => splitRow(line).length;

/** A table's row → its cells' markdown: split at pipes outside code spans and escapes. */
function splitRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  const out: string[] = [];
  let cur = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (c === "\\" && s[i + 1] === "|") {
      cur += "|";
      i++;
    } else if (c === "`") {
      CODE.lastIndex = i;
      const m = CODE.exec(s);
      const run = m ? m[0] : /^`+/.exec(s.slice(i))![0];
      cur += run;
      i += run.length - 1;
    } else if (c === "|") {
      out.push(cur.trim());
      cur = "";
    } else cur += c;
  }
  out.push(cur.trim());
  return out;
}

type Part = { kind: "list" | "quote" | "table" | "heading" | "text"; lines: string[] };

// A chunk's lines as its blocks: a list (its items and their continuations), a quote, a table, a heading, text.
function parts(lines: string[]): Part[] {
  const out: Part[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (LIST_ITEM.test(line)) {
      const from = i++;
      // Indented lines are the items' own (a quote or table in an item).
      while (i < lines.length && (/^\s/.test(lines[i]!) || !(QUOTE.test(lines[i]!) || HEADING.test(lines[i]!) || isTableAt(lines, i)))) i++;
      out.push({ kind: "list", lines: lines.slice(from, i) });
    } else if (QUOTE.test(line)) {
      const from = i++;
      // Lazy continuation: a plain line goes on the quote.
      while (i < lines.length && (QUOTE.test(lines[i]!) || !(LIST_ITEM.test(lines[i]!) || HEADING.test(lines[i]!) || isTableAt(lines, i)))) i++;
      out.push({ kind: "quote", lines: lines.slice(from, i) });
    } else if (isTableAt(lines, i)) {
      const from = i;
      i += 2;
      while (i < lines.length && lines[i]!.includes("|") && !QUOTE.test(lines[i]!)) i++;
      out.push({ kind: "table", lines: lines.slice(from, i) });
    } else if (HEADING.test(line)) {
      out.push({ kind: "heading", lines: [line] });
      i++;
    } else {
      const from = i++;
      while (i < lines.length && !LIST_ITEM.test(lines[i]!) && !QUOTE.test(lines[i]!) && !HEADING.test(lines[i]!) && !isTableAt(lines, i)) i++;
      out.push({ kind: "text", lines: lines.slice(from, i) });
    }
  }
  return out;
}

function isTableAt(lines: string[], i: number): boolean {
  const head = lines[i];
  const delim = lines[i + 1];
  return head !== undefined && delim !== undefined && head.includes("|") && delim.includes("-") && TABLE_DELIM.test(delim) && cellCount(head) === cellCount(delim);
}

function width(ws: string): number {
  let n = 0;
  for (const c of ws) n += c === "\t" ? 4 - (n % 4) : 1;
  return n;
}

function dedent(line: string, n: number): string {
  let col = 0;
  let i = 0;
  while (i < line.length && col < n && (line[i] === " " || line[i] === "\t")) {
    col += line[i] === "\t" ? 4 - (col % 4) : 1;
    i++;
  }
  return line.slice(i);
}

function listNode(lines: string[], defs: Defs): MdNode {
  const first = LIST_ITEM.exec(lines[0]!)!;
  const base = width(first[1]!);
  const items: { marker: string; lines: string[] }[] = [];
  let content = 0;
  for (const line of lines) {
    const m = LIST_ITEM.exec(line);
    if (m && width(m[1]!) <= base + 1 && (!items.length || width(/^\s*/.exec(line)![0]) < content)) {
      // A blank item marker's content column is the marker's end plus one space.
      content = width(m[1]!) + m[2]!.length + (m[3] ? Math.min(width(m[3]), 4) : 1);
      items.push({ marker: m[2]!, lines: [line.slice(m[0].length)] });
    } else items[items.length - 1]!.lines.push(dedent(line, content));
  }
  return {
    t: "list",
    items: items.map((it) => {
      const task = /^\[([ xX])\][ \t]+/.exec(it.lines[0]!);
      if (task) it.lines[0] = it.lines[0]!.slice(task[0].length);
      const out: ListItem = { marker: /^[-*+]$/.test(it.marker) ? "•" : it.marker, nodes: flow(it.lines.join("\n"), defs) };
      if (task) out.checked = task[1] !== " ";
      return out;
    }),
  };
}

function tableNode(lines: string[], defs: Defs): MdNode {
  const align = splitRow(lines[1]!).map((c): Align => {
    const l = c.startsWith(":"), r = c.endsWith(":");
    return l && r ? "center" : r ? "right" : l ? "left" : null;
  });
  const n = align.length;
  const cells = (line: string) => {
    const cs = splitRow(line).slice(0, n);
    while (cs.length < n) cs.push("");
    return cs.map((c) => inline(c, defs));
  };
  return { t: "table", align, head: cells(lines[0]!), rows: lines.slice(2).map(cells) };
}

/** A paragraph's text and images as one wrapping run. */
function inline(text: string, defs: Defs, tokens = scan(text, defs)): Inline[] {
  const out: Inline[] = [];
  const md = (s: string) => {
    let at = 0;
    for (const m of s.matchAll(HARD_BREAK)) {
      if (m.index! > at) out.push({ t: "md", text: s.slice(at, m.index) });
      out.push({ t: "br" });
      at = m.index! + m[0].length;
    }
    if (at < s.length) out.push({ t: "md", text: s.slice(at) });
  };
  let at = 0;
  for (const t of tokens) {
    if (t.from > at) md(text.slice(at, t.from));
    out.push({ t: "image", image: t.image });
    at = t.to;
  }
  if (at < text.length) md(text.slice(at));
  return out.filter((p, i) => p.t !== "md" || p.text.trim() || (i > 0 && i < out.length - 1));
}

/** A paragraph that holds images: only images (a row), or text and images (a wrapping run). */
function paragraph(text: string, tokens: Token[]): MdNode {
  let rest = "";
  let at = 0;
  for (const t of tokens) {
    rest += text.slice(at, t.from);
    at = t.to;
  }
  rest += text.slice(at);
  if (WRAPPER.test(rest)) return { t: "images", standalone: tokens.length === 1, images: tokens.map((t) => t.image) };
  return { t: "inline", parts: inline(text, new Map(), tokens) };
}

/**
 * Some markdown as nodes: what holds no image stays markdown (consecutive markdown joined), the rest is
 * taken apart. A chunk with a code fence, a heading, and indented code stay markdown.
 */
export function flow(text: string, defs: Defs): MdNode[] {
  const out: MdNode[] = [];
  let md: string[] = [];
  const add = (s: string, joiner: string) => {
    if (md.length) md.push(joiner);
    md.push(s);
  };
  const flush = () => {
    const t = md.join("");
    if (t.trim()) out.push({ t: "md", text: t });
    md = [];
  };
  for (const c of chunks(text)) {
    if (c.fenced || !hasImageSyntax(c.text)) {
      add(c.text, "\n\n");
      continue;
    }
    let joiner = "\n\n";
    for (const p of parts(c.text.split("\n"))) {
      const body = p.lines.join("\n");
      const node = p.kind === "heading" || INDENTED.test(p.lines[0]!) || !hasImageSyntax(body) ? null : partNode(p, body, defs);
      if (node) {
        flush();
        out.push(node);
      } else add(body, joiner);
      joiner = "\n";
    }
  }
  flush();
  return out;
}

function partNode(p: Part, body: string, defs: Defs): MdNode | null {
  if (p.kind === "list") return listNode(p.lines, defs);
  if (p.kind === "table") return tableNode(p.lines, defs);
  if (p.kind === "quote") return { t: "quote", nodes: flow(p.lines.map((l) => l.replace(/^ {0,3}> ?/, "")).join("\n"), defs) };
  const tokens = scan(body, defs);
  return tokens.length ? paragraph(body, tokens) : null;
}

/** Whether a tree holds an image anywhere. */
function holdsImage(nodes: MdNode[]): boolean {
  return nodes.some((n) =>
    n.t === "images" || (n.t === "inline" && n.parts.some((p) => p.t === "image"))
    || (n.t === "list" && n.items.some((i) => holdsImage(i.nodes))) || (n.t === "quote" && holdsImage(n.nodes))
    || (n.t === "table" && [n.head, ...n.rows].some((r) => r.some((c) => c.some((p) => p.t === "image")))));
}

/** Every image in some nodes, in reading order. */
export function treeImages<I>(nodes: readonly TreeOf<I>[]): I[] {
  const out: I[] = [];
  const parts = (ps: readonly InlineOf<I>[]) => {
    for (const p of ps) if (p.t === "image") out.push(p.image);
  };
  const walk = (ns: readonly TreeOf<I>[]) => {
    for (const n of ns) {
      if (n.t === "images") out.push(...n.images);
      else if (n.t === "inline") parts(n.parts);
      else if (n.t === "list") for (const i of n.items) walk(i.nodes);
      else if (n.t === "quote") walk(n.nodes);
      else if (n.t === "table") for (const r of [n.head, ...n.rows]) for (const c of r) parts(c);
    }
  };
  walk(nodes);
  return out;
}

/** The same tree with each image mapped (render.ts: an image → it and its file). */
export function mapTree<A, B>(nodes: readonly TreeOf<A>[], f: (im: A) => B): TreeOf<B>[] {
  const parts = (ps: readonly InlineOf<A>[]): InlineOf<B>[] => ps.map((p) => (p.t === "image" ? { t: "image", image: f(p.image) } : p));
  return nodes.map((n): TreeOf<B> => {
    if (n.t === "images") return { ...n, images: n.images.map(f) };
    if (n.t === "inline") return { t: "inline", parts: parts(n.parts) };
    if (n.t === "list") return { t: "list", items: n.items.map((i) => ({ ...i, nodes: mapTree(i.nodes, f) })) };
    if (n.t === "quote") return { t: "quote", nodes: mapTree(n.nodes, f) };
    if (n.t === "table") return { ...n, head: n.head.map(parts), rows: n.rows.map((r) => r.map(parts)) };
    return n;
  });
}

/**
 * Splits one markdown block where it holds images. Text without images comes back as one markdown
 * piece. `defs`: the whole answer's link reference definitions (linkDefs).
 */
export function splitImages(text: string, defs: Defs = linkDefs(text)): ImageSplit[] {
  if (!hasImageSyntax(text)) return [{ type: "markdown", text }];
  const out: ImageSplit[] = [];
  let md: string[] = [];
  const flush = () => {
    const t = md.join("\n\n").replace(/^\s*\n/, "").replace(/\s+$/, "");
    if (t.trim()) out.push({ type: "markdown", text: t });
    md = [];
  };
  for (const c of chunks(text)) {
    if (c.fenced || !hasImageSyntax(c.text)) {
      md.push(c.text);
      continue;
    }
    if (c.prose) {
      const tokens = scan(c.text, defs);
      if (!tokens.length) {
        md.push(c.text);
        continue;
      }
      flush();
      const node = paragraph(c.text, tokens);
      out.push(node.t === "images" ? { type: "images", text: c.text, standalone: node.standalone, images: node.images } : { type: "tree", text: c.text, nodes: [node] });
      continue;
    }
    const nodes = flow(c.text, defs);
    if (!holdsImage(nodes)) {
      md.push(c.text);
      continue;
    }
    flush();
    out.push({ type: "tree", text: c.text, nodes });
  }
  flush();
  return out;
}
