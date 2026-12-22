// The client's copy of the chat: ChatState and the timeline items, applied
// from the host's snapshot and patch records (protocol.md "Records").

import { typedText } from "./util.js";

export const EMPTY_STATE = {
  phase: "starting", error: null, cwd: "", activeCwd: "", sessionFile: null, sessionName: null, agentVersion: null,
  model: null, thinking: null, plan: null, usage: null, queue: { steering: [], followUp: [] }, dialog: null,
  dialogsPending: 0, statuses: [], widgets: [], title: null, editorText: null, commands: [],
};

export class Store {
  constructor() {
    this.state = { ...EMPTY_STATE };
    this.items = [];
    this.index = new Map();
    this.hasOlder = false;
    this.seq = null;
    this.version = 0; // bumps on every change
    this.snapshots = 0;
    this.loaded = false;
    // The conversation from before a host restart, shown until the new host has the history (`held`).
    this.held = false;
  }

  reindex() {
    this.index = new Map(this.items.map((it, i) => [it.id, i]));
  }

  // A host that is still loading the session's history (state.historyPending) sends an empty
  // timeline. A conversation already shown stays until the history arrives: a restarted host
  // never blanks the chat. Its items' ids are its own (a new host counts from 1), so while held,
  // only its state applies.
  snapshot(rec) {
    this.state = { ...EMPTY_STATE, ...(rec.state ?? {}) };
    this.seq = rec.seq ?? null;
    this.held = Boolean(this.state.historyPending) && this.items.some((it) => it.kind !== "notice");
    if (!this.held) {
      this.items = rec.items ?? [];
      this.hasOlder = Boolean(rec.hasOlder);
    }
    this.reindex();
    this.snapshots++;
    this.loaded = true;
    this.version++;
  }

  // false: a gap in seq (the caller resyncs for a fresh snapshot).
  patch(rec) {
    if (this.seq != null && rec.seq != null && rec.seq !== this.seq + 1) return false;
    this.seq = rec.seq ?? this.seq;
    if (rec.state) {
      const next = { ...this.state };
      for (const [k, v] of Object.entries(rec.state)) next[k] = v;
      this.state = next;
    }
    if (this.held) {
      this.version++;
      return true;
    }
    for (const it of rec.upsert ?? []) {
      const i = this.index.get(it.id);
      if (i === undefined) {
        this.index.set(it.id, this.items.length);
        this.items.push(it);
      } else this.items[i] = it;
    }
    if (rec.remove?.length) {
      const gone = new Set(rec.remove);
      this.items = this.items.filter((it) => !gone.has(it.id));
      this.reindex();
    }
    this.version++;
    return true;
  }

  gaps() {
    const gaps = this.hasOlder && this.items.length ? [{ before: this.items[0].id }] : [];
    for (const it of this.items) if (it.kind === "gap") gaps.push({ before: it.before, after: it.after });
    return gaps;
  }

  insertWindow({ before, after, items, earlier, later }) {
    const right = this.index.get(before);
    if (right == null) return false;
    const left = after ? this.index.get(after) : -1;
    if (left == null || (after ? right !== left + 2 || this.items[right - 1].kind !== "gap" : right !== 0)) return false;
    const gap = (a, b) => ({ id: "gap-" + b, kind: "gap", before: b, after: a });
    const page = items.filter(it => !this.index.has(it.id));
    if (!after) this.hasOlder = earlier;
    if (earlier && after && page.length) page.unshift(gap(after, page[0].id));
    if (later && page.length) page.push(gap(page[page.length - 1].id, before));
    this.items.splice(left + 1, right - left - 1, ...page);
    this.reindex();
    this.version++;
    return true;
  }

  // Older items from `history`, in front.
  prepend(items, hasOlder) {
    const known = new Set(this.items.map((it) => it.id));
    this.items = [...items.filter((it) => !known.has(it.id)), ...this.items];
    this.hasOlder = Boolean(hasOlder);
    this.reindex();
    this.version++;
  }

  get(id) {
    const i = this.index.get(id);
    return i === undefined ? null : this.items[i];
  }

  working() {
    return this.state.phase === "working" || this.state.phase === "compacting";
  }

  // The prompts the user sent from the composer, newest first (for Up).
  sentPrompts() {
    const out = [];
    for (let i = this.items.length - 1; i >= 0; i--) {
      const it = this.items[i];
      const text = it.kind === "user" ? typedText(it) : "";
      if (it.kind !== "user" || !["composer", "queued"].includes(it.source)) continue;
      const attachments = (it.imagePaths ?? []).map((path, i) => ({ path, size: it.imageSizes?.[i] }));
      for (const file of it.files ?? []) if (file.bytes != null) attachments.push({ path: file.path, bytes: file.bytes });
      const last = out[out.length - 1];
      if ((text || attachments.length) && (last?.text !== text || JSON.stringify(last.attachments) !== JSON.stringify(attachments))) out.push({ text, attachments });
    }
    return out;
  }

  lastAssistantText() {
    for (let i = this.items.length - 1; i >= 0; i--) if (this.items[i].kind === "assistant" && this.items[i].text) return this.items[i].text;
    return null;
  }
}
