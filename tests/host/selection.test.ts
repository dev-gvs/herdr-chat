import { describe, it } from "node:test";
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
  if (name === "herdr") return "export const appHome = () => '/tmp'; export const settings = () => ({}); export const readTextFile = async () => ''; export const window = () => ({});";
  const el = "const mk = () => new Proxy({}, { get: (_t, p) => () => mk() });";
  return name === "gpui-kit"
    ? el + "export const div = mk; export const image = mk; export const svg = mk;"
    : el + "export const v_flex = mk; export const h_flex = mk; export const Popover = { new: mk }; export const TextareaState = { new: mk }; export const Textarea = { new: mk }; export const TextView = { markdown: mk };";
}
`;

register("data:text/javascript," + encodeURIComponent(loader));

const { resolveToolbarPosition, SelectionBar } = await import("../../herdr-app/mods/chat/selection.js");

describe("selection toolbar placement", () => {
  const bounds = { left: 0, top: 0, right: 800, bottom: 500 };
  const size = { width: 200, height: 36 };

  it("places the bar above the first line of a multi-line selection", () => {
    const pos = resolveToolbarPosition({ bounds, selection: { top: 120, bottom: 260 }, anchorLeft: 40, size });
    assert.deepEqual(pos, { x: 40, y: 78 });
  });

  it("flips below the last line when the first line is too close to the top", () => {
    const pos = resolveToolbarPosition({ bounds, selection: { top: 20, bottom: 160 }, anchorLeft: 40, size });
    assert.deepEqual(pos, { x: 40, y: 166 });
  });

  it("pins to the top margin when a tall selection fills the viewport", () => {
    const pos = resolveToolbarPosition({ bounds, selection: { top: 10, bottom: 490 }, anchorLeft: 40, size });
    assert.deepEqual(pos, { x: 40, y: 8 });
  });

  it("clamps horizontal placement inside narrow lanes", () => {
    const pos = resolveToolbarPosition({ bounds: { left: 0, top: 0, right: 240, bottom: 500 }, selection: { top: 120, bottom: 150 }, anchorLeft: 100, size });
    assert.deepEqual(pos, { x: 32, y: 78 });
  });

  it("uses native selection bounds when present and falls back to position on older builds", () => {
    const view = {
      timeline: { offsets: new Map([["a1", 100]]), top: 0, viewH: 500 },
      overlayH: () => 80,
      modalOpen: () => false,
      store: { get: () => ({ id: "a1", text: "line one\nline two\nline three" }) },
    };
    const bar = new SelectionBar(view);
    bar.root = { x: 10, y: 20, width: 800, height: 600 };

    // With native bounds (multi-line): top and bottom span the whole selection.
    bar.changed("a1", "v1", {
      text: "line one\nline two",
      position: { x: 150, y: 210 },
      bounds: { x: 50, y: 120, width: 200, height: 90 },
    });
    assert.deepEqual(bar.rect(), { left: 40, top: 100, bottom: 190, width: 200, height: 90 });

    // Without native bounds (older herdr-app): falls back to pointer endpoint.
    bar.changed("a1", "v1", {
      text: "line one",
      position: { x: 150, y: 210 },
    });
    assert.deepEqual(bar.rect(), { left: 140, top: 179, bottom: 201, width: 1, height: 22 });

    // Across multiple TextView chunks (paragraphs) in one answer: combines bounds and text.
    bar.changed("a1", "v1", {
      text: "line one",
      bounds: { x: 50, y: 120, width: 200, height: 22 },
    });
    bar.changed("a1", "v2", {
      text: "line two",
      bounds: { x: 50, y: 156, width: 180, height: 22 },
    });
    assert.deepEqual(bar.rect(), { left: 40, top: 100, bottom: 158, width: 200, height: 58 });
    assert.equal(bar.sel?.text, "line one\n\nline two");
  });
});
