import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

// Minimal GPUI element stub so timeline.js can be exercised directly in Node,
// capturing every row's on_size_change handler and container placement.
const loader = `
export async function resolve(specifier, context, next) {
  if (specifier === "gpui-kit" || specifier === "gpui-base") {
    return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(stub(specifier)) };
  }
  return next(specifier, context);
}
function stub(name) {
  const el = \`
    function make(kind) {
      const node = { _kind: kind, _id: null, _children: [], _sizeCb: null, _wheelCb: null, _top: null, _bottom: null };
      const proxy = new Proxy(node, {
        get(t, p) {
          if (p in t) return t[p];
          if (p === "id") return (v) => { t._id = v; return proxy; };
          if (p === "child") return (c) => { t._children.push(c); return proxy; };
          if (p === "children") return (cs) => { t._children.push(...cs); return proxy; };
          if (p === "when") return (cond, fn) => (cond ? fn(proxy) : proxy);
          if (p === "on_size_change") return (cb) => { t._sizeCb = cb; return proxy; };
          if (p === "on_scroll_wheel") return (cb) => { t._wheelCb = cb; return proxy; };
          if (p === "top") return (v) => { t._top = v; return proxy; };
          if (p === "bottom") return (v) => { t._bottom = v; return proxy; };
          return () => proxy;
        },
      });
      return proxy;
    }
  \`;
  return name === "gpui-kit" ? el + "export const div = () => make('div');" : el + "export const v_flex = () => make('v_flex');";
}
`;

register("data:text/javascript," + encodeURIComponent(loader));

const { Timeline } = await import("../../herdr-app/mods/chat/timeline.js");

function collectSizeCbs(node: any, out = new Map<string, (s: { height: number }, cx: any) => void>()) {
  if (!node || typeof node !== "object") return out;
  if (node._id && node._sizeCb) out.set(node._id, node._sizeCb);
  for (const c of node._children ?? []) collectSizeCbs(c, out);
  return out;
}

const mkCx = () => {
  let notified = 0;
  return { notify: () => { notified++; }, get notified() { return notified; } };
};

test("timeline: scrolling up inside a long streaming reply holds scroll position as it grows", () => {
  const tl = new Timeline("tl", () => 1);
  tl.viewPt = 800;

  const items = [
    { id: "u1", kind: "item", item: { kind: "user" } },
    { id: "a1", kind: "item", item: { kind: "assistant" } },
    { id: "u2", kind: "item", item: { kind: "user" } },
    { id: "a2", kind: "item", item: { kind: "assistant" } },
    { id: "act", kind: "activity" },
  ];
  tl.heights.set("u1", 80);
  tl.heights.set("a1", 800);
  tl.heights.set("u2", 80);
  tl.heights.set("a2", 1200);
  tl.heights.set("act", 38);

  const render = () => collectSizeCbs(tl.view(items, () => ({}), { pad: 150 }));

  // Starts sticky at bottom: total = 80 + 800 + 80 + 1200 + 38 + 150 = 2348, top = 1548.
  render();
  assert.equal(tl.sticky, true);
  assert.equal(tl.top, 1548);

  // User scrolls up 300 px into the middle of the streaming reply a2 (a2 spans 960..2160).
  tl.scrollBy(300);
  assert.equal(tl.sticky, false);
  assert.equal(tl.top, 1248);

  // a2 streams 10 chunks of +50 px each. Because a2 straddles tl.top (960 < 1248 < 2160),
  // tl.top must stay pinned at 1248 rather than marching down with the stream.
  for (let i = 1; i <= 10; i++) {
    const cbs = render();
    const cx = mkCx();
    cbs.get("row-a2")!({ height: 1200 + i * 50 }, cx);
    assert.equal(tl.top, 1248, `chunk ${i}: top must not drift down`);
    assert.equal(tl.sticky, false);
    assert.equal(cx.notified, 1);
  }
  render();
  assert.equal(tl.top, 1248);
  assert.equal(tl.rowsAt().find((r: any) => r.id === "a2")?.y, 960 - 1248);
});

test("timeline: a row strictly above the viewport growing still keeps the view pinned", () => {
  const tl = new Timeline("tl", () => 1);
  tl.viewPt = 800;

  const items = [
    { id: "r1", kind: "item", item: { kind: "assistant" } }, // unmeasured estimate 120
    { id: "r2", kind: "item", item: { kind: "assistant" } },
    { id: "r3", kind: "item", item: { kind: "assistant" } },
  ];
  tl.heights.set("r2", 800);
  tl.heights.set("r3", 800);
  tl.sticky = false;
  tl.top = 300; // r1 is at 0..120 (strictly above 300), r2 is at 120..920 (straddling 300)

  const cbs = collectSizeCbs(tl.view(items, () => ({}), { pad: 100 }));
  const cx = mkCx();

  // r1 (strictly above top=300) turns out to be 320 px instead of 120 px (+200).
  cbs.get("row-r1")!({ height: 320 }, cx);
  assert.equal(tl.top, 500, "top shifts by +200 so r2 stays at y = -180");

  // In the same frame, r2 (straddling top=500, now at 320..1120) grows to 900 px (+100).
  cbs.get("row-r2")!({ height: 900 }, cx);
  assert.equal(tl.top, 500, "r2 straddles top so growing it must not shift top");

  tl.view(items, () => ({}), { pad: 100 });
  assert.equal(tl.rowsAt().find((r: any) => r.id === "r2")?.y, -180);
});

test("timeline: tiny scroll up unsticks without re-sticking, and scrolling down re-sticks", () => {
  const tl = new Timeline("tl", () => 1);
  tl.viewPt = 800;
  const items = [{ id: "a1", kind: "item", item: { kind: "assistant" } }];
  tl.heights.set("a1", 1200);
  tl.view(items, () => ({}), { pad: 100 });
  assert.equal(tl.sticky, true);

  // Even a 1 px upward scroll unsticks.
  tl.scrollBy(1);
  assert.equal(tl.sticky, false);
  assert.equal(tl.top, 499);

  // Scrolling back down past the bottom threshold re-sticks.
  tl.scrollBy(-1);
  assert.equal(tl.sticky, true);
});
