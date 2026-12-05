// The divider above a user message whose run switched the model or effort
// (item.modelSwitch, protocol.md v3.8): T3 Code's ModelSwitchRow, a thin rule
// with what changed, "Opus 5.5 → Sonnet 5.5", "High → Low", or both; or the
// agent, after a portable handoff (v3.14).

import { div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { alpha } from "./util.js";

const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

export function switchLabel(sw, modelName) {
  // A portable handoff (protocol.md v3.14): the agents, "Claude Code → Antigravity".
  if (sw.from.agent && sw.to.agent && sw.from.agent !== sw.to.agent) return `${sw.from.agentName ?? sw.from.agent} → ${sw.to.agentName ?? sw.to.agent}`;
  const modelChanged = sw.from.model !== sw.to.model;
  const effortChanged = sw.from.thinking != null && sw.to.thinking != null && sw.from.thinking !== sw.to.thinking;
  // History knows only the model ids; a live switch has the picker's names.
  const name = (sel) => (sel.name && sel.name !== sel.model.split("/").pop() ? sel.name : modelName(sel.model));
  const describe = (sel) => [modelChanged ? name(sel) : null, effortChanged ? cap(sel.thinking) : null].filter(Boolean).join(" ");
  return `${describe(sw.from)} → ${describe(sw.to)}`;
}

export function switchRow(r, c) {
  const t = c.t;
  const rule = () => div().flex_1().h(1).bg(alpha(t.border, 0.7));
  return h_flex().id(r.id).gap(8).items_center().py(8).text_size(11).text_color(t.muted)
    .child(rule())
    .child(div().flex_none().px(8).py(4).rounded(999).font_medium().child(switchLabel(r.sw, c.modelName)))
    .child(rule());
}
