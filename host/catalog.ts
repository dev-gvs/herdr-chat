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

export function catalogPath(stateDir: string, provider: string): string {
  return join(stateDir, "models", `${provider}.json`);
}

export function readCatalog(stateDir: string, provider: string): ModelCatalog | null {
  try {
    const c = JSON.parse(readFileSync(catalogPath(stateDir, provider), "utf8"));
    return c && Array.isArray(c.models) ? c : null;
  } catch {
    return null;
  }
}

export function writeCatalog(stateDir: string, c: ModelCatalog): void {
  atomicWrite(catalogPath(stateDir, c.provider), JSON.stringify(c) + "\n");
}

/** The catalog after a probe: its models, or the error with the last models that worked. */
export function nextCatalog(prev: ModelCatalog | null, provider: string, name: string, r: { models: AgentModel[] } | { error: string }, at = Date.now()): ModelCatalog {
  if ("models" in r) return { v: 1, provider, name, models: r.models, at, error: null };
  return { v: 1, provider, name, models: prev?.models ?? [], at, error: r.error };
}
