// Find in chat (protocol.md v3.8 `find`): which items of the whole timeline,
// loaded by the client or not, hold the query, and how often. Counted over
// the text the chat shows: a user message without its quote envelopes
// (the mod's quote.js), an answer's prose, code, and mermaid diagram source.

import { extraSegments } from "../herdr-app/mods/chat/mdextras.js";
import { splitBlocks } from "./blocks.ts";
import type { Item } from "./timeline.ts";

export const FIND_MAX_QUERY = 200;

export type FindResult = { matches: { id: string; count: number }[]; total: number };

// A typed straight apostrophe finds a curly one.
const foldCharacters = (text: string) => text.replace(/ς/g, "σ").replace(/[‘’]/g, "'");

/** Lowercase that keeps every UTF-16 offset, so a match's offset is its offset in the source. */
export function foldCase(text: string): string {
  const lowered = foldCharacters(text.toLowerCase());
  if (lowered.length === text.length) return lowered;
  let folded = "";
  for (const ch of text) {
    // Lowercasing İ adds a combining dot. Drop that expansion to keep the offsets.
    const low = foldCharacters(ch.toLowerCase()).replace("i\u0307", "i");
    folded += low.length === ch.length ? low : ch;
  }
  return folded;
}

export function countOccurrences(text: string, query: string): number {
  if (!text || !query) return 0;
  const hay = foldCase(text);
  const needle = foldCase(query);
  let n = 0;
  for (let at = hay.indexOf(needle); at !== -1; at = hay.indexOf(needle, at + needle.length)) n++;
  return n;
}

const HC = /^\s*<hc from="[^"]*"[^>]*>([\s\S]*?)<\/hc>\s*$/;
// What quote.js appends to a message that quotes or replies to an answer, and its inline markers.
const ENVELOPES = /\n*<(assistant_citations|herdr_context)\b[^>]*>[\s\S]*?<\/\1>\s*/g;
const MARKER = /\[(?:assistant-quote|context)-\d+\]/g;

/** A user message's text as the chat shows it, in the pieces it shows. */
export function userSegments(text: string): string[] {
  const body = (HC.exec(text)?.[1] ?? text).replace(ENVELOPES, "");
  return body.split(MARKER);
}

function segments(it: Item): string[] {
  if (it.kind === "user") return userSegments(it.text ?? "");
  if (it.kind === "proposed_plan") return [it.text];
  if (it.kind !== "assistant" || !it.text) return [];
  return splitBlocks(it.text, it.streaming).flatMap((b) =>
    b.type === "markdown" ? extraSegments(b) : b.type === "code" ? [b.code] : b.type === "mermaid" ? [b.source] : [],
  );
}

/** The messages that hold `query`, oldest first. A subagent's own messages are its card's, not the chat's. */
export function findInItems(items: readonly Item[], query: string): FindResult {
  const q = query.trim().slice(0, FIND_MAX_QUERY);
  const matches: FindResult["matches"] = [];
  let total = 0;
  if (!q) return { matches, total };
  for (const it of items) {
    if (it.parent) continue;
    const count = segments(it).reduce((n, s) => n + countOccurrences(s, q), 0);
    if (!count) continue;
    matches.push({ id: it.id, count });
    total += count;
  }
  return { matches, total };
}
