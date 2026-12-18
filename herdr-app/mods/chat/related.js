// Related threads & subagents overview popover (T3 Code's ThreadRelationshipsControl
// and ThreadSubagentsPanel): shows parent, descendant subagents (with status, elapsed,
// step count and preview), and side chats/forks from one compact footer control.

import { div } from "gpui-kit";
import { h_flex, v_flex, Popover } from "gpui-base";
import { alpha, duration, icon, plural, providerIcon, spinner } from "./util.js";
import { plainLine } from "./plaintext.js";
import { sideChatsOf } from "./details.js";
import { levelLabel } from "./modelpicker.js";

function statusLabel(status) {
  if (status === "running" || status === "pending") return "Running";
  if (status === "error") return "Failed";
  if (status === "declined") return "Stopped";
  if (status === "blocked") return "Needs input";
  return "Finished";
}

function statusColor(status, t) {
  if (status === "running" || status === "pending") return t.working ?? t.accent;
  if (status === "error") return t.ansi1;
  if (status === "declined" || status === "blocked") return t.blocked;
  return t.ansi2;
}

export function subagentPreview(it, children) {
  const kids = (children?.get(it.id) ?? []).filter((k) => k.kind !== "assistant" || k.text?.trim());
  const running = it.status === "running" || it.status === "pending";
  if (running) {
    const active = [...kids].reverse().find((k) => (k.kind === "tool" && (k.status === "running" || k.status === "pending")) || (k.kind === "thinking" && k.streaming));
    if (active) return active.kind === "thinking" ? plainLine(active.text) || "Thinking…" : active.title || active.name || "";
  }
  const lastAnswer = [...kids].reverse().find((k) => k.kind === "assistant" && k.text?.trim());
  if (lastAnswer) return plainLine(lastAnswer.text);
  if (it.output?.trim()) return plainLine(it.output);
  const lastTool = [...kids].reverse().find((k) => k.kind === "tool");
  return lastTool ? (lastTool.title || lastTool.name || "") : "";
}

export function relatedModel(v) {
  const now = Date.now();
  const nodes = v.store.items.filter(it => it.detail?.type === "agent");
  const ids = new Set(nodes.map(it => it.id));
  const children = new Map();
  for (const it of nodes) {
    const parent = ids.has(it.parent) ? it.parent : null;
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(it);
  }
  const agents = [];
  const seen = new Set();
  function visit(it, ancestors) {
    if (seen.has(it.id)) return;
    seen.add(it.id);
    const d = it.detail;
    const kids = (v.children?.get(it.id) ?? []).filter((k) => k.kind !== "assistant" || k.text?.trim());
    const status = v.store.state?.background?.some(task => task.item === it.id) ? "running" : it.status ?? "done";
    const running = status === "running" || status === "pending";
    const elapsedMs = running && it.ts ? Math.max(0, now - it.ts) : it.durationMs ?? null;
    agents.push({
      ancestors, id: it.id,
      title: plainLine(d?.description) || it.title || it.name || "Subagent",
      agentType: d?.agentType ?? null,
      model: d?.model ?? null,
      reasoningEffort: d?.reasoningEffort ?? null,
      status,
      steps: kids.length,
      elapsedMs,
      preview: subagentPreview(it, v.children),
    });
    for (const child of children.get(it.id) ?? []) visit(child, [...ancestors, it.id]);
  }
  for (const it of children.get(null) ?? []) visit(it, []);
  const sideChats = v.sub ? [] : sideChatsOf(v.chat);
  const parent = v.sub ? { kind: "subagent", chat: v.chat } : v.sideOf ? { kind: v.isFork ? "fork" : "side", chat: v.sideOf } : null;
  const activeCount = agents.filter((a) => a.status === "running" || a.status === "pending").length;
  const total = (parent ? 1 : 0) + agents.length + sideChats.length;
  return { parent, agents, sideChats, activeCount, total };
}

export function relatedChip(v, t) {
  const m = relatedModel(v);
  if (!m.total) return null;
  const open = Boolean(v.relatedOpen);
  const label = m.activeCount > 0
    ? plural(m.activeCount, "active agent")
    : m.agents.length && !m.sideChats.length && !m.parent
      ? plural(m.agents.length, "subagent")
      : `${m.total} related`;
  const chip = h_flex().id("related").flex_none().h(16).px(4).gap(4).items_center().rounded(4).text_size(11)
    .text_color(open || m.activeCount > 0 ? t.foreground : t.dim).cursor_pointer()
    .hover((st) => st.bg(t.hover).text_color(t.foreground)).tooltip("Related threads and subagents")
    .when(open, (e) => e.bg(t.hover))
    .child(m.activeCount > 0 ? spinner(10, t.working) : icon("bot", 11))
    .child(label);
  return Popover.new("related-card").anchor("bottom_right").open(open)
    .on_open_change((on, cx) => v.setRelatedOpen(on, cx))
    .trigger(chip)
    .content(relatedPanel(v, m, t));
}

function relatedPanel(v, m, t) {
  const go = (what) => (cx) => { v.setRelatedOpen(false, cx); v.control(what, cx); };
  const rows = [];
  if (m.parent) {
    rows.push(v_flex().py(4).gap(1).border_t_1().border_color(alpha(t.border, 0.6))
      .child(div().px(8).pb(2).text_size(11).text_color(t.dim).child("Parent"))
      .child(h_flex().id("related-parent").min_h(28).px(8).gap(8).items_center().rounded(6).cursor_pointer()
        .text_size(12).hover((s) => s.bg(t.hover)).on_click((_e, cx) => go("details:parent")(cx))
        .child(icon(m.parent.kind === "side" ? "messages-square" : "bot", 12).text_color(t.dim))
        .child(div().flex_1().min_w(0).truncate().text_color(t.foreground)
          .child(m.parent.kind === "fork" ? "Open parent chat" : m.parent.kind === "side" ? "Open original chat" : "Open parent"))));
  }
  if (m.agents.length) {
    rows.push(v_flex().py(4).gap(2).border_t_1().border_color(alpha(t.border, 0.6))
      .child(div().px(8).pb(2).text_size(11).text_color(t.dim).child(plural(m.agents.length, "subagent")))
      .children(m.agents.map((a) => {
        const running = a.status === "running" || a.status === "pending";
        const sc = statusColor(a.status, t);
        const provider = v.store.state.provider ?? v.provider ?? null;
        const modelDisplay = [a.model ? v.modelName(a.model) : null, a.reasoningEffort ? levelLabel(a.reasoningEffort) : null].filter(Boolean).join(" · ");
        return v_flex().id(`related-agent-${a.id}`).ml(Math.min(5, a.ancestors.length) * 14).px(8).py(5).gap(2).rounded(6).cursor_pointer()
          .hover((s) => s.bg(t.hover)).on_click((_e, cx) => {
            for (const id of [...a.ancestors, a.id]) v.expanded.add(`kids:${id}`);
            go(`details:agent:${a.ancestors[0] ?? a.id}`)(cx);
          })
          .child(h_flex().gap(6).items_center().text_size(12)
            .child(provider ? providerIcon(provider, 13) : icon("bot", 12).text_color(t.dim))
            .child(div().flex_1().min_w(0).truncate().font_medium().text_color(t.foreground).child(a.title))
            .when(Boolean(modelDisplay), (e) => e.child(div().flex_none().text_size(10.5).text_color(t.dim).child(modelDisplay)))
            .child(div().flex_none().text_size(11).text_color(sc).child(statusLabel(a.status))))
          .child(h_flex().gap(8).items_center().text_size(11).text_color(t.dim)
            .child(plural(a.steps, "step"))
            .when(a.elapsedMs != null && a.elapsedMs >= 100, (e) => e.child(duration(a.elapsedMs)))
            .when(Boolean(a.preview), (e) => e.child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(a.preview))))
          .when(running, (e) => e.border_l_2().border_color(alpha(sc, 0.6)).pl(6));
      })));
  }
  if (m.sideChats.length) {
    rows.push(v_flex().py(4).gap(1).border_t_1().border_color(alpha(t.border, 0.6))
      .child(div().px(8).pb(2).text_size(11).text_color(t.dim).child(plural(m.sideChats.length, "side chat")))
      .children(m.sideChats.map((x) => h_flex().id(`related-side-${x.chat}`).min_h(26).px(8).gap(8).items_center().rounded(6).cursor_pointer()
        .text_size(12).hover((s) => s.bg(t.hover)).on_click((_e, cx) => go(`details:side:${x.chat}`)(cx))
        .child(icon("messages-square", 12).text_color(t.dim))
        .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(x.text || "Side chat")))));
  }
  return v_flex().id("related-panel").w(340).max_h(420).overflow_y_scroll().p(4).rounded(10)
    .border_1().border_color(t.border).bg(t.popover).shadow_md()
    .child(div().px(8).pt(4).pb(4).text_size(12.5).font_medium().text_color(t.foreground).child("Related threads"))
    .children(rows);
}
