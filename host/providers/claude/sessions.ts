// Claude Code's session files: ~/.claude/projects/<cwd, non-alphanumerics → '-'>/<id>.jsonl
// ($CLAUDE_CONFIG_DIR instead of ~/.claude), and the CLI's live-process registry
// ~/.claude/sessions/<pid>.json.
import { readdirSync, statSync, readFileSync, realpathSync, openSync, readSync, closeSync, existsSync } from "node:fs";
import { join, basename, isAbsolute } from "node:path";
import { homedir } from "node:os";
import { createHash } from "node:crypto";
import type { SessionInfo, SessionScope } from "../types.ts";
import { jsonlFiles, subdirs } from "../../jsonl.ts";
import { shellInput, shellOutput, splitShellBlocks } from "./shell.ts";
import { typedSkills } from "./skills.ts";

type Rec = Record<string, any>;

export function configDir(): string {
  return process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude");
}

/** The CLI resolves the cwd (macOS /tmp → /private/tmp), then replaces every non-alphanumeric with '-'. */
export function projectDir(cwd: string): string {
  let real = cwd;
  try {
    real = realpathSync(cwd);
  } catch {}
  let enc = real.replace(/[^A-Za-z0-9]/g, "-");
  // Long names are cut and given a hash (sessions docs); 200 is the CLI's limit.
  if (enc.length > 200) enc = enc.slice(0, 200) + "-" + createHash("sha256").update(real).digest("hex").slice(0, 8);
  return join(configDir(), "projects", enc);
}

export function sessionPath(cwd: string, id: string): string {
  return join(projectDir(cwd), `${id}.jsonl`);
}

export function sessionIdOf(path: string): string {
  return basename(path).replace(/\.jsonl$/, "");
}

const MAX_READ = 32 * 1024 * 1024;

/** The records of a transcript (at most 32 MiB of it); unparsable lines are skipped. */
export function readTranscript(path: string): Rec[] {
  let size: number;
  try {
    size = statSync(path).size;
  } catch {
    return [];
  }
  const n = Math.min(size, MAX_READ);
  const buf = Buffer.alloc(n);
  const fd = openSync(path, "r");
  try {
    readSync(fd, buf, 0, n, 0);
  } finally {
    closeSync(fd);
  }
  const out: Rec[] = [];
  for (const line of buf.toString("utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line);
      if (r && typeof r === "object") out.push(r);
    } catch {}
  }
  return out;
}

function* recentRecords(path: string, marker: string): Generator<Rec> {
  let size: number;
  try {
    size = statSync(path).size;
  } catch {
    return;
  }
  const n = Math.min(size, 4 * 1024 * 1024);
  const buf = Buffer.alloc(n);
  const fd = openSync(path, "r");
  try {
    readSync(fd, buf, 0, n, size - n);
  } finally {
    closeSync(fd);
  }
  const lines = buf.toString("utf8").split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (!line.includes(marker)) continue;
    try {
      yield JSON.parse(line);
    } catch {}
  }
}

export function transcriptFolder(file: string, fallback: string): string {
  const id = sessionIdOf(file);
  if (sessionPath(fallback, id) === file) return fallback;
  for (const r of recentRecords(file, '"relocated"')) {
    if (r?.type !== "relocated" || r.sessionId !== id) continue;
    const cwd = r.relocatedCwd;
    if (typeof cwd === "string" && isAbsolute(cwd) && sessionPath(cwd, id) === file) return cwd;
  }
  return fallback;
}

// Claude moves the transcript on EnterWorktree, even when Herdr launched it in the parent checkout.
export function relocatedSession(file: string, cwd: string): string {
  if (existsSync(file)) return file;
  const id = sessionIdOf(file);
  if (!/^[a-f0-9-]{36}$/i.test(id)) return file;
  const original = sessionPath(cwd, id);
  if (existsSync(original)) return original;
  for (const dir of subdirs(join(configDir(), "projects"))) {
    const candidate = join(dir, basename(file));
    if (!existsSync(candidate)) continue;
    for (const r of recentRecords(candidate, '"worktree-state"')) {
      if (r?.type !== "worktree-state" || r.sessionId !== id) continue;
      const wt = r.worktreeSession;
      if (wt && (wt.originalCwd === cwd || wt.preEnterOriginalCwd === cwd) &&
          typeof wt.worktreePath === "string" && sessionPath(wt.worktreePath, id) === candidate) return candidate;
      break;
    }
  }
  return file;
}

/**
 * The model and effort of a transcript's last answer. Claude Code doesn't
 * restore them on --resume; a chat should come back as it was left.
 */
export function lastPicks(path: string): { model?: string; effort?: string } {
  for (const r of recentRecords(path, '"assistant"')) {
    const model = r?.type === "assistant" ? r.message?.model : undefined;
    if (typeof model !== "string" || model.startsWith("<")) continue;
    return { model, ...(typeof r.effort === "string" ? { effort: r.effort } : {}) };
  }
  return {};
}

/**
 * A slash command's transcript text → `/name args`; null for other text.
 * Claude Code has written `<command-message>` both before and after `<command-name>`.
 */
export function commandPrompt(text: string): string | null {
  const t = text.trim();
  if (!/^<command-(name|message)>/.test(t)) return null;
  const name = /<command-name>\/?([^<]*)<\/command-name>/.exec(t)?.[1]?.trim();
  if (!name) return null;
  const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(t)?.[1]?.trim();
  return `/${name}${args ? " " + args : ""}`;
}

/**
 * Whether the session was started in Claude Code's Code Mode (experimental),
 * whose `repl-mode` records say so. Claude Code resumes such a session only in
 * its terminal (`CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1 claude --resume <id>`):
 * `claude -p --resume` exits with "This session was started in Code Mode …
 * so it can't be resumed here" (2.1.329), so a chat can't take it over.
 */
export function codeModeSession(path: string): boolean {
  return readTranscript(path).some((r) => r.type === "repl-mode" && r.replMode === true);
}

/** A user record that a person typed (not a tool result, a CLI marker or a meta record). */
export function promptText(r: Rec): string | null {
  if (r.type !== "user" || r.isSidechain || r.isMeta || r.isCompactSummary) return null;
  const c = r.message?.content;
  let text: string;
  if (typeof c === "string") {
    // A `!command`'s rows (shell.ts) aren't prompts.
    if (shellInput(c) !== null || shellOutput(c)) return null;
    text = c;
  } else if (Array.isArray(c)) {
    if (c.some((b: Rec) => b?.type === "tool_result")) return null;
    text = splitShellBlocks(c.filter((b: Rec) => b?.type === "text").map((b: Rec) => String(b.text))).rest.join("\n");
    if (!text && !c.some((b: Rec) => b?.type === "image")) return null;
  } else return null;
  const cmd = commandPrompt(text);
  if (cmd) return cmd;
  if (/^<local-command-(stdout|stderr|caveat)>/.test(text.trim())) return null;
  if (/^\[Request interrupted by user/.test(text.trim())) return null;
  return typedSkills(text);
}

export function describeSession(path: string): SessionInfo | null {
  let st;
  try {
    st = statSync(path);
  } catch {
    return null;
  }
  let name: string | null = null;
  let first = "";
  let count = 0;
  let cwd: string | null = null;
  const ids = new Set<string>();
  for (const r of readTranscript(path)) {
    if (r.type === "custom-title" && typeof r.customTitle === "string") name = r.customTitle || null;
    if (!cwd && typeof r.cwd === "string" && r.cwd) cwd = r.cwd;
    if (r.isSidechain) continue;
    const p = promptText(r);
    if (p !== null) {
      count++;
      if (!first) first = p.slice(0, 200);
    } else if (r.type === "assistant" && !r.isVirtual && typeof r.message?.id === "string" && !ids.has(r.message.id)) {
      // (Code Mode records each call its code made as an assistant record of its own, `isVirtual`: not a message.)
      ids.add(r.message.id);
      count++;
    }
  }
  return { path, name, firstMessage: first, modified: st.mtimeMs, messageCount: count, cwd };
}

/**
 * This cwd's session files, or with `all` every project's (ours are `entrypoint:
 * sdk-cli`; the TUI's own picker hides them, ours doesn't).
 */
export function sessionFiles(cwd: string, scope: SessionScope): string[] {
  return jsonlFiles(scope === "all" ? subdirs(join(configDir(), "projects")) : [projectDir(cwd)]);
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Another live Claude Code process on this session, from the CLI's own registry. */
export function liveHolder(sessionId: string, exceptPid?: number): { pid: number; kind?: string } | null {
  const dir = join(configDir(), "sessions");
  if (!existsSync(dir)) return null;
  let names: string[] = [];
  try {
    names = readdirSync(dir);
  } catch {
    return null;
  }
  for (const n of names) {
    if (!n.endsWith(".json")) continue;
    try {
      const r = JSON.parse(readFileSync(join(dir, n), "utf8"));
      if (r?.sessionId === sessionId && typeof r.pid === "number" && r.pid !== exceptPid && pidAlive(r.pid)) return { pid: r.pid, kind: r.kind };
    } catch {}
  }
  return null;
}

/**
 * `effortLevel` and `permissions.defaultMode` from the user's settings, if set, and
 * `model`: the model Claude Code starts on without `--model`, in its order: the
 * settings' `env.ANTHROPIC_MODEL` (the env block overrides the process env), then
 * our env's `ANTHROPIC_MODEL` (the CLI inherits it), then the settings' `model`.
 * Project settings can still override it; the CLI's init reports what it really runs.
 */
export function readUserSettings(): { effortLevel?: string; defaultMode?: string; model?: string } {
  let s: Rec = {};
  try {
    const text = readFileSync(join(configDir(), "settings.json"), "utf8");
    // Claude Code accepts trailing commas here; a strict parse would drop the user's defaultMode and effort.
    try {
      s = JSON.parse(text) ?? {};
    } catch {
      s = JSON.parse(text.replace(/,(\s*[}\]])/g, "$1")) ?? {};
    }
  } catch {}
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
  const model = str(s.env?.ANTHROPIC_MODEL) ?? str(process.env.ANTHROPIC_MODEL) ?? str(s.model);
  return {
    ...(typeof s.effortLevel === "string" ? { effortLevel: s.effortLevel } : {}),
    ...(typeof s.permissions?.defaultMode === "string" ? { defaultMode: s.permissions.defaultMode } : {}),
    ...(model ? { model } : {}),
  };
}
