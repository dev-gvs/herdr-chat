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

test("timeline: anchorTurn pins newly sent message at 24px with reading space below, and releases on manual scroll", async () => {
  const { TURN_ANCHOR_OFFSET } = await import("../../herdr-app/mods/chat/timeline.js");
  const tl = new Timeline("tl", () => 1);
  tl.viewPt = 800;

  const items: any[] = [
    { id: "u1", kind: "item", item: { kind: "user" } },
    { id: "a1", kind: "item", item: { kind: "assistant" } },
    { id: "u2", kind: "item", item: { kind: "user" } },
  ];
  tl.heights.set("u1", 80);
  tl.heights.set("a1", 1200);
  tl.heights.set("u2", 80);

  // Anchor u2 (offset 1280): should land at y = 24px from top, with atEnd true while content fits below.
  tl.anchorTurn("u2");
  tl.view(items, () => ({}), { pad: 150 });
  assert.equal(tl.rowsAt().find((r: any) => r.id === "u2")?.y, TURN_ANCHOR_OFFSET);
  assert.equal(tl.atEnd, true, "no scroll-to-end pill while reading space is open below");

  // Assistant streams below u2 and overflows the viewport: u2 stays pinned at 24px, atEnd becomes false.
  items.push({ id: "a2", kind: "item", item: { kind: "assistant" } });
  tl.heights.set("a2", 900);
  tl.view(items, () => ({}), { pad: 150 });
  assert.equal(tl.rowsAt().find((r: any) => r.id === "u2")?.y, TURN_ANCHOR_OFFSET);
  assert.equal(tl.atEnd, false, "scroll-to-end pill shows once answer extends below viewport");

  // Manual scroll clears turnAnchor.
  tl.scrollBy(50);
  assert.equal(tl.turnAnchor, null);
});

test("timeline: snapshotPosition and restorePosition round-trip reading position and scrollmem LRU", async () => {
  const { clearTimelineMemory, readTimelinePosition, rememberTimelinePosition } = await import("../../herdr-app/mods/chat/scrollmem.js");
  clearTimelineMemory();
  const tl = new Timeline("tl", () => 1);
  tl.viewPt = 800;
  const items = [
    { id: "u1", kind: "item", item: { kind: "user" } },
    { id: "a1", kind: "item", item: { kind: "assistant" } },
    { id: "u2", kind: "item", item: { kind: "user" } },
    { id: "a2", kind: "item", item: { kind: "assistant" } },
  ];
  tl.heights.set("u1", 80);
  tl.heights.set("a1", 900);
  tl.heights.set("u2", 80);
  tl.heights.set("a2", 900);
  tl.view(items, () => ({}), { pad: 100 });
  tl.scrollBy(600);
  tl.view(items, () => ({}), { pad: 100 });
  const snap = tl.snapshotPosition();
  assert.equal(snap.atEnd, false);
  assert.equal(snap.rowId, "a1");
  rememberTimelinePosition("sess-a", { ...snap, expanded: ["fold-1"], groups: [["g1", true]] });

  const tl2 = new Timeline("tl2", () => 1);
  tl2.viewPt = 800;
  tl2.heights.set("u1", 80);
  tl2.heights.set("a1", 900);
  tl2.heights.set("u2", 80);
  tl2.heights.set("a2", 900);
  const restored = readTimelinePosition("sess-a");
  assert.deepEqual(restored?.expanded, ["fold-1"]);
  tl2.restorePosition(restored);
  tl2.view(items, () => ({}), { pad: 100 });
  assert.equal(Math.round(tl2.top), Math.round(tl.top));
});

test("one wheel step moves a short new turn only by its delta, even as the reply grows", () => {
  const tl = new Timeline("tl", () => 2);
  tl.viewPt = 1600;
  const items = [{ id: "previous", kind: "assistant" }, { id: "sent", kind: "user" }];
  tl.heights.set("previous", 1200);
  tl.heights.set("sent", 80);
  const layout = () => tl.view(items, () => ({}), { pad: 150 });
  tl.anchorTurn("sent");
  layout();
  const from = tl.top;
  tl.scrollBy(-5);
  assert.equal(tl.top, from);
  tl.wheel({ delta: { y: 100 } }, { notify() {} });
  layout();
  assert.equal(tl.atEnd, false);
  assert.equal(tl.top, from - 50);
  items.push({ id: "reply", kind: "assistant" });
  for (const h of [120, 600, 900]) {
    tl.heights.set("reply", h);
    layout();
    assert.equal(tl.top, from - 50);
  }
  assert.equal(tl.extraPad, 0);
  tl.scrollBy(-1000);
  layout();
  assert.equal(tl.sticky, true);
  assert.equal(tl.top, tl.contentTotal - tl.viewH);
});

test("resuming a short turn preserves reading space without re-pinning a reader", async () => {
  const { readTimelinePosition, rememberTimelinePosition } = await import("../../herdr-app/mods/chat/scrollmem.js");
  const rows = [{ id: "previous", kind: "assistant" }, { id: "sent", kind: "user" }];
  function make() {
    const tl = new Timeline("resume", () => 1);
    tl.viewPt = 800;
    tl.heights.set("previous", 1200);
    tl.heights.set("sent", 80);
    return tl;
  }
  for (const scroll of [0, 50]) {
    const tl = make();
    tl.anchorTurn("sent");
    tl.view(rows, () => ({}), { pad: 150 });
    tl.scrollBy(scroll);
    rememberTimelinePosition("short", tl.snapshotPosition());
    const resumed = make();
    resumed.restorePosition(readTimelinePosition("short"));
    resumed.view(rows, () => ({}), { pad: 150 });
    assert.equal(resumed.top, tl.top);
    assert.equal(resumed.extraPad, tl.extraPad);
    assert.equal(Boolean(resumed.turnAnchor), !scroll);
  }
});
