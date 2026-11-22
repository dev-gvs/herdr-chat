// Timeline items → the rows the timeline draws (visual-v2.md §5, §6):
// - consecutive tool and thinking items of one response fold into a work
//   group (`g-<first id>`); a lone one stays a row of its own;
// - assistant messages that only carried tool calls (no text) are hidden,
//   and so are info notifies (the toast says it);
// - the last assistant row of a finished run carries the files the run
//   changed (`changed`, changedtree.js), or a changed-files row follows it;
// - the last assistant row of a finished run carries the run's footer
//   (model · time · tokens · cost), or a footer row follows the run;
// - while Pi works (or waits on a dialog), an activity row comes last;
// - an extension's notify repeated word for word (after a resume) shows once.
// Pure: the view calls it on every render (O(items)).

import { changedFiles } from "./changedtree.js";

const CUT_SHORT = new Set(["aborted", "length", "error"]);

export function visible(it) {
  if (it.kind === "assistant") {
    if (it.text?.trim() || it.error) return true; // streaming with no text yet: the activity row says so
    return CUT_SHORT.has(it.stopReason);
  }
  if (it.kind === "notice" && it.source === "notify" && it.level === "info") return false;
  return true;
}

const WORK = new Set(["tool", "thinking"]);

// Items a subagent's run produced (`parent`, protocol v3), by parent id, in
// order. They're drawn inside the parent's agent card, never as rows.
export function childrenOf(items) {
  const kids = new Map();
  for (const it of items) if (it.parent) (kids.get(it.parent) ?? kids.set(it.parent, []).get(it.parent)).push(it);
  return kids;
}

const atWork = (it) => (it.kind === "thinking" ? Boolean(it.streaming) : it.kind === "tool" && (it.status === "running" || it.status === "pending"));

// The steps at work in `it`: the deepest among the steps its run produced,
// else `it` itself while it works. A closed group shows each card that has one
// and a folded agent card shows them on its live rows, so a streaming thinking
// always has its seconds on screen, however deep it nests.
export function liveSteps(it, children) {
  const below = (children.get(it.id) ?? []).flatMap((k) => liveSteps(k, children));
  return below.length ? below : atWork(it) ? [it] : [];
}

// The cards a work group shows: all of them while open; closed, the ones at work.
export function groupCards(r, open, children) {
  return open ? r.items : r.items.filter((x) => liveSteps(x, children).length);
}

// What a folded agent card shows under its head: the steps at work inside it;
// while it runs and none is, its newest tool.
export function cardLive(card, children) {
  const kids = children.get(card.id) ?? [];
  const live = kids.flatMap((k) => liveSteps(k, children));
  if (live.length || (card.status !== "running" && card.status !== "pending")) return live;
  return kids.filter((k) => k.kind === "tool").slice(-1);
}

const isWorkRow = (r) => r.kind === "group" || (r.kind === "item" && WORK.has(r.item.kind) && r.item.detail?.type !== "agent" && !r.item.shell);

// Indexes of the messages written on the way to a later one. A run the agent
// starts on its own opens with a host notice and no user message, so the answer
// before that notice is still an answer. One that was cut short says why.
function commentaryRows(rows, from) {
  const found = [];
  let followed = false;
  for (let i = rows.length - 1; i >= from; i--) {
    const it = rows[i].kind === "item" ? rows[i].item : null;
    if (it?.kind === "notice" && it.source === "host") followed = false;
    if (it?.kind !== "assistant") continue;
    if (followed && !it.streaming && !it.error && !CUT_SHORT.has(it.stopReason)) found.push(i);
    followed = true;
  }
  return found;
}

// A finished run's work and commentary fold into one "Worked for …" row
// (t3code), placed where the first was, leaving the answer on screen; open
// (`isOpen(id)`), the rows follow it where they were. A run whose work failed
// stays unfolded, so what failed is on screen.
function foldRun(rows, from, ms, isOpen) {
  const work = [];
  for (let i = from; i < rows.length; i++) if (isWorkRow(rows[i])) work.push(i);
  const failed = work.some((i) => (rows[i].items ?? [rows[i].item]).some((x) => x.status === "error"));
  if (failed) return;
  const hidden = [...work, ...commentaryRows(rows, from)].sort((a, b) => a - b);
  if (!hidden.length) return;
  const id = `w-${rows[hidden[0]].id}`;
  const open = isOpen(id);
  const foldRow = { id, kind: "fold", ms, open };
  if (open) { rows.splice(hidden[0], 0, foldRow); return; }
  for (let k = hidden.length - 1; k >= 0; k--) rows.splice(hidden[k], 1);
  rows.splice(hidden[0], 0, foldRow);
}

// state: ChatState. Returns rows: {id, kind: "item"|"group"|"footer"|"fold"|"activity", ...},
// with `rows.children` (childrenOf) for the agent cards. `isOpen(id)`: a fold the person opened.
export function buildRows(items, state, isOpen = () => false) {
  const rows = [];
  rows.children = childrenOf(items);
  let group = null;
  const notified = new Set();
  const flush = () => {
    if (!group) return;
    if (group.length === 1) rows.push({ id: group[0].id, kind: "item", item: group[0] });
    else rows.push({ id: `g-${group[0].id}`, kind: "group", items: group });
    group = null;
  };
  // Runs: from one user message to the next. The footer goes on the run's last row.
  let run = null;
  const endRun = (done) => {
    if (!run) return;
    const r = run;
    run = null;
    if (!done || !r.assistants.length) return;
    const foot = footerOf(r.assistants);
    foldRun(rows, r.from, foot?.ms ?? null, isOpen);
    const changed = changedFiles(r.tools ?? [], state.cwd);
    if (changed) {
      // Under the answer, above its footer and actions (T3 Code); after the run's last row when that isn't an answer.
      const end = rows[rows.length - 1];
      const ch = { id: `cf-${r.assistants[r.assistants.length - 1].id}`, ...changed };
      if (end?.kind === "item" && end.item.kind === "assistant") end.changed = ch;
      else rows.push({ id: ch.id, kind: "changed", changed: ch });
    }
    if (!foot) return;
    const last = rows[rows.length - 1];
    if (last?.kind === "item" && last.item.kind === "assistant") last.footer = foot;
    else rows.push({ id: `f-${r.assistants[r.assistants.length - 1].id}`, kind: "footer", footer: foot });
  };
  for (const it of items) {
    if (it.kind === "user") {
      flush();
      endRun(true);
      run = { assistants: [], from: rows.length };
    }
    if (run && it.kind === "tool") (run.tools ??= []).push(it);
    if (it.parent) continue; // nested under its agent card
    // An extension's notify that repeats an earlier one word for word (a startup
    // warning again after a resume): the first one says it.
    if (it.kind === "notice" && it.source === "notify") {
      const key = `${it.level}:${it.text ?? (it.spans ?? []).map((x) => x.text).join("")}`;
      if (notified.has(key)) continue;
      notified.add(key);
    }
    if (it.kind === "assistant") (run ??= { assistants: [], from: rows.length }).assistants.push(it);
    if (!visible(it)) continue;
    // A `!command` (shell.js) is the person's: a row of its own, never folded into the agent's work.
    if (WORK.has(it.kind) && !it.shell) {
      (group ??= []).push(it);
      continue;
    }
    flush();
    if (it.kind === "user" && it.modelSwitch) rows.push({ id: `ms-${it.id}`, kind: "switch", sw: it.modelSwitch });
    rows.push({ id: it.id, kind: "item", item: it });
  }
  flush();
  const working = state.phase === "working" || state.phase === "compacting";
  endRun(!working);
  // As t3code: "Working for Ns" under the active turn's message, the live tail at the end.
  if (working) {
    let u = -1;
    for (let i = rows.length - 1; i >= 0; i--) if (rows[i].kind === "item" && rows[i].item.kind === "user") { u = i; break; }
    rows.splice(u + 1, 0, { id: "working", kind: "working", since: u >= 0 ? rows[u].item.ts ?? null : null, compacting: state.phase === "compacting" });
  }
  if (working || state.dialog) rows.push({ id: "activity", kind: "activity" });
  return rows;
}

// The run's footer: its assistant messages' model, time, tokens and cost.
function footerOf(list) {
  let ms = 0, out = 0, inp = 0, cache = 0, cost = null, model = null, any = false;
  for (const a of list) {
    if (a.streaming) return null;
    if (a.model) model = a.model;
    if (a.durationMs != null) { ms += a.durationMs; any = true; }
    if (a.usage) {
      any = true;
      out += a.usage.output ?? 0;
      inp += a.usage.input ?? 0;
      cache += (a.usage.cacheRead ?? 0) + (a.usage.cacheWrite ?? 0);
      if (a.usage.cost != null) cost = (cost ?? 0) + a.usage.cost;
    }
  }
  if (!any && !model) return null;
  return { model, ms: any ? ms : null, output: out, input: inp, cache, cost };
}

const VERB = {
  bash: ["Ran", "command"], read: ["read", "file"], edit: ["edited", "file"], write: ["wrote", "file"],
  search: ["searched", "time"], web: ["made", "web lookup"], agent: ["ran", "agent"], generic: ["called", "tool"],
};

// A work group's summary: "Ran 3 commands · read 2 files · edited 1 file", its
// span of time, and its worst status.
export function groupSummary(items) {
  const n = {};
  const paths = { edit: new Set(), write: new Set(), read: new Set() };
  let thinking = 0, failed = false, declined = false, running = false, start = Infinity, end = 0;
  for (const it of items) {
    start = Math.min(start, it.ts ?? Infinity);
    end = Math.max(end, (it.ts ?? 0) + (it.durationMs ?? 0));
    if (it.kind === "thinking") {
      thinking++;
      if (it.streaming) running = true;
      continue;
    }
    const type = it.detail?.type ?? "generic";
    const k = VERB[type] ? type : "generic";
    if (paths[k] && it.detail?.path) paths[k].add(it.detail.path);
    n[k] = (n[k] ?? 0) + 1;
    if (it.status === "error") failed = true;
    if (it.status === "declined") declined = true;
    if (it.status === "running" || it.status === "pending") running = true;
  }
  const parts = [];
  for (const k of Object.keys(VERB)) {
    if (!n[k]) continue;
    const c = paths[k]?.size || n[k];
    const [verb, noun] = VERB[k];
    parts.push(`${verb} ${c} ${noun}${c === 1 ? "" : "s"}`);
  }
  if (!parts.length && thinking) parts.push("Thought");
  let text = parts.join(" · ");
  text = text.charAt(0).toUpperCase() + text.slice(1);
  return { text, failed, declined, running, ms: end > start && start !== Infinity ? end - start : null };
}
