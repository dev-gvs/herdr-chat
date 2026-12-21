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

const isAgentSwitch = (sw) => Boolean(sw?.from?.agent && sw?.to?.agent && sw.from.agent !== sw.to.agent);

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

const isWorkRow = (r) => r.kind === "group" || r.commandDone || (r.kind === "item" && WORK.has(r.item.kind) && r.item.detail?.type !== "agent" && !r.item.shell);

// Indexes of the messages written on the way to a later one. A run the agent
// starts on its own opens with a host notice and no user message, so the answer
// before that notice is still an answer. One that was cut short says why.
function commentaryRows(rows, from) {
  const found = [];
  let followed = false;
  for (let i = rows.length - 1; i >= from; i--) {
    const it = rows[i].kind === "item" ? rows[i].item : null;
    if (it?.kind === "notice" && !it.taskResult && it.source === "host") followed = false;
    if (it?.kind !== "assistant") continue;
    if (followed && !it.streaming && !it.error && !CUT_SHORT.has(it.stopReason)) found.push(i);
    followed = true;
  }
  return found;
}

// T3 Code's selectRetainedTurnFoldAssistantIds and looksLikeInterimNarration
// (client-runtime/turnFoldReplies.ts): the replies a folded run keeps on screen
// besides its last one. A steer's echo already starts a run of its own.
const RICH_STRUCTURE_RE = /(?:^#{1,6}\s+\S|^```|^\|.+\|\s*$)/m;
const LIST_ITEM_RE = /^\s*(?:[-*+]|\d+\.)\s+\S/gm;
const QUESTION_TOOL_RE = /(?:^|[._:/-])(?:askuserquestion|ask_question)$/i;
const HOUSEKEEPING_TOOL_RE = /(?:^|[._:/-])(?:watch_pull_request|unwatch_pull_request|link_pull_requests?|link_issue|t3_background_wait|taskstop|manage_task|t3_preview_close|preview_close|device_close|t3_thread_organize)$/i;
const INTERIM_NARRATION_START_RE = /^(?:now )?(?:let me(?!\s+know\b)|i(?:['’]ll| will| am|['’]m) (?:now |going to )?(?:check|read|look|inspect|run|search|edit|update|fix|test|verify|start|open|create|write|build|investigate|fetch|pull|push|commit|wait|watch|review|compare|trace|find|grep|scan|query|continue|proceed|try|clean|kill|stop)|i(?:['’]m| am) (?:now |still |currently )?(?:checking|reading|looking|inspecting|running|searching|editing|updating|fixing|testing|verifying|starting|opening|creating|writing|building|investigating|fetching|pulling|pushing|committing|waiting|watching|reviewing|comparing|tracing|finding|grepping|scanning|querying|continuing|proceeding|trying|cleaning|killing|stopping))\b/i;
const MAX_HOUSEKEEPING_TOOLS = 4;
const MIN_ANSWER_LENGTH = 180;

const isShortInterimNarration = (text) => text.length < 320 && !text.includes("\n\n") && !RICH_STRUCTURE_RE.test(text) && !text.match(LIST_ITEM_RE) && INTERIM_NARRATION_START_RE.test(text);
const isThinReply = (text) => text.length <= 260 && !RICH_STRUCTURE_RE.test(text) && (text.match(LIST_ITEM_RE)?.length ?? 0) < 2;
const toolMatches = (it, re) => it?.kind === "tool" && re.test(it.name ?? "");

// The run's items from `from` in order, each with its row's index (a group gives one per card).
function runEntries(rows, from) {
  const out = [];
  for (let i = from; i < rows.length; i++) {
    const r = rows[i];
    for (const it of r.kind === "group" ? r.items : [r.kind === "item" ? r.item : null]) out.push({ row: i, it });
  }
  return out;
}

// The reply reached by walking back from `k` past thinking and whatever `skip` accepts.
function replyBefore(entries, k, skip) {
  for (let c = k - 1; c >= 0; c--) {
    const e = entries[c];
    if (e.it?.kind === "thinking" || skip(e.it)) continue;
    return e.it?.kind === "assistant" ? e : null;
  }
  return null;
}

// Row indexes of the replies to keep: the one before an answered question, and
// a real answer that a short sign-off followed.
function keptReplies(rows, from) {
  const entries = runEntries(rows, from);
  const kept = new Set();
  entries.forEach((e, k) => {
    if (!toolMatches(e.it, QUESTION_TOOL_RE) || e.it.status !== "done") return;
    const reply = replyBefore(entries, k, (it) => toolMatches(it, QUESTION_TOOL_RE));
    if (reply) kept.add(reply.row);
  });
  let last = entries.length - 1;
  while (last >= 0 && entries[last].it?.kind !== "assistant") last--;
  if (last < 0) return kept;
  const signOff = entries[last].it.text.trim();
  if (!isThinReply(signOff)) return kept;
  let housekeeping = 0;
  const reply = replyBefore(entries, last, (it) => {
    if (it?.kind === "assistant") return it.text.trim().length < MIN_ANSWER_LENGTH;
    if (!toolMatches(it, HOUSEKEEPING_TOOL_RE)) return false;
    return ++housekeeping <= MAX_HOUSEKEEPING_TOOLS;
  });
  const text = reply?.it.text.trim() ?? "";
  if (reply && text.length >= signOff.length * 1.5 && !isShortInterimNarration(text)) kept.add(reply.row);
  return kept;
}

// A finished run's work and commentary fold into one "Worked for …" row
// (t3code), placed where the first was, leaving the answer on screen; open
// (`isOpen(id)`), the rows follow it where they were. A run whose work failed
// folds too, so it can be collapsed; a failed or unfinished step after its last
// reply stays on screen beside the fold, out of its group (t3code). A run the
// person stopped stays unfolded while it's the latest, then folds as "You
// stopped after …" (t3code), whatever its stop left failed.
function foldRun(rows, from, ms, isOpen, stopped, latest, run) {
  if (stopped && latest) return;
  const standalone = stopped ? new Set() : splitTrailingUnsettled(rows, from);
  const work = [];
  for (let i = from; i < rows.length; i++) if (isWorkRow(rows[i]) && !standalone.has(rows[i].id)) work.push(i);
  const kept = keptReplies(rows, from);
  const hidden = [...work, ...commentaryRows(rows, from).filter((i) => !kept.has(i))].sort((a, b) => a - b);
  if (!hidden.length) return;
  const id = `w-${rows[hidden[0]].id}`;
  const open = isOpen(id);
  const first = rows[hidden[0]];
  const foldRow = { id, kind: "fold", ms, open, first: first.kind === "group" ? first.items[0].id : first.id, ...(stopped ? { stopped: true } : {}) };
  if (run.continued) foldRow.continued = true;
  if (run.cut) foldRow.cut = true;
  if (open) { if (run.cut || run.continued) foldRow.workRows = hidden.map(i => rows[i]); rows.splice(hidden[0], 0, foldRow); return; }
  for (let k = hidden.length - 1; k >= 0; k--) rows.splice(hidden[k], 1);
  rows.splice(hidden[0], 0, foldRow);
}

const unsettled = (it) => it.status === "error" || it.status === "running";

// The ids of the run's failed or unfinished steps after its last reply. A group
// holding one is split into its items, so the steps that finished still fold.
function splitTrailingUnsettled(rows, from) {
  let last = rows.length - 1;
  while (last >= from && !(rows[last].kind === "item" && rows[last].item.kind === "assistant")) last--;
  const ids = new Set();
  for (let i = rows.length - 1; i > last && i >= from; i--) {
    const r = rows[i];
    if (!isWorkRow(r)) continue;
    if (r.kind === "item") {
      if (unsettled(r.item)) ids.add(r.id);
      continue;
    }
    if (!r.items.some(unsettled)) continue;
    rows.splice(i, 1, ...r.items.map((it) => ({ id: it.id, kind: "item", item: it })));
    for (const it of r.items) if (unsettled(it)) ids.add(it.id);
  }
  return ids;
}

// state: ChatState. Returns rows: {id, kind: "item"|"group"|"footer"|"fold"|"activity", ...},
// with `rows.children` (childrenOf) for the agent cards. `isOpen(id)`: a fold the person opened.
export function buildRows(items, state, isOpen = (_id) => false, visibility = "showAll") {
  const rows = [];
  rows.children = childrenOf(items);
  if (state.forkSource) rows.push({ id: "fork-source", kind: "fork", source: state.forkSource });
  const commands = new Set(items.filter(it => it.kind === "tool" && it.detail?.type === "bash").map(it => it.id));
  const commandDone = it => it.taskResult?.status === "Finished" && !it.taskResult.members && !it.taskResult.exitCode &&
    (commands.has(it.taskResult.item) || it.taskResult.exitCode === 0);
  let group = null;
  let turn = null;
  const turns = [];
  const notified = new Set();
  const flush = () => {
    if (!group) return;
    if (group.length === 1) rows.push({ id: group[0].id, kind: "item", item: group[0], ...(commandDone(group[0]) ? { commandDone: true } : {}) });
    else rows.push({ id: `g-${group[0].id}`, kind: "group", items: group });
    group = null;
  };
  // Runs: from one user message to the next. The footer goes on the run's last row.
  let run = null;
  const endRun = (done, latest) => {
    if (!run) return;
    const r = run;
    run = null;
    if (!done || (!r.assistants.length && !r.stopped && !r.cut && !r.continued)) return;
    const foot = footerOf(r.assistants);
    const answer = r.assistants.at(-1);
    const end = r.cut || r.stopped ? r.end : answer?.completedAt ?? r.end;
    const span = end > r.start ? end - r.start : null;
    // A provider can include time before a steer in the next assistant step.
    const measured = r.cut || r.continued || answer?.completedAt != null;
    const ms = (r.cut || r.continued ? span : null) ?? r.durationMs ?? (span == null ? foot?.ms ?? null : measured ? span : Math.max(span, foot?.ms ?? 0));
    if (foot) foot.ms = ms;
    if (visibility === "zen") {
      for (const i of commentaryRows(rows, r.from)) rows.splice(i, 1);
    } else if (visibility === "showAll") {
      const parent = turn && (r.cut || r.continued) ? turn : null;
      foldRun(rows, r.from, ms, isOpen, r.stopped === true, latest, r);
      if (parent) {
        const child = rows.slice(r.from).find(row => row.kind === "fold");
        if (child) {
          child.parentFold = parent.id;
          parent.folds.push(child);
          parent.ms += ms || 0;
        }
      }
    }
    let tailIdx = rows.length;
    while (tailIdx > r.from && rows[tailIdx - 1]?.kind === "item" && rows[tailIdx - 1].item.shell) tailIdx--;
    const changed = changedFiles(r.tools ?? [], state.cwd);
    if (changed && visibility !== "zen") {
      // Under the answer, above its footer and actions (T3 Code); after the run's last row when that isn't an answer.
      const end = rows[tailIdx - 1];
      const ch = { id: `cf-${r.assistants[r.assistants.length - 1]?.id ?? r.user}`, ...changed };
      if (end?.kind === "item" && end.item.kind === "assistant") end.changed = ch;
      else { rows.splice(tailIdx, 0, { id: ch.id, kind: "changed", changed: ch }); tailIdx++; }
    }
    if (r.stopped) {
      const closed = rows.slice(r.from, tailIdx).some((row) => row.kind === "fold" && !row.open);
      if (!closed) { rows.splice(tailIdx, 0, { id: `interrupt-${r.user}`, kind: "interrupt" }); tailIdx++; }
    }
    if (!foot) return;
    const last = rows[tailIdx - 1];
    if (last?.kind === "item" && last.item.kind === "assistant") last.footer = foot;
    else rows.splice(tailIdx, 0, { id: `f-${r.assistants[r.assistants.length - 1].id}`, kind: "footer", answer, footer: foot });
  };
  for (const it of items) {
    if (it.kind === "gap") {
      flush();
      endRun(false, false);
      turn = null;
      rows.push(it);
      continue;
    }
    if (it.kind === "notice" && it.source === "session") {
      flush();
      endRun(true, false);
      turn = null;
      rows.push({ id: it.id, kind: "session" });
      continue;
    }
    if (it.parent) continue;
    if (it.taskResult?.status === "Ended" && !it.taskResult.members &&
        (state.provider === "codex" || commands.has(it.taskResult.item))) continue;
    if (it.runStart) {
      flush();
      endRun(true, false);
      turn = null;
      run = { assistants: [], from: rows.length, user: it.id, start: it.ts, end: it.ts };
    }
    if (it.kind === "user") {
      flush();
      if (it.steer && run) {
        run.cut = true;
        run.end = it.ts;
      }
      endRun(true, false);
      if (!it.steer || !turn) {
        const id = "turn-" + it.id;
        turn = { id, kind: "fold", whole: true, open: isOpen(id), folds: [], ms: 0 };
        turns.push(turn);
      }
      run = { continued: it.steer, assistants: [], from: rows.length, stopped: it.stopped, user: it.id, durationMs: it.durationMs, start: it.ts, end: it.ts + (it.durationMs ?? 0) };
    }
    if (run && commandDone(it) && (!it.taskResult.item || commands.has(it.taskResult.item)) &&
        (!commands.has(it.taskResult.item) || run.tools?.some(tool => tool.id === it.taskResult.item))) {
      if (visibility === "showAll") (group ??= []).push(it);
      continue;
    }
    if (run && it.kind === "tool" && !it.shell) (run.tools ??= []).push(it);
    if (run && !it.shell && typeof it.ts === "number" && (WORK.has(it.kind) || it.kind === "assistant")) {
      const end = it.completedAt ?? it.ts + (WORK.has(it.kind) ? it.durationMs ?? 0 : 0);
      run.end = Math.max(run.end ?? it.ts, end);
    }

    // An extension's notify that repeats an earlier one word for word (a startup
    // warning again after a resume): the first one says it.
    if (it.kind === "notice" && it.source === "notify") {
      const key = `${it.level}:${it.text ?? (it.spans ?? []).map((x) => x.text).join("")}`;
      if (notified.has(key)) continue;
      notified.add(key);
    }
    if (it.kind === "assistant") (run ??= { assistants: [], from: rows.length }).assistants.push(it);
    if (!visible(it)) continue;
    if (visibility !== "showAll" && WORK.has(it.kind) && !it.shell) {
      const failed = it.status === "error" || it.status === "declined";
      const pending = it.status === "pending" || it.status === "running";
      if (!failed && !(visibility === "hideSuccessful" && (pending || it.kind === "thinking"))) continue;
    }
    // A `!command` (shell.js) is the person's: a row of its own, never folded into the agent's work.
    if (WORK.has(it.kind) && !it.shell) {
      (group ??= []).push(it);
      continue;
    }
    flush();
    if (it.kind === "user" && isAgentSwitch(it.modelSwitch)) rows.push({ id: `ms-${it.id}`, kind: "switch", sw: it.modelSwitch });
    rows.push({ id: it.id, kind: "item", item: it });
  }
  flush();
  const working = state.phase === "working" || state.phase === "compacting";
  endRun(!working, true);
  const firsts = new Map();
  const concealed = new Set();
  for (const parent of turns) {
    if (parent.folds.length < 2) {
      if (parent.folds[0]) delete parent.folds[0].parentFold;
      continue;
    }
    if (!parent.open) for (const fold of parent.folds) {
      concealed.add(fold);
      for (const row of fold.workRows ?? []) concealed.add(row);
    }
    parent.first = parent.folds[0].first;
    firsts.set(parent.folds[0], parent);
  }
  if (firsts.size) {
    const projected = [];
    for (const row of rows) {
      const parent = firsts.get(row);
      if (parent) projected.push(parent);
      if (!concealed.has(row)) projected.push(row);
    }
    rows.length = 0;
    for (const row of projected) rows.push(row);
  }
  for (const child of state.created ?? []) {
    const next = rows.findIndex(r => r.item?.kind === "user" && r.item.ts > child.at);
    rows.splice(next < 0 ? rows.length : next, 0, {
      id: "created-" + child.chat, kind: child.fork ? "fork" : "created", target: child.chat, title: child.text,
    });
  }
  // As t3code: "Working for Ns" under the active turn's message, the live tail at the end.
  if (working) {
    let u = -1;
    for (let i = rows.length - 1; i >= 0; i--) if (rows[i].kind === "item" && (rows[i].item.kind === "user" || rows[i].item.runStart)) { u = i; break; }
    const compacting = state.phase === "compacting";
    const boundary = items.findLastIndex(it => !it.parent && (it.runStart || (it.kind === "user" && !it.steer)));
    const start = compacting ? items.findLast((it, i) => i > boundary && !it.parent && it.source === "compaction" && !it.compaction)?.ts : rows[u]?.item.ts;
    const active = new Set((state.background ?? []).map(task => task.item));
    const agents = items.filter((it, i) => it.detail?.type === "agent" && !it.taskOutcome &&
      (active.has(it.id) || state.foreground?.[it.toolCallId] || (i > boundary && ["pending", "running"].includes(it.status))));
    rows.splice(u + 1, 0, { id: "working", kind: "working", since: start ?? null, compacting, agents });
  }
  if (state.pendingHandoff && isAgentSwitch(state.pendingHandoff)) {
    rows.push({ id: "ms-pending", kind: "switch", sw: state.pendingHandoff });
  }
  if (working || state.dialog || state.phase === "starting") rows.push({ id: "activity", kind: "activity" });
  const ordinary = rows.map(({ item }) => item?.kind === "user" && !item.steer && !item.from && !item.modelSwitch &&
    !/^\s*<hc from="[^"]+"[^>]*>[\s\S]*<\/hc>\s*$/.test(item.text));
  for (const [i, row] of rows.entries()) {
    if (row.item?.kind !== "user") continue;
    Object.assign(row, {
      sameSteer: Boolean(row.item.steer && rows[i - 1]?.item?.steer),
      groupedWithPrevious: ordinary[i] && Boolean(ordinary[i - 1]),
      groupedWithNext: ordinary[i] && Boolean(ordinary[i + 1]),
    });
  }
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
  completion: ["finished", "background command"], bash: ["Ran", "command"], read: ["read", "file"], edit: ["edited", "file"], write: ["wrote", "file"],
  search: ["searched", "time"], web: ["made", "web lookup"], agent: ["ran", "agent"], generic: ["called", "tool"],
};

// The item a find from row `id` (the first on screen) starts at: an item's own, a
// group's or a fold's first. A footer, a model switch or the working row has
// no match of its own, so the row after it.
export function findStart(rows, id) {
  const at = rows.findIndex((r) => r.id === id);
  if (at < 0) return null;
  for (const r of rows.slice(at)) {
    if (r.kind === "item") return r.id;
    if (r.kind === "group") return r.items[0].id;
    if (r.kind === "fold") return r.first;
  }
  return null;
}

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
    const type = it.taskResult ? "completion" : it.detail?.type ?? "generic";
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
