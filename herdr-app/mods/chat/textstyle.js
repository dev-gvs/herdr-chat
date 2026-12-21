import { alpha } from "./util.js";
import { remPx } from "./appearance.js";

export function proseStyle(t, { surface = "assistant", appearance = /** @type {any} */ (undefined) } = {}) {
  const size = appearance?.prose?.size ?? 14;
  const rem = remPx(appearance);
  const ink = surface === "user" || appearance?.contrast ? t.foreground : alpha(t.foreground, .9);
  const scale = n => Math.round(n * size / 14 * 2) / 2;
  return {
    paragraph_gap: .65 * rem,
    headings: {
      1: { size: scale(20), weight: 600, color: t.foreground },
      2: { size: scale(18), weight: 600, color: t.foreground },
      3: { size: scale(16), weight: 600, color: t.foreground },
      4: { size: scale(14), weight: 600, color: t.foreground },
      5: { size: scale(14), weight: 600, color: t.foreground },
      6: { size: scale(14), weight: 600, color: t.muted },
    },
    inline_code: {
      font_size: size * 0.85, radius: 4, px: size * 0.85 * 0.35, py: size * 0.85 * 0.1, border: "#00000000",
      bg: t.inline_code ?? alpha(t.foreground, 0.10), color: t.inline_code_foreground ?? t.foreground,
    },
    blockquote: { border_width: 2, border_color: alpha(t.foreground, 0.35), pl: .8 * rem, color: "inherit" },
    border: alpha(t.muted, 0.35),
    list_marker: { color: ink },
    link: t.info ?? t.accent, link_underline: "hover",
    table: {
      scroll_x: true, outer_border: false, vertical_borders: false,
      row_border_color: alpha(t.border, 0.6), header_bg: "transparent", header_color: ink,
      cell_px: .75 * rem, cell_py: .45 * rem, cell_max_w: 24 * rem, flush_outer_padding: true,
    },
  };
}

export function userWhitespace(text) {
  let fence;
  return text.split("\n").map(line => {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (marker && marker[1].startsWith(fence) && !marker[2].trim()) fence = null;
    } else if (marker) fence = marker[1];
    else return line.replace(/^ +(?=\S)/, spaces => "\u00a0".repeat(spaces.length));
    return line;
  }).join("\n");
}

export function clampLines(el, lines, fallback) {
  return typeof el.max_lines === "function" ? el.max_lines(lines) : fallback();
}

export function taskSource(text, overrides) {
  if (!overrides) return text;
  return text.replace(/\[[ xX]\]/g, (marker, start) =>
    overrides.has(start) ? (overrides.get(start) ? "[x]" : "[ ]") : marker);
}

export function taskToggle(el, text, tasks, key) {
  if (!tasks || typeof el.on_task_toggle !== "function") return el;
  return el.on_task_toggle(({ checked, marker_range }, cx) => {
    const start = marker_range.start;
    if (!/^\[[ xX]\]/.test(text.slice(start))) return;
    if (!tasks.has(key)) tasks.set(key, new Map());
    tasks.get(key).set(start, checked);
    cx.notify();
  });
}
