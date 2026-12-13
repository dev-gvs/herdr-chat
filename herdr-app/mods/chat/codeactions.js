import { run } from "herdr";
import { PLATFORM } from "./platform.js";

const wraps = new Map(); // "<owner>|<block key>" → wrapped

export function clearWraps(owner) {
  for (const key of wraps.keys()) if (key.startsWith(`${owner}|`)) wraps.delete(key);
}

export const wrapKey = (owner, key) => `${owner ?? ""}|${key}`;
export const isWrapped = (owner, key) => wraps.get(wrapKey(owner, key)) ?? true;
export function toggleWrap(owner, key) {
  const k = wrapKey(owner, key);
  wraps.set(k, !(wraps.get(k) ?? true));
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
  const command = (code ?? "").trim();
  if (!command || command.endsWith("\\")) return null;
  // Invisible characters can make the displayed command differ from the executed command.
  if (/[\p{Cc}\p{Cf}]/u.test((code ?? "").replace(/\n$/, ""))) return null;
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
