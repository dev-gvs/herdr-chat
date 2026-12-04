// An answer's image sources as files the mod can draw (protocol.md "v3.9:
// images in answers"). The mod's image() reads only files under the app's own
// folder, so every source becomes a copy in one cache there, shared by the
// chats: an http(s) URL is downloaded, a local path (absolute, ~/, file://, or
// relative to the chat's folder) copied, a data: URI decoded. A file is named
// by its source and carries its pixel size in its name, so a host started
// later finds it, size and all, without reading it again.
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { imageFormat, imageSize, otherFormat, type ImageSize } from "./imagesize.ts";

export type MediaState =
  | { status: "loading" }
  | { status: "ready"; path: string; size: ImageSize | null }
  | { status: "error"; error: string };

/** The largest image fetched, copied or decoded. */
export const MAX_BYTES = 20 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 20_000;
const MAX_FETCHES = 6;
/** The cache's size after a prune, oldest files out first. */
const KEEP_BYTES = 512 * 1024 * 1024;
const KEEP_DAYS = 30;
/** How long a failed source waits before a retry may fetch it again: 2 s, doubling per failure, at most 30 s. */
export const retryAfter = (fails: number) => Math.min(30_000, 2_000 * 2 ** Math.max(0, fails - 1));

const hash = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 32);
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

type Source = { kind: "url"; url: string } | { kind: "file"; path: string } | { kind: "data"; uri: string };

/** Where a source points, or why it can't be shown. */
export function classify(src: string, cwd: string): Source | { error: string } {
  const s = src.trim();
  if (/^https?:\/\//i.test(s)) return { kind: "url", url: s };
  if (s.startsWith("//")) return { kind: "url", url: `https:${s}` };
  if (/^data:/i.test(s)) return { kind: "data", uri: s };
  if (/^file:\/\//i.test(s)) {
    try {
      return { kind: "file", path: fileURLToPath(s) };
    } catch (e) {
      return { error: errText(e) };
    }
  }
  if (/^[a-z][a-z\d+.-]*:/i.test(s) && !/^[a-z]:[\\/]/i.test(s)) return { error: `a ${s.slice(0, s.indexOf(":"))}: link` };
  let p = s.replace(/[?#].*$/, "");
  try {
    p = decodeURI(p);
  } catch {}
  if (p === "~" || p.startsWith("~/")) p = join(homedir(), p.slice(1));
  return { kind: "file", path: isAbsolute(p) ? p : resolve(cwd, p) };
}

/** Bytes → the cache file's extension and size, or why they aren't an image GPUI draws. */
function inspect(b: Buffer): { ext: string; size: ImageSize | null } | { error: string } {
  const ext = imageFormat(b);
  if (ext) return { ext, size: imageSize(b) };
  const other = otherFormat(b);
  return { error: other ? `${other} isn't supported` : "not an image" };
}

function decodeData(uri: string): Buffer {
  const comma = uri.indexOf(",");
  if (comma < 0) throw new Error("a data: URI without data");
  const meta = uri.slice(5, comma);
  const body = uri.slice(comma + 1);
  if (/;base64$/i.test(meta)) return Buffer.from(body.replace(/\s+/g, ""), "base64");
  return Buffer.from(decodeURIComponent(body), "utf8");
}

function keyOf(where: Source): string {
  return where.kind === "url" ? `url:${where.url}` : where.kind === "file" ? `file:${where.path}` : `data:${hash(where.uri)}`;
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

export class MediaCache {
  private dir: string;
  private cwd: string;
  private log: (msg: string) => void;
  /** Files in the cache, by name without the size and extension. */
  private files = new Map<string, { file: string; size: ImageSize | null }>();
  private states = new Map<string, MediaState>();
  /** A failed source's last failure and how many in a row: retry() waits out retryAfter(fails). */
  private failures = new Map<string, { at: number; fails: number }>();
  private waiting = new Map<string, Set<(s: MediaState) => void>>();
  private fetching = 0;
  private queue: (() => void)[] = [];
  private fetchImpl: typeof fetch;

  constructor(dir: string, cwd: string, log: (msg: string) => void = () => {}, fetchImpl: typeof fetch = fetch) {
    this.dir = dir;
    this.cwd = cwd;
    this.log = log;
    this.fetchImpl = fetchImpl;
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      this.prune();
      for (const f of readdirSync(dir)) {
        const m = /^([0-9a-f]{32})-(\d+)x(\d+)\.(\w+)$/.exec(f);
        if (m) this.files.set(m[1]!, { file: f, size: Number(m[2]) > 0 ? { w: Number(m[2]), h: Number(m[3]) } : null });
      }
    } catch (e) {
      this.log(`media cache ${dir}: ${errText(e)}`);
    }
  }

  /**
   * The source's state now. A source not seen before starts loading, and `onSettled` runs once it
   * is ready or failed (not when it's known already).
   */
  lookup(src: string, onSettled: (s: MediaState) => void): MediaState {
    const where = classify(src, this.cwd);
    if ("error" in where) return { status: "error", error: where.error };
    const key = keyOf(where);
    const known = this.states.get(key);
    if (known && known.status !== "loading") {
      if (known.status === "ready" && where.kind === "file" && this.stale(key, where.path)) this.states.delete(key);
      else return known;
    }
    if (!known || known.status !== "loading") {
      const hit = this.hit(key, where);
      if (hit) {
        this.states.set(key, hit);
        return hit;
      }
      this.states.set(key, { status: "loading" });
      void this.load(key, where).then((s) => {
        this.states.set(key, s);
        if (s.status === "error") this.failures.set(key, { at: Date.now(), fails: (this.failures.get(key)?.fails ?? 0) + 1 });
        else this.failures.delete(key);
        const fns = this.waiting.get(key);
        this.waiting.delete(key);
        for (const fn of fns ?? []) fn(s);
      });
    }
    let fns = this.waiting.get(key);
    if (!fns) this.waiting.set(key, (fns = new Set()));
    fns.add(onSettled);
    return { status: "loading" };
  }

  /** What a source names: a local file (absolute), or a web address. */
  describe(src: string): { file?: string; url?: string } {
    const where = classify(src, this.cwd);
    if ("error" in where || where.kind === "data") return {};
    return where.kind === "file" ? { file: where.path } : { url: where.url };
  }

  /**
   * Forgets the failures among `srcs` past their wait (retryAfter), so their next lookup fetches
   * again (T3 Code retries on a reload): the sources forgotten.
   */
  retry(srcs: Iterable<string>, now = Date.now()): string[] {
    const out: string[] = [];
    for (const src of srcs) {
      const where = classify(src, this.cwd);
      if ("error" in where) continue;
      const key = keyOf(where);
      if (this.states.get(key)?.status !== "error") continue;
      const f = this.failures.get(key);
      if (f && now - f.at < retryAfter(f.fails)) continue;
      this.states.delete(key);
      out.push(src);
    }
    return out;
  }

  /**
   * The local files among `srcs` rewritten since they were copied, or there now after they were
   * missing: their next lookup reads them again.
   */
  changed(srcs: Iterable<string>): string[] {
    const out: string[] = [];
    for (const src of srcs) {
      const where = classify(src, this.cwd);
      if ("error" in where || where.kind !== "file") continue;
      const key = keyOf(where);
      const s = this.states.get(key);
      const redo = s?.status === "ready" ? this.stale(key, where.path) : s?.status === "error" && isFile(where.path);
      if (!redo) continue;
      this.states.delete(key);
      out.push(src);
    }
    return out;
  }

  // A local file rewritten since it was copied gets a fresh copy.
  private copied = new Map<string, string>();
  private stale(key: string, path: string): boolean {
    try {
      const st = statSync(path);
      return this.copied.get(key) !== `${path}\0${st.mtimeMs}\0${st.size}`;
    } catch {
      return true;
    }
  }

  // Already in the cache: ready now, so a re-render or a host started later never shows it loading.
  private hit(key: string, where: Source): MediaState | null {
    if (where.kind === "url") return this.cached(hash(`url:${where.url}`));
    if (where.kind === "data") return this.cached(hash(`data:${where.uri}`));
    try {
      const st = statSync(where.path);
      const id = `${where.path}\0${st.mtimeMs}\0${st.size}`;
      const hit = this.cached(hash(`file:${id}`));
      if (hit) this.copied.set(key, id);
      return hit;
    } catch {
      return null;
    }
  }

  private async load(key: string, where: Source): Promise<MediaState> {
    try {
      if (where.kind === "file") {
        const st = statSync(where.path);
        if (!st.isFile()) return { status: "error", error: "not a file" };
        if (st.size > MAX_BYTES) return { status: "error", error: "larger than 20 MB" };
        const id = `${where.path}\0${st.mtimeMs}\0${st.size}`;
        this.copied.set(key, id);
        return this.cached(hash(`file:${id}`)) ?? this.store(hash(`file:${id}`), readFileSync(where.path));
      }
      if (where.kind === "data") {
        const name = hash(`data:${where.uri}`);
        return this.cached(name) ?? this.store(name, decodeData(where.uri));
      }
      const name = hash(`url:${where.url}`);
      return this.cached(name) ?? this.store(name, await this.limited(() => this.download(where.url)));
    } catch (e) {
      const msg = (e as NodeJS.ErrnoException)?.code === "ENOENT" ? "no such file" : errText(e);
      this.log(`media ${key.slice(0, 200)}: ${msg}`);
      return { status: "error", error: msg };
    }
  }

  private cached(name: string): MediaState | null {
    const hit = this.files.get(name);
    if (!hit) return null;
    const path = join(this.dir, hit.file);
    try {
      const now = new Date();
      utimesSync(path, now, now); // kept by the prune: in use
      return { status: "ready", path, size: hit.size };
    } catch {
      this.files.delete(name);
      return null;
    }
  }

  private store(name: string, bytes: Buffer): MediaState {
    if (bytes.length > MAX_BYTES) return { status: "error", error: "larger than 20 MB" };
    const info = inspect(bytes);
    if ("error" in info) return { status: "error", error: info.error };
    const file = `${name}-${info.size?.w ?? 0}x${info.size?.h ?? 0}.${info.ext}`;
    const path = join(this.dir, file);
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    // Written whole, then renamed: the mod never draws half a file.
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, bytes, { mode: 0o600 });
    renameSync(tmp, path);
    this.files.set(name, { file, size: info.size });
    return { status: "ready", path, size: info.size };
  }

  private async limited<T>(fn: () => Promise<T>): Promise<T> {
    if (this.fetching >= MAX_FETCHES) await new Promise<void>((r) => this.queue.push(r));
    this.fetching++;
    try {
      return await fn();
    } finally {
      this.fetching--;
      this.queue.shift()?.();
    }
  }

  // No cookies or credentials: Node's fetch keeps none, and nothing here adds them.
  private async download(url: string): Promise<Buffer> {
    const res = await this.fetchImpl(url, {
      redirect: "follow",
      credentials: "omit",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { accept: "image/avif,image/webp,image/png,image/svg+xml,image/*;q=0.8,*/*;q=0.5", "user-agent": "herdr-chat" },
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw new Error(`HTTP ${res.status}`);
    }
    const type = (res.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
    if (type && !type.startsWith("image/") && type !== "application/octet-stream" && type !== "binary/octet-stream") {
      await res.body?.cancel().catch(() => {});
      throw new Error(`not an image (${type})`);
    }
    if (Number(res.headers.get("content-length")) > MAX_BYTES) {
      await res.body?.cancel().catch(() => {});
      throw new Error("larger than 20 MB");
    }
    const chunks: Buffer[] = [];
    let n = 0;
    for await (const chunk of res.body ?? []) {
      n += chunk.length;
      if (n > MAX_BYTES) throw new Error("larger than 20 MB");
      chunks.push(Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
  }

  // Files unused for KEEP_DAYS go, then the oldest past KEEP_BYTES. Leftover partial writes go too.
  private prune(): void {
    const now = Date.now();
    const files = readdirSync(this.dir).flatMap((f) => {
      try {
        const st = statSync(join(this.dir, f));
        return st.isFile() ? [{ f, at: st.mtimeMs, bytes: st.size }] : [];
      } catch {
        return [];
      }
    });
    files.sort((a, b) => b.at - a.at);
    let kept = 0;
    for (const x of files) {
      kept += x.bytes;
      if ((x.f.endsWith(".tmp") && now - x.at > 3_600_000) || now - x.at > KEEP_DAYS * 86_400_000 || kept > KEEP_BYTES) rmSync(join(this.dir, x.f), { force: true });
    }
  }
}
