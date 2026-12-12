// Images in an answer (protocol.md "v3.12 (fork): images in answers", visual-v2.md §3):
// an `images` block is a row of the markdown images one paragraph held, and a
// `tree` block (mdtree.js) places them in a sentence, a list, a quote or a
// table; each is drawn from the file the host resolved it to. Sizes, frames and
// states follow T3 Code's ChatMarkdownMedia: at most 30rem (480 px) wide and
// high, never enlarged, a rounded hairline border; an `<img>`'s width/height
// bound it. A paragraph that is one image alone (`standalone`) holds a 16:9
// frame while it loads and shows "Image unavailable" in that frame; any other
// image shows nothing while it loads and a small pill when it fails. A click on
// "Image unavailable" asks the host to fetch it again. A click on an image opens
// the viewer with the answer's other images as a gallery (T3 Code's
// markdownImageGallery): a linked image whose link is an image is in it with the
// link's image, another linked image opens its link. A right press opens the
// image's menu (mediamenu.js).

import { div, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { appHome, exec } from "herdr";
import { alpha, homeRel, icon } from "./util.js";
import { PLATFORM } from "./platform.js";

const MAX = 480; // T3 Code's 30rem

// The box an image is drawn in: T3 Code's `h-auto w-auto object-contain max-w-[min(100%,30rem)] max-h-[30rem]`,
// with authoredImageSizeStyle for an `<img>`'s width/height. `natural`: its pixel size, null when unknown.
export function imageBox(im, natural, colW) {
  const room = Math.max(40, Math.min(colW, MAX));
  const aw = im.width > 0 ? im.width : null, ah = im.height > 0 ? im.height : null;
  if (aw && ah) {
    const w = Math.min(aw, room, (MAX * aw) / ah);
    return { w: Math.round(w), h: Math.round((w * ah) / aw) };
  }
  const maxW = aw ? Math.min(room, aw) : room;
  const maxH = ah ? Math.min(MAX, ah) : MAX;
  if (!natural) return frameBox(im, colW);
  const k = Math.min(1, maxW / natural.w, maxH / natural.h);
  return { w: Math.max(1, Math.round(natural.w * k)), h: Math.max(1, Math.round(natural.h * k)) };
}

// The loading or unavailable frame: `aspect-video w-full`, as wide as the image may be.
export function frameBox(im, colW) {
  const room = Math.max(40, Math.min(colW, MAX));
  if (im.width > 0 && im.height > 0) return imageBox(im, null, colW);
  const w = im.width > 0 ? Math.min(room, im.width) : room;
  return { w: Math.round(w), h: Math.round((w * 9) / 16) };
}

// What an image's file is: its size from the host, else an SVG's own (read by the mod).
function natural(f, c) {
  if (f.size) return f.size;
  return /\.svg$/i.test(f.path ?? "") ? c.svgSize(f.path) : null;
}

const label = (im) => ["Image unavailable", im.alt].filter(Boolean).join(" · ");
const drawable = (f) => f?.status === "ready" && f.path && homeRel(f.path, appHome());

// A link to an image, by its extension (T3 Code's mediaKindFromPath).
export const isImageLink = (href) => /\.(png|jpe?g|jfif|gif|webp|bmp|svg|avif|heic|heif|tiff?|ico)$/i.test((href ?? "").replace(/[?#].*$/, ""));

// Every image of a block, in reading order: an `images` block's, a `tree` block's (mdtree.js) wherever they sit.
export function blockImages(b) {
  if (b.type === "images") return b.images ?? [];
  if (b.type !== "tree") return [];
  const out = [];
  const parts = (ps) => { for (const p of ps ?? []) if (p.t === "image") out.push(p.image); };
  const walk = (ns) => {
    for (const n of ns ?? []) {
      if (n.t === "images") out.push(...n.images);
      else if (n.t === "inline") parts(n.parts);
      else if (n.t === "list") for (const i of n.items) walk(i.nodes);
      else if (n.t === "quote") walk(n.nodes);
      else if (n.t === "table") for (const r of [n.head, ...n.rows]) for (const cell of r) parts(cell);
    }
  };
  walk(b.nodes);
  return out;
}

// What the image's menu acts on (mediamenu.js): the drawn file, and the file or address it names.
export function mediaSource(im, file, cwd) {
  const link = file !== im;
  return {
    name: im.alt?.trim() || "image", path: drawable(file) ? file.path : null, cwd,
    ...(link ? { url: im.href } : im.file ? { file: im.file } : im.url ? { url: im.url } : {}),
  };
}

// The images the viewer pages through, in order (T3 Code's markdownImageGallery): each drawn image, a
// linked one only when its link is an image (then the link's own, once the host has it), as
// {im, path, size, name, source}.
export function gallery(it, cwd = null) {
  const out = [];
  for (const im of (it.blocks ?? []).flatMap(blockImages)) {
    if (im.href && !isImageLink(im.href)) continue;
    const file = im.href && drawable(im.target) ? im.target : im;
    if (!drawable(file)) continue;
    out.push({ im, path: file.path, size: file.size ?? null, name: im.alt?.trim() || "image", source: mediaSource(im, file, cwd) });
  }
  return out;
}

function openLink(url) {
  if (/^https?:\/\//i.test(url)) void exec(PLATFORM.mac ? "open" : "xdg-open", [url]).catch(() => {});
}

// One image. `standalone`: the only thing in its paragraph (a 16:9 frame while it loads, "Image
// unavailable" in it); else nothing while it loads and a pill when it fails.
export function imageCell(id, im, standalone, it, c) {
  const t = c.t;
  const frame = alpha(t.border, 0.4);
  const tip = im.title || im.href || (/^data:/i.test(im.src) ? im.alt || "image" : im.src);
  const menu = (el) => el.on_mouse_down("right", (e, cx) => c.media.show(im, e, mediaSource(im, im, c.cwd), cx));
  const wrap = (el) => div().relative().flex_none().child(el).children([c.media.view(im, t)].filter(Boolean));
  if (drawable(im)) {
    const box = imageBox(im, natural(im, c), c.colW);
    return wrap(menu(div().id(id).w(box.w).h(box.h).rounded(8).overflow_hidden().border_1().border_color(frame)
      .cursor_pointer().tooltip(tip)
      .on_click((_e, cx) => {
        if (im.href && !isImageLink(im.href)) return openLink(im.href);
        const all = gallery(it, c.cwd);
        const at = all.findIndex((g) => g.im === im);
        if (at < 0) return;
        const g = all[at];
        c.enlarge(g.path, natural(g, c), cx, { items: all.map((x) => ({ ...x, size: natural(x, c) })), index: at });
      })
      .child(image(homeRel(im.path, appHome())).size_full())));
  }
  const failed = im.status !== "loading";
  const retry = (el) => el.cursor_pointer().on_click((_e, cx) => c.media.retry?.(it.id, cx));
  const why = im.error ? `${tip} · ${im.error} · click to try again` : tip;
  if (!standalone) {
    if (!failed) return null;
    return wrap(menu(retry(h_flex().id(id).gap(6).items_center().px(8).py(4).rounded(6).border_1().border_color(frame)
      .bg(alpha(t.muted, 0.1)).text_size(12).text_color(t.muted).tooltip(why)
      .child(icon("alert", 13)).child(div().max_w(MAX).truncate().child(label(im))))));
  }
  const box = frameBox(im, c.colW);
  return wrap(menu(div().id(id).w(box.w).h(box.h).rounded(8).overflow_hidden().border_1().border_color(frame)
    .bg(alpha(t.muted, 0.15)).flex().items_center().justify_center().p(8)
    .when(failed, (e) => retry(e.tooltip(why))
      .child(h_flex().gap(6).items_center().text_size(12).text_color(t.muted).child(icon("alert", 13)).child(div().min_w(0).truncate().child(label(im)))))));
}

// A run of images in a wrapping row (an `images` block, or the same node in a tree).
export function imagesRow(key, b, it, c) {
  const cells = b.images.map((im, k) => imageCell(`mdimg-${key}-${k}`, im, b.standalone, it, c)).filter(Boolean);
  return h_flex().flex_wrap().gap(6).items_start().children(cells);
}
