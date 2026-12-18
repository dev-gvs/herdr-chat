import { appHome } from "herdr";
import { homeRel } from "./util.js";
import { FILE_SCHEME } from "./mdlinks.js";

const icon = name => `mods/chat/icons/${name}.svg`;

function isDarkTheme(t) {
  const hex = /^#([0-9a-f]{6})/i.exec(t?.background ?? "")?.[1];
  if (!hex) return true;
  const r = parseInt(hex.slice(0, 2), 16), g = parseInt(hex.slice(2, 4), 16), b = parseInt(hex.slice(4, 6), 16);
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) < 128;
}

function fileTarget(url) {
  let path;
  try { path = decodeURIComponent(url.slice(FILE_SCHEME.length)); }
  catch { return ""; }
  return path.replace(/[:#]\d.*$|#L\d.*$/, "");
}

function fileIcon(path) {
  if (/[\\/]$/.test(path)) return icon("folder");
  return icon(/\.(?:[cm]?[jt]sx?|py|rs|go|java|kt|c|cpp|h|rb|sh|css|html|swift)$/i.test(path) ? "code" : "file-text");
}

// T3 Code ContextChip (ContextChip.tsx + contextChipAccents.ts): inline-level, no background box or
// border, font-medium, 1em icon with 0.2em gap, teal-cyan `mention` ink (and icon-only red for PDFs).
export function applyLinkChips(el, src, opts) {
  const t = opts?.t;
  if (!t || typeof el.link_chip !== "function") return el;
  const dark = isDarkTheme(t);
  const size = opts.appearance?.prose?.size ?? 14;
  if (src.includes("herdr-note://")) el.link_chip({ prefix: "herdr-note://", color: t.accent, weight: 600, font_size: size * 11 / 14, min_width: size * 16 / 14, px: 0, radius: 4, gap: 0, underline_hover: false });
  const mentionInk = dark ? "#3db6cf" : "#007890";
  const pdfInk = dark ? "#f2716c" : "#b33738";
  const seen = new Set();
  if (src.includes(FILE_SCHEME)) {
    const baseStyle = { color: mentionInk, icon_color: mentionInk, weight: 500, gap: Math.round(size * 0.2), icon_size: size, px: 0, radius: 0, underline_hover: true };
    const pdfStyle = { color: t.foreground, icon_color: pdfInk, weight: 500, gap: Math.round(size * 0.2), icon_size: size, px: 0, radius: 0, underline_hover: true };
    for (const [url] of src.matchAll(/herdr-file:\/\/(?:[^\s()<>]|\([^()]*\))+/g)) {
      if (seen.has(url)) continue;
      seen.add(url);
      const path = fileTarget(url);
      const style = /\.pdf$/i.test(path) ? pdfStyle : baseStyle;
      el.link_chip({ url, icon: fileIcon(path), ...style });
    }
    el.link_chip({ prefix: FILE_SCHEME, icon: icon("file-text"), ...baseStyle });
  }
  for (const [base, host] of src.matchAll(/https?:\/\/([\w.-]+)(?::\d+)?(?=[/?#\s)>]|$)/gi)) {
    if (seen.has(base)) continue;
    seen.add(base);
    const path = homeRel(opts.favicons?.[host.toLowerCase()], appHome());
    const style = { color: t.accent, gap: Math.round(size * 0.2), icon_size: size, px: 0, radius: 0, underline_hover: true, ...(path ? { icon: path } : { icon: icon("globe"), icon_color: t.accent }) };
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
