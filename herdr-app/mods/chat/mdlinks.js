// Markdown file link detection and target parsing (T3 Code's markdownLinks.ts):
// converts markdown links to local files and bare inline-code file paths into
// `herdr-file://` links so TextView's `on_link_click` opens them in the editor.
// Pure JS (no GPUI imports) so Node tests can import it directly.

const EXTERNAL_SCHEME = /^([A-Za-z][A-Za-z0-9+.-]*):(.*)$/;
const POSITION_SUFFIX = /(?::(\d+)(?::(\d+)|-(\d+))?|#[Ll](\d+)(?:[Cc](\d+)|-[Ll]?(\d+))?)$/;
const ELIDED_SEGMENT = /(?:^|[\\/])(?:\.{3,}|…)(?:[\\/]|$)/;
const VERSION_LIKE = /^\d+(?:\.\d+)+$/;
const EXTENSIONLESS = new Set([
  "Makefile", "makefile", "GNUmakefile", "Dockerfile", "Containerfile",
  "Justfile", "justfile", "Rakefile", "Gemfile", "Procfile", "Brewfile",
  "Caddyfile", "Vagrantfile", "Jenkinsfile", "Podfile", "Fastfile",
  "BUILD", "WORKSPACE", "LICENSE", "LICENCE", "COPYING", "NOTICE",
  "AUTHORS", "CONTRIBUTORS", "CHANGELOG", "README", "CODEOWNERS",
]);
const POSIX_ROOTS = [
  "/Users/", "/home/", "/tmp/", "/var/", "/etc/", "/opt/", "/mnt/",
  "/Volumes/", "/private/", "/root/", "/usr/", "/bin/", "/sbin/",
  "/lib/", "/lib64/", "/srv/", "/dev/", "/proc/", "/sys/", "/run/",
  "/boot/", "/media/", "/workspace/", "/workspaces/",
];
const HOSTNAME_TLDS = new Set([
  "com", "net", "org", "io", "dev", "app", "ai", "co", "edu", "gov",
  "mil", "info", "biz", "xyz", "me", "tv", "gg", "chat", "cloud",
  "site", "online", "tech", "store", "link",
]);
const REL_DIR_FILE = /^(?:[\p{L}\p{M}\p{N}._$+@()[\]-]+[\\/])+(?:[\p{L}\p{M}\p{N}._$+@()[\]-]+\.[A-Za-z0-9_-]+|[\p{L}\p{M}\p{N}_-]+)$/u;
const BARE_FILE_POS = /^[\p{L}\p{M}\p{N}._$+()[\]-]+\.[A-Za-z0-9_-]+(?::\d+(?::\d+|-\d+)?|#[Ll]\d+(?:[Cc]\d+|-[Ll]?\d+)?)$/u;

export const FILE_SCHEME = "herdr-file://";

export function isExternalUrl(url) {
  return /^(?:https?|mailto):/i.test(String(url ?? "").trim());
}

function splitPosition(raw) {
  const m = POSITION_SUFFIX.exec(raw);
  if (!m) return { path: raw, line: null, col: null, endLine: null };
  const path = raw.slice(0, m.index);
  const line = Number(m[1] ?? m[4] ?? 0) || null;
  const col = Number(m[2] ?? m[5] ?? 0) || null;
  const endLine = Number(m[3] ?? m[6] ?? 0) || null;
  return { path, line, col, endLine };
}

function isPosixKnownRoot(p) {
  return POSIX_ROOTS.some((pre) => p.startsWith(pre));
}

function isWindowsAbs(p) {
  return /^[A-Za-z]:[\\/]/.test(p);
}

function stripExtensionlessOrExt(base) {
  if (!base || base === "." || base === "..") return false;
  if (EXTENSIONLESS.has(base)) return true;
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return false;
  const ext = base.slice(dot + 1);
  return /^[A-Za-z0-9_-]+$/.test(ext);
}

/** True when an inline-code string looks like a local file path (optionally with :line). */
export function isInlineCodeFilePath(raw) {
  const text = String(raw ?? "").trim();
  if (!text || /\s/.test(text) || text.length > 512) return false;
  if (text.includes("://") || ELIDED_SEGMENT.test(text)) return false;
  if (/^\\\\/.test(text) || /^~?\\\$\d/.test(text)) return false;
  const { path, line } = splitPosition(text);
  if (!path || VERSION_LIKE.test(path)) return false;
  if (/^(?:\.{1,2}[\\/]|~[\\/]|[A-Za-z]:[\\/])/.test(path) || isPosixKnownRoot(path)) {
    const clean = path.replace(/[\\/]+$/, "");
    return clean.length > 2 && !/^~?$/.test(clean);
  }
  if (BARE_FILE_POS.test(text)) {
    const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
    return !HOSTNAME_TLDS.has(ext);
  }
  if (REL_DIR_FILE.test(path)) {
    const base = path.split(/[\\/]/).pop() ?? "";
    if (!stripExtensionlessOrExt(base)) return false;
    // Reject obvious bare host/path URLs like example.com/foo unless line-qualified.
    const first = path.split(/[\\/]/)[0] ?? "";
    if (!line && /\.[A-Za-z]{2,}$/.test(first) && HOSTNAME_TLDS.has(first.slice(first.lastIndexOf(".") + 1).toLowerCase())) {
      return false;
    }
    return true;
  }
  return false;
}

/** True when a markdown link href points to a local file rather than a web URL or anchor. */
export function isLocalFileHref(href) {
  const s = String(href ?? "").trim().replace(/^<|>$/g, "");
  if (!s || s.startsWith("#") || s.startsWith(FILE_SCHEME)) return false;
  if (/^file:\/\//i.test(s)) return true;
  const scheme = EXTERNAL_SCHEME.exec(s);
  if (scheme && !isWindowsAbs(s)) {
    // Allow `path/to/file.ts:42` where the colon is a line number, not a URI scheme.
    if (!/^\d+(?::\d+|-\d+)?$/.test(scheme[2])) return false;
  }
  if (/^\\\\/.test(s) || ELIDED_SEGMENT.test(s)) return false;
  const { path } = splitPosition(s);
  if (!path || VERSION_LIKE.test(path)) return false;
  if (/^(?:\/|\.{1,2}[\\/]|~[\\/]|[A-Za-z]:[\\/])/.test(path)) return path.length > 1;
  const base = path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";
  return stripExtensionlessOrExt(base) || path.endsWith("/");
}

/**
 * Parse a `herdr-file://`, `file://`, or raw path link into `{ abs, rel, path, line, col, endLine }`.
 * @param {string} url
 * @param {string | null} [cwd]
 * @param {string | null} [home]
 */
export function parseFileTarget(url, cwd = null, home = null) {
  let raw = String(url ?? "").trim();
  if (!raw) return null;
  if (raw.startsWith(FILE_SCHEME)) {
    try { raw = decodeURIComponent(raw.slice(FILE_SCHEME.length)); } catch { raw = raw.slice(FILE_SCHEME.length); }
  } else if (/^file:\/\//i.test(raw)) {
    try {
      const u = new URL(raw);
      raw = decodeURIComponent(u.pathname) + (u.hash || "");
      if (/^\/[A-Za-z]:\//.test(raw)) raw = raw.slice(1);
    } catch {
      return null;
    }
  } else if (!isLocalFileHref(raw) && !isInlineCodeFilePath(raw)) {
    return null;
  }
  const { path, line, col, endLine } = splitPosition(raw);
  if (!path || /^\\\\/.test(path)) return null;
  let abs = path;
  if (path.startsWith("~/") && home) {
    abs = `${home.replace(/\/+$/, "")}/${path.slice(2)}`;
  } else if (!path.startsWith("/") && !isWindowsAbs(path) && !path.startsWith("~/")) {
    const clean = path.replace(/^\.\//, "");
    abs = cwd ? `${cwd.replace(/\/+$/, "")}/${clean}` : clean;
  }
  let rel = null;
  if (cwd) {
    const root = cwd.replace(/\/+$/, "");
    if (abs.startsWith(`${root}/`)) rel = abs.slice(root.length + 1);
  }
  return { path, abs, rel, line, col, endLine };
}

export const encodeFileHref = (target) => `${FILE_SCHEME}${encodeURIComponent(target)}`;

// Rewrite local markdown file links and bare inline-code file paths into clickable `herdr-file://` links.
// Preserves fenced code blocks, images, autolinks, raw HTML tags, and existing <mark> tags.
export function linkifyMarkdownFiles(md) {
  if (!md || typeof md !== "string") return md;
  const lines = md.split("\n");
  let fence = null;
  const out = [];
  for (const line of lines) {
    const f = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fence) {
      out.push(line);
      if (f && f[1][0] === fence[0] && f[1].length >= fence.length && !line.trim().slice(f[1].length).trim()) fence = null;
      continue;
    }
    if (f) {
      fence = f[1];
      out.push(line);
      continue;
    }
    out.push(linkifyLine(line));
  }
  return out.join("\n");
}

function linkifyLine(line) {
  if (!line.includes("`") && !line.includes("](")) return line;
  let out = "";
  let i = 0;
  const n = line.length;
  while (i < n) {
    const ch = line[i];
    // Escape sequence
    if (ch === "\\" && i + 1 < n) {
      out += line.slice(i, i + 2);
      i += 2;
      continue;
    }
    // Image ![alt](src): leave untouched
    if (ch === "!" && line[i + 1] === "[") {
      const m = /^!\[(?:[^\]\\]|\\.)*\]\((?:[^()\s\\]|\\.|\([^()]*\))*(?:\s+(?:"[^"]*"|'[^']*'))?\)/.exec(line.slice(i));
      if (m) { out += m[0]; i += m[0].length; continue; }
    }
    // Markdown link [label](dest)
    if (ch === "[") {
      const m = /^\[((?:[^\]\\]|\\.)*)\]\(([^)\s]+)(\s+(?:"[^"]*"|'[^']*'))?\)/.exec(line.slice(i));
      if (m) {
        const [, label, dest, title = ""] = m;
        if (isLocalFileHref(dest)) {
          out += `[${label}](${encodeFileHref(dest.replace(/^<|>$/g, ""))}${title})`;
        } else {
          out += m[0];
        }
        i += m[0].length;
        continue;
      }
    }
    // Inline code span `...`
    if (ch === "`") {
      let ticks = 1;
      while (i + ticks < n && line[i + ticks] === "`") ticks++;
      const delim = "`".repeat(ticks);
      const close = line.indexOf(delim, i + ticks);
      if (close > i + ticks) {
        const inner = line.slice(i + ticks, close);
        const rawSpan = line.slice(i, close + ticks);
        const trimmed = inner.trim();
        if (isInlineCodeFilePath(trimmed)) {
          out += `[${rawSpan}](${encodeFileHref(trimmed)})`;
        } else {
          out += rawSpan;
        }
        i = close + ticks;
        continue;
      }
      out += delim;
      i += ticks;
      continue;
    }
    // HTML tag or autolink <...> (skip over `<mark ...>` and `</mark>` so code spans inside marks still linkify)
    if (ch === "<") {
      const close = line.indexOf(">", i + 1);
      if (close > i + 1) {
        out += line.slice(i, close + 1);
        i = close + 1;
        continue;
      }
    }
    out += ch;
    i++;
  }
  return out;
}
