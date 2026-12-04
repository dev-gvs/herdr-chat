// Images in an answer (protocol.md "v3.12 (fork): images in answers", visual-v2.md §3):
// an `images` block is a row of the markdown images one paragraph held, each
// drawn from the file the host resolved it to. Sizes, frames and states follow
// T3 Code's ChatMarkdownMedia: at most 30rem (480 px) wide and high, never
// enlarged, a rounded hairline border; an `<img>`'s width/height bound it. A
// paragraph that is one image alone (`standalone`) holds a 16:9 frame while it
// loads and shows "Image unavailable" in that frame; one of several shows
// nothing while it loads and a small pill when it fails. A click opens the
// viewer with the answer's other images as a gallery; a linked image opens its
// link instead.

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
function natural(im, c) {
  if (im.size) return im.size;
  return /\.svg$/i.test(im.path ?? "") ? c.svgSize(im.path) : null;
}

const label = (im) => ["Image unavailable", im.alt].filter(Boolean).join(" · ");

// The images of an answer the viewer pages through: the drawn ones, in order, not those in a link.
export function gallery(it) {
  return (it.blocks ?? []).flatMap((b) => (b.type === "images" ? b.images : []))
    .filter((im) => im.status === "ready" && im.path && !im.href && homeRel(im.path, appHome()));
}

function openLink(url) {
  if (/^https?:\/\//i.test(url)) void exec(PLATFORM.mac ? "open" : "xdg-open", [url]).catch(() => {});
}

// One `images` block: its images in a wrapping row.
export function imagesRow(key, b, it, c) {
  const t = c.t;
  const frame = alpha(t.border, 0.4);
  const cells = b.images.map((im, k) => {
    const id = `mdimg-${key}-${k}`;
    const tip = im.title || im.href || (/^data:/i.test(im.src) ? im.alt || "image" : im.src);
    if (im.status === "ready" && homeRel(im.path, appHome())) {
      const box = imageBox(im, natural(im, c), c.colW);
      const all = gallery(it);
      const at = all.findIndex((g) => g.path === im.path);
      return div().id(id).flex_none().w(box.w).h(box.h).rounded(8).overflow_hidden().border_1().border_color(frame)
        .cursor_pointer().tooltip(tip)
        .on_click((_e, cx) => {
          if (im.href) return openLink(im.href);
          c.enlarge(im.path, natural(im, c), cx, { items: all.map((g) => ({ path: g.path, size: natural(g, c), name: g.alt.trim() || "image" })), index: Math.max(0, at) });
        })
        .child(image(homeRel(im.path, appHome())).size_full());
    }
    const failed = im.status !== "loading";
    if (!b.standalone) {
      if (!failed) return null;
      return h_flex().id(id).flex_none().gap(6).items_center().px(8).py(4).rounded(6).border_1().border_color(frame)
        .bg(alpha(t.muted, 0.1)).text_size(12).text_color(t.muted).tooltip(im.error ? `${tip} · ${im.error}` : tip)
        .child(icon("alert", 13)).child(div().max_w(MAX).truncate().child(label(im)));
    }
    const box = frameBox(im, c.colW);
    return div().id(id).flex_none().w(box.w).h(box.h).rounded(8).overflow_hidden().border_1().border_color(frame)
      .bg(alpha(t.muted, 0.15)).flex().items_center().justify_center().p(8)
      .when(failed, (e) => e.tooltip(im.error ? `${tip} · ${im.error}` : tip)
        .child(h_flex().gap(6).items_center().text_size(12).text_color(t.muted).child(icon("alert", 13)).child(div().min_w(0).truncate().child(label(im)))));
  }).filter(Boolean);
  return h_flex().flex_wrap().gap(6).items_start().children(cells);
}
