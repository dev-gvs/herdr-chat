// Images in an answer's prose (protocol.md "v3.12 (fork): images in answers"): a
// paragraph that holds markdown images (`![alt](src "title")`, a linked
// `[![alt](src)](href)`) or raw `<img>` tags is split so each run of images is
// its own block, between the paragraph's text before and after it. The mod's
// markdown view can't hold an element inline, so a run is a row of its own.
// Pure; render.ts resolves each source to a file (media.ts).

export type MdImage = {
  /** As written: a URL, a path, a data: URI. */
  src: string;
  alt: string;
  title?: string;
  /** The link around a linked image. */
  href?: string;
  /** An `<img>`'s width/height attributes, in px. */
  width?: number;
  height?: number;
};

export type ImageSplit =
  | { type: "markdown"; text: string }
  /** `text`: the source the run came from. `standalone`: the paragraph is this one image and nothing else (T3 Code's `data-standalone`). */
  | { type: "images"; text: string; standalone: boolean; images: MdImage[] };

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
// Lines whose paragraph isn't plain prose: lists, quotes, tables, headings, indented code.
const NOT_PROSE = /^( {0,3}([-*+]|\d{1,9}[.)])(\s|$)| {0,3}>| {0,3}\||\s*\|.*\|\s*$| {0,3}#{1,6}(\s|$)| {4,}|\t)/;

const MD_IMAGE = String.raw`!\[([^\]\n]*)\]\(\s*(<[^>\n]*>|(?:[^\s()\\]|\\.|\((?:[^\s()\\]|\\.)*\))+)(?:\s+("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'))?\s*\)`;
const LINKED = new RegExp(String.raw`\[\s*${MD_IMAGE}\s*\]\(\s*(<[^>\n]*>|(?:[^\s()\\]|\\.|\([^\s()]*\))+)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)`, "y");
const IMAGE = new RegExp(MD_IMAGE, "y");
const A_IMG = /<a\b([^>]*)>\s*(<img\b[^>]*>)\s*<\/a>/iy;
const IMG = /<img\b[^>]*>/iy;
const CODE = /(`+)[\s\S]*?\1/y;
// What may sit around images in a paragraph that is only images: space, <br>, and wrapper tags.
const WRAPPER = /^(\s|<br\s*\/?>|<\/?(p|div|center|picture|span|figure)\b[^>]*>|<source\b[^>]*>|&nbsp;)*$/i;

function unescape(s: string): string {
  return s.replace(/\\([!-/:-@[-`{-~])/g, "$1");
}

function destination(raw: string): string {
  return raw.startsWith("<") ? raw.slice(1, -1) : unescape(raw);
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

function mdImage(m: RegExpExecArray, at: number, href?: string): MdImage {
  const out: MdImage = { src: destination(m[at + 1]!), alt: unescape(m[at]!) };
  if (m[at + 2]) out.title = unescape(m[at + 2]!.slice(1, -1));
  if (href) out.href = href;
  return out;
}

type Token = { image: MdImage; from: number; to: number };

/** The images in a paragraph, outside code spans and backslash escapes. */
function scan(p: string): Token[] {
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
    let m: RegExpExecArray | null = null;
    let image: MdImage | null = null;
    if (c === "[") {
      LINKED.lastIndex = i;
      m = LINKED.exec(p);
      if (m) image = mdImage(m, 1, destination(m[4]!));
    } else if (c === "!") {
      IMAGE.lastIndex = i;
      m = IMAGE.exec(p);
      if (m) image = mdImage(m, 1);
    } else if (c === "<") {
      A_IMG.lastIndex = i;
      m = A_IMG.exec(p);
      if (m) image = imgTag(m[2]!, attr(m[1]!, "href"));
      else {
        IMG.lastIndex = i;
        m = IMG.exec(p);
        if (m) image = imgTag(m[0]);
      }
    }
    if (m && image) {
      out.push({ image, from: i, to: i + m[0].length });
      i += m[0].length;
    } else i++;
  }
  return out;
}

// The paragraphs of a markdown block, with whether each is plain prose (where images are looked for).
function paragraphs(text: string): { text: string; prose: boolean }[] {
  const out: { text: string; prose: boolean }[] = [];
  let cur: string[] = [];
  let prose = true;
  let fence: string | null = null;
  const push = () => {
    if (cur.length) out.push({ text: cur.join("\n"), prose });
    cur = [];
    prose = true;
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
    }
    // Indentation matters only on a paragraph's first line: later ones may be indented continuations.
    if (cur.length ? NOT_PROSE.test(line.trimStart()) : NOT_PROSE.test(line)) prose = false;
    cur.push(line);
  }
  push();
  return out;
}

/** Splits one markdown block at its runs of images. Text without images comes back as one markdown piece. */
export function splitImages(text: string): ImageSplit[] {
  if (!/!\[|<img\b/i.test(text)) return [{ type: "markdown", text }];
  const out: ImageSplit[] = [];
  let md: string[] = [];
  const flush = () => {
    const t = md.join("\n\n").replace(/^\s*\n/, "").replace(/\s+$/, "");
    if (t.trim()) out.push({ type: "markdown", text: t });
    md = [];
  };
  for (const p of paragraphs(text)) {
    const tokens = p.prose ? scan(p.text) : [];
    if (!tokens.length) {
      md.push(p.text);
      continue;
    }
    let rest = "";
    let at = 0;
    for (const t of tokens) {
      rest += p.text.slice(at, t.from);
      at = t.to;
    }
    rest += p.text.slice(at);
    if (WRAPPER.test(rest)) {
      flush();
      out.push({ type: "images", text: p.text, standalone: tokens.length === 1, images: tokens.map((t) => t.image) });
      continue;
    }
    // Text and images: the text between runs stays markdown; images apart only by space or <br> are one run.
    let from = 0;
    let run: Token[] = [];
    const endRun = () => {
      if (!run.length) return;
      flush();
      out.push({ type: "images", text: p.text.slice(run[0]!.from, run[run.length - 1]!.to), standalone: false, images: run.map((t) => t.image) });
      run = [];
    };
    for (const t of tokens) {
      const between = p.text.slice(from, t.from);
      if (run.length && WRAPPER.test(between)) run.push(t);
      else {
        endRun();
        if (between.trim()) md.push(between.replace(/[ \t]*<br\s*\/?>\s*$/i, "").trimEnd());
        run = [t];
      }
      from = t.to;
    }
    endRun();
    const tail = p.text.slice(from).replace(/^\s*<br\s*\/?>/i, "");
    if (tail.trim()) md.push(tail.trimStart());
  }
  flush();
  return out;
}
