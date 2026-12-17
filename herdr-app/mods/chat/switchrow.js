// Same-provider model/effort switches render as a quiet note under the user bubble;
// cross-provider handoffs render as a left-aligned Context handoff divider with provider icons.

import { div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { icon, PROVIDER_NAMES, providerIcon } from "./util.js";

const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

const PROVIDER_LABEL_COLOR = {
  claude: "#d97757",
  agy: "#5b87bf",
};

export function isAgentSwitch(sw) {
  return Boolean(sw?.from?.agent && sw?.to?.agent && sw.from.agent !== sw.to.agent);
}

function selectionModelName(sel, modelName) {
  if (!sel) return "";
  if (sel.name && (!sel.model || sel.name !== sel.model.split("/").pop())) return sel.name;
  return sel.model ? modelName(sel.model) : "";
}

const isPlaceholderModel = (sel) => Boolean(sel?.model && sel.model.endsWith("/default") && sel.name === "default");

export function switchLabel(sw, modelName) {
  if (isAgentSwitch(sw)) return `${sw.from.agentName ?? PROVIDER_NAMES[sw.from.agent] ?? sw.from.agent} → ${sw.to.agentName ?? PROVIDER_NAMES[sw.to.agent] ?? sw.to.agent}`;
  if (isPlaceholderModel(sw.from) || isPlaceholderModel(sw.to)) return "";
  const modelChanged = sw.from.model !== sw.to.model;
  const effortChanged = sw.from.thinking != null && sw.to.thinking != null && sw.from.thinking !== sw.to.thinking;
  const describe = (sel) => [modelChanged ? selectionModelName(sel, modelName) : null, effortChanged ? cap(sel.thinking) : null].filter(Boolean).join(" ");
  const left = describe(sw.from);
  const right = describe(sw.to);
  return left && right ? `${left} → ${right}` : "";
}

export function modelSwitchNote(sw, c, id) {
  if (!sw || isAgentSwitch(sw)) return null;
  const label = switchLabel(sw, c.modelName);
  if (!label) return null;
  return div().id(id).min_w(0).pr(4).text_size(12).text_color(c.t.muted).child(label);
}

function handoffEndpoint(sel, id, c) {
  const agent = sel.agent;
  const agentName = sel.agentName ?? PROVIDER_NAMES[agent] ?? agent;
  const label = selectionModelName(sel, c.modelName) || agentName;
  const tip = label !== agentName ? `${agentName} · ${label}` : agentName;
  const color = PROVIDER_LABEL_COLOR[agent] ?? c.t.foreground;
  return h_flex().id(id).min_w(0).items_center().gap(6).tooltip(tip)
    .child(providerIcon(agent, 14))
    .child(div().min_w(0).truncate().font_medium().text_color(color).child(label));
}

export function switchRow(r, c) {
  const t = c.t;
  const sw = r.sw;
  const failed = Boolean(sw?.failed);
  const title = sw?.pending ? "Context handoff pending" : "Context handoff";
  const tone = failed ? t.ansi1 : t.muted;
  const iconSlot = h_flex().size(24).flex_none().items_center().justify_center()
    .child(icon("arrow-left-right", 16).text_color(failed ? t.ansi1 : t.dim).opacity(failed ? 1 : 0.7));
  const detail = h_flex().min_w(0).flex_wrap().items_center().gap(6).opacity(0.85)
    .child(handoffEndpoint(sw.from, `${r.id}-from`, c))
    .child(icon("arrow-right", 12).text_color(tone))
    .child(handoffEndpoint(sw.to, `${r.id}-to`, c));
  return div().py(4).child(
    h_flex().id(r.id).min_h(24).px(2).gap(6).items_center().text_size(14)
      .child(iconSlot)
      .child(h_flex().flex_1().min_w(0).flex_wrap().items_center().gap(6)
        .child(div().flex_none().text_color(tone).child(title))
        .child(detail)),
  );
}
