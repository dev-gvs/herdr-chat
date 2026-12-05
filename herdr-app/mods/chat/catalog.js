// Every installed agent's models, for the picker of a chat whose agent isn't chosen yet (T3 Code's
// ProviderModelPicker on a draft thread; protocol.md v3.13). The host keeps one catalog per agent on disk
// (<stateDir>/models/<agent>.json): the picker shows them at once, and `herdr-chat-host models` refreshes
// one in the background (it starts the agent, lists its models and stops it).

import { appHome, exec, readTextFile } from "herdr";
import { hostArgv, readConfig, stateDir } from "./connection.js";
import { PROVIDERS } from "./util.js";

// A catalog this recent isn't probed again when a chat opens: each probe starts the agent.
const FRESH_MS = 5 * 60_000;
// The probes under way, per agent: chats opened together share one.
const probing = new Map();

/** The agents the install found (or the person's settings name): those a chat can run. */
export async function installedAgents() {
  const cfg = await readConfig();
  return {
    cfg,
    agents: cfg.host ? PROVIDERS.filter((id) => (id === "local" ? cfg.local.models.length > 0 : Boolean(cfg.agent(id).command))) : [],
  };
}

/** Static catalog for the Local rail entry from settings.json (never starts a local backend). */
export function localCatalog(cfg) {
  return {
    v: 1,
    provider: "local",
    name: "Local",
    models: (cfg?.local?.models ?? []).map((m) => ({
      provider: m.harness,
      id: m.id,
      name: m.name,
      reasoning: m.reasoning !== false,
      enabled: true,
      ...(m.icon ? { icon: m.icon } : {}),
      ...(m.efforts?.length ? { efforts: m.efforts } : {}),
      ...(m.defaultEffort ? { defaultEffort: m.defaultEffort } : {}),
    })),
    at: Date.now(),
    error: null,
  };
}

/** An agent's catalog on disk, {provider, name, models, at, error}, or null before its first probe. */
export async function readCatalog(id, cfg = null) {
  if (id === "local") return localCatalog(cfg ?? (await readConfig()));
  try {
    const c = JSON.parse((await readTextFile(`${stateDir()}/models/${id}.json`)) ?? "null");
    return c && Array.isArray(c.models) ? c : null;
  } catch {
    return null;
  }
}

export function probingNow(id) {
  return probing.has(id);
}

/**
 * Probes the agent's models, unless a probe is under way (that one is returned) or `at` (its catalog's)
 * is recent. Resolves with the new catalog, or null when there was none to get.
 */
export function refreshCatalog(cfg, id, cwd, { at = 0, log } = {}) {
  if (id === "local") return Promise.resolve(localCatalog(cfg));
  if (probing.has(id)) return probing.get(id);
  if (Date.now() - at < FRESH_MS) return Promise.resolve(null);
  const agent = cfg.agent(id);
  const env = { ...agent.env };
  if (cfg.node) env.HERDR_CHAT_NODE = cfg.node;
  const argv = [
    ...hostArgv(cfg, cfg.host, Object.entries(env).map(([k, v]) => `${k}=${v}`)),
    "models", "--provider", id, "--cwd", cwd, "--state-dir", stateDir(), "--app-home", appHome(),
    ...(agent.command ? [`--${id}`, agent.command] : []),
    ...(agent.args.length ? ["--", ...agent.args] : []),
  ];
  const p = exec(argv[0], argv.slice(1), { cwd, timeout: 90_000 })
    .then((r) => {
      try {
        return JSON.parse(r.stdout);
      } catch {
        log?.(`models ${id}: code ${r.code} ${r.stderr.trim().slice(0, 300)}`);
        return null;
      }
    }, (e) => {
      log?.(`models ${id}: ${e?.message ?? e}`);
      return null;
    })
    .finally(() => probing.delete(id));
  probing.set(id, p);
  return p;
}
