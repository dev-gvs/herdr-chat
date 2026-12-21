export function messageSurface(t) {
  if (t.message) return t.message;
  if (![t.raised, t.foreground].every((color) => /^#[\da-f]{6}([\da-f]{2})?$/i.test(color))) return t.raised;
  return "#" + [1, 3, 5].map((i) => {
    const channel = (color) => parseInt(color.slice(i, i + 2), 16);
    return Math.round(channel(t.raised) * .94 + channel(t.foreground) * .06).toString(16).padStart(2, "0");
  }).join("");
}

export function corners(el, radius, above, below) {
  el = el.rounded(radius);
  if (above) el = el.rounded_tr(6);
  if (below) el = el.rounded_br(6);
  return el;
}

export const imageCount = (it) => it.imagePaths?.length ? 0 : it.images ?? 0;

export function fileList(files, expanded) {
  if (files.length <= 4) return { visible: files, label: "" };
  return expanded ? { visible: files, label: "Show less" }
    : { visible: files.slice(0, 3), label: `Show ${files.length - 3} more` };
}

export function collageRows(count, width) {
  const half = (width - 1) / 2;
  if (count === 3) {
    const left = (width - 1) * .6;
    return [[[left, 192], [width - 1 - left, 95.5]]];
  }
  const height = count === 2 ? 192 : 96;
  return Array.from({ length: Math.ceil(count / 2) }, (_, i) =>
    i * 2 + 1 === count ? [[width, height]] : [[half, height], [half, height]]);
}
