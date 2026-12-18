// PDF attachments (protocol.md v3.8): every agent gets the attached file's
// path in the message text, as T3 Code words it; Claude also gets the PDF as a
// `document` block when its page count can be read and it fits the session's budget.
import { readFileSync, statSync } from "node:fs";
import { basename, extname } from "node:path";

/** A PDF as a Claude `document` block, before the adapter's budget check. */
export type DocumentBlock = { data: string; mimeType: "application/pdf"; name: string; pages: number };

/** A file attached to a user message, from its text's attachment line. `bytes`: null once the file is gone. */
export type AttachedFile = { path: string; name: string; bytes: number | null };

const MAX_SOURCE_BYTES = 64 * 1024 * 1024;
const MAX_DOCUMENT_BYTES = 20 * 1024 * 1024;

export const isPdfPath = (p: string): boolean => extname(p).toLowerCase() === ".pdf";

/** A PDF file's bytes, checked. Throws with a user-facing message. */
export function readPdf(p: string): Buffer {
  if (/^[a-z]+:\/\//i.test(p)) throw new Error("File URLs aren't supported: save the file and attach it");
  let bytes: Buffer;
  try {
    if (statSync(p).size > MAX_SOURCE_BYTES) throw new Error("too big");
    bytes = readFileSync(p);
  } catch {
    throw new Error(`Could not read file (or larger than 64 MiB): ${p}`);
  }
  if (!bytes.length) throw new Error(`File is empty: ${p}`);
  if (bytes.subarray(0, 5).toString("latin1") !== "%PDF-") throw new Error(`Not a valid PDF file: ${p}`);
  return bytes;
}

// T3 Code's line, so an agent reads the same words in either app.
export function attachedFileLine(name: string, path: string): string {
  return `[Attached file "${name}" is saved at: ${path}]`;
}

const LINE = /^\[Attached file "(.*)" is saved at: (\/.*)\]$/;

/** Takes the attachment lines off the end of a message's text: the text as typed, and the files. */
export function splitAttachedFiles(text: string): { text: string; files: AttachedFile[] } {
  const lines = text.split("\n");
  const files: AttachedFile[] = [];
  let end = lines.length;
  while (end > 0) {
    const l = lines[end - 1]!;
    const m = LINE.exec(l);
    if (m) {
      files.unshift({ path: m[2]!, name: m[1]!, bytes: sizeOf(m[2]!) });
      end--;
    } else if (!l.trim() && files.length) end--;
    else break;
  }
  if (!files.length) return { text, files };
  return { text: lines.slice(0, end).join("\n").replace(/\s+$/, ""), files };
}

function sizeOf(p: string): number | null {
  try {
    return statSync(p).size;
  } catch {
    return null;
  }
}

/** The message's text with a line per PDF, and Claude's blocks for those that can go as documents. */
export function withDocuments(text: string, paths: string[], documents: boolean): { text: string; blocks: DocumentBlock[] } {
  const blocks: DocumentBlock[] = [];
  const lines: string[] = [];
  for (const p of paths) {
    if (!isPdfPath(p)) {
      if (!statSync(p).isFile()) throw new Error("Missing attachment: " + p);
      lines.push(attachedFileLine(displayName(p), p));
      continue;
    }
    const bytes = readPdf(p);
    const name = displayName(p);
    lines.push(attachedFileLine(name, p));
    if (!documents || bytes.length > MAX_DOCUMENT_BYTES) continue;
    const pages = estimatePdfPages(bytes);
    if (pages !== null) blocks.push({ data: bytes.toString("base64"), mimeType: "application/pdf", name, pages });
  }
  return { text: lines.length ? (text ? `${text}\n\n` : "") + lines.join("\n\n") : text, blocks };
}

// The chat's copy is `<ms>-<hex>-<name>` (attachments.ts): the name the person knows is the last part.
function displayName(p: string): string {
  return basename(p).replace(/^\d{10,}-[0-9a-f]{6}-/, "");
}

// Never decode streams just to enforce a provider limit. Only accept an explicit,
// uncompressed page tree whose /Count agrees with the visible page objects.
export function estimatePdfPages(bytes: Buffer): number | null {
  if (bytes.length > MAX_DOCUMENT_BYTES || bytes.subarray(0, 5).toString() !== "%PDF-") return null;
  if (!bytes.subarray(-1024).includes("%%EOF")) return null;
  let pages = 0;
  let count = 0;
  let catalog = false;
  let pageTree = false;
  let previous = "";
  const delimiter = (byte: number) => byte <= 32 || "()<>[]{}/%".includes(String.fromCharCode(byte));
  for (let i = 0; i < bytes.length;) {
    const byte = bytes[i]!;
    if (byte === 37) {
      while (i < bytes.length && bytes[i] !== 10 && bytes[i] !== 13) i++;
      continue;
    }
    if (byte <= 32) {
      i++;
      continue;
    }
    if (previous === "/Type" && byte !== 47) return null;
    if (previous === "/Kids") {
      if (byte !== 91) return null;
      previous = "";
    }
    if (byte === 40) {
      let depth = 1;
      for (i++; i < bytes.length && depth > 0; i++) {
        if (bytes[i] === 92) i++;
        else if (bytes[i] === 40) depth++;
        else if (bytes[i] === 41) depth--;
      }
      if (depth !== 0) return null;
      previous = "";
      continue;
    }
    if (byte === 60 && bytes[i + 1] !== 60) {
      i = bytes.indexOf(62, i + 1);
      if (i < 0) return null;
      i++;
      previous = "";
      continue;
    }
    if (byte === 60 && bytes[i + 1] === 60) {
      i += 2;
      previous = "";
      continue;
    }
    if (delimiter(byte) && byte !== 47) {
      i++;
      continue;
    }
    const start = i++;
    while (i < bytes.length && !delimiter(bytes[i]!)) i++;
    if (i - start > 64) return null;
    const token = bytes.toString("latin1", start, i);
    if (token.includes("#") || ["/ObjStm", "/XRef", "/Encrypt", "/Prev"].includes(token)) return null;
    if (token === "stream") {
      i = bytes.indexOf("endstream", i);
      if (i < 0) return null;
      i += 9;
      previous = "";
      continue;
    }
    if (previous === "/Type") {
      if (token === "/Page") pages++;
      if (token === "/Catalog") catalog = true;
      if (token === "/Pages") pageTree = true;
    }
    if (previous === "/Count") {
      if (!/^[1-9]\d{0,8}$/.test(token)) return null;
      let next = i;
      while (next < bytes.length) {
        if (bytes[next]! <= 32) next++;
        else if (bytes[next] === 37) {
          while (next < bytes.length && bytes[next] !== 10 && bytes[next] !== 13) next++;
        } else break;
      }
      // A second scalar is an indirect reference, not a direct page count.
      if (next < bytes.length && !delimiter(bytes[next]!)) return null;
      count = Math.max(count, Number(token));
    }
    previous = token;
  }
  return catalog && pageTree && pages > 0 && count === pages ? pages : null;
}

// Every request carries the whole conversation, so documents count against the
// session, not one message. Base64 adds a third; this leaves room below
// Anthropic's 32 MB request limit, and 100 pages is the limit for models with a
// context window under 1M tokens (the CLI doesn't say which window it has).
const MAX_SESSION_BYTES = 28 * 1024 * 1024;
const MAX_SESSION_PAGES = 100;

export class DocumentBudget {
  private pages = 0;
  private bytes = 0;
  private atCompaction: { pages: number; bytes: number } | null = null;

  reset(): void {
    this.pages = 0;
    this.bytes = 0;
    this.atCompaction = null;
  }

  /**
   * Charges one message (its text and images always) and returns the documents
   * that fit, in order. A PDF that doesn't fit goes as its path line only.
   */
  take(textBytes: number, imageBase64Bytes: number, docs: DocumentBlock[]): DocumentBlock[] {
    this.bytes += textBytes + imageBase64Bytes;
    const out: DocumentBlock[] = [];
    for (const d of docs) {
      const size = d.data.length + 128;
      if (d.pages > MAX_SESSION_PAGES - this.pages || size > MAX_SESSION_BYTES - this.bytes) continue;
      this.pages += d.pages;
      this.bytes += size;
      out.push(d);
    }
    return out;
  }

  /** Messages sent while a compaction runs aren't in the history it removes. */
  compactionStarted(): void {
    this.atCompaction = { pages: this.pages, bytes: this.bytes };
  }

  compactionEnded(ok: boolean): void {
    const at = this.atCompaction;
    this.atCompaction = null;
    if (!ok || !at) return;
    this.pages -= at.pages;
    this.bytes -= at.bytes;
  }
}
