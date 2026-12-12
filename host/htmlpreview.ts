/**
 * An answer's HTML as a picture (protocol.md v3.18): T3 Code shows an agent's page in a sandboxed frame; GPUI has
 * no web view, so a headless browser draws the page and the mod shows the picture in its image viewer, with the
 * page itself a click away in the person's browser.
 *
 * - Width: T3's reply column (HTML_RENDER_COLUMN_WIDTH), height up to T3's HTML_RENDER_MAX_HEIGHT; the blank
 *   rows under the page are cut off, since a browser's screenshot is always the window's height.
 * - Firefox, else a Chromium. Each run gets a profile of its own: the person's browser may be running.
 * - The page and its picture are named by the HTML's hash, so the same block shows again without a browser run.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { crc32, deflateSync, inflateSync } from "node:zlib";
import { pathToFileURL } from "node:url";
import { execFileResolved } from "./process.ts";

export const PAGE_WIDTH = 728;
export const PAGE_MAX_HEIGHT = 2000;
const MIN_HEIGHT = 80;
const MARGIN = 16;
const TIMEOUT = 30_000;

type Browser = { kind: "firefox" | "chromium"; path: string };

const FIREFOX = ["firefox", "firefox-developer-edition", "librewolf", "/Applications/Firefox.app/Contents/MacOS/firefox"];
const CHROMIUM = ["chromium", "chromium-browser", "google-chrome-stable", "google-chrome", "brave", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium"];

function onPath(name: string): string | null {
  if (name.startsWith("/")) return existsSync(name) ? name : null;
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    const p = join(dir, name);
    if (dir && existsSync(p)) return p;
  }
  return null;
}

export function findBrowser(): Browser | null {
  for (const name of FIREFOX) { const path = onPath(name); if (path) return { kind: "firefox", path }; }
  for (const name of CHROMIUM) { const path = onPath(name); if (path) return { kind: "chromium", path }; }
  return null;
}

function run(cmd: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFileResolved(cmd, args, { timeout: TIMEOUT, maxBuffer: 1 << 20 }, (err) => (err ? reject(err) : resolve()));
  });
}

async function screenshot(browser: Browser, page: string, out: string): Promise<void> {
  const profile = mkdtempSync(join(tmpdir(), "herdr-chat-page-"));
  const url = pathToFileURL(page).href;
  const size = `${PAGE_WIDTH},${PAGE_MAX_HEIGHT}`;
  try {
    if (browser.kind === "firefox") {
      await run(browser.path, ["--headless", "--no-remote", "--profile", profile, `--window-size=${size}`, "--screenshot", out, url]);
    } else {
      await run(browser.path, ["--headless=new", "--disable-gpu", "--hide-scrollbars", "--no-first-run", `--user-data-dir=${profile}`,
        `--window-size=${size}`, `--screenshot=${out}`, url]);
    }
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
  if (!existsSync(out)) throw new Error(`${browser.path} made no picture`);
}

const SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body) >>> 0);
  return Buffer.concat([len, body, crc]);
}

/**
 * The PNG with the rows under its content cut off: the rows at the bottom that are all the same as the last one,
 * less a margin. 8-bit RGB and RGBA only (what browsers write); anything else comes back as it was.
 */
export function trimBottom(png: Buffer, minHeight = MIN_HEIGHT, margin = MARGIN): { png: Buffer; width: number; height: number } {
  if (png.length < 33 || !png.subarray(0, 8).equals(SIG)) throw new Error("not a PNG");
  let off = 8;
  let ihdr: Buffer | null = null;
  const idat: Buffer[] = [];
  while (off + 8 <= png.length) {
    const len = png.readUInt32BE(off);
    const type = png.toString("latin1", off + 4, off + 8);
    const data = png.subarray(off + 8, off + 8 + len);
    if (type === "IHDR") ihdr = data;
    else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") break;
    off += 12 + len;
  }
  if (!ihdr) throw new Error("PNG without IHDR");
  const width = ihdr.readUInt32BE(0), height = ihdr.readUInt32BE(4);
  const depth = ihdr[8], color = ihdr[9], interlace = ihdr[12];
  const bpp = color === 6 ? 4 : color === 2 ? 3 : 0;
  if (depth !== 8 || !bpp || interlace !== 0) return { png, width, height };
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * bpp;
  const rows: Buffer[] = [];
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const start = y * (stride + 1);
    const filter = raw[start];
    const line = Buffer.from(raw.subarray(start + 1, start + 1 + stride));
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? line[x - bpp]! : 0, b = prev[x]!, c = x >= bpp ? prev[x - bpp]! : 0;
      let add = 0;
      if (filter === 1) add = a;
      else if (filter === 2) add = b;
      else if (filter === 3) add = (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      line[x] = (line[x]! + add) & 0xff;
    }
    rows.push(line);
    prev = line;
  }
  const last = rows[height - 1]!;
  let used = height;
  while (used > 0 && rows[used - 1]!.equals(last)) used--;
  const keep = Math.min(height, Math.max(minHeight, used + margin));
  if (keep >= height) return { png, width, height };
  const out = Buffer.alloc(keep * (stride + 1));
  for (let y = 0; y < keep; y++) rows[y]!.copy(out, y * (stride + 1) + 1);
  const head = Buffer.from(ihdr);
  head.writeUInt32BE(keep, 4);
  return { png: Buffer.concat([SIG, chunk("IHDR", head), chunk("IDAT", deflateSync(out)), chunk("IEND", Buffer.alloc(0))]), width, height: keep };
}

export type HtmlPreview = { page: string; image: string | null; w: number | null; h: number | null; error: string | null };

/** The HTML with relative addresses (`style.css`, `img/a.png`) resolved against `base`, as in the project it was written for. */
export function withBase(html: string, base: string): string {
  if (/<base[\s>]/i.test(html)) return html;
  const tag = `<base href="${pathToFileURL(base.endsWith("/") ? base : `${base}/`).href.replace(/"/g, "%22")}">`;
  const head = /<head(\s[^>]*)?>/i.exec(html);
  if (head) return html.slice(0, head.index + head[0].length) + tag + html.slice(head.index + head[0].length);
  const doc = /<html(\s[^>]*)?>/i.exec(html);
  if (doc) return html.slice(0, doc.index + doc[0].length) + `<head>${tag}</head>` + html.slice(doc.index + doc[0].length);
  return tag + html;
}

/** The page written to `dir` (relative addresses against `base`), and its picture when a browser could draw it. */
export async function htmlPreview(source: string, dir: string, base: string | null, browser: Browser | null = findBrowser()): Promise<HtmlPreview> {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const html = base ? withBase(source, base) : source;
  const hash = createHash("sha256").update(html).digest("hex").slice(0, 16);
  const page = join(dir, `page-${hash}.html`);
  const image = join(dir, `page-${hash}.png`);
  if (!existsSync(page)) writeFileSync(page, html, { mode: 0o600 });
  if (existsSync(image)) {
    const png = readFileSync(image);
    return { page, image, w: png.readUInt32BE(16), h: png.readUInt32BE(20), error: null };
  }
  if (!browser) return { page, image: null, w: null, h: null, error: "no Firefox or Chromium to draw the page" };
  const shot = join(dir, `page-${hash}.shot.png`);
  try {
    await screenshot(browser, page, shot);
    const t = trimBottom(readFileSync(shot));
    writeFileSync(image, t.png, { mode: 0o600 });
    return { page, image, w: t.width, h: t.height, error: null };
  } catch (e) {
    return { page, image: null, w: null, h: null, error: e instanceof Error ? e.message : String(e) };
  } finally {
    rmSync(shot, { force: true });
  }
}
