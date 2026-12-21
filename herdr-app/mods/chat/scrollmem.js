// Per-session timeline scroll position and disclosure memory (T3 Code's
// timelineScrollAnchoring.ts): LRU cache of up to 100 sessions, mirrored to
// localStorage when available so reading position survives session switches
// and chat reloads. Pure JS (no GPUI imports).

const MAX_ENTRIES = 100;
const STORAGE_KEY = "herdr-chat.scroll.v1";

const mem = new Map();
let loaded = false;

function hydrate() {
  if (loaded) return;
  loaded = true;
  if (typeof localStorage === "undefined") return;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const entries = JSON.parse(raw);
    if (!Array.isArray(entries)) return;
    for (const [k, v] of entries.slice(-MAX_ENTRIES)) {
      if (typeof k === "string" && v && typeof v === "object") mem.set(k, v);
    }
  } catch {}
}

function persist() {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([...mem.entries()].slice(-MAX_ENTRIES)));
  } catch {}
}

export function readTimelinePosition(key) {
  if (!key) return null;
  hydrate();
  return mem.get(key) ?? null;
}

export function rememberTimelinePosition(key, pos) {
  if (!key || !pos) return;
  hydrate();
  const entry = {
    rowId: pos.rowId ?? null,
    offsetWithinRow: Number.isFinite(pos.offsetWithinRow) ? Math.max(0, Math.round(pos.offsetWithinRow)) : 0,
    scrollOffset: Number.isFinite(pos.scrollOffset) ? Math.max(0, Math.round(pos.scrollOffset)) : 0,
    atEnd: Boolean(pos.atEnd),
    ...(pos.spaceFor ? { spaceFor: pos.spaceFor, pinned: Boolean(pos.pinned) } : {}),
    expanded: Array.isArray(pos.expanded) ? pos.expanded.slice(0, 200) : [],
    groups: Array.isArray(pos.groups) ? pos.groups.slice(0, 200) : [],
    groupScrolls: Array.isArray(pos.groupScrolls) ? pos.groupScrolls.slice(0, 100) : [],
  };
  mem.delete(key);
  mem.set(key, entry);
  while (mem.size > MAX_ENTRIES) {
    const oldest = mem.keys().next().value;
    if (oldest === undefined) break;
    mem.delete(oldest);
  }
  persist();
}

export function clearTimelineMemory() {
  mem.clear();
  loaded = true;
  if (typeof localStorage !== "undefined") {
    try { localStorage.removeItem(STORAGE_KEY); } catch {}
  }
}
