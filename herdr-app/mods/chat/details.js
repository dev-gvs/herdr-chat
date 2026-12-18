// Thread details (T3 Code's ThreadDetailsPanel): one card with what there is to know about this chat, from the
// Details chip beside the branch under the composer.
//
// - T3's sections where this chat has the data: Workspace (the folder, the agent, the session), Branch, Running
//   (T3's Servers: what the agent runs in the background), Lineage and Side chats, Tasks (the plan), Usage limits
//   and Context window. T3's environment, worktree, scripts, pull request, repositories and automations have
//   nothing behind them here.
// - "Choose what to show" as in T3, with T3's defaults (Tasks, Usage limits and Context window off), kept for
//   every chat (localStorage).
// - Side chats opened from this chat are remembered per chat (localStorage), since the host doesn't know of them.

import { div } from "gpui-kit";
import { h_flex, v_flex, Popover } from "gpui-base";
import { alpha, baseName, icon, plural } from "./util.js";
import { planProgress } from "./cards.js";
import { presentBackground } from "./background.js";
import { remaining, usageMode, usageToggle } from "./limits.js";

export const SECTIONS = [
  { id: "workspace", label: "Workspace", on: true },
  { id: "branch", label: "Branch", on: true },
  { id: "servers", label: "Running", on: true },
  { id: "lineage", label: "Lineage", on: true },
  { id: "sideChats", label: "Side chats", on: true },
  { id: "tasks", label: "Agent tasks", on: false },
  { id: "usage", label: "Usage limits", on: false },
  { id: "context", label: "Context window", on: false },
];

const SHOWN = "herdr-chat.details";
const SIDES = (chat) => `herdr-chat.sides.${chat}`;
const SIDES_MAX = 20;

function readJson(key, fallback) {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? "null");
    return v ?? fallback;
  } catch {
    return fallback;
  }
}

export function shownSections() {
  const saved = readJson(SHOWN, {});
  return Object.fromEntries(SECTIONS.map((x) => [x.id, typeof saved[x.id] === "boolean" ? saved[x.id] : x.on]));
}

export function toggleSection(id) {
  const now = shownSections();
  now[id] = !now[id];
  localStorage.setItem(SHOWN, JSON.stringify(now));
}

export function sideChatsOf(chat) {
  const list = readJson(SIDES(chat), []);
  return Array.isArray(list) ? list.filter((x) => x && typeof x.chat === "string") : [];
}

export function rememberSideChat(chat, side, text, session, fork = false) {
  const list = [{ chat: side, session, fork, at: Date.now(), text: String(text ?? "").replace(/\s+/g, " ").trim().slice(0, 80) }, ...sideChatsOf(chat).filter((x) => x.chat !== side)];
  localStorage.setItem(SIDES(chat), JSON.stringify(list.slice(0, SIDES_MAX)));
}

// What the card shows, as data: the dump has it too.
export function detailsModel(v) {
  const s = v.store.state;
  const cwd = (s.cwd || v.cwd || "").replace(/\/+$/, "");
  const agents = v.store.items.filter((it) => it.detail?.type === "agent" && !it.parent)
    .map((it) => ({ id: it.id, title: it.title || it.name || "Subagent", status: it.status ?? null }));
  const bg = presentBackground(s.background);
  const plan = s.plan?.steps?.length ? { ...planProgress(s.plan), steps: s.plan.steps.map((x) => ({ text: x.text, status: x.status })) } : null;
  return {
    folder: cwd || null,
    agent: v.providerName?.() ?? s.providerName ?? null,
    version: s.agentVersion ?? null,
    session: s.sessionName || (s.sessionFile ? baseName(s.sessionFile) : null),
    sessionFile: s.sessionFile ?? null,
    branch: s.git ? { name: s.git.name, detached: Boolean(s.git.detached) } : null,
    running: bg ? bg.items.map((x) => ({ id: x.task.id, label: x.label, item: x.task.item ?? null })) : [],
    parent: v.sub ? { kind: "subagent", chat: v.chat } : v.sideOf ? { kind: v.isFork ? "fork" : "side", chat: v.sideOf } : null,
    agents,
    sideChats: v.sub ? [] : sideChatsOf(v.chat),
    plan,
    limits: (s.limits?.windows ?? []).map((w) => ({ label: w.label, left: remaining(w) })),
    context: s.usage?.contextWindow ? { tokens: s.usage.contextTokens, window: s.usage.contextWindow, percent: s.usage.percent, cost: s.usage.cost, ...contextMetrics(s.usage) } : null,
  };
}

const kTokens = (n) => (n == null ? "?" : n >= 1000 ? `${Math.round(n / 100) / 10}k` : String(n));

export function contextMetrics(u) {
  const percent = u.percent ?? (u.contextTokens != null && u.contextWindow ? 100 * u.contextTokens / u.contextWindow : null);
  const threshold = u.autoCompactThreshold;
  const tick = threshold > 0 && threshold < u.contextWindow ? 100 * threshold / u.contextWindow : null;
  const exact = n => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const tip = [["Used", u.contextTokens], ["Capacity", u.contextWindow], ["Auto-compact", tick == null ? null : threshold],
    ["Input", u.inputTokens], ["Cached input", u.cachedInputTokens], ["Output", u.outputTokens]]
    .filter(([, n]) => n != null).map(([label, n]) => label + " " + exact(n)).join("\n");
  return { percent, tick, tip };
}

function contextBar(m, t) {
  const fill = Math.min(100, Math.max(0, m.percent ?? 0));
  const color = fill >= 90 ? t.ansi1 : fill >= 80 ? t.ansi3 : t.accent;
  return div().px(8).py(5).child(div().id("context-bar").relative().h(6).rounded(3).bg(alpha(t.foreground, .12)).tooltip(m.tip)
    .child(div().h(6).rounded(3).w(fill + "%").bg(color))
    .when(m.tick != null, el => el.child(div().absolute().top(-2).h(10).w(2).left(m.tick + "%").bg(t.foreground))));
}

export function detailsChip(v, t) {
  const open = Boolean(v.detailsOpen);
  const chip = h_flex().id("details").flex_none().h(16).px(4).gap(4).items_center().rounded(4).text_size(11)
    .text_color(open ? t.muted : t.dim).cursor_pointer().hover((st) => st.bg(t.hover).text_color(t.muted)).tooltip("Thread details")
    .when(open, (e) => e.bg(t.hover))
    .child(icon("info", 11)).child("Details");
  return Popover.new("details-card").anchor("bottom_right").open(open)
    .on_open_change((on, cx) => v.setDetailsOpen(on, cx))
    .trigger(chip)
    .content(detailsCard(v, t));
}

function detailsCard(v, t) {
  const m = detailsModel(v);
  v.detailsShown = m;
  const shown = shownSections();
  v.usageCollapsed ??= readJson("herdr-chat:usage-collapsed", false);
  const row = (id, iconName, label, value, { tip = null, onClick = null, muted = false } = {}) =>
    h_flex().id(id).min_h(26).px(8).gap(8).items_center().rounded(6).text_size(12)
      .when(Boolean(tip), (e) => e.tooltip(tip))
      .when(Boolean(onClick), (e) => e.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => onClick(cx)))
      .child(icon(iconName, 12).text_color(t.dim))
      .child(div().flex_none().text_color(t.muted).child(label))
      .child(div().flex_1().min_w(0).truncate().text_color(muted ? t.dim : t.foreground).child(value ?? ""));
  const section = (id, title, rows) => (shown[id] && rows.length
    ? [v_flex().id(`details-${id}`).py(4).gap(1).border_t_1().border_color(alpha(t.border, 0.6))
      .child(id === "usage" ? h_flex().id("usage-disclosure").px(8).pb(2).gap(4).items_center().cursor_pointer()
        .text_size(11).text_color(t.dim).child(icon(v.usageCollapsed ? "chevron-right" : "chevron-down", 11)).child(title)
        .on_click((_, cx) => { v.usageCollapsed = !v.usageCollapsed;
          localStorage.setItem("herdr-chat:usage-collapsed", JSON.stringify(v.usageCollapsed));
          cx.notify(); })
        : div().px(8).pb(2).text_size(11).text_color(t.dim).child(title))
      .children(id === "usage" && v.usageCollapsed ? [] : rows)]
    : []);
  const go = (what) => (cx) => v.control(`details:${what}`, cx);

  const workspace = [
    m.folder && row("details-folder", "folder", "Folder", m.folder.replace(v.homeDir ?? "\u0000", "~"), { tip: "Open the folder", onClick: go("folder") }),
    m.agent && row("details-agent", "bot", "Agent", m.version ? `${m.agent} ${m.version}` : m.agent),
    m.session && row("details-session", "file-text", "Session", m.session, { tip: m.sessionFile ? `${m.sessionFile}\nClick to copy the path` : null, onClick: m.sessionFile ? go("session") : null }),
  ].filter(Boolean);
  const branch = m.branch ? [row("details-branch", m.branch.detached ? "git-commit" : "git-branch", m.branch.detached ? "Commit" : "Branch", m.branch.name,
    { tip: "Copy", onClick: go("branch") })] : [];
  const running = m.running.map((x, i) => row(`details-run-${i}`, "terminal", "", x.label, { tip: "Show it", onClick: go("running") }));
  const lineage = [
    m.parent && row("details-parent", m.parent.kind === "side" ? "messages-square" : "bot", m.parent.kind === "fork" ? "Fork of" : m.parent.kind === "side" ? "Side chat of" : "Subagent of",
      "the original chat", { tip: "Go to that chat", onClick: go("parent") }),
    ...m.agents.map((a) => row(`details-agent-${a.id}`, "bot", "Subagent", a.title, { tip: "Show it in the timeline", onClick: go(`agent:${a.id}`), muted: a.status === "done" })),
  ].filter(Boolean);
  const sides = m.sideChats.map((x) => row(`details-side-${x.chat}`, "messages-square", "", x.text || "Side chat", { tip: "Go to that chat", onClick: go(`side:${x.chat}`) }));
  const tasks = m.plan ? [row("details-plan", "list-checks", "Plan", `${m.plan.done} of ${m.plan.total} done${m.plan.current ? ` · ${m.plan.current}` : ""}`,
    { onClick: go("plan") })] : [];
  const used = usageMode();
  const usage = m.limits.length ? [usageToggle(t), ...m.limits.map((w, i) => row(`details-limit-${i}`, "gauge", w.label,
    used ? `${100 - w.left}% used` : `${w.left}% left`))] : [];
  const context = m.context ? [row("details-context", "circle-half", "Context", `${kTokens(m.context.tokens)} of ${kTokens(m.context.window)}${m.context.percent != null ? ` · ${Math.round(m.context.percent)}%` : ""}${m.context.cost ? ` · $${m.context.cost.toFixed(2)}` : ""}`, { tip: m.context.tip }), contextBar(m.context, t)] : [];

  const blocks = [
    ...section("workspace", "Workspace", workspace),
    ...section("branch", "Branch", branch),
    ...section("servers", plural(m.running.length, "running task"), running),
    ...section("lineage", "Lineage", lineage),
    ...section("sideChats", "Side chats", sides),
    ...section("tasks", "Agent tasks", tasks),
    ...section("usage", "Usage limits", usage),
    ...section("context", "Context window", context),
  ];
  const choosing = Boolean(v.detailsChoosing);
  const choices = SECTIONS.map((x) => h_flex().id(`details-show-${x.id}`).h(24).px(8).gap(8).items_center().rounded(6).cursor_pointer()
    .text_size(12).text_color(t.foreground).hover((s) => s.bg(t.hover)).on_click((_e, cx) => v.control(`details:show:${x.id}`, cx))
    .child(div().w(12).child(shown[x.id] ? icon("check", 12).text_color(t.foreground) : ""))
    .child(x.label));
  return v_flex().id("details-panel").w(340).p(4).gap(0).rounded(10).border_1().border_color(t.border).bg(t.popover).shadow_md()
    .child(div().px(8).pt(4).pb(4).text_size(12.5).font_medium().text_color(t.foreground).child("Thread details"))
    .children(blocks)
    .child(v_flex().pt(4).border_t_1().border_color(alpha(t.border, 0.6))
      .child(h_flex().id("details-choose").h(26).px(8).gap(8).items_center().rounded(6).cursor_pointer().text_size(12).text_color(t.muted)
        .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => v.control("details:choose", cx))
        .child(icon("sliders-horizontal", 12)).child("Choose what to show"))
      .when(choosing, (e) => e.children(choices)));
}
