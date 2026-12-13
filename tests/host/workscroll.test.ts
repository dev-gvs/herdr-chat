import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

const loader = `
export async function resolve(specifier, context, next) {
  if (specifier === "gpui-kit" || specifier === "gpui-base" || specifier === "herdr") {
    return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(stub(specifier)) };
  }
  return next(specifier, context);
}
function stub(name) {
  if (name === "herdr") return "export const appHome = () => '/tmp'; export const settings = () => ({});";
  const el = "const mk = () => new Proxy({}, { get: (_t, p) => () => mk() });";
  return name === "gpui-kit"
    ? el + "export const div = mk; export const image = mk; export const svg = mk;"
    : el + "export const v_flex = mk; export const h_flex = mk;";
}
`;

register("data:text/javascript," + encodeURIComponent(loader));

const { computeWorkWindow, scrollWorkState, WORK_CAP_BASE } = await import("../../herdr-app/mods/chat/workscroll.js");

test("workscroll: small groups fit without scrolling; long groups cap height and virtualize visible slice", () => {
  const shortItems = Array.from({ length: 8 }, (_, i) => ({ id: `t${i}` }));
  const s1 = { top: 0, heights: new Map(), follow: false, count: 0 };
  const w1 = computeWorkWindow(shortItems, s1, { viewH: 800 });
  assert.equal(w1.scrollable, false);
  assert.equal(w1.first, 0);
  assert.equal(w1.last, 8);

  const longItems = Array.from({ length: 40 }, (_, i) => ({ id: `t${i}` }));
  const s2 = { top: 0, heights: new Map(), follow: false, count: 0 };
  const w2 = computeWorkWindow(longItems, s2, { viewH: 800 });
  assert.equal(w2.scrollable, true);
  assert.equal(w2.cap, WORK_CAP_BASE);
  assert.equal(w2.topFade, false);
  assert.equal(w2.bottomFade, true);
  assert.ok(w2.last < 40, `virtualized window renders subset (${w2.last} < 40)`);

  // Scrolling down moves top, activates topFade, and clamps cleanly.
  assert.equal(scrollWorkState(s2, -200, w2.maxTop), true);
  const w3 = computeWorkWindow(longItems, s2, { viewH: 800 });
  assert.equal(w3.top, 200);
  assert.equal(w3.topFade, true);
  assert.equal(w3.bottomFade, true);
  assert.ok(w3.first > 0);
});

test("workscroll: live append auto-follows when scrolled to the bottom, stays put when scrolled up", () => {
  const items = Array.from({ length: 30 }, (_, i) => ({ id: `t${i}` }));
  const s = { top: 0, heights: new Map(), follow: false, count: 0 };
  const w0 = computeWorkWindow(items, s, { viewH: 800 });
  // Scroll all the way to bottom -> follow becomes true.
  scrollWorkState(s, -w0.maxTop, w0.maxTop);
  assert.equal(s.follow, true);

  // Append 5 new live items -> auto-follows to new bottom.
  const more = [...items, ...Array.from({ length: 5 }, (_, i) => ({ id: `t${30 + i}` }))];
  const w1 = computeWorkWindow(more, s, { viewH: 800 });
  assert.equal(w1.top, w1.maxTop);
  assert.equal(w1.bottomFade, false);

  // Scroll up -> follow turns off -> next append does not yank scroll position.
  scrollWorkState(s, 150, w1.maxTop);
  const savedTop = s.top;
  assert.equal(s.follow, false);
  const evenMore = [...more, { id: "t35" }];
  const w2 = computeWorkWindow(evenMore, s, { viewH: 800 });
  assert.equal(w2.top, savedTop);
});
