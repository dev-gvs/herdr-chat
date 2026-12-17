import { appHome } from "herdr";
import { alpha, homeRel } from "./util.js";
import { FILE_SCHEME } from "./mdlinks.js";

const icon = name => `mods/chat/icons/${name}.svg`;

function fileIcon(url) {
  let path;
  try { path = decodeURIComponent(url.slice(FILE_SCHEME.length)); }
  catch { return icon("file-text"); }
  path = path.replace(/[:#]\d.*$|#L\d.*$/, "");
  if (/[\\/]$/.test(path)) return icon("folder");
  return icon(/\.(?:[cm]?[jt]sx?|py|rs|go|java|kt|c|cpp|h|rb|sh|css|html|swift)$/i.test(path) ? "code" : "file-text");
}

export function applyLinkChips(el, src, opts) {
  const t = opts?.t;
  if (!t || typeof el.link_chip !== "function") return el;
  const seen = new Set();
  if (src.includes(FILE_SCHEME)) {
    const style = { bg: alpha(t.foreground, 0.06), border: alpha(t.border, 0.7), color: t.foreground, icon_color: t.muted, radius: 5, px: 5 };
    for (const [url] of src.matchAll(/herdr-file:\/\/(?:[^\s()<>]|\([^()]*\))+/g)) {
      if (seen.has(url)) continue;
      seen.add(url);
      el.link_chip({ url, icon: fileIcon(url), ...style });
    }
    el.link_chip({ prefix: FILE_SCHEME, icon: icon("file-text"), ...style });
  }
  for (const [base, host] of src.matchAll(/https?:\/\/([\w.-]+)(?::\d+)?(?=[/?#\s)>]|$)/gi)) {
    if (seen.has(base)) continue;
    seen.add(base);
    const path = homeRel(opts.favicons?.[host.toLowerCase()], appHome());
    const style = { color: t.accent, px: 2, radius: 4, ...(path ? { icon: path } : { icon: icon("globe"), icon_color: t.dim }) };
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
