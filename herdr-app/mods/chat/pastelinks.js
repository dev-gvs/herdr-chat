const entities = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
function decode(s) {
  return s.replace(/&(amp|lt|gt|quot|apos|nbsp|#\d+|#x[\da-f]+);/gi, (raw, name) => {
    if (name[0] !== "#") return entities[name.toLowerCase()];
    const n = Number(name.slice(1).replace(/^x/i, "0x"));
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : raw;
  });
}

// QuickJS has no DOM. Only restore links when every visible character agrees
// with the plain selection, so repeated labels and native line breaks survive.
export function pasteLinks(plain, html) {
  if (!html || html.length > 2_000_000 || !/<a\s/i.test(html) ||
      /<(?:script|style|pre|code)\b|\shidden\b|(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test(html)) return plain;
  let pos = 0, last = 0, result = "", href = null, start = -1;
  for (const [part] of html.matchAll(/<!--[\s\S]*?-->|<[^>]*>|[^<]+|</g)) {
    if (part[0] !== "<") {
      for (const ch of decode(part)) {
        if (/\s/.test(ch)) continue;
        while (pos < plain.length && /\s/.test(plain[pos])) pos++;
        if (!plain.startsWith(ch, pos)) return plain;
        if (href && start < 0) start = pos;
        pos += ch.length;
      }
    } else if (/^<a\s/i.test(part)) {
      if (href !== null) return plain;
      const match = /\shref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(part);
      href = decode(match?.[1] ?? match?.[2] ?? match?.[3] ?? "").trim();
      if (!/^(?:https?:\/\/[^/?#]+|mailto:.+)/i.test(href) || /[\s<>"\\\x00-\x1f]/.test(href)) href = "";
    } else if (/^<\/a\s*>/i.test(part)) {
      if (start >= 0 && href) {
        const label = plain.slice(start, pos);
        if (!/^(?:https?:\/\/|mailto:)/i.test(label)) {
          const dest = href.replace(/&/g, "&amp;").replace(/[()]/g, "\\$&");
          result += plain.slice(last, start) + "[" + label.replace(/[[\]\\]/g, "\\$&") + "](" + dest + ")";
          last = pos;
        }
      }
      href = null;
      start = -1;
    }
  }
  return href !== null || plain.slice(pos).trim() ? plain : result + plain.slice(last);
}
