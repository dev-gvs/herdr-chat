import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

register("data:text/javascript," + encodeURIComponent(`
export async function resolve(name, context, next) {
  if (!["gpui-base", "gpui-kit", "herdr"].includes(name)) return next(name, context);
  const src = \`
    export class View {}
    function make() {
      return new Proxy({}, {
        get: (_, prop) => function(...args) {
          if (prop === "when" && args[0]) args[1](this);
          if (prop === "max_lines") globalThis.limits.push(args[0]);
          return this;
        }
      });
    }
    export const div=make, image=make, svg=make, h_flex=make, v_flex=make, TextView={markdown:make};
    export const Scrollbar={}, Input={}, InputState={}, Popover={}, Popup={}, Textarea={}, TextareaState={};
    export const appHome=make, settings=()=>({}), theme=make, window=make, pickFolder=make, exec=make;
    export const ScrollHandle={}, canvas=make, shared=make, setShared=make, readTextFile=make, run=make, hc=make;
  \`;
  return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(src) };
}
`));

const { proseStyle, userWhitespace, taskSource, taskToggle, clampLines } = await import("../../herdr-app/mods/chat/textstyle.js");
const t = { foreground: "#ffffff", muted: "#aaaaaa", border: "#333333" };

test("prose typography, table dividers and user code contrast", () => {
  const style = proseStyle(t);
  assert.deepEqual(Object.values(style.headings).map(h => [h.size, h.weight]),
    [[20,600], [18,600], [16,600], [14,600], [14,600], [14,600]]);
  assert.equal(style.headings[6].color, t.muted);
  assert.deepEqual(style.blockquote, { border_width: 2, border_color: "#ffffff59", pl: 12.8, color: "inherit" });
  assert.deepEqual(style.inline_code, { font_size: 11.9, radius: 4, px: 11.9 * .35, py: 11.9 * .1, border: "#00000000", bg: "#ffffff1a", color: t.foreground });
  assert.equal(proseStyle(t, { surface: "user" }).inline_code.bg, "#ffffff1a");
  assert.deepEqual(style.table, {
    scroll_x: true, outer_border: false, vertical_borders: false, row_border_color: "#33333399",
    header_bg: "transparent", header_color: "#ffffffe6", cell_px: 12, cell_py: 7.2, cell_max_w: 384, flush_outer_padding: true,
  });
  const prevWindow = (globalThis as any).window;
  try {
    (globalThis as any).window = { rem_size: () => 13 };
    const desktop = proseStyle(t);
    assert.equal(desktop.paragraph_gap, 10.4);
    assert.equal(desktop.blockquote.pl, 12.8);
    assert.equal(desktop.table.cell_py, 7.2);
    const scaled = proseStyle(t, { appearance: { ui: { size: 16.25 } } });
    assert.equal(scaled.paragraph_gap, 13);
    assert.equal(scaled.table.cell_py, 9);
  } finally {
    if (prevWindow === undefined) delete (globalThis as any).window;
    else (globalThis as any).window = prevWindow;
  }
});

test("user indentation outside fences", () => {
  const fence = "~~~js\n  hello\n~~~";
  assert.equal(userWhitespace("  start\n" + fence + "\n end"), "\xa0\xa0start\n" + fence + "\n\xa0end");
});

test("task overrides use the clicked marker in its chunk across renders", () => {
  const tasks = new Map();
  const text = "- [ ] first\n- [ ] second";
  const el = { on_task_toggle: (callback: Function) => callback };
  const click = taskToggle(el, text, tasks, "a");
  for (const checked of [true, false]) {
    click({ checked, marker_range: { start: 14, end: 17 } }, { notify() {} });
    assert.equal(taskSource(text, tasks.get("a")), checked ? "- [ ] first\n- [x] second" : text);
    assert.equal(taskSource(text, tasks.get("b")), text);
  }
  assert.deepEqual(taskToggle({}, text, tasks, "a"), {});
});

test("thoughts, citations and minimap use native line limits", async () => {
  const { thinking } = await import("../../herdr-app/mods/chat/cards.js");
  const { quoteCard } = await import("../../herdr-app/mods/chat/quote.js");
  const { Minimap } = await import("../../herdr-app/mods/chat/minimap.js");
  const limits: number[] = (globalThis as any).limits = [];
  const text = "**words** ".repeat(100);
  for (const streaming of [true, false]) thinking({ id: "a", streaming, text }, { t, expanded: new Set(), workFocus: new Map(), workOrder: [] });
  quoteCard("q", { text }, t, () => {});
  const map: any = new Minimap({}, null);
  Object.assign(map, { measure: () => true, list: [{ item: { text }, answer: text }], active: 0, hovered: true });
  map.view(t, { gutter: 60, viewH: 800 });
  assert.deepEqual(limits, [4, 1, 2, 3]);
  assert.equal(clampLines({}, 2, () => "short"), "short");
});
