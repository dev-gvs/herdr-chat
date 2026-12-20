// Local rail provider: delegates to a configured harness adapter (e.g. Claude Code or OpenCode)
// while managing the model's PID-leased local backend (autostart + grace-period stop).
import { acquireBackend, type BackendLease } from "../../backend.ts";
import type { LocalModelConfig } from "../../settings.ts";
import {
  AgentError,
  type AdapterHost,
  type AgentCommand,
  type AgentModel,
  type AskAnswer,
  type Capabilities,
  type Disposition,
  type ForkPoint,
  type McpSignIn,
  type NormalizedEvent,
  type Prompt,
  type ProviderAdapter,
  type SessionSource,
  type StartInfo,
  type UsageInfo,
} from "../types.ts";
import type { ToolMap } from "../../tools.ts";

export class LocalAdapter implements ProviderAdapter {
  readonly id = "local";
  readonly name = "Local";
  private inner: ProviderAdapter;
  private spec: LocalModelConfig;
  private allModels: LocalModelConfig[];
  private stateDir: string;
  private chatId: string;
  private lease: BackendLease | null = null;

  watchRun?: () => void;
  canRemoveQueued?: (id: string) => boolean;
  removeQueued?: (id: string) => Promise<boolean>;
  shell?: (p: { id: string; command: string }) => Promise<void>;
  stopTask?: (id: string) => Promise<void>;
  taskOutput?: (id: string) => Promise<{ text: string; truncated: boolean }>;
  historyOf?: (path: string) => Promise<NormalizedEvent[]>;
  sessionHolder?: (session: string) => { pid: number } | null;
  utilityCommand?: (name: string) => string[] | null;
  tuiCommands?: () => { name: string; description: string }[];
  tuiInput?: (name: string) => string | null;
  cantResume?: (path: string) => string | null;
  forkPoints?: () => Promise<ForkPoint[]>;
  fork?: (point: string) => Promise<{ text: string }>;
  rewind?: (point: string) => Promise<{ text: string }>;
  mcpSignIn?: McpSignIn;

  constructor(opts: {
    inner: ProviderAdapter;
    spec: LocalModelConfig;
    allModels: LocalModelConfig[];
    stateDir: string;
    chatId: string;
  }) {
    this.inner = opts.inner;
    this.spec = opts.spec;
    this.allModels = opts.allModels;
    this.stateDir = opts.stateDir;
    this.chatId = opts.chatId;
    const i = opts.inner;
    if (i.watchRun) this.watchRun = () => i.watchRun!();
    if (i.canRemoveQueued) this.canRemoveQueued = (id) => i.canRemoveQueued!(id);
    if (i.removeQueued) this.removeQueued = (id) => i.removeQueued!(id);
    if (i.shell) this.shell = (p) => i.shell!(p);
    if (i.stopTask) this.stopTask = (id) => i.stopTask!(id);
    if (i.taskOutput) this.taskOutput = (id) => i.taskOutput!(id);
    if (i.historyOf) this.historyOf = (path) => i.historyOf!(path);
    if (i.sessionHolder) this.sessionHolder = (s) => i.sessionHolder!(s);
    if (i.utilityCommand) this.utilityCommand = (n) => i.utilityCommand!(n);
    if (i.tuiCommands) this.tuiCommands = () => i.tuiCommands!();
    if (i.tuiInput) this.tuiInput = (n) => i.tuiInput!(n);
    if (i.cantResume) this.cantResume = (p) => i.cantResume!(p);
    if (i.forkPoints) this.forkPoints = () => i.forkPoints!();
    if (i.fork) this.fork = (p) => i.fork!(p);
    if (i.rewind) this.rewind = (p) => i.rewind!(p);
    if (i.mcpSignIn) this.mcpSignIn = i.mcpSignIn;
  }

  get capabilities(): Capabilities {
    const base = this.inner.capabilities;
    return this.spec.efforts.length ? { ...base, thinkingLevels: this.spec.efforts } : base;
  }

  get tools(): ToolMap {
    return this.inner.tools;
  }

  get alive(): boolean {
    return this.inner.alive;
  }

  get sessions(): SessionSource {
    return this.inner.sessions;
  }

  get shellRun(): boolean | undefined {
    return this.inner.shellRun;
  }

  get tuiOnlyCommands(): string[] | undefined {
    return this.inner.tuiOnlyCommands;
  }

  get unsentMessageCause(): string | undefined {
    return this.inner.unsentMessageCause;
  }

  private wrapHost(host: AdapterHost): AdapterHost {
    const spec = this.spec;
    return {
      emit: (ev: NormalizedEvent) => {
        if (ev.type === "model") {
          host.emit({
            type: "model",
            model: {
              ...ev.model,
              provider: spec.harness,
              id: spec.id,
              name: spec.name,
              ...(spec.icon ? { icon: spec.icon } : {}),
            },
          });
          return;
        }
        if (ev.type === "capabilities" && spec.efforts.length) {
          host.emit({
            type: "capabilities",
            capabilities: { ...ev.capabilities, thinkingLevels: spec.efforts },
          });
          return;
        }
        host.emit(ev);
      },
      log: (msg) => host.log(msg),
      get running() {
        return host.running;
      },
      get working() {
        return host.working;
      },
    };
  }

  async start(session: string | null, host: AdapterHost): Promise<StartInfo> {
    // Emit model identity + configured effort levels immediately so the chip and banner show the model while booting.
    host.emit({
      type: "model",
      model: {
        provider: this.spec.harness,
        id: this.spec.id,
        name: this.spec.name,
        reasoning: this.spec.reasoning,
        contextWindow: null,
        input: ["text", "image"],
        ...(this.spec.icon ? { icon: this.spec.icon } : {}),
      },
    });
    if (this.spec.efforts.length) {
      host.emit({ type: "capabilities", capabilities: { thinkingLevels: this.spec.efforts } });
    }
    if (this.spec.backend) {
      try {
        this.lease = await acquireBackend({
          stateDir: this.stateDir,
          chat: this.chatId,
          spec: this.spec.backend,
          log: (m) => host.log(m),
          onStatus: (text) => host.emit({ type: "status", key: "local-backend", text }),
        });
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        host.emit({ type: "exited", code: 1, signal: null, stderrTail: msg, spawnError: msg, command: this.spec.backend.start[0] });
        throw new AgentError(msg, true);
      }
    }

    const wrapped = this.wrapHost(host);
    const info = await this.inner.start(session, wrapped);

    // Non-Claude harnesses (like OpenCode ACP) start on their own default model: switch to the target model now.
    // Claude Code already launches with `--model` and `ANTHROPIC_MODEL`.
    if (this.spec.harness !== "claude" && this.spec.model) {
      const slash = this.spec.model.indexOf("/");
      const targetProvider = slash > 0 ? this.spec.model.slice(0, slash) : this.spec.harness;
      const targetId = slash > 0 ? this.spec.model.slice(slash + 1) : this.spec.model;
      try {
        await this.inner.setModel(targetProvider, targetId);
      } catch (e) {
        host.log(`local setModel(${this.spec.model}) failed: ${e instanceof Error ? e.message : e}`);
      }
    }
    return info;
  }

  async releaseBackend(): Promise<void> {
    const l = this.lease;
    this.lease = null;
    if (l) await l.release();
  }

  releaseBackendSync(): void {
    const l = this.lease;
    this.lease = null;
    l?.releaseSync();
  }

  async dispose(): Promise<void> {
    try {
      await this.inner.dispose();
    } finally {
      await this.releaseBackend();
    }
  }

  kill(): void {
    try {
      this.inner.kill();
    } finally {
      this.releaseBackendSync();
    }
  }

  prompt(p: Prompt): Promise<{ disposition: Disposition }> {
    return this.inner.prompt(p);
  }

  clearQueue(): Promise<string[]> {
    return this.inner.clearQueue();
  }

  abort(): void {
    this.inner.abort();
  }

  answer(askId: string, answer: AskAnswer): void {
    this.inner.answer(askId, answer);
  }

  history(): Promise<NormalizedEvent[]> {
    return this.inner.history();
  }

  async listModels(): Promise<AgentModel[]> {
    return this.allModels.map((m) => ({
      provider: m.harness,
      id: m.id,
      name: m.name,
      reasoning: m.reasoning,
      enabled: true,
      ...(m.icon ? { icon: m.icon } : {}),
      ...(m.efforts.length ? { efforts: m.efforts } : {}),
      ...(m.defaultEffort ? { defaultEffort: m.defaultEffort } : {}),
    }));
  }

  async skillPath(command: string) {
    return this.inner.skillPath?.(command);
  }

  commands(): Promise<AgentCommand[]> {
    return this.inner.commands();
  }

  usage(): Promise<UsageInfo> {
    return this.inner.usage();
  }

  tuiCommand(session: string, ctx?: { handoffFile?: string | null }): string[] {
    return this.inner.tuiCommand(session, ctx);
  }

  async setModel(_provider: string, id: string): Promise<void> {
    if (id === this.spec.id) return;
    throw new AgentError(`Switching local models (${this.spec.id} → ${id}) requires restarting the chat host.`);
  }

  setThinking(level: string): Promise<void> {
    return this.inner.setThinking(level);
  }

  setPermissionMode(mode: string): Promise<void> {
    return this.inner.setPermissionMode(mode);
  }

  compact(instructions?: string): Promise<void> {
    return this.inner.compact(instructions);
  }

  newSession(): Promise<void> {
    return this.inner.newSession();
  }

  switchSession(path: string): Promise<void> {
    return this.inner.switchSession(path);
  }

  setName(name: string): Promise<void> {
    return this.inner.setName(name);
  }
}
