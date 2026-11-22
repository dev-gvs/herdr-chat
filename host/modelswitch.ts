// The model or effort change a user message brings (T3 Code's modelSwitch.ts):
// measured from the selection the last run started with, so the dividers on
// the timeline chain. History has no record of the selections, so a resumed
// session's dividers come from its answers' models (no effort).
import type { Item } from "./timeline.ts";

/** `model`: "provider/id"; `name`: what the picker calls it; `thinking`: null when the model has no levels or it isn't known. */
export type Selection = { model: string; name: string; thinking: string | null };
export type ModelSwitch = { from: Selection; to: Selection };

export function selectionOf(state: { model: { provider: string; id: string; name: string } | null; thinking: string | null; capabilities: { thinkingLevels: string[] } }): Selection | null {
  const m = state.model;
  if (!m) return null;
  const levels = state.capabilities.thinkingLevels.length > 0;
  return { model: `${m.provider}/${m.id}`, name: m.name || m.id, thinking: levels ? state.thinking : null };
}

/** The change from `from` to `to`, or null when neither the model nor a known effort changed. */
export function switchBetween(from: Selection | null, to: Selection | null): ModelSwitch | null {
  if (!from || !to) return null;
  const effort = from.thinking !== null && to.thinking !== null && from.thinking !== to.thinking;
  return from.model !== to.model || effort ? { from, to } : null;
}

const nameOf = (model: string) => model.split("/").pop() ?? model;

/** A loaded history: each top-level user message whose turn answered on another model than the turn before. */
export function historySwitches(items: Item[]): void {
  let prev: string | null = null;
  let pending: (Item & { kind: "user" }) | null = null;
  for (const it of items) {
    if (it.parent) continue;
    if (it.kind === "user") pending = it;
    else if (it.kind === "assistant" && it.model && pending) {
      if (prev !== null && prev !== it.model) {
        pending.modelSwitch = { from: { model: prev, name: nameOf(prev), thinking: null }, to: { model: it.model, name: nameOf(it.model), thinking: null } };
      }
      prev = it.model;
      pending = null;
    }
  }
}
