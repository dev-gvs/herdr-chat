// Pure-JS diff transforms for rich.js and turndiff.js:
// word-level intra-line change highlights, whitespace-only change filtering,
// and unified → split side-by-side row pairing. No GPUI imports.

const spansText = (spans) => (spans ?? []).map((s) => s.text ?? "").join("");

// Split text into alternating word, whitespace, and punctuation tokens for clean word diffs.
function tokenizeWords(text) {
  return String(text ?? "").match(/[\p{L}\p{N}_$]+|\s+|[^\p{L}\p{N}_$\s]/gu) ?? [];
}

/**
 * Compute changed `[start, end)` character ranges between two lines via token LCS.
 * Returns `{ delRanges, addRanges }` or null when lines are too dissimilar or long.
 */
export function intraLineRanges(oldText, newText) {
  if (!oldText || !newText || oldText === newText) return null;
  if (oldText.length > 600 || newText.length > 600) return null;
  const a = tokenizeWords(oldText);
  const b = tokenizeWords(newText);
  if (a.length > 120 || b.length > 120) return null;

  // Trim common prefix & suffix tokens first to keep the DP tiny.
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let sa = a.length - 1, sb = b.length - 1;
  while (sa >= p && sb >= p && a[sa] === b[sb]) { sa--; sb--; }

  const midA = a.slice(p, sa + 1);
  const midB = b.slice(p, sb + 1);
  const m = midA.length, n = midB.length;

  // LCS table on the differing middle slices.
  const dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] = midA[i] === midB[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const commonTokens = p + (a.length - 1 - sa) + dp[0][0];
  // Only highlight intra-line diffs when the lines share meaningful common content.
  if (commonTokens === 0 || commonTokens * 3 < Math.min(a.length, b.length)) return null;

  const delIdx = new Set();
  const addIdx = new Set();
  let i = 0, j = 0;
  while (i < m && j < n) {
    if (midA[i] === midB[j]) { i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { delIdx.add(p + i); i++; }
    else { addIdx.add(p + j); j++; }
  }
  while (i < m) { delIdx.add(p + i); i++; }
  while (j < n) { addIdx.add(p + j); j++; }

  const toRanges = (tokens, changed) => {
    const out = [];
    let pos = 0;
    for (let k = 0; k < tokens.length; k++) {
      const len = tokens[k].length;
      if (changed.has(k)) {
        const prev = out[out.length - 1];
        if (prev && prev.end === pos) prev.end = pos + len;
        else out.push({ start: pos, end: pos + len });
      }
      pos += len;
    }
    return out;
  };
  return { delRanges: toRanges(a, delIdx), addRanges: toRanges(b, addIdx) };
}

/** Paint `bg` onto `spans` within `[start, end)` character ranges. */
export function highlightSpans(spans, ranges, bg) {
  if (!ranges?.length || !spans?.length) return spans;
  const out = [];
  let pos = 0;
  for (const s of spans) {
    const text = s.text ?? "";
    const end = pos + text.length;
    let cur = pos;
    for (const r of ranges) {
      if (r.end <= cur) continue;
      if (r.start >= end) break;
      if (r.start > cur) out.push({ ...s, text: text.slice(cur - pos, r.start - pos) });
      const hs = Math.max(cur, r.start);
      const he = Math.min(end, r.end);
      if (he > hs) out.push({ ...s, text: text.slice(hs - pos, he - pos), bg });
      cur = he;
    }
    if (cur < end) out.push({ ...s, text: text.slice(cur - pos, end - pos) });
    pos = end;
  }
  return out;
}

/** Collapse paired whitespace-only del/add blocks into context lines when `ignoreWs` is true. */
export function applyIgnoreWhitespace(lines, ignoreWs) {
  if (!ignoreWs || !lines?.length) return lines;
  const out = [];
  let i = 0;
  while (i < lines.length) {
    if (lines[i].kind !== "del") { out.push(lines[i++]); continue; }
    const dels = [];
    while (i < lines.length && lines[i].kind === "del") dels.push(lines[i++]);
    const adds = [];
    while (i < lines.length && lines[i].kind === "add") adds.push(lines[i++]);
    if (dels.length === adds.length && dels.every((d, k) => spansText(d.spans).replace(/\s+/g, "") === spansText(adds[k].spans).replace(/\s+/g, ""))) {
      for (let k = 0; k < adds.length; k++) {
        out.push({ kind: "ctx", old: dels[k].old, new: adds[k].new, spans: adds[k].spans });
      }
    } else {
      out.push(...dels, ...adds);
    }
  }
  return out;
}

/** Enrich adjacent del/add runs with word-level intra-line highlight `bg` markers (`delBg` / `addBg`). */
export function applyIntraLine(lines, delBg, addBg) {
  if (!lines?.length) return lines;
  const out = [];
  let i = 0;
  while (i < lines.length) {
    if (lines[i].kind !== "del") { out.push(lines[i++]); continue; }
    const dels = [];
    while (i < lines.length && lines[i].kind === "del") dels.push(lines[i++]);
    const adds = [];
    while (i < lines.length && lines[i].kind === "add") adds.push(lines[i++]);
    const pairs = Math.min(dels.length, adds.length);
    const delsOut = dels.slice();
    const addsOut = adds.slice();
    for (let k = 0; k < pairs; k++) {
      const r = intraLineRanges(spansText(dels[k].spans), spansText(adds[k].spans));
      if (!r) continue;
      delsOut[k] = { ...dels[k], spans: highlightSpans(dels[k].spans, r.delRanges, delBg) };
      addsOut[k] = { ...adds[k], spans: highlightSpans(adds[k].spans, r.addRanges, addBg) };
    }
    out.push(...delsOut, ...addsOut);
  }
  return out;
}

/** Pair unified DiffLine[] into side-by-side rows `{ kind: "hunk" | "pair", line?, left?, right? }`. */
export function buildSplitRows(lines) {
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const l = lines[i];
    if (l.kind === "hunk" || l.kind === "meta") {
      out.push({ kind: "hunk", line: l });
      i++;
    } else if (l.kind === "ctx") {
      out.push({ kind: "pair", left: l, right: l });
      i++;
    } else if (l.kind === "del") {
      const dels = [];
      while (i < lines.length && lines[i].kind === "del") dels.push(lines[i++]);
      const adds = [];
      while (i < lines.length && lines[i].kind === "add") adds.push(lines[i++]);
      const n = Math.max(dels.length, adds.length);
      for (let k = 0; k < n; k++) out.push({ kind: "pair", left: dels[k] ?? null, right: adds[k] ?? null });
    } else {
      out.push({ kind: "pair", left: null, right: l });
      i++;
    }
  }
  return out;
}
