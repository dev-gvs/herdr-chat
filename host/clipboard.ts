// The clipboard image → a PNG file, and image files → ImageContent (base64 + MIME type).
import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, statSync, existsSync, unlinkSync, writeFileSync } from "node:fs";
import { join, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";
import { imageSize } from "./imagesize.ts";

/** Saves the clipboard's image as `path` (its folder must exist): `path`, or null when it holds none. */
export function clipboardImage(path: string): Promise<string | null> {
  if (process.platform === "linux") return linuxClipboardImage(path);
  if (process.platform !== "darwin") return Promise.resolve(null);
  const script = [
    "set png to (the clipboard as «class PNGf»)",
    `set f to open for access (POSIX file ${JSON.stringify(path)}) with write permission`,
    "set eof f to 0",
    "write png to f",
    "close access f",
  ];
  return new Promise((resolve) => {
    execFile("osascript", script.flatMap((l) => ["-e", l]), { timeout: 10_000 }, (err) => {
      if (err || !existsSync(path) || statSync(path).size === 0) {
        try {
          unlinkSync(path);
        } catch {}
        resolve(null);
      } else resolve(path);
    });
  });
}

/** The file a file manager copied (its first, when several): an absolute path, or null. */
export async function clipboardFile(): Promise<string | null> {
  let out: string | null = null;
  if (process.platform === "darwin") out = await run("osascript", ["-e", "POSIX path of (the clipboard as «class furl»)"]);
  else if (process.platform === "linux") {
    const list = (process.env.WAYLAND_DISPLAY ? await run("wl-paste", ["--no-newline", "--type", "text/uri-list"]) : null)
      ?? (process.env.DISPLAY ? await run("xclip", ["-selection", "clipboard", "-target", "text/uri-list", "-out"]) : null);
    const uri = list?.split(/\r?\n/).find((l) => l.startsWith("file://"));
    if (uri) {
      try {
        out = fileURLToPath(uri);
      } catch {}
    }
  }
  const p = out?.trim();
  return p && p.startsWith("/") && existsSync(p) ? p : null;
}

function pngFrom(cmd: string, args: string[]): Promise<Buffer | null> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: 10_000, encoding: "buffer", maxBuffer: 64 * 1024 * 1024 }, (err, stdout) =>
      resolve(!err && stdout.length && sniff(stdout) === "image/png" ? stdout : null));
  });
}

// wl-paste on Wayland, xclip on X11. Both ask for PNG: KDE and GNOME convert
// whatever image the clipboard holds.
async function linuxClipboardImage(path: string): Promise<string | null> {
  const png = (process.env.WAYLAND_DISPLAY ? await pngFrom("wl-paste", ["--no-newline", "--type", "image/png"]) : null)
    ?? (process.env.DISPLAY ? await pngFrom("xclip", ["-selection", "clipboard", "-target", "image/png", "-out"]) : null);
  if (!png) return null;
  writeFileSync(path, png);
  return path;
}

const MIME: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };
export const IMAGE_LIMITS = { bytes: 5 * 1024 * 1024, count: 20, total: 20 * 1024 * 1024 };

function sniff(b: Buffer): string | null {
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) return "image/png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 6 && /^GIF8[79]a$/.test(b.subarray(0, 6).toString("ascii"))) return "image/gif";
  if (b.length >= 12 && b.subarray(0, 4).toString("ascii") === "RIFF" && b.subarray(8, 12).toString("ascii") === "WEBP") return "image/webp";
  return null;
}

export type ImageContent = { type: "image"; data: string; mimeType: string };

export const MAX_EDGE = 2000;

function run(cmd: string, args: string[]): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: 20_000 }, (err, stdout) => resolve(err ? null : stdout));
  });
}

/**
 * Downscales to a MAX_EDGE longest edge with `sips -Z` on macOS, ImageMagick's
 * `magick` on Linux. Returns the original bytes when smaller, on another
 * platform, or when the tool fails or is missing.
 */
export async function downscale(path: string, bytes: Buffer, mime: string): Promise<Buffer> {
  if (process.platform !== "darwin" && process.platform !== "linux") return bytes;
  const dim = imageSize(bytes);
  if (!dim || Math.max(dim.w, dim.h) <= MAX_EDGE) return bytes;
  const dir = join(tmpdir(), "herdr-chat-images");
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `scaled-${Date.now()}-${randomBytes(3).toString("hex")}${extname(path) || ".png"}`);
  try {
    writeFileSync(tmp, bytes);
    const resize = process.platform === "darwin" ? run("sips", ["-Z", String(MAX_EDGE), tmp])
      : run("magick", [tmp, "-resize", `${MAX_EDGE}x${MAX_EDGE}>`, tmp]);
    if ((await resize) === null) return bytes;
    const out = readFileSync(tmp);
    return out.length && sniff(out) === mime ? out : bytes;
  } catch {
    return bytes;
  } finally {
    try {
      unlinkSync(tmp);
    } catch {}
  }
}

const MAX_SOURCE_BYTES = 64 * 1024 * 1024;

/** An image file's bytes and MIME type, checked (Orca's checks). Throws with a user-facing message. */
export function readImage(p: string): { bytes: Buffer; mime: string } {
  if (/^[a-z]+:\/\//i.test(p)) throw new Error("Image URLs aren't supported: save the image and attach the file");
  const mime = MIME[extname(p).toLowerCase()];
  if (!mime) throw new Error(`Unsupported image type: ${p}`);
  let bytes: Buffer;
  try {
    if (statSync(p).size > MAX_SOURCE_BYTES) throw new Error("too big");
    bytes = readFileSync(p);
  } catch {
    throw new Error(`Could not read image (or larger than 64 MiB): ${p}`);
  }
  if (!bytes.length) throw new Error(`Image is empty: ${p}`);
  if (sniff(bytes) !== mime) throw new Error(`Not a valid ${mime.slice(6).toUpperCase()} file: ${p}`);
  return { bytes, mime };
}

/** Reads and checks image files, downscaling large ones first. The caps apply to what is sent. */
export async function loadImages(paths: string[]): Promise<ImageContent[]> {
  if (paths.length > IMAGE_LIMITS.count) throw new Error(`Too many images (at most ${IMAGE_LIMITS.count})`);
  let total = 0;
  const out: ImageContent[] = [];
  for (const p of paths) {
    const { mime, bytes: raw } = readImage(p);
    const bytes = await downscale(p, raw, mime);
    if (bytes.length > IMAGE_LIMITS.bytes) throw new Error(`Image is larger than 5 MiB: ${p}`);
    total += bytes.length;
    if (total > IMAGE_LIMITS.total) throw new Error("Images are larger than 20 MiB in total");
    out.push({ type: "image", data: bytes.toString("base64"), mimeType: mime });
  }
  return out;
}
