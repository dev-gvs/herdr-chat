// What a chat runs an agent with: what install found (mods/chat/config.json:
// the host, node, hc and each agent's command) with the person's settings over
// it (<app home>/data/herdr-chat/settings.json, which install never writes).
// The chat mod reads the same two files the same way (herdr-app/mods/chat/connection.js
// readConfig); README "Configuration" documents the person's file.
//
//   {
//     "env": {"KEY": "value"},                  every agent's environment
//     "<agent>": {                              pi, claude, codex, agy, opencode
//       "command": "/path/to/agent",            instead of what install found
//       "args": ["--model", "…"],               after the agent's own arguments
//       "env": {"KEY": "value"},                this agent's environment
//       "tui": ["wrapper", "agent"]             the program /tui runs (its arguments kept)
//       "envCommand": ["prog", "arg"]           run in the chat's folder; prints env(1) operands for
//                                               the host and the agent (envcommand.ts)
//     },
//     "local": {                                Local rail entry: models grouped by local, each naming its harness & optional backend
//       "models": [{ "id": "…", "name": "…", "harness": "claude|opencode|…", "model": "…", "env": {}, "backend": { … } }]
//     }
//   }
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { BackendSpec } from "./backend.ts";

export type AgentSettings = { command: string | null; args: string[]; env: Record<string, string>; tui: string[] | null; envCommand: string[] | null };
export type LocalModelConfig = {
  id: string;
  name: string;
  icon: string | null;
  harness: string;
  model: string;
  reasoning: boolean;
  efforts: string[];
  defaultEffort: string | null;
  command: string | null;
  args: string[];
  env: Record<string, string>;
  unsetEnv: string[];
  /** `false` disables the harness's envCommand; an array overrides it; `null` inherits the harness's. */
  envCommand: string[] | false | null;
  backend: BackendSpec | null;
};
export type ChatConfig = {
  host: string | null;
  node: string | null;
  hc: string | null;
  agent(id: string): AgentSettings;
  local: { models: LocalModelConfig[] };
};

type Rec = Record<string, any>;

function readJson(path: string): Rec {
  try {
    const v = JSON.parse(readFileSync(path, "utf8"));
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

export const installConfigPath = (appHome: string) => join(appHome, "mods", "chat", "config.json");
export const settingsPath = (appHome: string) => join(appHome, "data", "herdr-chat", "settings.json");

const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const list = (v: unknown): string[] | null => (Array.isArray(v) ? v.map(String) : typeof v === "string" && v ? [v] : null);
const strings = (v: unknown): Record<string, string> =>
  v && typeof v === "object" ? Object.fromEntries(Object.entries(v as Rec).map(([k, x]) => [k, String(x)])) : {};

function parseBackend(raw: unknown, fallbackId: string, fallbackName: string): BackendSpec | null {
  if (!raw || typeof raw !== "object") return null;
  const b = raw as Rec;
  const healthUrl = str(b.healthUrl);
  const start = list(b.start) ?? [];
  if (!healthUrl || !start.length) return null;
  const stop = list(b.stop) ?? undefined;
  const container = str(b.container) ?? undefined;
  const group = str(b.group) ?? undefined;
  const modelId = str(b.modelId) ?? undefined;
  const router = b.router === true ? true : undefined;
  const graceSec = typeof b.graceSec === "number" && Number.isFinite(b.graceSec) ? b.graceSec : undefined;
  const startTimeoutMs = typeof b.startTimeoutMs === "number" && Number.isFinite(b.startTimeoutMs) && b.startTimeoutMs > 0 ? b.startTimeoutMs : undefined;
  return {
    id: str(b.id) ?? fallbackId,
    label: str(b.label) ?? fallbackName,
    start,
    ...(stop ? { stop } : {}),
    ...(container ? { container } : {}),
    ...(group ? { group } : {}),
    healthUrl,
    ...(modelId ? { modelId } : {}),
    ...(router ? { router } : {}),
    ...(graceSec !== undefined ? { graceSec } : {}),
    ...(startTimeoutMs !== undefined ? { startTimeoutMs } : {}),
  };
}

function parseLocalModels(mine: Rec): LocalModelConfig[] {
  const raw = mine.local && typeof mine.local === "object" && Array.isArray(mine.local.models) ? mine.local.models : [];
  const out: LocalModelConfig[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const m = item as Rec;
    const id = str(m.id);
    const harness = str(m.harness);
    if (!id || !harness) continue;
    const name = str(m.name) ?? id;
    const model = str(m.model) ?? id;
    const envCommand = m.envCommand === false ? false : list(m.envCommand);
    out.push({
      id,
      name,
      icon: str(m.icon),
      harness,
      model,
      reasoning: m.reasoning !== false,
      efforts: list(m.efforts) ?? [],
      defaultEffort: str(m.defaultEffort),
      command: str(m.command),
      args: list(m.args) ?? [],
      env: strings(m.env),
      unsetEnv: list(m.unsetEnv) ?? [],
      envCommand,
      backend: parseBackend(m.backend, id, name),
    });
  }
  return out;
}

/** Pure: the two files merged. */
export function chatConfig(install: Rec, mine: Rec): ChatConfig {
  return {
    host: str(install.host), node: str(install.node), hc: str(install.hc),
    agent(id) {
      const a: Rec = mine[id] && typeof mine[id] === "object" ? mine[id] : {};
      return { command: str(a.command) ?? str(install[id]), args: list(a.args) ?? [], env: { ...strings(mine.env), ...strings(a.env) }, tui: list(a.tui), envCommand: list(a.envCommand) };
    },
    local: { models: parseLocalModels(mine) },
  };
}

export function readChatConfig(appHome: string): ChatConfig {
  return chatConfig(readJson(installConfigPath(appHome)), readJson(settingsPath(appHome)));
}
