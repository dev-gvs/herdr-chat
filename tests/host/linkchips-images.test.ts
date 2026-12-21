import { test } from "node:test";
import assert from "node:assert/strict";
import "./gpui-stub.ts";

const { prose }: any = await import("../../herdr-app/mods/chat/rich.js");
const { treeView }: any = await import("../../herdr-app/mods/chat/mdtree.js");
const { FindBar }: any = await import("../../herdr-app/mods/chat/findbar.js");
const t = { foreground: "#ffffff", border: "#aaaaaa", dim: "#888888", accent: "#112233" };

test("file and external chips use T3 borderless inline styles, bundled icons and cached favicons", () => {
  const view = prose("x", "[a](herdr-file://a.ts) [p](herdr-file://doc.pdf) [b](https://b.com/x) [c](http://c.org/)", null, null, null, null,
    { t: { ...t, background: "#191a1c" }, favicons: { "b.com": "/tmp/data/b.png" } });
  const chips = view._link_chip.map(([chip]: any) => chip);
  assert.equal(chips[0].icon, "mods/chat/icons/files/typescript.svg");
  assert.equal(chips[0].bg, undefined);
  assert.equal(chips[0].border, undefined);
  assert.equal(chips[0].weight, 500);
  assert.equal(chips[0].color, "#0097b0");
  assert.equal(chips[1].color, t.foreground);
  assert.equal(chips[1].icon_color, "#e0615d");
  assert.equal(chips[2].prefix, "herdr-file://");
  assert.equal(chips[3].icon, "data/b.png");
  assert.equal(chips[5].icon_color, t.accent);
  const web = prose("web", "[web](https://b.com/x)", null, null, null, null,
    { t: { ...t, info: "#50a2ff" }, appearance: { prose: { size: 18 } } });
  const chip = web._link_chip[0][0];
  assert.equal(chip.color, "#50a2ff");
  assert.equal(chip.icon_size, 14);
});

function views(node: any): any[] {
  return node._kind === "TextView" ? [node] : node._children.flatMap(views);
}

test("inline images preserve selection and route gallery and menu events when ready", () => {
  const image = { status: "ready", path: "/tmp/data/p.png", alt: "p", src: "p.png" };
  const parts = [{ t: "md", text: "one two " }, { t: "image", image }, { t: "md", text: " three" }];
  const block = { type: "tree", nodes: [{ t: "inline", parts }] };
  const calls: string[] = [];
  const c = { t, selected: () => () => calls.push("select"), enlarge: (path: string) => calls.push(path),
    media: { view: () => null }, openLinkMenu: (_: any, pos: any, cx: any, src: any) => { calls.push(src.path); src.gallery(cx); } };
  const render = () => views(treeView("x", block, { id: "a", blocks: [block] }, c));
  const ready = render();
  assert.equal(ready.length, 1);
  const v = ready[0];
  assert.deepEqual(v._image_max_size, [[480, 480]]);
  const url = v._md.match(/\[!\[p\]\(data\/p.png\)\]\((herdr-image:\/\/[^)]+)\)/)[1];
  v._on.on_selection_change({});
  v._on.on_link_click(url, {});
  v._on.on_link_context_menu(url, { x: 1, y: 2 }, {});
  assert.deepEqual(calls, ["select", image.path, image.path, image.path]);
  for (image.status of ["loading", "error"]) assert.equal(render().length, 3);
});

test("Find reveals the active occurrence above the composer", () => {
  const shifts: number[] = [];
  const timeline = { scale: () => 2, pad: 100, viewH: 500, scrollBy: (d: number) => shifts.push(d) };
  const find = new FindBar({ timeline, selection: { root: { y: 20 } } });
  Object.assign(find, { open: true, searched: "hit", index: 1, pendingReveal: "a", result: { total: 2, matches: [{ id: "a", count: 2 }] } });
  const v = prose("x", "hit hit", null, null, null, find.marker("a"));
  assert.equal(v._reveal_range.length, 1);
  const [start, end, reveal] = v._reveal_range[0];
  assert.deepEqual([start, end], [4, 7]);
  reveal({ y: 820, height: 40 }, { notify() {} });
  assert.deepEqual(shifts, [-28]);
  find.pendingReveal = "a";
  const oversized = prose("y", "hit hit", null, null, null, find.marker("a"));
  oversized._reveal_range[0][2]({ y: 100, height: 900 }, { notify() {} });
  assert.deepEqual(shifts, [-28, 16]);
});

test("Kotlin script and source chips use the T3 rose palette independently of link ink", async () => {
  const { fileColor, fileGlyph, fenceGlyph } = await import("../../herdr-app/mods/chat/fileicons.js");
  for (const glyph of [fileGlyph("src/App.kt"), fileGlyph("build.gradle.kts"), fenceGlyph("kotlin")]) {
    assert.equal(glyph, "files/kotlin");
    assert.equal(fileColor(glyph, false), "#d32a61");
    assert.equal(fileColor(glyph, true), "#ff678d");
  }
  const view = prose("x", "[App.kt](herdr-file://src/App.kt)", null, null, null, null, { t });
  const chip = view._link_chip[0][0];
  assert.equal(chip.icon_color, "#ff678d");
  assert.notEqual(chip.icon_color, chip.color);
});
