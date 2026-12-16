import { alpha } from "./util.js";

export function passageRange(source, text) {
  if (!text?.trim()) return null;
  const exact = source.indexOf(text);
  if (exact >= 0) return { start: exact, end: exact + text.length };
  const words = text.trim().split(/\s+/);
  const tokens = [...source.matchAll(/\S+/g)];
  const flat = tokens.map(m => m[0]).join(" ");
  const query = words.join(" ");
  const at = flat.indexOf(query);
  if (at < 0) return null;
  let offset = 0, start;
  for (const m of tokens) {
    const end = offset + m[0].length;
    if (start == null && at < end) start = m.index + at - offset;
    if (at + query.length <= end) return { start, end: m.index + at + query.length - offset };
    offset = end + 1;
  }
  return null;
}

export function sourceTint(view, id, pulse, accent, now = Date.now()) {
  const editor = view.chipPopover?.open;
  const cite = editor?.kind === "comment" && view.quotes.cited.get(editor.token);
  if (cite?.messageId === id) return { text: cite.text, color: alpha(accent, 0.23) };
  if (pulse?.id !== id || now >= pulse.until) return null;
  const left = pulse.until - now;
  const fade = Math.min(1, left / 450);
  return { text: pulse.text, color: alpha(accent, fade * (0.36 + 0.09 * Math.cos(left / 95))) };
}

export function positionFraction(text, at) {
  if (!at || !text) return 0;
  const lines = s => s.split("\n").reduce((n, line) => n + Math.max(1, Math.ceil(line.length / 80)), 0);
  const prefix = text.slice(0, at);
  return (lines(prefix) - 1 + (prefix.length - prefix.lastIndexOf("\n") - 1) % 80 / 80) / lines(text);
}
