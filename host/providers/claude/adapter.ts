// Claude Code as a provider: `claude -p` in stream-json mode with the control
// protocol (docs/dev/research/provider-claude.md §1, §7). The user's own CLI and
// login; no API keys, no SDK runtime.
import { modelDetails } from "../types.ts";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, unlinkSync, statSync, writeFileSync } from "node:fs";
import { ControlTimeout, ClaudeProcess } from "./process.ts";
import type { ClaudeRecord } from "./process.ts";
import { compactCopy, copyTranscript } from "./compact-copy.ts";
import { Workflows } from "./workflow.ts";
import { ClaudeMapper } from "./mapper.ts";
import { ClaudeMcp } from "./mcp.ts";
import { agentEnv } from "../env.ts";
import { CHAT_INSTRUCTIONS, withAppendedPrompt } from "../instructions.ts";
import type { Priority } from "./mapper.ts";
import { historyEvents, hasMessages, forkPoints } from "./history.ts";
import { relocatedSession, transcriptFolder, sessionPath, sessionIdOf, sessionFiles, describeSession, liveHolder, readUserSettings, lastPicks, codeModeSession } from "./sessions.ts";
import type {
  ProviderAdapter, AdapterHost, AdapterOptions, Capabilities, StartInfo, NormalizedEvent, AskAnswer, ImageBlock, ModelInfo,
  AgentCommand, AgentModel, SessionSource, UsageInfo, Prompt, Disposition, PermissionMode, PermissionChoice, ForkPoint, Question,
} from "../types.ts";
import { CLAUDE_TOOLS } from "./tools.ts";
import { DocumentBudget, type DocumentBlock } from "../../documents.ts";
import { ClaudeShell } from "./shell.ts";
import { ClaudeBackground, lostWorkNote } from "./background.ts";
import { usageWindows } from "./limits.ts";
import { asSent } from "./skills.ts";

type Rec = Record<string, any>;

export const CLAUDE_PERMISSION_MODES: PermissionMode[] = [
  { id: "default", label: "Ask", description: "Ask before edits and commands" },
  { id: "acceptEdits", label: "Accept edits", description: "Edit files without asking; ask for commands" },
  { id: "plan", label: "Plan", description: "Read and plan only, no changes" },
  { id: "auto", label: "Auto", description: "Decide per tool call" },
];
const EFFORT_LEVELS = ["low", "medium", "high", "xhigh", "max"];
/** Commands that only work in the TUI (or make no sense here); the slash menu hides them. */
// Claude Code's commands that work only in its TUI (with `terminal_slash_commands`
// from its init). Offered through the TUI (tuiCommands), except those the chat has
// its own way for (HANDLED).
const TUI_ONLY = new Set(["doctor", "color", "focus", "reload-plugins", "theme", "login", "logout", "config", "terminal-setup", "statusline", "vim", "ide", "resume", "exit", "quit", "install-github-app", "keybindings"]);

const HANDLED = new Set(["login", "config", "resume", "exit", "quit"]);

const num = (v: string | undefined, d: number) => (v && Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);
const STALL_MS = () => num(process.env.HERDR_CHAT_CLAUDE_STALL_MS, 90_000);
const INTERRUPT_MS = () => num(process.env.HERDR_CHAT_CLAUDE_INTERRUPT_MS, 8_000);
const POLL_MS = () => num(process.env.HERDR_CHAT_CLAUDE_POLL_MS, 1_000);
/** A model without its context suffix: `opus[1m]` → `opus`, `claude-opus-5-5[1m]` → `claude-opus-5-5`. */
const withoutContext = (model: string) => model.replace(/\[[^\]]+\]$/, "");
/** A supportedModels entry's name as the chip and picker show it: "Sonnet 5.5 (recommended)" → "Sonnet 5.5". */
function displayName(m: Rec): string {
  const name = String(m.displayName ?? m.value).replace(/\s*\(recommended\)\s*$/i, "");
  const versioned = String(m.description ?? "").split(" · ")[0];
  return versioned?.startsWith(name + " ") && / \d+\.\d+$/.test(versioned) ? versioned : name;
}
/** Claude Code's alias that runs Opus in plan mode and Sonnet otherwise (supportedModels may not list it). */
const OPUSPLAN = "opusplan";

type PendingAsk = { requestId: string; kind: "permission" | "plan" | "questions"; request: Rec };

export class ClaudeAdapter implements ProviderAdapter {
  readonly id = "claude";
  readonly name = "Claude Code";
  readonly tools = CLAUDE_TOOLS;
  readonly capabilities: Capabilities = {
    steer: true, followUp: true, thinkingLevels: EFFORT_LEVELS, permissions: true, permissionModes: CLAUDE_PERMISSION_MODES,
    extensionUi: false, compact: true, compactInstructions: true, rename: true, fork: true, sideChat: true, images: true, cost: true, tui: true, documents: true,
    shell: true, background: true, mcpSignIn: true,
  };
  private opts: AdapterOptions;
  private proc: ClaudeProcess | null = null;
  private host: AdapterHost | null = null;
  private mapper = new ClaudeMapper();
  private documents = new DocumentBudget();
  private shellRuns = new ClaudeShell();
  private workflows = new Workflows();
  private bg = new ClaudeBackground();
  private recipients = new Map<string, string>();
  private foreground = new Map<string, string>();
  private launches = new Map<string, string>();
  private resumedCalls = new Map<string, string>();
  private missingTasks = new Map<string, NodeJS.Timeout>();
  private backgroundTasks = new Map<string, { callId?: string; label: string }>();
  /** Background work the last process died with, told to the agent with the next prompt. */
  private lostWork: string[] = [];
  readonly mcpSignIn = new ClaudeMcp({
    control: () => (this.proc ? (req, ms) => this.proc!.control(req, ms) : null),
    emit: (ev) => this.emit(ev),
    log: (msg) => this.host?.log(msg),
  });
  private sessionId: string | null = null;
  private file: string | null = null;
  /**
   * A fork not yet on disk: Claude Code writes the new transcript at its first
   * prompt, so until then the start resumes `from` at `at` again, and the
   * history is `from`'s up to `at`. `file`: the fork's own transcript.
   */
  private forked: { from: string; fromFile: string; at: string; file: string } | null = null;
  private models: Rec[] = [];
  private commandList: Rec[] = [];
  /** The model alias we launch with (`--model`), once the user picked one. */
  private modelValue: string | null = null;
  /** The model Claude Code starts on without `--model` (settings or `ANTHROPIC_MODEL`), read at each start. */
  private configuredModel: string | null = null;
  private effort: string | null;
  /** The session this adapter last started: a /reload of it keeps the picks made since, a switch restores the other's. */
  private ran: string | null = null;
  private permissionMode: string;
  private costBase = 0;
  /** Each session's last reported `total_cost_usd`, which a resumed process counts again. */
  private lastCost = new Map<string, number>();
  private asks = new Map<string, PendingAsk>();
  private tasks = new Map<string, { callId: string; name: string; timer: NodeJS.Timeout }>();
  /** The polled output a Bash card shows, by call id, until the tool ends. */
  private liveOutput = new Map<string, string>();
  private lastRecordAt = Date.now();
  private watchdog: NodeJS.Timeout | null = null;
  private settleTimer: NodeJS.Timeout | null = null;
  private interruptTimer: NodeJS.Timeout | null = null;
  private preparing: ClaudeProcess | null = null;
  private preparedAt = "";
  private canPrepare = false;
  private compactWaiter: { resolve: () => void; reject: (e: Error) => void } | null = null;

  constructor(opts: AdapterOptions) {
    // `-- --model haiku` on the host's command line: the starting model, which /model can change later.
    const args = [...opts.args];
    const mi = args.findIndex((a) => a === "--model" || a.startsWith("--model="));
    if (mi >= 0) {
      const v = args[mi]!.includes("=") ? args[mi]!.slice(8) : args[mi + 1];
      args.splice(mi, args[mi]!.includes("=") ? 1 : 2);
      this.modelValue = v ?? null;
    }
    this.opts = { ...opts, args };
    const s = readUserSettings();
    this.effort = s.effortLevel && EFFORT_LEVELS.includes(s.effortLevel) ? s.effortLevel : null;
    // The user's default may be anything (even "auto"); pass it explicitly, and never a bypass mode we can't offer.
    const want = s.defaultMode;
    this.permissionMode = want && CLAUDE_PERMISSION_MODES.some((m) => m.id === want) ? want : "default";
  }

  get alive(): boolean {
    return !!this.proc && !this.proc.exited;
  }

  private emit(ev: NormalizedEvent): void {
    this.host?.emit(ev);
  }

  private require(): ClaudeProcess {
    if (!this.proc || this.proc.exited) throw new Error("Claude Code is not running. Use /reload to restart it.");
    return this.proc;
  }

  // ---------------------------------------------------------------- lifecycle

  sessionCwd?: string;

  resolveSession(file: string): string {
    return relocatedSession(file, this.opts.cwd);
  }

  async start(session: string | null, host: AdapterHost): Promise<StartInfo> {
    this.host = host;
    this.canPrepare = false;
    if (session === null || session !== this.file) {
      this.documents.reset();
      this.lostWork = [];
    }
    this.configuredModel = readUserSettings().model ?? null;
    this.mapper = new ClaudeMapper();
    this.shellRuns.reset();
    this.workflows = new Workflows();
    this.launches.clear();
    this.recipients.clear();
    this.foreground.clear();
    this.resumedCalls.clear();
    this.backgroundTasks.clear();
    this.emit(this.bg.reset());
    this.mapper.permissionMode = this.permissionMode;
    let id: string;
    let resume = false;
    // A fork not on disk yet starts as that fork again (a /reload before its first prompt).
    const fork = this.forked && session === this.forked.file && !existsSync(session) ? this.forked : null;
    if (!fork) this.forked = null;
    if (fork) {
      id = sessionIdOf(fork.file);
      this.file = fork.file;
    } else if (session) {
      id = sessionIdOf(session);
      this.file = session;
      resume = existsSync(session);
    } else {
      id = randomUUID();
      this.file = sessionPath(this.opts.cwd, id);
    }
    if (resume && this.ran !== id) {
      const picks = lastPicks(session!);
      if (picks.model) this.modelValue = picks.model;
      if (picks.effort && EFFORT_LEVELS.includes(picks.effort)) this.effort = picks.effort;
    }
    this.ran = id;
    this.sessionId = id;
    this.mapper.sessionId = id;
    const args = [
      "-p", "--output-format", "stream-json", "--verbose", "--input-format", "stream-json",
      "--include-partial-messages", "--replay-user-messages", "--permission-prompt-tool", "stdio",
      "--permission-mode", this.permissionMode, "--thinking-display", "summarized",
      ...(this.modelValue ? ["--model", this.modelValue] : []),
      ...(this.effort ? ["--effort", this.effort] : []),
      ...(fork ? ["--resume", fork.from, "--fork-session", "--session-id", id, "--resume-session-at", fork.at] : resume ? ["--resume", id] : ["--session-id", id]),
      ...withAppendedPrompt(this.opts.args, CHAT_INSTRUCTIONS, (f) => readFileSync(resolve(this.opts.cwd, f), "utf8")),
    ];
    host.log(`spawn ${this.opts.command} ${args.join(" ")}`);
    const env = agentEnv({ CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: "1" });
    delete env.NODE_OPTIONS; // the inspector or ESM loaders break the CLI (as the SDK does)
    this.emit({ type: "session", id, file: this.file, ...(resume || fork ? {} : { name: null }) });
    const cwd = resume ? transcriptFolder(this.file, this.opts.cwd) : this.opts.cwd;
    this.sessionCwd = cwd;
    const spawn = (args: string[]) => {
      const p = new ClaudeProcess({ command: this.opts.command, args, cwd, env });
      this.bindProcess(p, host);
      return p;
    };
    host.starting?.("connecting");
    let p = spawn(args);
    let init: Rec;
    for (let attempt = 0; ; attempt++) {
      this.startWatchdog();
      try {
        init = await p.control({ subtype: "initialize" }, 30_000);
        if (attempt === 2) this.emit({ type: "notice", level: "warning", source: "host", text: "Claude started without user MCP servers after two initialization timeouts. Their tools are unavailable until you retry with /reload." });
        break;
      } catch (error) {
        if (!(error instanceof ControlTimeout) || attempt >= 2 || this.proc !== p || args.includes("--strict-mcp-config")) throw error;
        this.stopTimers();
        this.emit({ type: "notice", level: "warning", source: "host", text: attempt ? "Claude timed out again. Retrying without user MCP servers." : "Claude initialization timed out. Retrying once with the same settings." });
        p.onExit = () => {};
        await p.stop();
        if (this.proc !== p) throw error;
        p = spawn(attempt ? [...args, "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}'] : args);
      }
    }
    if (session) host.starting?.("resume");
    this.models = Array.isArray(init.models) ? init.models : [];
    this.commandList = Array.isArray(init.commands) ? init.commands : [];
    // A transcript names the full model id; the picker shows the entry it resolves from.
    if (this.modelValue && !this.models.some((x) => x.value === this.modelValue)) {
      const base = withoutContext(this.modelValue);
      const alias = this.models.find((x) => x.value !== "default" && (x.resolvedModel === this.modelValue || x.resolvedModel === base));
      if (alias) this.modelValue = String(alias.value);
    }
    if (process.env.HERDR_CHAT_BACKGROUND_COMPACT === "1") {
      this.canPrepare = await p.control({ subtype: "apply_flag_settings", settings: { precomputeCompactionEnabled: false } }, 10_000)
        .then(() => true, () => false);
    }
    const version = typeof init.claude_code_version === "string" ? init.claude_code_version : null;
    this.emit({ type: "version", version });
    if (resume && version && restoresCost(version)) this.costBase -= this.lastCost.get(id) ?? 0;
    if (typeof init.current_permission_mode === "string") {
      this.mapper.permissionMode = init.current_permission_mode;
      this.emit({ type: "permission_mode", mode: init.current_permission_mode });
    } else this.emit({ type: "permission_mode", mode: this.permissionMode });
    this.emitModel();
    if (this.effort) this.emit({ type: "thinking", level: this.effort });
    this.refreshLimits().catch((e) => host.log(`get_usage failed: ${e instanceof Error ? e.message : e}`));
    // init's MCP status comes only with the first turn: a server that needs a sign-in is shown before it.
    this.mcpSignIn.started();
    const other = liveHolder(id, p.pid);
    if (other) this.emit({ type: "notice", level: "warning", source: "host", text: `This session is also open in another Claude Code process (pid ${other.pid}${other.kind ? `, ${other.kind}` : ""}). Two writers on one session can lose turns.` });
    return { streaming: false, hasHistory: Boolean(fork) || (resume && hasMessages(this.file)) };
  }

  /**
   * ModelInfo for the current model: the alias we launched with, else the one the
   * user's config names, else "default"; once init reports a model that isn't that
   * one (a project setting we don't read, a pinned id), init's wins.
   */
  private currentModel(): ModelInfo {
    const want = this.wantedModel();
    const live = this.mapper.initModel;
    // An exact alias first; `opus[1m]` falls back to `opus` only when the list has no `opus[1m]`.
    let m = this.models.find((x) => x.value === want) ?? this.models.find((x) => x.value === withoutContext(want))
      // A config can name the full id (`claude-opus-5-5`): the chip shows the entry it resolves from.
      ?? this.models.find((x) => x.value !== "default" && x.resolvedModel === withoutContext(want));
    // opusplan's turns report its Opus or Sonnet: that is still opusplan, any other model is a pin we didn't see.
    const opusplan = want === OPUSPLAN && (!live || this.opusplanRuns(live));
    if (live && !opusplan && m?.resolvedModel !== withoutContext(live) && m?.value !== live) {
      m = this.models.find((x) => x.value === live) ?? this.models.find((x) => x.resolvedModel === withoutContext(live) && x.value !== "default");
    }
    const id = opusplan ? OPUSPLAN : m ? String(m.value) : live ?? want;
    const resolvedId = typeof m?.resolvedModel === "string" ? m.resolvedModel : undefined;
    const concrete = resolvedId && id === "default" ? this.models.find((x) => x.value !== "default" && x.resolvedModel === resolvedId) : undefined;
    const resolvedName = concrete ? displayName(concrete) : undefined;
    return {
      provider: "anthropic", id, name: opusplan ? this.opusplanName(m) : m ? displayName(m) : id,
      reasoning: m ? m.supportsEffort === true : true, contextWindow: this.mapper.contextWindow, input: ["text", "image"],
      ...(resolvedId ? { resolvedId } : {}), ...(resolvedName ? { resolvedName } : {}),
    };
  }

  /** The alias we launched with, else the one the user's config names, else "default". */
  private wantedModel(): string {
    return this.modelValue ?? this.configuredModel ?? "default";
  }

  /** opusplan's model for the permission mode: its Opus entry while planning, its Sonnet entry otherwise. */
  private opusplanTarget(): Rec | undefined {
    return this.models.find((x) => x.value === (this.mapper.permissionMode === "plan" ? "opus" : "sonnet"));
  }

  /** Whether init's model is one opusplan runs (the alias itself, or its Opus or Sonnet). */
  private opusplanRuns(live: string): boolean {
    const model = withoutContext(live);
    return model === OPUSPLAN || this.models.some((x) => (x.value === "opus" || x.value === "sonnet") && (x.value === model || x.resolvedModel === model));
  }

  /** The model in use, with the alias as a tag: "Opus 5.5 · opusplan" while planning. */
  private opusplanName(alias: Rec | undefined): string {
    const target = this.opusplanTarget();
    if (target) return `${displayName(target)} · ${OPUSPLAN}`;
    return alias ? displayName(alias) : OPUSPLAN;
  }

  /** A permission-mode change, from the chat or the CLI: opusplan's model follows it. */
  private emitPermissionMode(mode: string | null): void {
    this.emit({ type: "permission_mode", mode });
    if (this.wantedModel() === OPUSPLAN) this.emitModel();
  }

  private emitModel(): void {
    const model = this.currentModel();
    this.emit({ type: "model", model });
    const m = this.models.find((x) => x.value === model.id);
    const levels = Array.isArray(m?.supportedEffortLevels) ? m.supportedEffortLevels.map(String) : m && !m.supportsEffort ? [] : EFFORT_LEVELS;
    this.emit({ type: "capabilities", capabilities: { thinkingLevels: levels } });
  }

  async dispose(waitExit = true): Promise<void> {
    const p = this.proc;
    if (!p) return;
    this.proc = null;
    this.stopTimers();
    for (const ev of this.shellRuns.reset()) this.emit(ev);
    this.costBase += this.mapper.totalCost;
    if (this.sessionId && this.mapper.totalCost) this.lastCost.set(this.sessionId, this.mapper.totalCost);
    this.mapper.totalCost = 0;
    const stopped = p.stop();
    if (waitExit) await stopped;
    else stopped.catch((e) => this.host?.log(`stopping the previous Claude Code failed: ${e instanceof Error ? e.message : e}`));
  }

  kill(): void {
    this.proc?.killNow();
  }

  private stopTimers(): void {
    this.preparing?.killNow();
    for (const timer of this.missingTasks.values()) clearTimeout(timer);
    this.missingTasks.clear();
    for (const t of this.tasks.values()) clearInterval(t.timer);
    this.tasks.clear();
    this.liveOutput.clear();
    for (const t of [this.watchdog, this.settleTimer, this.interruptTimer]) if (t) clearTimeout(t);
    this.watchdog = this.settleTimer = this.interruptTimer = null;
    this.mcpSignIn.stop();
    this.asks.clear();
    if (this.compactWaiter) {
      this.compactWaiter.reject(new Error("Claude Code stopped"));
      this.compactWaiter = null;
    }
  }

  /** Stall watchdog: a run with no record for a while (and nothing for the user to answer) gets a warning. */
  private startWatchdog(): void {
    if (this.watchdog) clearInterval(this.watchdog);
    this.lastRecordAt = Date.now();
    this.watchdog = setInterval(() => {
      if (!this.mapper.running || this.asks.size) return;
      const quiet = Date.now() - this.lastRecordAt;
      if (quiet < STALL_MS()) return;
      this.lastRecordAt = Date.now(); // warn again only after another full spell (and once per run)
      this.emit({ type: "notice", level: "warning", source: "host", text: `Claude Code hasn't sent anything for ${Math.round(quiet / 1000)} s. Press Esc to stop it, or /reload to restart it.`, once: "run" });
    }, Math.min(1000, STALL_MS()));
    this.watchdog.unref();
  }

  private bindProcess(p: ClaudeProcess, host: AdapterHost) {
    this.proc = p;
    p.onRecord = (r) => this.proc === p && this.onRecord(r);
    p.onOversized = (o) => {
      if (this.proc !== p) return;
      this.lastRecordAt = Date.now();
      host.log(`dropped an oversized Claude record (${o.size} bytes): ${o.head.slice(0, 120)}`);
      this.emit({ type: "heartbeat" });
      this.emit({ type: "notice", level: "warning", source: "host", text: `Claude Code sent an update too large to show (${(o.size / 1048576).toFixed(1)} MiB), so part of this turn is missing here.`, once: "run" });
    };
    p.onBadLine = (line) => host.log(`claude stdout (not JSON): ${line.slice(0, 200)}`);
    p.onExit = (info) => {
      if (this.proc !== p) return;
      this.proc = null;
      this.lostWork = this.bg.running();
      this.stopTimers();
      host.emit({ type: "exited", code: info.code, signal: info.signal, stderrTail: info.stderr, ...(info.spawnError ? { spawnError: info.spawnError } : {}), command: this.opts.command });
    };
  }

  private async restart(session: string | null, waitExit = true): Promise<void> {
    const host = this.host;
    if (!host) throw new Error("Claude Code is not running");
    await this.dispose(waitExit);
    await this.start(session, host);
  }

  // ---------------------------------------------------------------- records

  private onRecord(rec: ClaudeRecord): void {
    this.lastRecordAt = Date.now();
    this.emit({ type: "heartbeat" });
    if (this.settleTimer && rec.type !== "control_response") {
      clearTimeout(this.settleTimer);
      this.settleTimer = null;
    }
    switch (rec.type) {
      case "control_request":
        this.onControlRequest(rec);
        return;
      case "control_cancel_request": {
        const id = String(rec.request_id ?? "");
        if (this.asks.delete(id)) this.emit({ type: "ask_closed", id });
        return;
      }
      case "control_response":
        return;
      case "system":
        this.onSystem(rec);
        break;
      case "user": {
        this.workflows.launch(rec);
        const c = rec.message?.content;
        const shell = rec.isReplay && typeof c === "string" ? this.shellRuns.onReplay(c) : null;
        if (shell) {
          for (const ev of shell) this.emit(ev);
          return;
        }
        break;
      }
    }
    const before = this.mapper.running;
    if (rec.type === "assistant" && Array.isArray(rec.message?.content)) {
      for (const block of rec.message.content) {
        if (block.type !== "tool_use") continue;
        const to = block.input?.to ?? block.input?.recipient;
        if (block.name === "SendMessage" && typeof to === "string") this.recipients.set(block.id, to);
        if (["Agent", "Task"].includes(block.name) && typeof block.input?.resume === "string") {
          const original = this.launches.get(block.input.resume);
          if (original) this.resumedCalls.set(block.id, original);
        }
        if (["Agent", "Task"].includes(block.name) && block.input?.name && !this.resumedCalls.has(block.id)) {
          const alias = "name:" + block.input.name;
          if (this.launches.get(alias) !== block.id) this.launches.set(alias, this.launches.has(alias) ? "" : block.id);
        }
      }
    }
    const launch = this.resumedCalls.get(rec.parent_tool_use_id);
    for (const ev of this.mapper.map(launch ? { ...rec, parent_tool_use_id: launch } : rec)) this.forward(ev);
    if (before && !this.mapper.running && this.interruptTimer) {
      clearTimeout(this.interruptTimer);
      this.interruptTimer = null;
    }
    // Settle fallback when the CLI doesn't emit session_state_changed: a result with nothing queued ends the run.
    if (rec.type === "result" && !this.mapper.sawStates && this.mapper.running && !(rec.queued_turn_count > 0) && !this.hasQueued()) {
      this.settleTimer = setTimeout(() => {
        this.settleTimer = null;
        if (this.mapper.running) for (const ev of this.mapper.settle()) this.forward(ev);
      }, 400);
    }
  }

  private hasQueued(): boolean {
    const q = this.mapper.queueEvent();
    return q.steering.length + q.followUp.length > 0;
  }

  private forward(ev: NormalizedEvent): void {
    if (ev.type === "tool_ended") {
      if (ev.activeCwd && this.sessionId) {
        this.sessionCwd = ev.activeCwd;
        const file = sessionPath(ev.activeCwd, this.sessionId);
        if (file !== this.file && existsSync(file)) {
          this.file = file;
          this.emit({ type: "session", file });
        }
      }
      this.stopPolling(ev.callId);
      this.recipients.delete(ev.callId);
      const launch = this.resumedCalls.get(ev.callId) ?? ev.callId;
      for (const [task, call] of this.foreground) if (call === launch) this.endForeground(task);
      const receipt = ev.result as Rec | undefined;
      if ((ev.name === "Agent" || ev.name === "Task") && !ev.isError && !ev.declined && receipt?.status === "async_launched") {
        const id = receipt.agentId ?? receipt.agent_id;
        if (typeof id === "string") {
          this.launches.set(id, launch);
          this.backgroundTasks.set(id, { callId: launch, label: receipt.description || ev.name });
          this.emit({ type: "tool_started", name: ev.name, callId: ev.callId, parent: ev.parent, backgroundTask: id });
          return;
        }
      }
      const live = this.liveOutput.get(ev.callId);
      this.liveOutput.delete(ev.callId);
      // An interrupted Bash ends with only the CLI's rejection: keep the output the card showed above it, as Pi and Codex do.
      if (live && this.mapper.aborting && !ev.output.includes(live)) ev = { ...ev, output: `${live.replace(/\n?$/, "\n")}${ev.output}` };
    }
    if (ev.type === "compaction" && ev.phase === "start") this.documents.compactionStarted();
    if (ev.type === "compaction" && ev.phase === "end") {
      this.documents.compactionEnded(ev.outcome === "done");
      this.mapper.compactOwn = false;
      const w = this.compactWaiter;
      this.compactWaiter = null;
      if (w) {
        if (ev.outcome !== "done") w.reject(new Error(ev.error ?? "Compaction cancelled"));
        else w.resolve();
      }
    }
    if (ev.type === "permission_mode") this.emitPermissionMode(ev.mode);
    else this.emit(ev);
  }

  private endForeground(task: string): void {
    const callId = this.foreground.get(task);
    if (!callId) return;
    this.foreground.delete(task);
    this.emit({ type: "foreground", callId, task: null });
  }

  private onSystem(rec: Rec): void {
    if (rec.subtype === "hook_started") this.host?.starting?.("hooks");
    if (rec.subtype === "status" && ["plugins", "mcp", "hooks", "skills"].includes(rec.status)) this.host?.starting?.(rec.status);
    const id = rec.task_id;
    if (rec.subtype === "task_started" && typeof id === "string" && typeof rec.tool_use_id === "string") {
      const call = rec.tool_use_id;
      const tool = this.mapper.toolNames.get(call);
      if (tool === "Agent" || tool === "Task") {
        const original = this.resumedCalls.get(call) || this.launches.get(rec.agent_id) || call;
        if (original !== call) {
          this.resumedCalls.set(call, original);
          rec = { ...rec, tool_use_id: original };
        }
        this.launches.set(id, original);
        if (typeof rec.agent_id === "string") this.launches.set(rec.agent_id, original);
        this.foreground.set(id, original);
        this.emit({ type: "foreground", callId: original, task: id });
      }
      const recipient = this.recipients.get(call);
      const launch = this.launches.get(id) || this.launches.get(rec.agent_id) ||
        (recipient && (this.launches.get(recipient) || this.launches.get("name:" + recipient)));
      if (tool === "SendMessage" && launch) {
        this.launches.set(id, launch);
        this.resumedCalls.set(call, launch);
        this.foreground.set(id, launch);
        this.emit({ type: "foreground", callId: launch, task: id });
        rec = { ...rec, tool_use_id: launch };
      }
    }
    const members = this.workflows.update(rec, rec.tool_use_id ?? this.backgroundTasks.get(id)?.callId);
    if (members && !this.backgroundTasks.has(id)) {
      this.backgroundTasks.set(id, { callId: rec.tool_use_id, label: rec.workflow_name || rec.description || "Workflow" });
    }
    const bg = this.bg.onSystem(rec, (key) => this.mapper.toolNames.get(key));
    if (bg?.type === "background") {
      for (const task of bg.tasks) {
        clearTimeout(this.missingTasks.get(task.id));
        this.missingTasks.delete(task.id);
        task.members = task.id === id ? members : this.workflows.update({ task_id: task.id });
        this.backgroundTasks.set(task.id, { callId: task.callId ?? this.launches.get(task.id), label: task.description || task.kind });
      }
      if (rec.subtype === "background_tasks_changed") {
        const live = new Set(bg.tasks.map(t => t.id));
        for (const [task, previous] of this.backgroundTasks) {
          if (live.has(task) || this.missingTasks.has(task)) continue;
          // A terminal notification can arrive just after the task leaves the live list.
          this.missingTasks.set(task, setTimeout(() => {
            this.missingTasks.delete(task);
            if (!this.backgroundTasks.delete(task)) return;
            this.emit({ type: "task_finished", task, ...previous, members: this.workflows.update({ task_id: task, status: "completed" }), status: "Ended" });
            this.workflows.finish(task, previous.callId);
          }, 2000).unref());
        }
      }
      this.emit(bg);
    }
    if (typeof id === "string" && this.backgroundTasks.has(id) && (rec.subtype === "task_notification" ||
        (rec.subtype === "task_updated" && ["completed", "failed", "stopped", "killed"].includes(rec.patch?.status)))) {
      clearTimeout(this.missingTasks.get(id));
      this.missingTasks.delete(id);
      const task = this.backgroundTasks.get(id)!;
      this.backgroundTasks.delete(id);
      const reported = rec.status ?? rec.patch?.status;
      const status = this.workflows.stopping.has(id) && reported !== "completed" ? "stopped" : reported;
      const exit = rec.exit_code ?? rec.patch?.exit_code;
      this.workflows.finish(id, task.callId);
      this.emit({ type: "task_finished", task: id, ...task, members, output: rec.result ?? rec.summary, status: status === "failed" ? "Failed" :
        status === "stopped" || status === "killed" ? "Stopped" : "Finished",
        ...(typeof exit === "number" ? { exitCode: exit } : {}) });
    }
    switch (rec.subtype) {
      case "init": {
        if (typeof rec.model === "string" && rec.model !== this.mapper.initModel) {
          this.mapper.initModel = rec.model;
          this.emitModel();
        }
        if (Array.isArray(rec.mcp_servers)) this.mcpSignIn.onServers(rec.mcp_servers);
        return;
      }
      case "task_started":
        if (rec.task_type === "local_bash" && typeof rec.tool_use_id === "string" && typeof rec.task_id === "string") this.pollTask(rec.task_id, rec.tool_use_id);
        return;
      case "task_notification":
      case "task_updated": {
        const done = rec.subtype === "task_notification" || ["completed", "failed", "stopped", "killed"].includes(rec.patch?.status);
        if (done && typeof rec.task_id === "string") {
          this.endForeground(rec.task_id);
          const t = this.tasks.get(rec.task_id);
          if (t) clearInterval(t.timer);
          this.tasks.delete(rec.task_id);
        }
        return;
      }
    }
  }

  /** No bash output streams; a foreground Bash over ~3 s becomes a task whose output we poll. */
  private pollTask(taskId: string, callId: string): void {
    const name = this.mapper.toolNames.get(callId) ?? "Bash";
    let busy = false;
    const timer = setInterval(async () => {
      const p = this.proc;
      if (!p || busy) return;
      busy = true;
      try {
        const r: Rec = await p.control({ subtype: "get_task_output", task_id: taskId }, 5_000);
        if (this.tasks.has(taskId) && typeof r.output === "string") {
          this.liveOutput.set(callId, r.output);
          this.emit({ type: "tool_progress", callId, name, output: r.output });
        }
      } catch {
      } finally {
        busy = false;
      }
    }, POLL_MS());
    this.tasks.set(taskId, { callId, name, timer });
  }

  private stopPolling(callId: string): void {
    for (const [id, t] of this.tasks) {
      if (t.callId !== callId) continue;
      clearInterval(t.timer);
      this.tasks.delete(id);
    }
  }

  // ---------------------------------------------------------------- asks (control requests from the CLI)

  private reply(requestId: string, response: Rec): void {
    this.proc?.write({ type: "control_response", response: { subtype: "success", request_id: requestId, response } });
  }

  private onControlRequest(rec: Rec): void {
    const id = String(rec.request_id ?? "");
    const r: Rec = rec.request ?? {};
    switch (r.subtype) {
      case "can_use_tool":
        this.onCanUseTool(id, r);
        return;
      case "elicitation":
        this.reply(id, { action: "decline" });
        this.emit({ type: "notice", level: "warning", source: "host", text: `An MCP server${r.mcp_server_name ? ` (${r.mcp_server_name})` : ""} asked for input, which the chat can't show yet: ${String(r.message ?? "").slice(0, 200)}. Declined; use /tui to answer it there.` });
        return;
      case "request_user_dialog":
        return; // only sent for dialog kinds we declare (none); it must stay unanswered
      default:
        this.proc?.write({ type: "control_response", response: { subtype: "error", request_id: id, error: `Unsupported request: ${r.subtype}` } });
    }
  }

  private onCanUseTool(id: string, r: Rec): void {
    const name = String(r.tool_name ?? "tool");
    const input: Rec = r.input && typeof r.input === "object" ? r.input : {};
    if (name === "AskUserQuestion" && Array.isArray(input.questions)) {
      const questions = input.questions.map((q: Rec, i: number) => ({
        id: `q${i}`, ...(typeof q.header === "string" ? { header: q.header } : {}), question: String(q.question ?? ""),
        options: Array.isArray(q.options) ? q.options.map((o: Rec) => questionOption(String(o.label ?? ""), o.description, o.preview)) : [],
        multiSelect: q.multiSelect === true, allowOther: true,
      }));
      this.asks.set(id, { requestId: id, kind: "questions", request: r });
      this.emit({ type: "ask", ask: { id, kind: "questions", title: questions.length > 1 ? "Claude Code has some questions" : "Claude Code has a question", questions, ...(typeof input.metadata?.source === "string" ? { source: input.metadata.source } : {}) } });
      return;
    }
    if (name === "ExitPlanMode") {
      this.asks.set(id, { requestId: id, kind: "plan", request: r });
      this.emit({
        type: "ask", ask: {
          id, kind: "permission", title: "Claude Code's plan is ready", ...(typeof input.plan === "string" ? { message: input.plan } : {}),
          choices: [
            { id: "approve", label: "Approve", kind: "allow", description: "Leave plan mode and start; ask before edits" },
            { id: "approve_edits", label: "Approve, accept edits", kind: "other", warning: "Leave plan mode and edit without asking" },
            { id: "keep", label: "Keep planning", kind: "deny", description: "Tell Claude what to change", reasonPrompt: "What should change?" },
          ],
        },
      });
      return;
    }
    const rules = this.alwaysRules(r);
    const choices: PermissionChoice[] = [
      { id: "allow", label: "Allow once", kind: "allow" },
      ...(rules.length && r.suppress_always_allow_rule !== true ? [{ id: "always", label: "Always allow", kind: "allow_always" as const, description: rules.map(describeRule).join(", ") }] : []),
      { id: "deny", label: "Deny", kind: "deny" },
    ];
    this.asks.set(id, { requestId: id, kind: "permission", request: r });
    const display = String(r.display_name ?? name);
    const message = [r.decision_reason, r.description].filter((x) => typeof x === "string" && x).join("\n") || undefined;
    this.emit({
      type: "ask", ask: {
        id, kind: "permission", title: typeof r.title === "string" && r.title ? r.title : `Allow ${display}?`, ...(message ? { message } : {}),
        tool: { name, args: input, ...(typeof r.tool_use_id === "string" ? { callId: r.tool_use_id } : {}) }, choices,
      },
    });
  }

  /** The suggestions "Always allow" applies: rules and directories, not mode switches. */
  private alwaysRules(r: Rec): Rec[] {
    return Array.isArray(r.permission_suggestions) ? r.permission_suggestions.filter((s: Rec) => s?.type === "addRules" || s?.type === "addDirectories") : [];
  }

  answer(askId: string, a: AskAnswer): void {
    const ask = this.asks.get(askId);
    if (!ask) return;
    this.asks.delete(askId);
    const r = ask.request;
    const input: Rec = r.input && typeof r.input === "object" ? r.input : {};
    const toolUseID = typeof r.tool_use_id === "string" ? { toolUseID: r.tool_use_id } : {};
    const allow = (extra: Rec = {}) => this.reply(ask.requestId, { behavior: "allow", updatedInput: input, ...extra, ...toolUseID });
    const deny = (message: string) => this.reply(ask.requestId, { behavior: "deny", message, ...toolUseID });
    if ("cancelled" in a) return deny(ask.kind === "questions" ? "The user dismissed the question." : "The user cancelled this.");
    if (ask.kind === "questions") {
      if (!("answers" in a)) return deny("The user dismissed the question.");
      const answers: Record<string, string> = {};
      (input.questions as Rec[]).forEach((q, i) => {
        const v = a.answers[`q${i}`];
        if (v !== undefined) answers[String(q.question)] = Array.isArray(v) ? v.join(", ") : v;
      });
      return allow({ updatedInput: { ...input, answers } });
    }
    const choice = "choice" in a ? a.choice : "confirmed" in a ? (a.confirmed ? "allow" : "deny") : "value" in a ? a.value : "deny";
    const msg = "choice" in a ? a.message : undefined;
    if (ask.kind === "plan") {
      if (choice === "approve") return allow({ updatedPermissions: [{ type: "setMode", mode: "default", destination: "session" }] });
      if (choice === "approve_edits") return allow({ updatedPermissions: [{ type: "setMode", mode: "acceptEdits", destination: "session" }] });
      return deny(msg || "Keep planning: the user didn't approve the plan yet.");
    }
    if (choice === "allow") return allow();
    if (choice === "always") return allow({ updatedPermissions: this.alwaysRules(r) });
    return deny(msg || "The user denied this.");
  }

  // ---------------------------------------------------------------- commands

  async prompt(p: Prompt): Promise<{ disposition: Disposition }> {
    this.preparing?.killNow();
    const proc = this.require();
    const uuid = p.id; // the CLI replays it on the echo
    // The CLI's default priority sits behind a feature flag: always set it.
    const priority: Priority = p.busy && p.mode === "followUp" ? "later" : "next";
    this.mapper.sent.set(uuid, { uuid, text: p.text, images: p.images, priority, queued: p.busy, echoed: false, cancelled: false });
    const text = asSent(p);
    const docs = this.documents.take(Buffer.byteLength(text), p.images.reduce((n, i) => n + i.data.length, 0), p.documents ?? []);
    const shell = [...(this.lostWork.length ? [lostWorkNote(this.lostWork)] : []), ...this.shellRuns.take()].map((text) => ({ type: "text", text }));
    this.lostWork = [];
    const content = p.images.length || docs.length || shell.length
      ? [...shell, ...docs.map((d) => ({ type: "document", source: { type: "base64", media_type: d.mimeType, data: d.data } })),
        ...p.images.map((i) => ({ type: "image", source: { type: "base64", media_type: i.mimeType, data: i.data } })), ...(text ? [{ type: "text", text }] : [])]
      : text;
    if (!proc.write({ type: "user", message: { role: "user", content }, parent_tool_use_id: null, uuid, priority })) throw new Error("Claude Code is not running");
    if (p.busy) this.emit(this.mapper.queueEvent());
    return { disposition: p.busy ? "queued" : "started" };
  }

  async clearQueue(): Promise<string[]> {
    const before = [...this.mapper.sent.values()].filter((s) => s.queued && !s.echoed && !s.cancelled);
    const texts = this.mapper.dropQueue();
    if (texts.length) this.emit(this.mapper.queueEvent());
    // While a run is on, the interrupt (cancel_queued) drops them; between runs, cancel each.
    if (!this.mapper.running) for (const s of before) this.proc?.control({ subtype: "cancel_async_message", message_uuid: s.uuid }, 5_000).catch(() => {});
    return texts;
  }

  canRemoveQueued(id: string): boolean {
    const s = this.mapper.sent.get(id);
    return !!s && s.queued && !s.echoed && !s.cancelled;
  }

  /** `cancel_async_message`: drops a queued message by uuid, a no-op once the CLI dequeued it. */
  async removeQueued(id: string): Promise<boolean> {
    if (!this.canRemoveQueued(id)) return false;
    const r: Rec = await this.require().control({ subtype: "cancel_async_message", message_uuid: id }, 5_000);
    const s = this.mapper.sent.get(id)!;
    if (r?.cancelled === false || s.echoed) return false;
    s.cancelled = true;
    this.emit(this.mapper.queueEvent());
    return true;
  }

  abort(): void {
    const p = this.proc;
    if (!p) return;
    this.mapper.aborting = true;
    for (const t of this.tasks.values()) clearInterval(t.timer);
    this.tasks.clear();
    p.control({ subtype: "interrupt", cancel_queued: true }, 0)
      .then(() => {
        if (this.proc !== p || this.mapper.running) return;
        // Nothing was running (the turn hadn't started or already settled): clear aborting and settle the chat.
        this.mapper.aborting = false;
        if (this.interruptTimer) {
          clearTimeout(this.interruptTimer);
          this.interruptTimer = null;
        }
        this.emit({ type: "run_settled", aborted: true });
      })
      .catch(() => {});
    if (this.interruptTimer) clearTimeout(this.interruptTimer);
    // A wedged CLI never answers: stop it, so the chat can restart it on the same session.
    this.interruptTimer = setTimeout(() => {
      this.interruptTimer = null;
      if (this.proc !== p) return;
      this.host?.log("interrupt not honoured; killing claude");
      this.emit({ type: "notice", level: "warning", source: "host", text: "Claude Code didn't stop when asked, so the chat stopped it. Send a message to continue the session." });
      p.killNow();
    }, INTERRUPT_MS());
  }

  async shell(p: { id: string; command: string }): Promise<void> {
    const { record, event } = this.shellRuns.start(p.id, p.command);
    if (!this.require().write(record)) throw new Error("Claude Code is not running");
    this.emit(event);
  }

  async stopTask(id: string): Promise<void> {
    this.workflows.stopping.add(id);
    try { await this.require().control({ subtype: "stop_task", task_id: id }, 10_000); }
    catch (e) { this.workflows.stopping.delete(id); throw e; }
  }

  async taskOutput(id: string): Promise<{ text: string; truncated: boolean }> {
    const r: Rec = await this.require().control({ subtype: "get_task_output", task_id: id }, 10_000);
    return { text: typeof r.output === "string" ? r.output : "", truncated: r.truncated === true };
  }

  async history(): Promise<NormalizedEvent[]> {
    if (this.file && existsSync(this.file)) {
      this.launches.clear();
      const events = this.mapper.resume(historyEvents(this.file, undefined, this.launches));
      for (const ev of events) {
        if (ev.type === "tool_started" && ev.backgroundTask && !this.backgroundTasks.has(ev.backgroundTask)) {
          this.backgroundTasks.set(ev.backgroundTask, { callId: ev.callId, label: ev.name });
        }
      }
      return events;
    }
    if (this.forked && this.forked.file === this.file) return this.mapper.resume(historyEvents(this.forked.fromFile, this.forked.at, this.launches));
    return [];
  }

  async historyOf(path: string): Promise<NormalizedEvent[]> {
    return existsSync(path) ? new ClaudeMapper().resume(historyEvents(path)) : [];
  }

  readonly sessions: SessionSource = { kind: "files", files: (_current, scope) => sessionFiles(this.opts.cwd, scope), describe: describeSession };

  async listModels(): Promise<AgentModel[]> {
    const p = this.require();
    try {
      const r: Rec = await p.control({ subtype: "list_models" }, 15_000);
      if (Array.isArray(r.models) && r.models.length) this.models = r.models;
    } catch {}
    // Report every real model Claude Code offers (excluding the "default" meta-alias when concrete models exist).
    // Older pins marked `overflow: true` by the CLI stay collapsed behind "Show more" (`enabled: false`).
    const concrete = this.models.filter((m) => m.value !== "default");
    const list = concrete.length ? concrete : this.models;
    return list.map((m) => {
      const efforts = Array.isArray(m.supportedEffortLevels) ? m.supportedEffortLevels.map(String) : m.supportsEffort === true ? EFFORT_LEVELS : [];
      return {
        ...modelDetails(m),
        provider: "anthropic", id: String(m.value), name: displayName(m), reasoning: m.supportsEffort === true, enabled: m.overflow !== true,
        ...(efforts.length ? { efforts } : {}),
      };
    });
  }

  async skillPath(command: string) {
    if (!/^[\w.-]+$/.test(command) || command === "." || command === "..") return;
    const entry = this.commandList.find(c => c.name === command);
    const scope = /\((user|project)\)\s*$/.exec(entry?.description ?? "")?.[1];
    if (!scope) return;
    const root = scope === "project" ? resolve(this.opts.cwd, ".claude") : process.env.CLAUDE_CONFIG_DIR || resolve(homedir(), ".claude");
    return [resolve(root, "skills", command, "SKILL.md"), resolve(root, "commands", command + ".md")].find(path => existsSync(path));
  }

  async commands(): Promise<AgentCommand[]> {
    const hidden = new Set([...TUI_ONLY, ...this.mapper.terminalCommands]);
    return this.commandList
      .filter((c) => c && typeof c.name === "string" && !hidden.has(c.name))
      .map((c) => {
        const description = typeof c.description === "string" ? c.description : "";
        return { name: c.name, description, source: /\((user|project|plugin[^)]*|managed)\)\s*$/.test(description) ? "skill" : "extension" };
      });
  }

  private async prepareCopy(file: string, host: AdapterHost) {
    const original = this.proc, from = this.sessionId;
    const selection = () => JSON.stringify([this.modelValue, this.effort, this.permissionMode]);
    const initial = selection();
    const safe = () => host.canCompactCopy && this.proc === original && this.file === file && this.alive &&
      !this.mapper.running && !this.compactWaiter && !this.asks.size && !this.foreground.size && !this.backgroundTasks.size &&
      !this.bg.running().length && !this.tasks.size && !this.lostWork.length && initial === selection();
    if (!original || !from || this.preparing || !safe()) return;
    const stat = statSync(file);
    const key = file + ":" + stat.mtimeMs + ":" + stat.size;
    if (this.preparedAt === key || stat.size > 64 * 1024 * 1024) return;
    this.preparedAt = key;
    const source = readFileSync(file, "utf8");
    if (!source.trim()) return;
    const id = randomUUID(), path = sessionPath(this.opts.cwd, id);
    const args = [
      "-p", "--output-format", "stream-json", "--verbose", "--input-format", "stream-json",
      "--include-partial-messages", "--replay-user-messages", "--permission-prompt-tool", "stdio",
      "--permission-mode", this.permissionMode, "--thinking-display", "summarized",
      ...(this.modelValue ? ["--model", this.modelValue] : []),
      ...(this.effort ? ["--effort", this.effort] : []), "--resume", id,
      ...withAppendedPrompt(this.opts.args, CHAT_INSTRUCTIONS, f => readFileSync(resolve(this.opts.cwd, f), "utf8")),
    ];
    const env = agentEnv({ CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: "1" });
    delete env.NODE_OPTIONS;
    const seed = copyTranscript(source, from, id);
    writeFileSync(path, seed, { flag: "wx", mode: 0o600 });
    let adopted = false;
    try {
      const copy = this.preparing = new ClaudeProcess({ command: this.opts.command, args, cwd: this.opts.cwd, env });
      const result = await compactCopy(copy);
      if (copy.exited || !safe() || readFileSync(file, "utf8") !== source) return;
      const transcript = readFileSync(path, "utf8");
      if (!transcript.startsWith(seed)) return;
      const records = transcript.slice(seed.length).split("\n").filter(Boolean).map(line => JSON.parse(line));
      const boundary = records.findLastIndex(r => r.subtype === "compact_boundary");
      if (records.some(r => r.type === "assistant" || (r.type === "user" && !r.isCompactSummary && !r.isMeta && !String(r.message?.content).includes("/compact")))) return;
      if (boundary < 0 || !records.slice(boundary + 1).some(r => r.isCompactSummary === true && r.sessionId === id)) return;
      // Commit the handoff synchronously so a new prompt cannot enter between validation and adoption.
      adopted = true;
      this.preparing = null;
      this.bindProcess(copy, host);
      this.forked = null;
      this.mcpSignIn.stop();
      this.mcpSignIn.started();
      this.file = path;
      this.sessionId = this.mapper.sessionId = this.ran = id;
      this.costBase += Math.max(0, this.mapper.totalCost - result.cost);
      this.mapper.totalCost = result.cost;
      this.emit({ type: "compaction", phase: "start", reason: "auto" });
      this.emit({ type: "session", id, file: path });
      this.documents.compactionStarted();
      this.documents.compactionEnded(true);
      this.emit({ type: "compaction", phase: "end", outcome: "done", tokensBefore: result.before, tokensAfter: result.after });
      await original.stop();
    } finally {
      if (!adopted) {
        await this.preparing?.stop();
        this.preparing = null;
        try { unlinkSync(path); } catch { host.log("Could not remove unused compaction copy"); }
      }
    }
  }

  async usage(): Promise<UsageInfo> {
    const current = this.require();
    const r: Rec = await current.control({ subtype: "get_context_usage", detail: "summary" }, 10_000);
    const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
    const cost = this.costBase + this.mapper.totalCost;
    const tokens = n(r.totalTokens);
    const updated = tokens && tokens >= 200_000 && this.file ? statSync(this.file, { throwIfNoEntry: false })?.mtimeMs : null;
    const compactAt = updated ? updated + 70 * 60_000 : null;
    const threshold = n(r.autoCompactThreshold);
    if (current === this.proc && this.canPrepare && threshold && tokens && tokens >= .85 * threshold &&
        r.isAutoCompactEnabled !== false && !r.isPrecomputing && !r.isCompacting && this.file && this.host?.canCompactCopy) {
      void this.prepareCopy(this.file, this.host).catch(e => this.host?.log("Background compaction skipped: " + String(e)));
    }
    return { contextTokens: tokens, ...(threshold && r.isAutoCompactEnabled !== false ? { autoCompactThreshold: threshold } : {}), ...(compactAt ? { compactAt } : {}), contextWindow: n(r.maxTokens), percent: n(r.percentage), cost: cost > 0 ? cost : null };
  }

  /** `get_usage`: the plan's windows, as T3 Code reads them. An API-key account has none. */
  async refreshLimits(): Promise<void> {
    const r: Rec = await this.require().control({ subtype: "get_usage" }, 15_000);
    const windows = usageWindows(r);
    if (windows?.length) this.emit({ type: "usage_limits", windows });
  }

  /** Claude Code's own guard: its live-process registry (~/.claude/sessions/<pid>.json). */
  sessionHolder(session: string): { pid: number } | null {
    const id = sessionIdOf(session);
    return id ? liveHolder(id, this.proc?.pid) : null;
  }

  tuiCommand(session: string): string[] {
    const id = session.endsWith(".jsonl") ? sessionIdOf(session) : session;
    // Before the first turn there's no transcript to resume: open the TUI on that id instead.
    const file = this.file && sessionIdOf(this.file) === id ? this.file : sessionPath(this.opts.cwd, id);
    return [this.opts.command, existsSync(file) ? "--resume" : "--session-id", id];
  }

  tuiCommands(): { name: string; description: string }[] {
    const names = [...new Set([...TUI_ONLY, ...this.mapper.terminalCommands])].filter((n) => !HANDLED.has(n));
    return names.map((name) => {
      const c = this.commandList.find((x) => x?.name === name);
      return { name, description: typeof c?.description === "string" ? c.description : "" };
    });
  }

  /** /login: `claude auth login`; /settings: the TUI (its /config lives there). */
  utilityCommand(name: string): string[] | null {
    if (name === "login") return [this.opts.command, "auth", "login"];
    if (name === "settings") return [this.opts.command];
    return null;
  }

  /** /settings opens Claude Code's TUI: its settings screen is /config. */
  tuiInput(name: string): string | null {
    return name === "settings" ? "/config" : null;
  }

  async setModel(_provider: string, id: string): Promise<void> {
    await this.require().control({ subtype: "set_model", model: id }, 30_000);
    this.modelValue = id;
    this.mapper.initModel = null;
    this.emitModel();
  }

  async setThinking(level: string): Promise<void> {
    const supported = this.models.find(m => m.value === this.currentModel().id)?.supportedEffortLevels;
    if (!EFFORT_LEVELS.includes(level) && !(level === "ultracode" && Array.isArray(supported) && supported.includes(level))) throw new Error(`Claude Code's effort levels are ${EFFORT_LEVELS.join(", ")}`);
    await this.require().control({ subtype: "apply_flag_settings", settings: { effortLevel: level } }, 15_000);
    this.effort = level;
    this.emit({ type: "thinking", level });
  }

  async setPermissionMode(mode: string): Promise<void> {
    const r: Rec = await this.require().control({ subtype: "set_permission_mode", mode }, 15_000);
    this.permissionMode = typeof r.mode === "string" ? r.mode : mode;
    this.mapper.permissionMode = this.permissionMode;
    this.emitPermissionMode(this.permissionMode);
  }

  compact(instructions?: string): Promise<void> {
    const p = this.require();
    this.mapper.compactOwn = true;
    return new Promise((resolve, reject) => {
      this.compactWaiter = { resolve, reject };
      const text = instructions ? `/compact ${instructions}` : "/compact";
      p.write({ type: "user", message: { role: "user", content: text }, parent_tool_use_id: null, uuid: randomUUID(), priority: "next" });
    });
  }

  async newSession(): Promise<void> {
    // Claude takes over a second to exit once its stdin closes, and a fresh session id shares no file with the old process.
    await this.restart(null, false);
  }

  /** Claude Code would refuse it (`claude -p --resume` exits 1), and only once this chat's own agent had stopped. */
  cantResume(path: string): string | null {
    return codeModeSession(path) ? `That session ran in Code Mode, which Claude Code resumes only in its terminal for now: CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1 claude --resume ${sessionIdOf(path)}` : null;
  }

  async switchSession(path: string): Promise<void> {
    // Only the same session needs the old process gone first: two writers on one file lose turns.
    await this.restart(path, path === this.file);
  }

  async setName(name: string): Promise<void> {
    await this.require().control({ subtype: "rename_session", title: name, source: "host" }, 15_000);
    this.emit({ type: "session", name: name || null });
  }

  async forkPoints(): Promise<ForkPoint[]> {
    return this.file && existsSync(this.file) ? forkPoints(this.file).map(({ id, text }) => ({ id, text })) : [];
  }

  /**
   * Claude Code's fork: a restart with `--resume <this> --fork-session
   * --resume-session-at <the answer before that prompt>` (a new session id; the
   * original stays). Before the first prompt there is nothing to keep: a new session.
   */
  async fork(point: string): Promise<{ text: string }> {
    const from = this.file && existsSync(this.file) ? this.file : null;
    const p = from ? forkPoints(from).find((x) => x.id === point) : undefined;
    if (!from || !p || !this.sessionId) throw new Error("That message isn't in this session any more");
    if (p.at) this.forked = { from: this.sessionId, fromFile: from, at: p.at, file: sessionPath(this.opts.cwd, randomUUID()) };
    await this.restart(p.at ? this.forked!.file : null);
    return { text: p.text };
  }

  /**
   * The transcript under a new session id, as `--fork-session` writes one: every
   * record with the new id. The title stays with the original.
   */
  async sideFork(before?: string): Promise<{ session: string }> {
    const from = this.file && existsSync(this.file) ? this.file : null;
    if (!from || !this.sessionId) throw new Error("Nothing to take to a side chat yet: send a message first");
    const old = this.sessionId;
    const id = randomUUID();
    let found = !before;
    const out: string[] = [];
    for (const line of readFileSync(from, "utf8").split("\n")) {
      if (!line.trim()) continue;
      let r: Rec;
      try { r = JSON.parse(line); } catch { continue; }
      if (before && r?.uuid === before) { found = true; break; }
      if (r?.type === "custom-title" || r?.type === "ai-title") continue;
      if (r?.sessionId === old) r.sessionId = id;
      out.push(JSON.stringify(r));
    }
    if (!found) throw new Error("Fork point no longer exists");
    const file = sessionPath(this.opts.cwd, id);
    writeFileSync(file, out.join("\n") + "\n");
    return { session: file };
  }
}

// Claude marks the option it suggests with a "(Recommended)" suffix. The label keeps it: the answer must echo the label.
/** From 2.1.280 a resumed process restores the session's model ledger, cost included (2.1.335, checked). */
function restoresCost(version: string): boolean {
  const [a = 0, b = 0, c = 0] = version.split(".").map((x) => parseInt(x, 10) || 0);
  return a !== 2 ? a > 2 : b !== 1 ? b > 1 : c >= 280;
}

function questionOption(label: string, description: unknown, preview?: unknown): Question["options"][number] {
  return {
    label,
    ...(typeof preview === "string" && preview ? { preview } : {}),
    ...(typeof description === "string" && description !== label ? { description } : {}),
    ...(/\(recommended\)\s*$/i.test(label) ? { recommended: true } : {}),
  };
}

function describeRule(s: Rec): string {
  if (s.type === "addDirectories" && Array.isArray(s.directories)) return `access to ${s.directories.join(", ")}`;
  if (Array.isArray(s.rules)) return s.rules.map((r: Rec) => (r.ruleContent ? `${r.toolName}(${r.ruleContent})` : String(r.toolName))).join(", ");
  return String(s.type);
}
