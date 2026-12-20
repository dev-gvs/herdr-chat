import { readFileSync, realpathSync, statSync } from "node:fs";
import { join, sep } from "node:path";
import type { WorkflowMember } from "../types.ts";
import { configDir } from "./sessions.ts";

type RecordData = Record<string, any>;

function answer(dir: string | undefined, agent: string): string | undefined {
  if (!dir || !/^[a-zA-Z0-9_-]+$/.test(agent)) return;
  try {
    const file = realpathSync(join(dir, "agent-" + agent + ".jsonl"));
    if (!file.startsWith(realpathSync(join(configDir(), "projects")) + sep)) return;
    const stat = statSync(file);
    if (!stat.isFile() || stat.size > 4 * 1024 * 1024) return;
    let latest: string | undefined;
    for (const line of readFileSync(file, "utf8").split("\n")) {
      if (!line) continue;
      const r = JSON.parse(line);
      if (r.type !== "assistant" || !Array.isArray(r.message?.content)) continue;
      const text = r.message.content.filter((b: RecordData) => b.type === "text").map((b: RecordData) => b.text).join("\n");
      if (text.trim()) latest = text.slice(0, 8192);
    }
    return latest;
  } catch { return; }
}

export class Workflows {
  readonly stopping = new Set<string>();
  private paths = new Map<string, string>();
  private runs = new Map<string, Map<string, WorkflowMember>>();

  launch(rec: RecordData) {
    const ack = rec.tool_use_result ?? rec.toolUseResult;
    if (ack?.taskType !== "local_workflow" || typeof ack.transcriptDir !== "string") return;
    const content = rec.message?.content;
    const call = Array.isArray(content) && content.find(b => b?.type === "tool_result")?.tool_use_id;
    if (typeof call === "string") this.paths.set(call, ack.transcriptDir);
  }

  update(rec: RecordData, call?: string): WorkflowMember[] | undefined {
    const id = rec.task_id;
    if (typeof id !== "string") return;
    const members = this.runs.get(id) ?? new Map<string, WorkflowMember>();
    const status = rec.status ?? rec.patch?.status;
    const stopped = status === "stopped" || status === "killed" || (this.stopping.has(id) && status !== "completed");
    const snapshot = Array.isArray(rec.workflow_progress) ? rec.workflow_progress : [];
    const phases = new Map<number, string>();
    for (const phase of snapshot) if (phase?.type === "workflow_phase" && typeof phase.title === "string") phases.set(phase.index, phase.title);
    for (const m of snapshot) {
      if (m?.type !== "workflow_agent" || !Number.isSafeInteger(m.index) || typeof m.label !== "string") continue;
      const attempt = Number.isSafeInteger(m.attempt) ? m.attempt : 1;
      const key = m.index + ":" + attempt;
      const prev = members.get(key);
      const state = m.state === "done" ? "Completed" : m.state === "error" ? (stopped && prev?.state !== "Failed" ? "Stopped" : "Failed") :
        m.state === "queued" || m.startedAt == null ? "Queued" : "Running";
      const result = (state === "Completed" && prev?.state === "Completed" ? prev.result : undefined)
        ?? (state === "Completed" && typeof m.agentId === "string" ? answer(this.paths.get(call ?? ""), m.agentId) : undefined)
        ?? (typeof m.resultPreview === "string" ? m.resultPreview.slice(0, 8192) : prev?.result);
      for (const prior of members.values()) {
        if (prior.index === m.index && prior.attempt < attempt && ["Queued", "Running"].includes(prior.state)) prior.state = "Retried";
      }
      members.set(key, { index: m.index, attempt, label: m.label, state, result,
        phase: typeof m.phaseTitle === "string" ? m.phaseTitle : phases.get(m.phaseIndex) ?? prev?.phase });
    }
    if (!members.size) return;
    this.runs.set(id, members);
    if (stopped || status === "failed" || status === "completed") {
      for (const m of members.values()) if (["Running", "Queued"].includes(m.state)) m.state = stopped ? "Stopped" : "Ended";
    }
    return Array.from(members.values(), m => ({ ...m }));
  }

  finish(id: string, call?: string) {
    this.stopping.delete(id);
    this.runs.delete(id);
    if (call) this.paths.delete(call);
  }
}
