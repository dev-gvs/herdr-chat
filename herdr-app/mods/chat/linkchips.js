import { appHome, settings } from "herdr";
import { homeRel } from "./util.js";
import { chipInk } from "./chipcolors.js";
import { fileColor, fileGlyph } from "./fileicons.js";
import { FILE_SCHEME } from "./mdlinks.js";

const icon = name => `mods/chat/icons/${name}.svg`;

function fileTarget(url) {
  let path;
  try { path = decodeURIComponent(url.slice(FILE_SCHEME.length)); }
  catch { return ""; }
  return path.replace(/[:#]\d.*$|#L\d.*$/, "");
}

export function applyLinkChips(el, src, opts) {
  const t = opts?.t;
  if (!t || typeof el.link_chip !== "function") return el;
  const size = opts.appearance?.prose?.size ?? 14;
  if (src.includes("herdr-note://")) el.link_chip({ prefix: "herdr-note://", color: t.accent, weight: 600, font_size: size * 11 / 14, min_width: size * 16 / 14, px: 0, radius: 4, gap: 0, underline_hover: false });
  const seen = new Set();
  if (src.includes(FILE_SCHEME)) {
    const user = opts.surface === "user";
    const baseStyle = { weight: 500, gap: size * .2, icon_size: size, px: 0, radius: 0, underline_hover: true };
    for (const [url] of src.matchAll(/herdr-file:\/\/(?:[^\s()<>]|\([^()]*\))+/g)) {
      if (seen.has(url)) continue;
      seen.add(url);
      const path = fileTarget(url);
      const glyph = fileGlyph(path);
      const app = /([^/]+)\.app\/?$/i.exec(path)?.[1];
      const artwork = app && homeRel(opts.desktopIcons?.get(app), appHome());
      const ink = chipInk(t, glyph, user);
      const color = /\/(pdf|word|spreadsheet|slides|epub)$/.test(glyph) ? null : fileColor(glyph, settings()?.dark !== false);
      el.link_chip({ url, icon: artwork || icon(glyph), ...baseStyle, ...ink, icon_color: color ?? ink.icon_color });
    }
    el.link_chip({ prefix: FILE_SCHEME, icon: icon("file-text"), ...baseStyle, ...chipInk(t, "", user) });
  }
  for (const [base, host] of src.matchAll(/https?:\/\/([\w.-]+)(?::\d+)?(?=[/?#\s)>]|$)/gi)) {
    if (seen.has(base)) continue;
    seen.add(base);
    const path = homeRel(opts.favicons?.[host.toLowerCase()], appHome());
    const style = { color: t.info ?? t.accent, gap: size * .2, icon_size: 14, px: 0, radius: 0, underline_hover: true, ...(path ? { icon: path } : { icon: icon("globe"), icon_color: t.info ?? t.accent }) };
    el.link_chip({ prefix: base + "/", ...style });
    el.link_chip({ url: base, ...style });
  }
  return el;
}

export const IMAGE_SCHEME = "herdr-image://";

export function inlineMarkdown(key, parts, linkify) {
  const images = new Map();
  let text = "";
  for (const p of parts) {
    if (p.t !== "image") {
      text += p.t === "br" ? "  \n" : linkify(p.text);
      continue;
    }
    const im = p.image;
    const path = im.status === "ready" && homeRel(im.path, appHome());
    if (!path || path.split("/").includes("..") || /[<>\r\n]/.test(path)) return null;
    const url = IMAGE_SCHEME + encodeURIComponent(key + ":" + images.size);
    images.set(url, im);
    const alt = (im.alt ?? "").replace(/[\\[\]]/g, "\\$&");
    text += `[![${alt}](${path.includes(" ") ? "<" + path + ">" : path})](${url})`;
  }
  return { text, images };
}
