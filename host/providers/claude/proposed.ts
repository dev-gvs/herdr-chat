// ExitPlanMode's plan → a `proposed_plan` card that stays on the timeline
// (T3 Code's ProposedPlanCard), beside the tool row, live and from history.
import type { NormalizedEvent } from "../types.ts";

export function proposedPlanOf(ev: NormalizedEvent): NormalizedEvent[] {
  if (ev.type !== "tool_call" || ev.name !== "ExitPlanMode" || ev.parent) return [];
  const plan = (ev.args as { plan?: unknown } | null)?.plan;
  return typeof plan === "string" && plan.trim() ? [{ type: "proposed_plan", key: ev.callId, text: plan }] : [];
}
