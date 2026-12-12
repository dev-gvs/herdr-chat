import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync, crc32 } from "node:zlib";
import { findBrowser, htmlPreview, trimBottom, withBase } from "../../host/htmlpreview.ts";

function png(width: number, rows: number[][], bpp = 4): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([len, body, crc]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0); head.writeUInt32BE(rows.length, 4); head[8] = 8; head[9] = bpp === 4 ? 6 : 2;
  // Filter 2 (up) on every row, so the trim has to undo a filter to compare rows.
  const raw = Buffer.concat(rows.map((r, y) => Buffer.from([2, ...r.map((v, x) => (v - (y ? rows[y - 1]![x]! : 0)) & 0xff)])));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

test("trimBottom cuts the blank rows under the content, less a margin", () => {
  const white = [255, 255, 255, 255, 255, 255, 255, 255];
  const ink = [0, 0, 0, 255, 255, 255, 255, 255];
  const rows = [ink, white, ink, ...Array.from({ length: 40 }, () => white)];
  const t = trimBottom(png(2, rows), 1, 2);
  assert.equal(t.height, 5);
  assert.equal(t.png.readUInt32BE(20), 5);
  const again = trimBottom(t.png, 1, 2);
  assert.equal(again.height, 5, "a trimmed picture decodes, and has nothing more to cut");
});

test("trimBottom keeps a minimum height and leaves a full picture as it was", () => {
  const white = [255, 255, 255, 255];
  const ink = [9, 9, 9, 255];
  assert.equal(trimBottom(png(1, [ink, ...Array.from({ length: 50 }, () => white)]), 20, 0).height, 20);
  const full = png(1, [white, ink]);
  assert.equal(trimBottom(full).png, full);
});

test("withBase resolves relative addresses against the project", () => {
  assert.match(withBase("<html><head><title>x</title></head></html>", "/p/a b"), /<head><base href="file:\/\/\/p\/a%20b\/"><title>/);
  assert.match(withBase("<!doctype html><html><body>x</body></html>", "/p"), /<html><head><base href="file:\/\/\/p\/"><\/head><body>/);
  assert.equal(withBase('<base href="https://x/"><p>', "/p"), '<base href="https://x/"><p>');
});

test("htmlPreview writes the page, draws it once, and reuses the picture", { skip: findBrowser() ? false : "no Firefox or Chromium here" }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "html-preview-"));
  const html = "<!doctype html><html><body style='margin:0;background:#fff'><div style='height:300px;background:#123'></div></body></html>";
  const r = await htmlPreview(html, dir, "/tmp");
  assert.equal(r.error, null);
  assert.ok(r.image && existsSync(r.image));
  assert.equal(r.w, 728);
  assert.ok(r.h! >= 300 && r.h! < 400, `cut to the page: ${r.h}`);
  assert.match(readFileSync(r.page, "utf8"), /<base href="file:\/\/\/tmp\/">/);
  const again = await htmlPreview(html, dir, "/tmp", null);
  assert.deepEqual(again, r, "the same HTML shows again without a browser");
});
