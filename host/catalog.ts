// The model catalogs (<stateDir>/models/<provider>.json): each installed agent's models, so a new chat with
// no agent chosen yet can list them all at once (protocol.md "v3.13"). `herdr-chat-host models` probes one
// agent and writes its file; a running host writes its own agent's whenever it lists the models.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { atomicWrite } from "./registry.ts";
import type { AgentModel } from "./providers/types.ts";

/**
 * `at`: when the agent was last asked (epoch ms). `error`: why that failed, with `models` the last list
 * that worked (or none).
 */
export type ModelCatalog = { v: 1; provider: string; name: string; models: AgentModel[]; at: number; error: string | null };

/**
 * Stable 16-hex-char scope id from an agent's `envCommand` output, so folders that switch accounts
 * or gateways (e.g. personal vs work `CLAUDE_CONFIG_DIR`) keep separate model catalogs.
 * Uses pure-JS 64-bit FNV-1a so the QuickJS mod computes the exact same id.
 */
export function catalogScope(envOutput: string): string {
  const s = envOutput.split("\n").map((l) => l.replace(/\r$/, "").trim()).filter(Boolean).join("\n");
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5 ^ 0x9e3779b9;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ (c + i), 0x01000193);
  }
  return (h1 >>> 0).toString(16).padStart(8, "0") + (h2 >>> 0).toString(16).padStart(8, "0");
}

export function catalogPath(stateDir: string, provider: string, scope: string | null = null): string {
  return join(stateDir, "models", scope ? `${provider}-${scope}.json` : `${provider}.json`);
}

export function readCatalog(stateDir: string, provider: string, scope: string | null = null): ModelCatalog | null {
  try {
    const c = JSON.parse(readFileSync(catalogPath(stateDir, provider, scope), "utf8"));
    return c && Array.isArray(c.models) ? c : null;
  } catch {
    return null;
  }
}

export function writeCatalog(stateDir: string, c: ModelCatalog, scope: string | null = null): void {
  atomicWrite(catalogPath(stateDir, c.provider, scope), JSON.stringify(c) + "\n");
}

/** The catalog after a probe: its models, or the error with the last models that worked. */
export function nextCatalog(prev: ModelCatalog | null, provider: string, name: string, r: { models: AgentModel[] } | { error: string }, at = Date.now()): ModelCatalog {
  if ("models" in r) return { v: 1, provider, name, models: r.models, at, error: null };
  return { v: 1, provider, name, models: prev?.models ?? [], at, error: r.error };
}
