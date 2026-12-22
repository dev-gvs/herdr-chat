// A Claude Code transcript on disk → the normalized events that rebuild the
// timeline. `--resume` replays nothing on stdout, so this is the only history.
// The active branch is the parentUuid chain back from the last record;
// compaction boundaries continue through logicalParentUuid, so what came
// before a compaction stays visible (with a compaction notice), as live.
import { eachLine } from "../../jsonl.ts";
import { existsSync } from "node:fs";
import { basename, join, dirname } from "node:path";
import { Workflows } from "./workflow.ts";
import { readTranscript, promptText } from "./sessions.ts";
import { claudeToolArt, imagesOf, stopHookNotice, textOf, toolEnded, usageOf } from "./mapper.ts";
import { shellEvents, shellOutput, splitShellBlocks } from "./shell.ts";
import type { NormalizedEvent, AssistantBlock, StopReason } from "../types.ts";

type Rec = Record<string, any>;

const STOP: Record<string, StopReason> = { end_turn: "stop", stop_sequence: "stop", tool_use: "toolUse", max_tokens: "length", refusal: "error" };

function tsOf(r: Rec): number | undefined {
  const t = typeof r.timestamp === "string" ? Date.parse(r.timestamp) : NaN;
  return Number.isFinite(t) ? t : undefined;
}

/** The records of the active branch, oldest first: back from the last record, or from `upTo`. */
function activeBranch(records: Rec[], upTo?: string): Rec[] {
  const byUuid = new Map<string, Rec>();
  let leaf: Rec | null = null;
  for (const r of records) {
    if (typeof r.uuid !== "string" || r.isSidechain) continue;
    byUuid.set(r.uuid, r);
    if (r.type === "user" || r.type === "assistant" || r.type === "system" || r.type === "attachment") leaf = r;
  }
  if (upTo) leaf = byUuid.get(upTo) ?? null;
  const chain: Rec[] = [];
  const seen = new Set<string>();
  for (let r = leaf; r && !seen.has(r.uuid); ) {
    seen.add(r.uuid);
    chain.push(r);
    const up = r.parentUuid ?? r.logicalParentUuid;
    r = typeof up === "string" ? byUuid.get(up) ?? null : null;
  }
  return chain.reverse();
}

function localStdout(text: string): string | null {
  const m = /^\s*<local-command-stdout>([\s\S]*?)<\/local-command-stdout>\s*$/.exec(text);
  return m ? m[1]!.trim() : null;
}

/** `shell`: the TUI's `!command` whose output row is the next record. */
type Outcome = { status: string; output: string; ts?: number };

function replayRecords(path: string): Rec[] {
  // Large tool outputs and request snapshots can push the final report past the session picker's read limit.
  const records: Rec[] = [];
  try {
    eachLine(path, head => !/^\{"type":"api-request/.test(head), line => {
      try {
        const r = JSON.parse(line);
        if (r && typeof r === "object" && !String(r.type).startsWith("api-request")) records.push(r);
      } catch {}
    });
  } catch { return []; }
  return records;
}

function taskOutcomes(branch: Rec[]): Map<string, Outcome> {
  const outcomes = new Map<string, Outcome>();
  for (const r of branch) {
    let id, status, output;
    if (r.type === "system" && r.subtype === "task_notification") {
      id = r.task_id;
      status = r.status;
      output = r.result ?? r.summary;
    } else if (r.type === "user" && r.origin?.kind === "task-notification") {
      const text = textOf(r.message?.content);
      id = /<task-id>([^<]+)<\/task-id>/.exec(text)?.[1];
      status = /<status>([^<]+)<\/status>/.exec(text)?.[1];
      output = /<result>([\s\S]*?)<\/result>/.exec(text)?.[1] ?? /<summary>([\s\S]*?)<\/summary>/.exec(text)?.[1];
    }
    if (typeof id === "string" && ["completed", "failed", "stopped", "killed"].includes(status)) {
      outcomes.set(id, { status, output: typeof output === "string" ? output.trim() : "", ts: tsOf(r) });
    }
  }
  return outcomes;
}

// Claude can append a parallel launch receipt as a sibling of the next assistant block.
function restoreLaunches(records: Rec[], branch: Rec[]): Rec[] {
  const calls = new Map<string, Rec>();
  for (const r of branch) {
    if (!Array.isArray(r.message?.content)) continue;
    for (const b of r.message.content) {
      if (r.type === "assistant" && b?.type === "tool_use" && ["Agent", "Task"].includes(b.name)) calls.set(b.id, r);
      if (r.type === "user" && b?.type === "tool_result") calls.delete(b.tool_use_id);
    }
  }
  if (!calls.size) return branch;
  const receipts = new Map<Rec, Rec[]>();
  for (const r of records) {
    if (r.type !== "user" || r.isSidechain || r.toolUseResult?.status !== "async_launched" || !Array.isArray(r.message?.content)) continue;
    for (const b of r.message.content) {
      const call = b?.type === "tool_result" && calls.get(b.tool_use_id);
      if (!call || (r.sourceToolAssistantUUID ?? r.parentUuid) !== call.uuid) continue;
      const list = receipts.get(call) ?? [];
      list.push({ ...r, message: { content: [b] } });
      receipts.set(call, list);
      calls.delete(b.tool_use_id);
    }
  }
  const result: Rec[] = [];
  let pending: Rec[] = [];
  for (const r of branch) {
    if (pending.length && r.type !== "assistant") {
      result.push(...pending);
      pending = [];
    }
    result.push(r);
    pending.push(...(receipts.get(r) ?? []));
  }
  return result.concat(pending);
}

function handback(sub: Rec[]): Outcome | undefined {
  const last = sub.at(-1);
  if (last?.type !== "user") return;
  const result = last.message.content.find((b: Rec) => b.type === "tool_result" && !b.is_error);
  const blocks = sub.at(-2)?.message?.content;
  if (!result || !Array.isArray(blocks)) return;
  const report = blocks.find((b: Rec) => b.name === "SubagentHandback" && b.id === result.tool_use_id);
  if (typeof report?.input?.message === "string") return { status: "completed", output: report.input.message, ts: tsOf(last) };
}

type Ctx = { outcomes: Map<string, Outcome>; launches?: Map<string, string>; visited: Set<string>; names: Map<string, string>; out: NormalizedEvent[]; sessionDir: string; shell?: { id: string; command: string } };

function flushShell(ctx: Ctx): void {
  if (ctx.shell) ctx.out.push(...shellEvents(ctx.shell.id, { command: ctx.shell.command, stdout: "", stderr: "", code: null, notRun: "No result was recorded." }));
  ctx.shell = undefined;
}

/** A user record's `!command`s (shell.ts) as shell cards. */
function emitShell(r: Rec, ctx: Ctx, ts: number | undefined): void {
  const c = r.message?.content;
  const texts: string[] = typeof c === "string" ? [c] : Array.isArray(c) ? c.filter((b: Rec) => b?.type === "text").map((b: Rec) => String(b.text)) : [];
  const out = ctx.shell && texts.length === 1 ? shellOutput(texts[0]!) : null;
  if (ctx.shell && out) {
    ctx.out.push(...shellEvents(ctx.shell.id, { command: ctx.shell.command, ...out }, ts));
    ctx.shell = undefined;
    return;
  }
  flushShell(ctx);
  const { runs, rest } = splitShellBlocks(texts);
  runs.forEach((run, i) => {
    const id = `${r.uuid}:sh${i}`;
    if (run.open && i === runs.length - 1 && !rest.length) ctx.shell = { id, command: run.command };
    else ctx.out.push(...shellEvents(id, run, ts));
  });
}

function emitAssistant(group: Rec[], ctx: Ctx, parent?: string): void {
  const first = group[0]!;
  const m: Rec = first.message ?? {};
  const blocks: Rec[] = group.flatMap((r) => (Array.isArray(r.message?.content) ? r.message.content : []));
  const last = group.at(-1)!.message ?? {};
  const ts = tsOf(first);
  const p = parent ? { parent } : {};
  const content: (AssistantBlock | null)[] = blocks.map((b) => {
    if (b.type === "text") return b.text ? { type: "text", text: String(b.text) } : null;
    if (b.type === "thinking") return b.thinking ? { type: "thinking", text: String(b.thinking) } : null;
    if (b.type === "tool_use") {
      ctx.names.set(String(b.id), String(b.name ?? "tool"));
      if ((b.name === "Agent" || b.name === "Task") && typeof b.input?.name === "string" && b.input.name) {
        const alias = "name:" + b.input.name;
        ctx.launches?.set(alias, ctx.launches.has(alias) ? "" : String(b.id));
      }
      return { type: "toolCall", callId: String(b.id), name: String(b.name ?? "tool"), args: b.input };
    }
    return null;
  });
  if (parent) {
    // Live, a subagent's messages arrive one record at a time with no stop reason.
    for (const r of group) {
      const c: Rec[] = Array.isArray(r.message?.content) ? r.message.content : [];
      const texts = c.map((b) => (b.type === "text" && b.text ? { type: "text" as const, text: String(b.text) } : b.type === "thinking" && b.thinking ? { type: "thinking" as const, text: String(b.thinking) } : null));
      if (texts.some(Boolean)) ctx.out.push({ type: "assistant_end", content: texts, ...p, ...(tsOf(r) ? { ts: tsOf(r) } : {}) });
      for (const b of c) {
        if (b.type !== "tool_use") continue;
        ctx.names.set(String(b.id), String(b.name ?? "tool"));
        ctx.out.push({ type: "tool_call", ...claudeToolArt(r, b), callId: String(b.id), name: String(b.name ?? "tool"), args: b.input, ...p, ...(ts ? { ts } : {}) });
      }
    }
    return;
  }
  const synthetic = m.model === "<synthetic>";
  const stop = typeof last.stop_reason === "string" ? STOP[last.stop_reason] ?? "stop" : blocks.at(-1)?.type === "tool_use" ? "toolUse" : "stop";
  const isError = typeof first.error === "string" || first.isApiErrorMessage === true;
  const usage = synthetic ? undefined : usageOf(last.usage);
  ctx.out.push({
    type: "assistant_end", content, stopReason: isError ? "error" : stop, ...(isError ? { error: textOf(blocks) || String(first.error) } : {}),
    ...(usage ? { usage } : {}), ...(!synthetic && typeof m.model === "string" ? { model: m.model } : {}), ...(ts ? { ts } : {}),
  });
  for (const r of group) {
    if (!Array.isArray(r.message?.content)) continue;
    for (const b of r.message.content) {
      if (b.type !== "tool_use") continue;
      ctx.out.push({ type: "tool_call", ...claudeToolArt(r, b), callId: String(b.id), name: String(b.name ?? "tool"), args: b.input, ...(ts ? { ts } : {}) });
    }
  }
}

function emitRecords(records: Rec[], ctx: Ctx, parent?: string): void {
  const workflows = new Workflows();
  let group: Rec[] = [];
  const flush = () => {
    if (group.length) emitAssistant(group, ctx, parent);
    group = [];
  };
  for (const r of records) {
    if (r.type === "assistant") {
      if (group.length && group[0]!.message?.id !== r.message?.id) flush();
      group.push(r);
      continue;
    }
    if (r.type !== "user" && r.type !== "system") continue;
    flush();
    const ts = tsOf(r);
    const t = ts ? { ts } : {};
    const p = parent ? { parent } : {};
    if (r.type === "system") {
      if (parent) continue;
      const members = workflows.update(r, r.tool_use_id);
      if (members && r.subtype === "task_notification") {
        ctx.out.push({ type: "task_finished", task: r.task_id, callId: r.tool_use_id, members,
          label: r.description || "Workflow", status: r.status === "failed" ? "Failed" :
            r.status === "stopped" || r.status === "killed" ? "Stopped" : "Finished", ...t });
        workflows.finish(r.task_id, r.tool_use_id);
      }
      if (r.subtype === "compact_boundary") {
        const md: Rec = r.compactMetadata ?? r.compact_metadata ?? {};
        const before = md.preTokens ?? md.pre_tokens;
        ctx.out.push({ type: "notice", level: "info", source: "compaction", text: `Compacted the conversation (${Math.round((typeof before === "number" ? before : 0) / 1000)}k tokens before).`, ...t });
      } else if (r.subtype === "local_command" && typeof r.content === "string") {
        const stdout = localStdout(r.content);
        if (stdout !== null) {
          if (stdout) ctx.out.push({ type: "assistant_end", content: [{ type: "text", text: stdout }], stopReason: "stop", ...t });
        } else {
          const cmd = promptText({ type: "user", message: { content: r.content } });
          if (cmd) ctx.out.push({ type: "user_message", text: cmd, images: 0, source: "composer", ...t });
        }
      }
      continue;
    }
    workflows.launch(r);
    const c = r.message?.content;
    if (Array.isArray(c) && c.some((b: Rec) => b?.type === "tool_result")) {
      for (const b of c) {
        if (b?.type !== "tool_result") continue;
        const declined = r.permissionDecision?.decision === "reject" || r.toolDenialKind === "permission-rule";
        const name = ctx.names.get(String(b.tool_use_id)) ?? "tool";
        const end = { ...toolEnded(b, name, r.toolUseResult, declined, parent), ...t };
        // A subagent's own steps live in their own file, nested under its card.
        const agentId = r.toolUseResult?.agentId ?? r.toolUseResult?.agent_id ??
          /(?:^|\n)agentId:\s*([\w-]+)/.exec(textOf(b.content))?.[1];
        if ((name === "Agent" || name === "Task") && typeof agentId === "string" && /^[\w-]+$/.test(agentId)) {
          const asyncLaunch = r.toolUseResult?.status === "async_launched" && !end.isError && !declined;
          let outcome = ctx.outcomes.get(agentId);
          const visited = ctx.visited.has(agentId);
          ctx.visited.add(agentId);
          ctx.launches?.set(agentId, String(b.tool_use_id));
          const file = join(ctx.sessionDir, "subagents", `agent-${agentId}.jsonl`);
          if (!visited && existsSync(file)) {
            const sub = replayRecords(file).filter((x) => x.type === "assistant" || (x.type === "user" && Array.isArray(x.message?.content) && x.message.content.some((b: Rec) => b?.type === "tool_result")));
            const report = handback(sub);
            if (report && (!outcome || outcome.status === "completed" || (report.ts ?? 0) > (outcome.ts ?? 0))) outcome = report;
            // The subagent's final report is the Agent card's output; live it isn't sent as a message.
            while (sub.length && sub.at(-1)!.type === "assistant" && !sub.at(-1)!.message?.content?.some((b: Rec) => b?.type === "tool_use")) sub.pop();
            emitRecords(sub, ctx, String(b.tool_use_id));
          }
          if (asyncLaunch) {
            if (!outcome) {
              ctx.out.push({ type: "tool_started", name, callId: end.callId, parent, backgroundTask: agentId, ...t });
              continue;
            } else {
              end.output = outcome.output;
              end.isError = outcome.status === "failed";
              end.declined = outcome.status === "stopped" || outcome.status === "killed";
              if (ts !== undefined && outcome.ts !== undefined) end.durationMs = Math.max(0, outcome.ts - ts);
            }
          }
        }
        ctx.out.push(end);
      }
      continue;
    }
    if (parent) continue;
    if (/^\[Request interrupted by user/.test(textOf(c).trim())) {
      ctx.out.push({ type: "run_stopped", ...t });
      continue;
    }
    const hook = stopHookNotice(r);
    if (hook) {
      ctx.out.push({ ...hook, ...t });
      continue;
    }
    if (!r.isMeta && !r.isCompactSummary) emitShell(r, ctx, ts);
    const text = promptText(r);
    // Our /compact isn't a prompt (live it's a compaction, shown by the boundary's notice).
    if (text === null || /^\/compact(\s|$)/.test(text)) continue;
    const images = imagesOf(c);
    ctx.out.push({ type: "user_message", text, images: images.length, ...(images.length ? { imageBlocks: images } : {}), source: "composer", ...t, ...p });
  }
  flush();
}

/** `upTo`: the record the branch ends at (a fork's `--resume-session-at`), else the last one. */
export function historyEvents(path: string, upTo?: string, launches?: Map<string, string>): NormalizedEvent[] {
  const records = replayRecords(path);
  if (!records.length) return [];
  const active = activeBranch(records, upTo);
  const ctx: Ctx = { outcomes: taskOutcomes(active), launches, visited: new Set(), names: new Map(), out: [], sessionDir: join(dirname(path), basename(path).replace(/\.jsonl$/, "")) };
  const branch = upTo ? active : restoreLaunches(records, active);
  if (launches) {
    const calls = new Set<string>();
    for (const r of branch) {
      if (r.type !== "assistant" || !Array.isArray(r.message?.content)) continue;
      for (const b of r.message.content) if (b.type === "tool_use" && ["Agent", "Task"].includes(b.name)) calls.add(b.id);
    }
    // A launch can have progress records but no tool result after an interrupted turn.
    for (const r of records) {
      const call = r.parentToolUseID ?? r.parent_tool_use_id ?? r.tool_use_id;
      if (!calls.has(call)) continue;
      for (const id of [r.data?.agentId, r.agentId, r.agent_id, r.task_id]) {
        if (typeof id === "string" && id && !launches.has(id)) launches.set(id, call);
      }
    }
  }
  emitRecords(branch, ctx);
  flushShell(ctx);
  return ctx.out;
}

/**
 * The person's prompts on the active branch, oldest first, each with `at`:
 * the last assistant message before it, where a fork resumes
 * (`--resume-session-at`); null for the first prompt (nothing before it).
 */
export function forkPoints(path: string): { id: string; text: string; at: string | null }[] {
  const out: { id: string; text: string; at: string | null }[] = [];
  let at: string | null = null;
  for (const r of activeBranch(readTranscript(path))) {
    if (r.type === "assistant") at = r.uuid;
    const text = promptText(r);
    if (text !== null && r.type === "user") out.push({ id: r.uuid, text, at });
  }
  return out;
}

/** Whether a transcript has anything to show. */
export function hasMessages(path: string): boolean {
  if (!existsSync(path)) return false;
  return readTranscript(path).some((r) => !r.isSidechain && (r.type === "assistant" || promptText(r) !== null));
}
