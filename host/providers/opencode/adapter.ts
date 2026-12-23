// OpenCode (`opencode acp`) as a provider: JSON-RPC 2.0 ACP stdio server, one per chat.
// Shares ACP `session/update` mapping with Antigravity (../agy/mapper.ts) and supports
// streaming text & thinking, tool cards, interactive permissions, model/effort/mode pickers,
// /resume via session/list + session/load, images, and /tui via `opencode -s <id>`.
import { basename, join } from "node:path";
import { homedir } from "node:os";
import { OpenCodeProcess, OpenCodeRpcError, type RequestId } from "./rpc.ts";
import { AgyMapper, mapStopReason, mapUsage } from "../agy/mapper.ts";
import { OPENCODE_TOOLS } from "./tools.ts";
import { agentEnv } from "../env.ts";
import { CHAT_INSTRUCTIONS, wrapAcpPrompt } from "../instructions.ts";
import { num, str } from "../../tools.ts";
import { AgentError } from "../types.ts";
import type {
  AdapterHost,
  AdapterOptions,
  AgentCommand,
  AgentModel,
  Ask,
  AskAnswer,
  Capabilities,
  Disposition,
  ImageBlock,
  ModelInfo,
  NormalizedEvent,
  PermissionChoice,
  PermissionMode,
  Prompt,
  ProviderAdapter,
  SessionInfo,
  SessionScope,
  SessionSource,
  StartInfo,
  StopReason,
  Usage,
  UsageInfo,
} from "../types.ts";

type Rec = Record<string, any>;

const CLIENT_NAME = "herdr-chat";
const CLIENT_VERSION = "0.1.0";

export const OPENCODE_MODES: PermissionMode[] = [
  { id: "build", label: "Build", description: "Default agent: executes tools based on configured permissions" },
  { id: "plan", label: "Plan", description: "Read-only agent for exploring and planning" },
];

type PendingAsk = { rpcId: RequestId; optionIds: Set<string> };

/** Lockable path representing one OpenCode session id for herdr-chat's registry and lock files. */
export function opencodeSessionPath(sessionId: string): string {
  return join(homedir(), ".local", "state", "herdr-chat", "opencode-sessions", `${sessionId}.session`);
}

export function opencodeSessionIdOf(ref: string): string {
  return basename(ref).replace(/\.session$/, "");
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function mapPermissionKind(kind: unknown): PermissionChoice["kind"] {
  switch (kind) {
    case "allow_once":
      return "allow";
    case "allow_always":
      return "allow_always";
    case "reject_once":
    case "reject_always":
      return "deny";
    default:
      return "other";
  }
}

/** Split an OpenCode model value `"provider/modelId"` into `{ provider, id }`. */
function splitModelValue(value: string): { provider: string; id: string } {
  const slash = value.indexOf("/");
  if (slash > 0) return { provider: value.slice(0, slash), id: value.slice(slash + 1) };
  return { provider: "opencode", id: value };
}

/** Trim OpenCode's `"Provider Name / Model Name"` label to the model name when present. */
function cleanModelName(raw: string | undefined, id: string): string {
  if (!raw) return id;
  const idx = raw.indexOf(" / ");
  return idx >= 0 ? raw.slice(idx + 3).trim() || raw : raw;
}

export class OpenCodeAdapter implements ProviderAdapter {
  readonly id = "opencode";
  readonly name = "OpenCode";
  readonly tools = OPENCODE_TOOLS;
  readonly capabilities: Capabilities = {
    steer: false,
    followUp: true,
    thinkingLevels: [],
    permissions: true,
    permissionModes: OPENCODE_MODES,
    extensionUi: false,
    compact: false,
    compactInstructions: false,
    rename: false,
    fork: false,
    images: true,
    cost: false,
    tui: true,
  };

  private opts: AdapterOptions;
  private proc: OpenCodeProcess | null = null;
  private host: AdapterHost | null = null;
  private mapper = new AgyMapper();

  private sessionId: string | null = null;
  private configOptions: Rec[] = [];
  private currentModeId: string | null = "build";
  private availableModes: PermissionMode[] = OPENCODE_MODES;
  private availableCommands: AgentCommand[] = [];

  private contextUsed: number | null = null;
  private contextWindow: number | null = null;

  private activePrompt = false;
  private promptGen = 0;
  private aborting = false;
  private fresh = false;
  private instructionsSent = false;
  private replayBuffer: NormalizedEvent[] | null = null;
  private loadedHistory: NormalizedEvent[] = [];
  private asks = new Map<string, PendingAsk>();
  private titles = new Map<string, string | null>();

  constructor(opts: AdapterOptions) {
    this.opts = opts;
  }

  get alive(): boolean {
    return !!this.proc && !this.proc.exited;
  }

  private emit(ev: NormalizedEvent): void {
    this.host?.emit(ev);
  }

  private emitAll(evs: NormalizedEvent[]): void {
    for (const ev of evs) this.emit(ev);
  }

  private require(): OpenCodeProcess {
    if (!this.proc || this.proc.exited) throw new AgentError("OpenCode is not running. Use /reload to restart it.", true);
    return this.proc;
  }

  private requireSession(): string {
    if (!this.sessionId) throw new AgentError("OpenCode has no session open. Use /reload to restart it.");
    return this.sessionId;
  }

  private configOpt(idOrCategory: string): Rec | undefined {
    return this.configOptions.find((o) => o?.id === idOrCategory || o?.category === idOrCategory);
  }

  private modelInfo(): ModelInfo | null {
    const opt = this.configOpt("model");
    const rawValue = str(opt?.currentValue);
    if (!rawValue) return null;
    const { provider, id } = splitModelValue(rawValue);
    const found = Array.isArray(opt?.options) ? (opt.options as Rec[]).find((x) => x?.value === rawValue) : null;
    const thought = this.configOpt("thought_level") ?? this.configOpt("effort");
    return {
      provider,
      id,
      name: cleanModelName(str(found?.name), id),
      reasoning: Boolean(thought && Array.isArray(thought.options) && thought.options.length > 0),
      contextWindow: this.contextWindow,
      input: ["text", "image"],
    };
  }

  private modelRef(): string | undefined {
    const m = this.modelInfo();
    return m ? `${m.provider}/${m.id}` : undefined;
  }

  private applySessionMeta(res: Rec): void {
    if (Array.isArray(res.configOptions)) {
      this.configOptions = res.configOptions;
    }
    const modeOpt = this.configOpt("mode");
    if (modeOpt && Array.isArray(modeOpt.options) && modeOpt.options.length) {
      this.availableModes = (modeOpt.options as Rec[])
        .filter((m) => typeof m?.value === "string")
        .map((m) => ({
          id: m.value,
          label: str(m.name) ?? m.value,
          ...(str(m.description) ? { description: m.description } : {}),
        }));
      if (typeof modeOpt.currentValue === "string") this.currentModeId = modeOpt.currentValue;
    }
    this.emitConfigState();
  }

  private emitConfigState(): void {
    const thought = this.configOpt("thought_level") ?? this.configOpt("effort");
    const levels = Array.isArray(thought?.options)
      ? (thought.options as Rec[]).map((o) => str(o?.value)).filter((v): v is string => Boolean(v))
      : [];
    const modeOpt = this.configOpt("mode");
    const mode = str(modeOpt?.currentValue) ?? this.currentModeId;
    const model = this.modelInfo();
    if (model) this.emit({ type: "model", model });
    this.emit({
      type: "capabilities",
      capabilities: {
        thinkingLevels: levels,
        permissionModes: this.availableModes,
      },
    });
    if (typeof thought?.currentValue === "string") {
      this.emit({ type: "thinking", level: thought.currentValue });
    }
    if (mode) {
      this.currentModeId = mode;
      this.emit({ type: "permission_mode", mode });
    }
  }

  private resetRunState(): void {
    this.activePrompt = false;
    this.promptGen++;
    this.aborting = false;
    this.asks.clear();
  }

  private promptBlocks(p: { text: string; images: ImageBlock[] }, withInstructions = false): Rec[] {
    const blocks: Rec[] = [];
    const text = withInstructions ? wrapAcpPrompt(p.text, CHAT_INSTRUCTIONS) : p.text;
    if (text) blocks.push({ type: "text", text });
    for (const img of p.images) {
      blocks.push({ type: "image", data: img.data, mimeType: img.mimeType });
    }
    return blocks;
  }

  // ---------------------------------------------------------------- lifecycle

  async start(session: string | null, host: AdapterHost): Promise<StartInfo> {
    this.host = host;
    this.mapper.reset();
    this.resetRunState();
    this.loadedHistory = [];
    this.replayBuffer = null;

    const args = ["acp", ...this.opts.args];
    host.log(`spawn ${this.opts.command} ${args.join(" ")}`);
    const env = agentEnv({});
    const p = new OpenCodeProcess({ command: this.opts.command, args, cwd: this.opts.cwd, env });
    this.proc = p;

    p.onNotification = (method, params) => {
      if (this.proc !== p) return;
      this.onNotification(method, params);
    };
    p.onServerRequest = (id, method, params) => {
      if (this.proc !== p) return;
      this.onServerRequest(id, method, params);
    };
    p.onStderrLine = (line) => {
      if (this.proc !== p) return;
      host.log(`opencode stderr: ${line.slice(0, 300)}`);
    };
    p.onBadLine = (line) => {
      if (this.proc !== p) return;
      host.log(`opencode stdout (not JSON): ${line.slice(0, 200)}`);
    };
    p.onOversized = (o) => {
      if (this.proc !== p) return;
      host.log(`dropped oversized opencode record (${o.size} bytes)`);
      this.emit({ type: "heartbeat" });
      this.emit({
        type: "notice",
        level: "warning",
        source: "host",
        text: `OpenCode sent an update too large to show (${(o.size / 1048576).toFixed(1)} MiB).`,
        once: "run",
      });
    };
    p.onExit = (info) => {
      if (this.proc !== p) return;
      this.proc = null;
      this.resetRunState();
      host.emit({
        type: "exited",
        code: info.code,
        signal: info.signal,
        stderrTail: info.stderr,
        ...(info.spawnError ? { spawnError: info.spawnError } : {}),
        command: this.opts.command,
      });
    };

    host.starting?.("connecting");
    const init = await p.request("initialize", {
      protocolVersion: 1,
      clientCapabilities: { session: { promptSuggestions: {} }, fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: CLIENT_NAME, version: CLIENT_VERSION },
    }, 30_000);

    const version = str(init?.agentInfo?.version) ?? null;
    this.emit({ type: "version", version });

    if (session) {
      host.starting?.("resume");
      const hasHistory = await this.openExistingSession(p, session);
      return { streaming: false, hasHistory };
    }
    await this.openNewSession(p);
    return { streaming: false, hasHistory: false };
  }

  private async openNewSession(p: OpenCodeProcess): Promise<void> {
    this.mapper.reset();
    this.resetRunState();
    this.loadedHistory = [];
    this.contextUsed = 0;
    const res = await p.request("session/new", { cwd: this.opts.cwd, mcpServers: [] }, 30_000);
    const sid = str(res?.sessionId);
    if (!sid) throw new AgentError("OpenCode did not return a sessionId");
    this.sessionId = sid;
    this.fresh = true;
    this.instructionsSent = false;
    this.emit({ type: "session", id: sid, file: null, name: null });
    this.applySessionMeta(res);
  }

  private async openExistingSession(p: OpenCodeProcess, sessionRef: string): Promise<boolean> {
    const sessionId = opencodeSessionIdOf(sessionRef);
    const name = this.titles.get(sessionId) ?? null;
    const prevSessionId = this.sessionId;
    this.sessionId = sessionId;
    this.mapper.reset();
    this.resetRunState();
    this.replayBuffer = [];
    this.loadedHistory = [];
    try {
      const res = await p.request("session/load", { sessionId, cwd: this.opts.cwd, mcpServers: [] }, 30_000);
      const sid = str(res?.sessionId) ?? sessionId;
      this.sessionId = sid;
      this.fresh = false;
      this.instructionsSent = false;
      this.emit({ type: "session", id: sid, file: opencodeSessionPath(sid), name });
      this.applySessionMeta(res);
      const model = this.modelRef();
      const tail = this.mapper.finishTurn({ stopReason: "stop", ...(model ? { model } : {}) });
      const buffered = [...(this.replayBuffer ?? []), ...tail];
      this.replayBuffer = null;
      this.loadedHistory = buffered;
      return this.loadedHistory.length > 0;
    } catch (e) {
      this.sessionId = prevSessionId;
      this.replayBuffer = null;
      throw e;
    }
  }

  async dispose(): Promise<void> {
    const p = this.proc;
    const freshSid = this.fresh ? this.sessionId : null;
    this.proc = null;
    this.resetRunState();
    if (!p) return;
    if (freshSid && !p.exited) {
      // Remove empty sessions created during model probes or abandoned empty chats.
      await p.request("session/delete", { sessionId: freshSid }, 3_000).catch(() => {});
    }
    await p.stop();
  }

  kill(): void {
    const p = this.proc;
    this.proc = null;
    this.resetRunState();
    p?.killNow();
  }

  // ---------------------------------------------------------------- notifications & asks

  private onNotification(method: string, params: Rec): void {
    if (method !== "session/update") return;
    const sid = str(params.sessionId);
    if (this.sessionId && sid && sid !== this.sessionId) return;
    const u = params.update as Rec | undefined;
    if (!u || typeof u !== "object") return;
    const kind = str(u.sessionUpdate);
    if (kind === "prompt_suggestions_update") {
      const prompt = u.suggestions?.[0]?.prompt;
      const text = Array.isArray(prompt) && prompt.every((b: Rec) => b?.type === "text" && typeof b.text === "string")
        ? prompt.map((b: Rec) => b.text).join("") : "";
      this.emit({ type: "suggestion", text });
      return;
    }
    if (!kind) return;

    this.emit({ type: "heartbeat" });

    if (kind === "available_commands_update") {
      if (Array.isArray(u.availableCommands)) {
        this.availableCommands = (u.availableCommands as Rec[])
          .filter((c) => typeof c?.name === "string" && c.name.trim())
          .map((c) => ({
            name: String(c.name).replace(/^\//, ""),
            description: str(c.description) ?? "",
            source: "extension" as const,
          }));
      }
      return;
    }
    if (kind === "usage_update") {
      const used = num(u.used);
      const size = num(u.size);
      if (used !== undefined) this.contextUsed = used;
      if (size !== undefined && size > 0) this.contextWindow = size;
      return;
    }
    if (kind === "config_option_update") {
      if (Array.isArray(u.configOptions)) {
        this.configOptions = u.configOptions;
        this.emitConfigState();
      }
      return;
    }
    if (kind === "current_mode_update") this.setModeCache(str(u.currentModeId));

    const replay = this.replayBuffer !== null;
    const evs = this.mapper.onUpdate(u, { replay, model: this.modelRef() });
    if (replay) {
      for (const ev of evs) {
        if (ev.type === "session" || ev.type === "permission_mode") this.emit(ev);
        else this.replayBuffer!.push(ev);
      }
    } else {
      this.emitAll(evs);
    }
  }

  private onServerRequest(rpcId: RequestId, method: string, params: Rec): void {
    if (method === "session/request_permission") {
      const askId = `oc-perm-${String(rpcId)}`;
      const tc = (params.toolCall ?? {}) as Rec;
      const options = Array.isArray(params.options) ? (params.options as Rec[]) : [];
      const choices: PermissionChoice[] = options
        .filter((o) => typeof o?.optionId === "string")
        .map((o) => ({
          id: o.optionId,
          label: str(o.name) ?? o.optionId,
          kind: mapPermissionKind(o.kind),
        }));
      if (!choices.length) {
        choices.push(
          { id: "allow_once", label: "Allow once", kind: "allow" },
          { id: "reject_once", label: "Deny", kind: "deny" },
        );
      }
      this.asks.set(askId, { rpcId, optionIds: new Set(choices.map((c) => c.id)) });
      const toolName = str(tc.name) ?? str(tc.title);
      const toolArgs = tc.args ?? tc.rawInput;
      const ask: Ask = {
        id: askId,
        kind: "permission",
        title: str(tc.title) ?? (toolName ? `Allow ${toolName}?` : "Allow action?"),
        ...(toolName ? { tool: { name: toolName, args: toolArgs, ...(str(tc.toolCallId) ? { callId: tc.toolCallId } : {}) } } : {}),
        choices,
      };
      this.emit({ type: "ask", ask });
      return;
    }
    this.proc?.respondError(rpcId, -32601, `Unsupported client method: ${method}`);
  }

  answer(askId: string, answer: AskAnswer): void {
    const open = this.asks.get(askId);
    if (!open) return;
    this.asks.delete(askId);
    if ("cancelled" in answer && answer.cancelled) {
      this.proc?.respond(open.rpcId, { outcome: { outcome: "cancelled" } });
    } else if ("choice" in answer && open.optionIds.has(answer.choice)) {
      this.proc?.respond(open.rpcId, { outcome: { outcome: "selected", optionId: answer.choice } });
    } else {
      this.proc?.respond(open.rpcId, { outcome: { outcome: "cancelled" } });
    }
  }

  // ---------------------------------------------------------------- turns

  async prompt(p: Prompt): Promise<{ disposition: Disposition }> {
    const proc = this.require();
    const sessionId = this.requireSession();
    if (!p.text && !p.images.length) throw new AgentError("Nothing to send");
    const sendInstructions = !this.instructionsSent && !p.text.trimStart().startsWith("/");
    const blocks = this.promptBlocks(p, sendInstructions);
    if (!blocks.length) throw new AgentError("Nothing to send");
    if (this.activePrompt) throw new AgentError("OpenCode is still working: send it after this run, or press Esc to stop.");

    if (sendInstructions) this.instructionsSent = true;

    this.activePrompt = true;
    this.aborting = false;
    this.mapper.reset();
    const gen = this.promptGen;
    this.emit({
      type: "user_message",
      text: p.lead ? p.lead.rest : p.text,
      images: p.images.length,
      ...(p.images.length ? { imageBlocks: p.images } : {}),
      ...(p.lead?.skills.length ? { skills: p.lead.skills } : {}),
      clientId: p.id,
    });
    this.emit({ type: "run_started" });
    if (this.fresh) {
      this.fresh = false;
      this.emit({ type: "session", file: opencodeSessionPath(sessionId) });
    }
    proc.request("session/prompt", { sessionId, prompt: blocks }, 0).then(
      (res) => this.settle(proc, gen, { stopReason: mapStopReason(res?.stopReason), usage: mapUsage(res?.usage) }),
      (err) => {
        if (err instanceof OpenCodeRpcError && err.agentExited) return;
        this.settle(proc, gen, { stopReason: "error", error: errText(err) });
      },
    );
    return { disposition: "started" };
  }

  private settle(proc: OpenCodeProcess, gen: number, end: { stopReason: StopReason; usage?: Usage; error?: string }): void {
    if (this.proc !== proc || gen !== this.promptGen) return;
    const aborted = this.aborting;
    this.activePrompt = false;
    this.aborting = false;
    const stopReason: StopReason = aborted ? "aborted" : end.stopReason;
    this.emitAll(this.mapper.finishTurn({
      stopReason,
      model: this.modelRef(),
      ...(end.usage ? { usage: end.usage } : {}),
      ...(!aborted && end.error ? { error: end.error } : {}),
    }));
    this.emit({ type: "turn_end" });
    this.emit({ type: "run_settled", aborted });
  }

  async clearQueue(): Promise<string[]> {
    return [];
  }

  abort(): void {
    if (!this.proc || this.proc.exited || !this.sessionId) return;
    this.aborting = true;
    for (const [id, open] of this.asks) {
      this.asks.delete(id);
      this.proc.respond(open.rpcId, { outcome: { outcome: "cancelled" } });
      this.emit({ type: "ask_closed", id });
    }
    this.proc.notify("session/cancel", { sessionId: this.sessionId });
  }

  // ---------------------------------------------------------------- queries

  async history(): Promise<NormalizedEvent[]> {
    return this.loadedHistory;
  }

  readonly sessions: SessionSource = {
    kind: "agent",
    list: async (scope: SessionScope): Promise<SessionInfo[]> => {
      const proc = this.require();
      const params: Rec = scope === "cwd" ? { cwd: this.opts.cwd } : {};
      const res = await proc.request("session/list", params, 15_000);
      const raw = Array.isArray(res?.sessions) ? (res.sessions as Rec[]) : [];
      return raw
        .filter((s) => typeof s?.sessionId === "string")
        .map((s) => {
          const updatedAt = str(s.updatedAt);
          const modified = updatedAt ? Date.parse(updatedAt) || 0 : 0;
          const title = str(s.title) ?? null;
          this.titles.set(s.sessionId, title);
          return {
            path: opencodeSessionPath(s.sessionId),
            name: title,
            firstMessage: title ?? s.sessionId,
            modified,
            messageCount: null,
            cwd: str(s.cwd) ?? null,
          };
        });
    },
  };

  async listModels(): Promise<AgentModel[]> {
    const opt = this.configOpt("model");
    if (!opt || !Array.isArray(opt.options)) return [];
    return (opt.options as Rec[])
      .filter((o) => typeof o?.value === "string")
      .map((o) => {
        const { provider, id } = splitModelValue(o.value);
        const raw = str(o.name);
        const separator = raw?.indexOf(" / ") ?? -1;
        const label = (separator > 0 && raw?.slice(0, separator).trim()) || provider;
        return {
          provider,
          id,
          name: cleanModelName(raw, id),
          subProviderLabel: label.toLowerCase() === "opencode" ? null : label,
          reasoning: true,
          enabled: true,
        };
      });
  }

  async commands(): Promise<AgentCommand[]> {
    return this.availableCommands;
  }

  async usage(): Promise<UsageInfo> {
    const used = this.contextUsed;
    const win = this.contextWindow;
    const percent = used !== null && win !== null && win > 0 ? Math.min(100, (used / win) * 100) : null;
    return { contextTokens: used, contextWindow: win, percent, cost: null };
  }

  tuiCommand(session: string): string[] {
    return [this.opts.command, "-s", opencodeSessionIdOf(session)];
  }

  // ---------------------------------------------------------------- settings & sessions

  async setModel(provider: string, id: string): Promise<void> {
    const proc = this.require();
    const sessionId = this.requireSession();
    const value = provider ? `${provider}/${id}` : id;
    const opt = this.configOpt("model");
    const configId = str(opt?.id) ?? "model";
    const res = await proc.request("session/set_config_option", { sessionId, configId, value }, 15_000);
    if (Array.isArray(res?.configOptions)) {
      this.configOptions = res.configOptions;
      this.emitConfigState();
    } else {
      this.emitConfigState();
    }
  }

  async setThinking(level: string): Promise<void> {
    const proc = this.require();
    const sessionId = this.requireSession();
    const opt = this.configOpt("thought_level") ?? this.configOpt("effort");
    const configId = str(opt?.id) ?? "effort";
    const res = await proc.request("session/set_config_option", { sessionId, configId, value: level }, 15_000);
    if (Array.isArray(res?.configOptions)) {
      this.configOptions = res.configOptions;
      this.emitConfigState();
    } else {
      this.emit({ type: "thinking", level });
    }
  }

  async setPermissionMode(mode: string): Promise<void> {
    const proc = this.require();
    const sessionId = this.requireSession();
    const opt = this.configOpt("mode");
    try {
      const res = await proc.request("session/set_config_option", { sessionId, configId: str(opt?.id) ?? "mode", value: mode }, 15_000);
      if (Array.isArray(res?.configOptions)) {
        this.configOptions = res.configOptions;
        this.emitConfigState();
        return;
      }
    } catch {
      await proc.request("session/set_mode", { sessionId, modeId: mode }, 15_000);
    }
    this.setModeCache(mode);
    this.emit({ type: "permission_mode", mode });
  }

  private setModeCache(mode: string | undefined): void {
    if (!mode) return;
    this.currentModeId = mode;
    const opt = this.configOpt("mode");
    if (opt) opt.currentValue = mode;
  }

  async compact(): Promise<void> {
    throw new AgentError("OpenCode can't compact from this command yet.");
  }

  async newSession(): Promise<void> {
    const proc = this.require();
    await this.openNewSession(proc);
  }

  async switchSession(path: string): Promise<void> {
    const proc = this.require();
    await this.openExistingSession(proc, path);
  }

  async setName(): Promise<void> {
    throw new AgentError("OpenCode names sessions automatically.");
  }
}
