// The adapters this host knows. The only module that imports a provider's code.
import { PiAdapter } from "./pi/adapter.ts";
import { ClaudeAdapter } from "./claude/adapter.ts";
import { CodexAdapter } from "./codex/adapter.ts";
import { AgyAdapter } from "./agy/adapter.ts";
import { OpenCodeAdapter } from "./opencode/adapter.ts";
import { LocalAdapter } from "./local/adapter.ts";
import { piTuiSession } from "./pi/tui.ts";
import { claudeTuiSession } from "./claude/tui.ts";
import { codexTuiSession } from "./codex/tui.ts";
import { agyTuiSession } from "./agy/tui.ts";
import { opencodeTuiSession } from "./opencode/tui.ts";
import type { LocalModelConfig } from "../settings.ts";
import type { ProviderAdapter, AdapterOptions, AdapterHost, AgentModel } from "./types.ts";
import { processTable } from "../process.ts";
import { tuiProcess, type TerminalView, type TuiFound, type TuiQuery, type TuiSession } from "./tui.ts";

type Factory = {
  /** The agent's CLI, also its program's name (a TUI's process is found by it). */
  command: string;
  /** For the host's messages: "Pi", "Claude Code", "Codex". The new-chat mod has its own copy (CHOICES): it runs in
   *  the app, which can't import host code. */
  label: string;
  /** Herdr's name for the agent (OSC 7501 `app=`, its icon), when it isn't the id. */
  herdrApp?: string;
  create: (opts: AdapterOptions) => ProviderAdapter;
  /** Continue as chat: the session a running TUI of this agent has open (throws why not). */
  tuiSession: (q: TuiQuery) => TuiSession;
};

export const PROVIDERS: Record<string, Factory> = {
  pi: { command: "pi", label: "Pi", create: (o) => new PiAdapter(o), tuiSession: piTuiSession },
  claude: { command: "claude", label: "Claude Code", create: (o) => new ClaudeAdapter(o), tuiSession: claudeTuiSession },
  codex: { command: "codex", label: "Codex", create: (o) => new CodexAdapter(o), tuiSession: codexTuiSession },
  agy: { command: "agy", label: "Antigravity", herdrApp: "antigravity", create: (o) => new AgyAdapter(o), tuiSession: agyTuiSession },
  opencode: { command: "opencode", label: "OpenCode", create: (o) => new OpenCodeAdapter(o), tuiSession: opencodeTuiSession },
  local: {
    command: "local",
    label: "Local",
    create: () => { throw new Error("Local provider requires createLocalAdapter() with a LocalModelConfig"); },
    tuiSession: () => { throw new Error("Continue as chat from a terminal isn't available for local profiles"); },
  },
};

export function tuiSession(provider: string, q: TuiQuery): TuiSession {
  return factory(provider).tuiSession(q);
}

/** The agent's TUI process in a terminal, from what Herdr reports of it (tui.ts `tuiProcess`; throws why not). */
export function findTui(provider: string, terminal: TerminalView): TuiFound {
  const f = factory(provider);
  return tuiProcess({ terminal, command: f.command, label: f.label, processes: processTable });
}

/** The agent's name in its Herdr status report (OSC 7501 `app=`): Herdr's own, else the provider id. */
export function herdrApp(provider: string): string {
  return PROVIDERS[provider]?.herdrApp ?? provider;
}

function factory(provider: string): Factory {
  const f = PROVIDERS[provider];
  if (!f) throw new Error(`Unknown provider "${provider}" (known: ${providerNames().join(", ")})`);
  return f;
}

/** The agent a chat runs when none is named (a new chat with no --provider and no registry entry). */
export const DEFAULT_PROVIDER = "pi";

export function providerNames(): string[] {
  return Object.keys(PROVIDERS);
}

export function providerLabel(provider: string): string {
  return factory(provider).label;
}

/**
 * The agent's models without a chat (the catalog of a new chat that has no agent yet): the adapter starts
 * on a new session, lists its models and is stopped. Nothing is saved: every agent writes a session only at
 * its first turn. Rejects when the agent exits or doesn't answer within `timeoutMs`.
 */
export async function probeModels(provider: string, opts: Omit<AdapterOptions, "command"> & { command?: string }, timeoutMs = 45_000): Promise<AgentModel[]> {
  const adapter = createAdapter(provider, opts);
  let fail!: (e: Error) => void;
  const failed = new Promise<never>((_, reject) => (fail = reject));
  failed.catch(() => {});
  const host: AdapterHost = {
    emit: (ev) => {
      if (ev.type !== "exited") return;
      const why = ev.spawnError ?? ev.stderrTail.trim().split("\n").pop() ?? "";
      fail(new Error(`${providerLabel(provider)} exited${ev.code != null ? ` (code ${ev.code})` : ev.signal ? ` (${ev.signal})` : ""}${why ? `: ${why}` : ""}`));
    },
    log: opts.log,
    running: false,
    working: false,
  };
  const timer = setTimeout(() => fail(new Error(`${providerLabel(provider)} listed no models within ${Math.round(timeoutMs / 1000)} s`)), timeoutMs);
  try {
    return await Promise.race([adapter.start(null, host).then(() => adapter.listModels()), failed]);
  } finally {
    clearTimeout(timer);
    await adapter.dispose().catch(() => adapter.kill());
  }
}

/** The agent command: `--<provider> <cmd>`, else `HERDR_CHAT_<PROVIDER>`, else the provider's own CLI. */
export function createAdapter(provider: string, opts: Omit<AdapterOptions, "command"> & { command?: string }): ProviderAdapter {
  const f = PROVIDERS[provider];
  if (!f) throw new Error(`Unknown provider "${provider}" (known: ${providerNames().join(", ")})`);
  return f.create({ ...opts, command: opts.command ?? process.env[`HERDR_CHAT_${provider.toUpperCase()}`] ?? f.command });
}

export function createLocalAdapter(opts: {
  spec: LocalModelConfig;
  allModels: LocalModelConfig[];
  stateDir: string;
  chatId: string;
  cwd: string;
  args: string[];
  command?: string;
  log: (msg: string) => void;
}): LocalAdapter {
  const extraArgs = [...opts.spec.args, ...opts.args];
  if (opts.spec.harness === "claude" && opts.spec.model && !extraArgs.some((a) => a === "--model" || a.startsWith("--model="))) {
    extraArgs.unshift("--model", opts.spec.model);
  }
  const inner = createAdapter(opts.spec.harness, {
    cwd: opts.cwd,
    args: extraArgs,
    log: opts.log,
    ...(opts.command ?? opts.spec.command ? { command: (opts.command ?? opts.spec.command)! } : {}),
  });
  return new LocalAdapter({
    inner,
    spec: opts.spec,
    allModels: opts.allModels,
    stateDir: opts.stateDir,
    chatId: opts.chatId,
  });
}
