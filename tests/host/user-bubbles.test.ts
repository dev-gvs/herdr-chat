import { test } from "node:test";
import assert from "node:assert/strict";
import { buildRows } from "../../herdr-app/mods/chat/rows.js";
import { SPACE, space } from "../../herdr-app/mods/chat/space.js";
import { collageRows, corners, fileList, imageCount, messageSurface } from "../../herdr-app/mods/chat/usermedia.js";

test("only neighboring ordinary messages share corners and a 4px gap", () => {
  const items = [{}, {}, {}, { from: "worker" }, {}, { text: '<hc from="worker">ok</hc>' }, {}, { modelSwitch: {} }, {}]
    .map((fields, i) => ({ kind: "user", id: String(i), ts: i, text: "hi", ...fields }));
  const rows = space(buildRows(items, { phase: "idle", cwd: "/" }));
  assert.deepEqual(rows.map((r: any) => [r.groupedWithPrevious, r.groupedWithNext, r.gap]), [
    [false, true, 16], [true, true, 4], [true, false, 4], ...Array(6).fill([false, false, 28]),
  ]);
  assert.deepEqual(SPACE.bubble, { x: 12, y: 12, r: 16 });
  const calls: number[] = [];
  const el = { rounded(r: number) { calls.push(r); return this; },
    rounded_tr(r: number) { calls.push(r); return this; }, rounded_br(r: number) { calls.push(r); return this; } };
  corners(el, SPACE.bubble.r, true, true);
  assert.deepEqual(calls, [16, 6, 6]);
  assert.equal(messageSurface({ raised: "#000000", foreground: "#ffffff" }), "#0f0f0f");
  assert.equal(messageSurface({ raised: "#ffffff", foreground: "#000000" }), "#f0f0f0");
});

test("image counts are a fallback and collages reserve hairlines", () => {
  assert.equal(imageCount({ images: 2 }), 2);
  assert.equal(imageCount({ images: 2, imagePaths: ["a", "b"] }), 0);
  assert.deepEqual(collageRows(2, 320), [[[159.5, 192], [159.5, 192]]]);
  assert.deepEqual(collageRows(3, 201), [[[120, 192], [80, 95.5]]]);
  assert.deepEqual(collageRows(5, 201), [[[100, 96], [100, 96]], [[100, 96], [100, 96]], [[201, 96]]]);
});

test("file groups over four expand from three cards", () => {
  const files = [1, 2, 3, 4, 5];
  assert.deepEqual(fileList(files.slice(0, 4), false), { visible: [1, 2, 3, 4], label: "" });
  assert.deepEqual(fileList(files, false), { visible: [1, 2, 3], label: "Show 2 more" });
  assert.deepEqual(fileList(files, true), { visible: files, label: "Show less" });
});
