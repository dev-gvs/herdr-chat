// Every installed agent's models, for the picker of a chat whose agent isn't chosen yet (T3 Code's
// ProviderModelPicker on a draft thread; protocol.md v3.13). The host keeps one catalog per agent on disk
// (<stateDir>/models/<agent>.json): the picker shows them at once, and `herdr-chat-host models` refreshes
// one in the background (it starts the agent, lists its models and stops it).

import { appHome, exec, readTextFile } from "herdr";
import { hostArgv, readConfig, stateDir } from "./connection.js";
import { PROVIDERS } from "./util.js";

// A catalog this recent isn't probed again when a chat opens: each probe starts the agent.
const FRESH_MS = 5 * 60_000;
// The probes under way, per agent (and env scope when envCommand is set): chats in the same scope share one.
const probing = new Map();
const scopeKey = (id, scope) => (scope ? `${id}:${scope}` : id);

/** Same 16-hex-char scope id as host/catalog.ts `catalogScope`, from an agent's `envCommand` output. */
export function catalogScope(envOutput) {
  const s = String(envOutput ?? "").split("\n").map((l) => l.replace(/\r$/, "").trim()).filter(Boolean).join("\n");
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5 ^ 0x9e3779b9;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ (c + i), 0x01000193);
  }
  return (h1 >>> 0).toString(16).padStart(8, "0") + (h2 >>> 0).toString(16).padStart(8, "0");
}

/** Resolves the catalog scope for an agent in `cwd` (null when the agent has no `envCommand`). */
export async function resolveCatalogScope(cfg, id, cwd, { log } = {}) {
  if (id === "local") return null;
  const cmd = cfg?.agent(id)?.envCommand;
  if (!cmd?.length) return null;
  try {
    const r = await exec(cmd[0], cmd.slice(1), { cwd, timeout: 15_000 });
    if (r.code === 0) return catalogScope(r.stdout);
    log?.(`envCommand ${id}: code ${r.code} ${r.stderr.trim().slice(0, 200)}`);
  } catch (e) {
    log?.(`envCommand ${id}: ${e?.message ?? e}`);
  }
  return null;
}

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
export async function readCatalog(id, cfg = null, scope = null) {
  if (id === "local") return localCatalog(cfg ?? (await readConfig()));
  try {
    const file = scope ? `${id}-${scope}.json` : `${id}.json`;
    const c = JSON.parse((await readTextFile(`${stateDir()}/models/${file}`)) ?? "null");
    return c && Array.isArray(c.models) ? c : null;
  } catch {
    return null;
  }
}

export function probingNow(id, scope = null) {
  return probing.has(scopeKey(id, scope));
}

/**
 * Probes the agent's models, unless a probe is under way (that one is returned) or `at` (its catalog's)
 * is recent. Resolves with the new catalog, or null when there was none to get.
 */
export function refreshCatalog(cfg, id, cwd, { at = 0, scope = null, log } = {}) {
  if (id === "local") return Promise.resolve(localCatalog(cfg));
  const key = scopeKey(id, scope);
  if (probing.has(key)) return probing.get(key);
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
    .finally(() => probing.delete(key));
  probing.set(key, p);
  return p;
}
