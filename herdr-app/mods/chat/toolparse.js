// Pure-JS parsers and syntax tokenizers for structured tool results
// (FileReadResult, FileSearchResults, WebSearchResult, ShellCommandBlock,
// ToolCallBody structured args, QuestionAnswerHistory). No GPUI imports.

const MAX_HIGHLIGHTS_PER_LINE = 20;

/** Format a read tool's line range badge: "L10-40" or "L10", or null. */
export function readRangeLabel(d, lineCount = 0) {
  const start = typeof d?.offset === "number" && d.offset > 0 ? d.offset : (lineCount > 0 ? 1 : null);
  if (start == null) return null;
  let end = null;
  if (lineCount > 0) end = start + lineCount - 1;
  else if (typeof d?.limit === "number" && d.limit > 0) end = start + d.limit - 1;
  if (end == null || end <= start) return `L${start}`;
  return `L${start}-${end}`;
}

/** Build a safe regex for highlighting search matches in a line. */
export function buildSearchMatcher(pattern) {
  const raw = String(pattern ?? "").trim();
  if (!raw || raw.length > 200) return null;
  try {
    return new RegExp(raw, "gi");
  } catch {
    try {
      return new RegExp(raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
    } catch {
      return null;
    }
  }
}

/** Split `text` into `{ text, hit }[]` spans for search result highlighting. */
export function highlightSearchText(text, matcher) {
  const s = String(text ?? "");
  if (!s || !matcher) return [{ text: s, hit: false }];
  matcher.lastIndex = 0;
  const out = [];
  let pos = 0;
  let count = 0;
  for (const m of s.matchAll(matcher)) {
    if (!m[0]?.length) continue;
    const start = m.index ?? 0;
    if (start > pos) out.push({ text: s.slice(pos, start), hit: false });
    out.push({ text: m[0], hit: true });
    pos = start + m[0].length;
    if (++count >= MAX_HIGHLIGHTS_PER_LINE) break;
  }
  if (pos < s.length) out.push({ text: s.slice(pos), hit: false });
  return out.length ? out : [{ text: s, hit: false }];
}

const MATCH_LINE = /^([^\s:][^:\n]*):(\d+)(?::\d+)?:(.*)$/;
const CTX_LINE = /^([^\s-][^-\n]*)-(\d+)-(.*)$/;

/**
 * Parse ripgrep / grep / find / glob output into grouped file results.
 * Returns `{ kind: "matches" | "files", groups: [{ file, lines: [{ line, text }], notes }] }` or null.
 */
export function parseSearchResults(output) {
  const raw = String(output ?? "").trim();
  if (!raw) return null;
  const rawLines = raw.split("\n").map((l) => l.replace(/\r$/, "")).filter((l) => l.trim() && l.trim() !== "--");
  if (!rawLines.length) return null;

  const map = new Map();
  let matchCount = 0;
  let fileOnlyCount = 0;
  const getGroup = (file) => {
    let g = map.get(file);
    if (!g) { g = { file, lines: [], notes: [] }; map.set(file, g); }
    return g;
  };

  for (const line of rawLines) {
    const m = MATCH_LINE.exec(line) || CTX_LINE.exec(line);
    if (m) {
      const file = m[1].trim();
      const num = Number(m[2]);
      if (file && Number.isFinite(num) && num > 0) {
        getGroup(file).lines.push({ line: num, text: m[3].trim() });
        matchCount++;
        continue;
      }
    }
    // Check if it looks like a plain file path line (from find/glob/rg -l).
    if (!/\s{2,}/.test(line) && !line.startsWith(" ") && (line.includes("/") || /\.[A-Za-z0-9_-]{1,10}$/.test(line))) {
      getGroup(line.trim());
      fileOnlyCount++;
    }
  }

  if (matchCount > 0) return { kind: "matches", groups: [...map.values()] };
  if (fileOnlyCount >= Math.max(1, Math.ceil(rawLines.length * 0.7))) {
    return { kind: "files", groups: [...map.values()] };
  }
  return null;
}

const MD_LINK = /\[([^\]\n]{1,160})\]\((https?:\/\/[^\s)]+)\)/g;
const BARE_URL = /https?:\/\/[^\s<>)"'`]+/g;

/** Extract clickable web search results `{ title, url, snippet }[]` from tool output. */
export function parseWebResults(output) {
  const text = String(output ?? "").trim();
  if (!text) return [];
  const results = [];
  const seen = new Set();

  // Try JSON array or { results: [...] } first.
  if (text.startsWith("{") || text.startsWith("[")) {
    try {
      const data = JSON.parse(text);
      const list = Array.isArray(data) ? data : Array.isArray(data?.results) ? data.results : [];
      for (const r of list) {
        const url = typeof r?.url === "string" ? r.url : typeof r?.link === "string" ? r.link : null;
        if (!url || !/^https?:\/\//i.test(url) || seen.has(url)) continue;
        seen.add(url);
        results.push({
          title: String(r.title || r.name || url).trim(),
          url,
          snippet: String(r.snippet || r.description || r.summary || "").trim(),
        });
      }
      if (results.length) return results;
    } catch {}
  }

  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    let found = false;
    MD_LINK.lastIndex = 0;
    for (const m of line.matchAll(MD_LINK)) {
      const url = m[2].replace(/[.,;:]+$/, "");
      if (seen.has(url)) continue;
      seen.add(url);
      found = true;
      const after = line.slice((m.index ?? 0) + m[0].length).replace(/^[\s—–:-]+/, "").trim();
      const next = !after && lines[i + 1] && !/https?:\/\//.test(lines[i + 1]) ? lines[i + 1].trim() : "";
      results.push({ title: m[1].trim(), url, snippet: after || next });
    }
    if (found) continue;
    BARE_URL.lastIndex = 0;
    for (const m of line.matchAll(BARE_URL)) {
      const url = m[0].replace(/[.,;:]+$/, "");
      if (seen.has(url)) continue;
      seen.add(url);
      const before = line.slice(0, m.index ?? 0).replace(/^[-*•\d.)\s]+/, "").replace(/[:—–-\s]+$/, "").trim();
      results.push({ title: before || url.replace(/^https?:\/\/(www\.)?/i, ""), url, snippet: "" });
    }
  }
  return results.slice(0, 20);
}

/** Parse JSON tool args into structured `{ key, value, kind }[]` rows. */
export function parseStructuredArgs(argsText) {
  const raw = String(argsText ?? "").trim();
  if (!raw || raw === "{}") return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const entries = Object.entries(parsed).filter(([, v]) => v !== undefined);
    if (!entries.length) return null;
    return entries.map(([key, val]) => {
      if (val === null) return { key, value: "null", kind: "null" };
      if (typeof val === "boolean") return { key, value: String(val), kind: "boolean" };
      if (typeof val === "number") return { key, value: String(val), kind: "number" };
      if (typeof val === "string") return { key, value: val, kind: "string" };
      return { key, value: JSON.stringify(val, null, 2), kind: "json" };
    });
  } catch {
    return null;
  }
}

/** Extract Q&A pairs from AskUserQuestion-like tool calls. */
export function parseQuestionHistory(name, argsText, output) {
  if (!/question/i.test(String(name ?? ""))) return null;
  let parsed = null;
  try { parsed = JSON.parse(String(argsText ?? "")); } catch { return null; }
  const qs = Array.isArray(parsed?.questions) ? parsed.questions : null;
  if (!qs?.length) return null;
  const outText = String(output ?? "").trim();
  let answersMap = null;
  if (outText.startsWith("{")) {
    try {
      const o = JSON.parse(outText);
      if (o && typeof o === "object") answersMap = o.answers ?? o;
    } catch {}
  }
  const pairs = qs.map((q, idx) => {
    const heading = String(q?.question ?? q?.header ?? `Question ${idx + 1}`).trim();
    const multiSelect = q?.multiSelect === true;
    let answer = "";
    let emptySelection = false;
    if (answersMap && typeof answersMap === "object") {
      const has = heading in answersMap ? heading : q?.id in answersMap ? q.id : String(idx) in answersMap ? String(idx) : null;
      if (has != null) {
        const v = answersMap[has];
        if (Array.isArray(v)) {
          if (v.length === 0) { answer = "None selected"; emptySelection = true; }
          else answer = v.join(", ");
        } else if (v != null) {
          const s = String(v);
          if (!s && multiSelect) { answer = "None selected"; emptySelection = true; }
          else answer = s;
        }
      }
    }
    return { question: heading, answer, ...(emptySelection ? { emptySelection: true } : {}), _multiSelect: multiSelect };
  });
  if (!pairs.some((p) => p.answer) && outText) {
    // Parse `"Question"="Answer"` pairs or fall back to raw answer text on the first question.
    const quoted = [...outText.matchAll(/"([^"]+)"="([^"]*)"/g)];
    if (quoted.length) {
      for (const [, q, a] of quoted) {
        const hit = pairs.find((p) => p.question === q) ?? pairs.find((p) => !p.answer);
        if (hit) {
          if (!a && hit._multiSelect) { hit.answer = "None selected"; hit.emptySelection = true; }
          else hit.answer = a;
        }
      }
    } else if (pairs.length === 1) {
      pairs[0].answer = outText.replace(/^User has answered your questions?:\s*/i, "").trim();
    }
  }
  return pairs.map(({ _multiSelect, ...rest }) => rest);
}

const SHELL_TOKEN = /(#.*$)|("(?:\\.|[^"\\])*"|'(?:[^'\\]|\\.)*')|(\|\||&&|;;|[|&;<>()]+)|(\s+)|([^\s|&;<>()"'#]+)/gm;

/** Lightweight syntax tokenizer for shell commands -> `Span[][]` (per line). */
export function tokenizeShellCommand(cmd) {
  const lines = String(cmd ?? "").replace(/\n$/, "").split("\n");
  return lines.map((line) => {
    const spans = [];
    let expectCmd = true;
    SHELL_TOKEN.lastIndex = 0;
    for (const m of line.matchAll(SHELL_TOKEN)) {
      const [tok, comment, str, op, ws, word] = m;
      if (ws) {
        spans.push({ text: ws });
      } else if (comment) {
        spans.push({ text: comment, fg: "syn:comment", italic: true });
      } else if (str) {
        spans.push({ text: str, fg: "syn:string" });
        expectCmd = false;
      } else if (op) {
        spans.push({ text: op, fg: "syn:keyword" });
        expectCmd = /^[|&;(]/.test(op);
      } else if (word) {
        if (expectCmd && /^[A-Za-z_][A-Za-z0-9_]*=/.test(word)) {
          const eq = word.indexOf("=");
          spans.push({ text: word.slice(0, eq + 1), fg: "syn:attr" });
          if (eq + 1 < word.length) spans.push({ text: word.slice(eq + 1), fg: "syn:string" });
        } else if (expectCmd) {
          spans.push({ text: word, fg: "syn:title", bold: true });
          expectCmd = false;
        } else if (/^-{1,2}[A-Za-z0-9_-]/.test(word)) {
          spans.push({ text: word, fg: "syn:attr" });
        } else if (/^\$[A-Za-z0-9_{}?@#*-]+$/.test(word)) {
          spans.push({ text: word, fg: "syn:variable" });
        } else {
          spans.push({ text: word });
        }
      }
    }
    return spans.length ? spans : [{ text: " " }];
  });
}
