// The composer's images (protocol.md "Attachments"): a pasted or dropped image
// is a file of the chat's own, so the chat can show it before it's sent (the
// app shows only files under its home). They live with the chat, not one host.
import { chmodSync, statSync, copyFileSync, constants, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { clipboardFile, clipboardImage, readImage } from "./clipboard.ts";
import { imageSize, type ImageFile } from "./imagesize.ts";
import { estimatePdfPages, isPdfPath, readPdf } from "./documents.ts";

/** A PDF chip: the chat's copy, its own name, size and page count (null when it can't be read without decoding). */
export type PdfFile = { path: string; name: string; bytes: number; pages: number | null };

// A copy's name is `<ms>-<hex>-<name>`: room for the prefix under the usual 255-byte limit.
const MAX_NAME_BYTES = 200;

function shortened(name: string): string {
  const ext = extname(name);
  let stem = [...name.slice(0, name.length - ext.length)];
  while (stem.length && Buffer.byteLength(stem.join("") + ext) > MAX_NAME_BYTES) stem.pop();
  return stem.join("") + ext;
}

export class Attachments {
  readonly dir: string;
  private closed = new Set<string>();

  constructor(dir: string) {
    this.dir = resolve(dir);
  }

  private newPath(name: string): string {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    return join(this.dir, `${Date.now()}-${randomBytes(3).toString("hex")}-${shortened(name)}`);
  }

  /** The clipboard's image; null when it holds none. */
  async fromClipboard(): Promise<ImageFile | null> {
    const path = await clipboardImage(this.newPath("paste.png"));
    return path ? { path, size: imageSize(readFileSync(path)) } : null;
  }

  /** The clipboard's image, else a PDF file copied in a file manager; null when it holds neither. */
  async fromClipboardAny(): Promise<ImageFile | (PdfFile & { size: null }) | null> {
    const image = await this.fromClipboard();
    if (image) return image;
    const file = await clipboardFile();
    return file && isPdfPath(file) ? { ...this.fromPdf(file), size: null } : null;
  }

  /** A copy of a PDF file. Throws with a user-facing message. */
  fromPdf(path: string): PdfFile {
    const bytes = readPdf(path);
    const name = basename(path);
    const out = this.newPath(name);
    writeFileSync(out, bytes, { mode: 0o600 });
    return { path: out, name, bytes: bytes.length, pages: estimatePdfPages(bytes) };
  }

  stage(path: string) {
    if (isPdfPath(path)) return this.fromPdf(path);
    const stat = statSync(path);
    if (stat.isDirectory()) return { directory: true };
    if (!stat.isFile() || /[\r\n]/.test(path)) throw new Error("Select a regular file");
    if (stat.size > 256 * 1024 * 1024) throw new Error("Attachment exceeds 256 MiB");
    const name = basename(path);
    const out = this.newPath(name);
    copyFileSync(path, out, constants.COPYFILE_EXCL);
    chmodSync(out, 0o600);
    return { path: out, name, bytes: stat.size };
  }

  stash(id: string, action: string, paths: string[]) {
    if (!/^s-[a-z0-9]+-[a-z0-9]+$/.test(id)) throw new Error("Invalid stash ID");
    const root = join(dirname(this.dir), ".stash", id);
    if (action === "delete") {
      rmSync(root, { recursive: true, force: true });
      return {};
    }
    if (action !== "save" && action !== "restore") throw new Error("Invalid stash action");
    const saving = action === "save";
    const created: string[] = [];
    try {
      if (saving) mkdirSync(root, { recursive: true, mode: 0o700 });
      const copies = paths.map((path, i) => {
        const name = basename(path).replace(/^\d{10,}-[a-f0-9]{6}-/, "");
        const out = saving ? join(root, i + "-" + shortened(basename(path))) : this.newPath(name.replace(/^\d+-\d{10,}-[a-f0-9]{6}-/, ""));
        try {
          if (!statSync(path).isFile()) throw new Error("Missing attachment");
          copyFileSync(path, out, constants.COPYFILE_EXCL);
          created.push(out);
          chmodSync(out, 0o600);
          return out;
        } catch (error) {
          if (saving || (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
          return null;
        }
      });
      return { paths: copies };
    } catch (error) {
      for (const path of created) rmSync(path, { force: true });
      throw error;
    }
  }

  /** A copy of an image file. Throws with a user-facing message. */
  fromFile(path: string): ImageFile {
    const { bytes } = readImage(path);
    const out = this.newPath(basename(path));
    writeFileSync(out, bytes, { mode: 0o600 });
    return { path: out, size: imageSize(bytes) };
  }

  /** Removes one. Any other path (the person's own file) is left alone. */
  remove(path: string): void {
    if (dirname(resolve(path)) === this.dir) rmSync(path, { force: true });
  }

  clear(): void {
    rmSync(this.dir, { recursive: true, force: true });
  }

  /**
   * Removes the folders of other chats that are closed: no pane (not in `open`, from the app's layout)
   * and no live host, in two sweeps in a row, since a layout read mid-change may miss a pane.
   */
  sweepClosed(open: Set<string>, live: (chat: string) => boolean): string[] {
    const root = dirname(this.dir);
    let names: string[] = [];
    try {
      names = readdirSync(root);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    const closed = names.filter((c) => c !== ".stash" && c !== basename(this.dir) && !open.has(c) && !live(c));
    const removed = closed.filter((c) => this.closed.has(c));
    for (const c of removed) rmSync(join(root, c), { recursive: true, force: true });
    this.closed = new Set(closed.filter((c) => !removed.includes(c)));
    return removed;
  }
}
