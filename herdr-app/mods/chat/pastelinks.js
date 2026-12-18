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

// Clipboard fragments may include unrelated page markup. Require agreement with
// the plain selection after stripping generated bullets and layout whitespace.
export function pasteMarkdown(plain, html) {
  if (!html || html.length > 2_000_000 || /<(?:script|style|table|iframe|object|svg)\b|\shidden\b|display\s*:\s*none|visibility\s*:\s*hidden/i.test(html)) return plain;
  if (!/<(?:strong|b|em|i|del|s|strike|code|pre|blockquote|hr|ol|ul|h[1-6])\b/i.test(html)) return pasteLinks(plain, html);
  const stack = [], lists = [];
  const marks = { strong: "**", b: "**", i: "*", em: "*", s: "~~", del: "~~", strike: "~~", code: "`" };
  let out = "", visible = "", pre = false, quote = 0;
  const line = () => { if (out && !out.endsWith("\n")) out += "\n"; };
  const append = text => {
    if ((!out || out.endsWith("\n")) && quote) out += "> ".repeat(quote);
    out += text;
  };
  for (const [part] of html.matchAll(/<!--[\s\S]*?-->|<[^>]*>|[^<]+|</g)) {
    if (part[0] !== "<") {
      const text = decode(part);
      visible += text;
      if (!pre && !text.trim() && (!out || out.endsWith("\n"))) continue;
      append(pre ? text : text.replace(/\s+/g, " "));
      continue;
    }
    const tag = /^<(\/?)([a-z0-9]+)\b/i.exec(part);
    if (!tag) continue;
    const [, close, name] = tag, k = name.toLowerCase();
    if (pre && k !== "pre") { if (k === "br") line(); continue; }
    if (k === "br") { line(); continue; }
    if (k === "hr") { line(); append("---\n"); continue; }
    if (!Object.hasOwn(marks, k) && !/^(a|p|div|blockquote|pre|ol|ul|li|h[1-6])$/.test(k)) continue;
    if (close) {
      const frame = stack.pop();
      if (frame?.k !== k) return plain;
      if (frame.end) out += frame.end;
      else line();
      if (k === "pre") { pre = false; line(); append("```\n"); }
      if (k === "blockquote") quote--;
      if (k === "ul" || k === "ol") lists.pop();
      continue;
    }
    if (stack.length > 64) return plain;
    let end = marks[k] || "";
    if (end) append(end);
    else if (k === "a") {
      const url = decode(/\shref\s*=\s*["']([^"']+)["']/i.exec(part)?.[1] || "");
      if (!/^(https?:\/\/|mailto:)/i.test(url) || /[\s<>\\\x00-\x1f]/.test(url)) return plain;
      append("[");
      end = "](" + url.replace(/[()]/g, "\\$&") + ")";
    } else {
      if (!(k === "p" && stack.at(-1)?.k === "li" && /[-.] $/.test(out))) line();
      if (k === "blockquote") quote++;
      if (k === "ol" || k === "ul") lists.push({ ordered: k === "ol", n: Number(/\bstart=["']?(\d+)/i.exec(part)?.[1] || 1) });
      if (k === "li") {
        const list = lists.at(-1);
        if (!list) return plain;
        append("    ".repeat(lists.length - 1) + (list.ordered ? list.n++ + ". " : "- "));
      }
      if (k === "pre") { pre = true; append("```\n"); }
      if (/^h\d$/.test(k)) append("#".repeat(+k[1]) + " ");
    }
    stack.push({ k, end });
  }
  const compact = s => s.replace(/\s/g, "");
  const bare = plain.replace(/^[ \t]*(?:[•◦▪*+-]|\d+[.)])\s+/gm, "");
  if (stack.length || (compact(visible) !== compact(plain) && compact(visible) !== compact(bare))) return plain;
  return out.trimEnd() || plain;
}
