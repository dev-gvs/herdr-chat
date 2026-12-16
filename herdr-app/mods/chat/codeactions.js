import { run } from "herdr";
import { PLATFORM } from "./platform.js";

const wraps = new Map(); // "<owner>|<block key>" → wrapped

export function clearWraps(owner) {
  for (const key of pages.keys()) if (key.startsWith(`${owner}|`)) pages.delete(key);
  for (const key of wraps.keys()) if (key.startsWith(`${owner}|`)) wraps.delete(key);
}

export const wrapKey = (owner, key) => `${owner ?? ""}|${key}`;
export const isWrapped = (owner, key) => wraps.get(wrapKey(owner, key)) ?? (globalThis.localStorage?.getItem("herdr-chat.codeWrap") !== "false");
export function toggleWrap(owner, key) {
  const k = wrapKey(owner, key);
  const next = !isWrapped(owner, key);
  wraps.set(k, next);
  globalThis.localStorage?.setItem("herdr-chat.codeWrap", String(next));
  return wraps.get(k);
}

export function wrapRows(texts, cols) {
  const rows = [];
  const w = Math.max(1, Math.floor(cols));
  texts.forEach((s, r) => {
    let pos = 0;
    while (s.length - pos > w) {
      const window = s.slice(pos, pos + w);
      const space = window.lastIndexOf(" ");
      let len = space > 0 ? space + 1 : w;
      if (/[\uD800-\uDBFF]/.test(s[pos + len - 1]) && /[\uDC00-\uDFFF]/.test(s[pos + len])) {
        len += len === 1 ? 1 : -1;
        if (pos + len === s.length) break;
      }
      rows.push({ r, c0: pos, len, last: false });
      pos += len;
    }
    rows.push({ r, c0: pos, len: s.length - pos, last: true });
  });
  return rows;
}

export function sliceSpans(list, from, to) {
  const out = [];
  let at = 0;
  for (const s of list ?? []) {
    const text = s.text ?? "";
    const a = Math.max(from, at), b = Math.min(to, at + text.length);
    if (b > a) out.push({ ...s, text: text.slice(a - at, b - at) });
    at += text.length;
    if (at >= to) break;
  }
  return out;
}

const SHELLS = { sh: "sh", bash: "bash", zsh: "zsh", fish: "fish", shell: "", powershell: "pwsh", pwsh: "pwsh" };

export function runnableCommand(lang, code, open) {
  const l = (lang ?? "").toLowerCase();
  if (open || !Object.hasOwn(SHELLS, l)) return null;
  if (PLATFORM.win && SHELLS[l] !== "pwsh") return null;
  const source = (code ?? "").replace(/\r\n/g, "\n");
  const command = source.trim();
  if (!command || command.endsWith("\\")) return null;
  // Invisible characters can make the displayed command differ from the executed command.
  if (/[\p{Cc}\p{Cf}]/u.test(source.replace(/\n$/, ""))) return null;
  return command;
}

const SCRIPT = 'printf "\\033[2m$ %s\\033[0m\\n" "$2"; sh_="${1:-${SHELL:-sh}}"; '
  + '"$sh_" -c "$2"; '
  + 'printf "\\n\\033[2m[exit %s]\\033[0m\\n" "$?"; exec "${SHELL:-sh}" -i';

export function runArgv(lang, command) {
  const shell = SHELLS[(lang ?? "").toLowerCase()] ?? "";
  if (PLATFORM.win) return ["powershell.exe", "-NoExit", "-Command", command];
  return ["/bin/sh", "-c", SCRIPT, "herdr-chat-run", shell, command];
}

export function runInTerminal(lang, command, folder) {
  const argv = runArgv(lang, command);
  const args = folder ? { argv, folder } : { argv };
  try {
    run("terminal.open", { ...args, place: "down" });
    return null;
  } catch {
    try {
      run("terminal.open", { ...args, place: "tab" });
      return null;
    } catch (e) {
      return String(e?.message ?? e);
    }
  }
}

export function maskMarkdownFrontmatter(text, marks = null) {
  let offset = 0;
  const masked = text.replace(/^\uFEFF?(---|\+\+\+)[ \t]*(?:\r\n|[\r\n])(?:[\s\S]*?(?:\r\n|[\r\n]))??(\1|\.\.\.)[ \t]*(?=[\r\n]|$)/,
    (block, start, end) => {
      if (start === "+++" && end !== start) return block;
      offset = block.length;
      return block.replace(/[^\r\n]/g, " ");
    });
  if (!marks) return masked;
  marks.skip(text.slice(0, offset));
  return masked.slice(0, offset) + marks.markdown(text.slice(offset));
}

export function fenceIcon(lang, title) {
  if (title) return "file";
  if (Object.hasOwn(SHELLS, lang?.toLowerCase())) return "terminal";
  return !lang || /^(md|markdown|text|txt|plaintext)$/i.test(lang) ? "file-text" : "code";
}

const pages = new Map();
const PAGE = 150;

export function codePage(owner, key, code, lines, full, cap, find) {
  const texts = code.split("\n");
  const n = texts.length;
  const id = wrapKey(owner, key);
  const active = find?.byLine && [...find.byLine].find(([, ranges]) => ranges.some(r => r.active))?.[0];
  const size = full || active >= cap ? PAGE : cap;
  const page = active != null ? Math.floor(active / size) : full ? pages.get(id) ?? 0 : 0;
  const start = Math.min(page, Math.floor((n - 1) / size)) * size;
  const visible = texts.slice(start, start + size);
  const spans = visible.map((text, i) => lines?.[start + i] ?? [{ text }]);
  return { n, start, end: start + visible.length, visible, spans,
    reset: () => pages.delete(id), move: delta => pages.set(id, start / size + delta) };
}
