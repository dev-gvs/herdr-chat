import { fade } from "./overlay.js";
import { uiSize } from "./appearance.js";
// The composer's model picker, as T3 Code's (ModelPickerContent, ModelPickerSidebar, ModelListRow,
// ComposerEffortColumn, ComposerPickerFooter; visual-v2.md §8): a rail of agents with Favorites on top,
// a searched list of models, the model's effort levels docked beside it, permissions in a footer.
// Sizes are T3's Tailwind values at the desktop breakpoint (1 unit = 4 px, --radius 8 px). The view
// (main.js) owns the data: `src` reads the catalogs, the chat's model and its levels, and acts on picks.

import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { glassBorder, glass, alpha, icon, modelIcon, providerIcon, uiScale } from "./util.js";
import { rank } from "./composer.js";
import { PLATFORM } from "./platform.js";

const MIN_LIST_W = 360;
const RAIL_W = 44; // w-11
const EFFORT_W = 192; // w-48
const HEIGHT = 346; // h-86.5, fixed so a tab with more models never resizes the popup
const SEARCH_H = 43; // pt-2.5 + the 26 px input + pb-1.5 + the rule
const ROW_H = 32; // the 24 px star button and py-1
const SECTION_H = 47; // a backend's name over its model count
const ROW_GAP = 2; // ModelListSeparator, h-0.5
const LIST_PAD = 10; // ComboboxListVirtualized py-1 + LegendList py-1.5
const NOTICE_H = 33;
// Narrower than the docked pair (list and effort side by side): T3's max-sm layout, the effort column under the list.
const STACK_BELOW = MIN_LIST_W + EFFORT_W + 2;
const JUMPS = 9;

export const MODEL_PICKER_CONTEXT = "HerdrChatModelPicker";
const FAVORITES_KEY = "herdr-chat.favorites";

// A model provider's name for a backend heading: the agent names its providers (two Claude Code logins are
// two providers), the mod names none of them.
const PROVIDER_SUB_LABELS = { claude: "Claude Code", opencode: "OpenCode", codex: "Codex", agy: "Antigravity", pi: "Pi" };
export const providerLabel = (p) => PROVIDER_SUB_LABELS[p] ?? p.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

const modelKey = (agent, m) => `${agent}:${m.provider}/${m.id}`;

// T3 keeps favorites in the environment's settings; here every chat of this mod copy shares them.
export function loadFavorites() {
  try {
    const list = JSON.parse(localStorage.getItem(FAVORITES_KEY) ?? "[]");
    return Array.isArray(list) ? list.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function saveFavorites(list) {
  try {
    localStorage.setItem(FAVORITES_KEY, JSON.stringify(list));
  } catch {}
}

const LEVEL_LABELS = { xhigh: "Extra high", max: "Max", off: "Off", none: "None" };
export const levelLabel = (l) => LEVEL_LABELS[l] ?? (l ? l[0].toUpperCase() + l.slice(1) : "Default");

function listFade(t, edge) {
  const top = edge === "top";
  return fade(t.popover, top ? 1 : 0, top ? 0 : 1, 16).absolute().left(0).right(0)
    .when(top, e => e.top(0)).when(!top, e => e.bottom(0));
}

// Ctrl+1 on Linux, ⌘1 on macOS: T3's shortcut labels.
const jumpLabel = (n) => (PLATFORM.mac ? `⌘${n}` : `Ctrl+${n}`);

// The keys the picker's search field takes while it's open (composer.js binds the rest of the chat's).
export function modelPickerBindings() {
  const ctx = MODEL_PICKER_CONTEXT;
  const mod = PLATFORM.mac ? "cmd" : "ctrl";
  const b = [
    { keystroke: "escape", action: "herdrchat_escape", context: ctx },
    ...[["enter", "herdrchat_enter"], ["up", "herdrchat_up"], ["down", "herdrchat_down"], ["tab", "herdrchat_tab"], ["shift-tab", "herdrchat_backtab"],
      ["left", "herdrchat_left"], ["right", "herdrchat_right"], ["escape", "herdrchat_escape"],
      [`${mod}-shift-up`, "herdrchat_prev_provider"], [`${mod}-shift-down`, "herdrchat_next_provider"]]
      .map(([keystroke, action]) => ({ keystroke, action, context: `${ctx} > Input` })),
  ];
  for (let n = 1; n <= JUMPS; n++) b.push({ keystroke: `${mod}-${n}`, action: `herdrchat_jump_${n}`, context: `${ctx} > Input` });
  for (const k of PLATFORM.pasteChords) b.push({ keystroke: k, action: "herdrchat_paste", context: `${ctx} > Input` });
  return b;
}

export const MODEL_PICKER_ACTIONS = ["herdrchat_enter", "herdrchat_up", "herdrchat_down", "herdrchat_tab", "herdrchat_backtab", "herdrchat_left", "herdrchat_right",
  "herdrchat_escape", "herdrchat_prev_provider", "herdrchat_next_provider", ...Array.from({ length: JUMPS }, (_, i) => `herdrchat_jump_${i + 1}`)];

/**
 * src: {
 *   agents() → [{id, name}] | null (not read yet): the rail, in order;
 *   models(id) → {list: [{provider, id, name, enabled}] | null (none yet), note: string | null};
 *   active() → {agent, model: "provider/id" | null}; locked() → the agent a sub-agent's chat keeps, or null (another agent mid-chat is a handoff);
 *   effort() → {levels, current} | null: the chat's model's levels; modes() → {modes: [{id, label}], current} | null;
 *   modelLabel() → the chat's model, for the effort header;
 *   pick(agent, m | null, cx); setEffort(level, cx); setMode(id, cx); close(cx); notify(cx);
 * }
 * focus: "list" (the search field) or "effort" (the levels, as T3's effort shortcut opens it).
 */
export class ModelPicker {
  constructor(src, { hint = null, focus = "list" } = {}) {
    this.kind = "model";
    this.src = src;
    this.hint = hint;
    this.input = InputState.new({ placeholder: "Search models..." });
    this.query = "";
    this.favorites = loadFavorites();
    this.area = focus; // where the keys go: list | rail | effort (the search field keeps the real focus)
    this.railSel = 0;
    this.effortSel = null;
    this.modesOpen = false;
    // Keep the footer's height stable across agent selection / startup while the popup stays open.
    this.reserveFooter = Boolean(this.src.modes?.() || this.src.modesPending?.());
    this.expandedLegacy = new Set();
    this.expandedSections = new Set();
    this.tab = null;
    this.sel = 0;
    this.top = 0;
    this.initTab();
    this.input.on("change", (_e, cx) => {
      if (this.reverting) return;
      const value = this.input.value();
      // The search field keeps the keys while the effort column has them: a letter typed there finds a level
      // (T3's typeahead on the effort rows) and stays out of the search.
      if (this.area === "effort" && value.length === this.query.length + 1 && value.startsWith(this.query)) {
        this.reverting = true;
        this.input.set_value(this.query);
        this.reverting = false;
        this.letter(value.slice(-1));
        return this.notify(cx);
      }
      this.touched = true;
      this.query = value;
      this.area = "list";
      this.sel = 0;
      this.top = 0;
      this.notify(cx);
    });
  }

  // The tab it opens on, T3's rule: the chat's agent when locked; else Favorites when a favorite can be picked.
  initTab() {
    const agents = this.src.agents();
    if (!agents) return;
    const { agent, model } = this.src.active();
    const locked = this.src.locked();
    const pickable = this.favorites.some((k) => this.allModels().some((x) => x.key === k));
    this.tab = !locked && pickable ? "favorites" : agent ?? agents[0]?.id ?? "favorites";
    const cur = model && this.allModels().find((x) => x.agent === agent && `${x.m.provider}/${x.m.id}` === model);
    if (cur?.sub) this.expandedSections.add(`section:${agent}:${cur.m.provider}`);
    if (cur?.legacy && !cur.fav) this.expandedLegacy.add(agent);
    const i = this.rows().findIndex((r) => r.type === "model" && r.key === cur?.key);
    this.sel = Math.max(0, i);
    this.top = 0;
    this.follow();
  }

  // The agent list or a model list arrived after opening: until the person moves, the tab and the highlight
  // follow the chat's model as the lists come.
  refresh() {
    if (this.tab === null || !this.touched) this.initTab();
    const n = this.rows().length;
    if (this.sel >= n) this.sel = Math.max(0, n - 1);
  }

  focus() {
    this.input.focus();
  }

  notify(cx) {
    this.src.changed?.();
    cx.notify();
  }

  // ---- what the list shows ----------------------------------------------------------

  entries() {
    return this.src.agents() ?? [];
  }

  // Every model the picker can show, flat: T3's flatModels, cut to the locked agent's.
  allModels() {
    const locked = this.src.locked();
    const fav = new Set(this.favorites);
    const out = [];
    for (const a of this.entries()) {
      if (locked && a.id !== locked) continue;
      const list = this.src.models(a.id)?.list ?? [];
      const multi = a.id !== "local" && new Set(list.map((m) => m.provider)).size > 1;
      for (const m of list) {
        const key = modelKey(a.id, m);
        const sub = m.subProviderLabel === undefined ? (multi ? providerLabel(m.provider) : null) : m.subProviderLabel;
        out.push({ type: "model", key, agent: a.id, agentName: a.name, m, name: m.name || m.id, sub, legacy: m.enabled === false, fav: fav.has(key) });
      }
    }
    return out;
  }

  searching() {
    return this.query.trim().length > 0;
  }

  // The rows on screen, in order: models, a backend's heading (Pi's providers, T3's sub-providers),
  // "Show more" (models the agent doesn't enable, T3's legacy models), or an agent with no list yet.
  rows() {
    const all = this.allModels();
    const q = this.query.trim().toLowerCase();
    if (q) {
      const words = q.split(/\s+/);
      const locked = this.src.locked();
      const scored = all.map((x) => {
        const fields = [x.name, `${x.m.provider}/${x.m.id}`, x.agentName, x.sub ?? "", x.m.description ?? ""];
        let score = 0;
        for (const w of words) {
          const best = Math.max(...fields.map((f, i) => rank(f, w) * (i < 2 ? 1 : 0.5)));
          if (best <= 0) return null;
          score += best;
        }
        return { x, score: score + (x.fav ? 0.5 : 0) };
      }).filter(Boolean);
      // An agent with no list yet is found by its name: picked, it starts on its own default model.
      for (const a of this.entries()) {
        if ((locked && a.id !== locked) || this.src.models(a.id)?.list?.length) continue;
        if (words.every((w) => rank(a.name, w) > 0)) scored.push({ x: this.defaultRow(a), score: 1 });
      }
      return scored.sort((a, b) => b.score - a.score).map((y) => y.x);
    }
    if (this.tab === "favorites") return all.filter((x) => x.fav);
    const a = this.entries().find((e) => e.id === this.tab);
    if (!a) return [];
    if (!this.src.models(a.id)?.list?.length) return [this.defaultRow(a)];
    const mine = all.filter((x) => x.agent === a.id);
    const list = [...mine.filter((x) => x.fav), ...mine.filter((x) => !x.fav)];
    const current = list.filter((x) => x.fav || !x.legacy);
    const legacy = list.filter((x) => !x.fav && x.legacy);
    if (mine.some((x) => x.sub)) {
      // Several backends: the enabled models flat on top, the rest under each backend's heading.
      const byProvider = new Map();
      for (const x of legacy) {
        if (!byProvider.has(x.m.provider)) byProvider.set(x.m.provider, []);
        byProvider.get(x.m.provider).push(x);
      }
      const rows = [...current];
      for (const p of [...byProvider.keys()].sort()) {
        const key = `section:${a.id}:${p}`;
        const models = byProvider.get(p);
        const expanded = this.expandedSections.has(key);
        rows.push({ type: "section", key, name: providerLabel(p), count: models.length, expanded });
        if (expanded) rows.push(...models);
      }
      return rows;
    }
    if (!legacy.length) return current;
    const expanded = this.expandedLegacy.has(a.id);
    // The toggle trails the list, so expanding it reveals older models above it.
    return [...current, ...(expanded ? legacy : []), { type: "legacy", key: `legacy:${a.id}`, agent: a.id, expanded }];
  }

  defaultRow(a) {
    return { type: "default", key: `default:${a.id}`, agent: a.id, agentName: a.name, m: null, name: "Default model", sub: null, legacy: false, fav: false };
  }

  items() {
    return this.rows();
  }

  // The first nine pickable rows answer Ctrl+1…9 (T3's modelPicker.jump).
  jumpKeys(rows) {
    return rows.filter((r) => r.type === "model" || r.type === "default").slice(0, JUMPS).map((r) => r.key);
  }

  // ---- the rail --------------------------------------------------------------------

  // Favorites, then the agents; an agent the chat can't switch to (locked) is shown, dimmed.
  railItems() {
    const locked = this.src.locked();
    return [{ id: "favorites", name: "Favorites", disabled: false }, ...this.entries().map((a) => ({ ...a, disabled: Boolean(locked && a.id !== locked) }))];
  }

  selectTab(id, cx) {
    const it = this.railItems().find((x) => x.id === id);
    if (!it || it.disabled) return;
    this.touched = true;
    this.tab = id;
    this.sel = 0;
    this.top = 0;
    this.area = "list";
    this.input.focus();
    this.notify(cx);
  }

  // T3's modelPicker.previousProvider / nextProvider: through the rail, wrapping, the search cleared.
  stepTab(d, cx) {
    const ids = this.railItems().filter((x) => !x.disabled).map((x) => x.id);
    if (!ids.length) return;
    const i = ids.indexOf(this.tab);
    const next = ids[i < 0 ? (d > 0 ? 0 : ids.length - 1) : (i + d + ids.length) % ids.length];
    if (this.query) this.input.set_value("");
    this.query = "";
    this.selectTab(next, cx);
  }

  // The tab by its place on the rail (0: Favorites), for the debug commands.
  scope(i, cx) {
    const it = this.railItems()[i];
    if (it) this.selectTab(it.id, cx);
  }

  // ---- the effort column -------------------------------------------------------------

  // The currently selected model (never the hovered row): matches T3 Code's ComposerEffortColumn.
  selectedModel() {
    const { agent, model } = this.src.active();
    if (!agent || !model) return null;
    const found = this.allModels().find((x) => x.agent === agent && `${x.m.provider}/${x.m.id}` === model);
    return found ? { agent: found.agent, m: found.m } : null;
  }

  effortRows() {
    const e = this.src.effort(this.selectedModel());
    return e?.levels?.length ? e.levels : [];
  }

  pickEffort(i, cx) {
    const l = this.effortRows()[i];
    if (l === undefined || this.selectedModel()?.m.unavailableReason) return;
    this.effortSel = i;
    const sel = this.selectedModel();
    const effort = this.src.effort(sel);
    if (l === "ultracode" && effort.current === l) {
      const fallback = effort.levels.includes(this.beforeUltra) ? this.beforeUltra
        : effort.levels.includes("xhigh") ? "xhigh" : effort.levels.find(level => level !== l);
      if (fallback) this.src.setEffort(fallback, cx, sel);
    } else {
      if (l === "ultracode") this.beforeUltra = effort.current;
      this.src.setEffort(l, cx, sel);
    }
    this.notify(cx);
  }

  // Into the column: the chosen level, else the first.
  enterEffort() {
    const sel = this.selectedModel();
    const levels = this.effortRows();
    if (!levels.length) return false;
    const cur = levels.indexOf(this.src.effort(sel)?.current);
    this.effortSel = cur >= 0 ? cur : 0;
    this.area = "effort";
    return true;
  }

  // The next level after the focused one whose label starts with `ch`, round to the first.
  letter(ch) {
    const levels = this.effortRows();
    const c = ch.toLowerCase();
    const n = levels.length;
    for (let k = 1; k <= n; k++) {
      const i = ((this.effortSel ?? -1) + k + n) % n;
      if (levelLabel(levels[i]).toLowerCase().startsWith(c)) { this.effortSel = i; return; }
    }
  }

  // The permissions menu, with the keys (Tab from the effort column, or its button).
  openModes(on) {
    const m = this.src.modes?.();
    if (on && !m?.modes?.length) return false;
    this.modesOpen = on;
    if (on) {
      this.area = "modes";
      this.modeSel = Math.max(0, m.modes.findIndex((x) => x.id === m.current));
    } else if (this.area === "modes") this.area = "effort";
    return true;
  }

  // ---- keys and picks ----------------------------------------------------------------

  move(d) {
    this.touched = true;
    if (this.area === "rail") {
      const items = this.railItems();
      const n = items.length;
      for (let k = 1; k <= n; k++) {
        const i = (this.railSel + d * k + n * k) % n;
        if (!items[i].disabled) {
          this.railSel = i;
          break;
        }
      }
      return;
    }
    if (this.area === "effort") {
      const n = this.effortRows().length;
      this.effortSel = Math.max(0, Math.min(n - 1, (this.effortSel ?? 0) + d));
      return;
    }
    const n = this.rows().length;
    if (n) this.sel = (this.sel + d + n) % n;
    this.follow();
  }

  // i: a row on screen (a click); null: the highlighted one (Enter). A model is picked and the keys move to its
  // levels, as T3's docked picker does; the popup stays until Esc or a press outside.
  choose(i, cx) {
    const rows = this.rows();
    const r = rows[i ?? this.sel];
    if (!r || r.m?.unavailableReason) return;
    this.touched = true;
    if (i != null) this.sel = i;
    if (r.type === "legacy") {
      if (!this.expandedLegacy.delete(r.agent)) this.expandedLegacy.add(r.agent);
    } else if (r.type === "section") {
      if (!this.expandedSections.delete(r.key)) this.expandedSections.add(r.key);
    } else {
      this.src.pick(r.agent, r.m, cx);
      this.enterEffort();
    }
    this.follow();
    this.notify(cx);
  }

  toggleFavorite(i, cx) {
    const r = this.rows()[i];
    if (r?.type !== "model") return;
    this.favorites = this.favorites.includes(r.key) ? this.favorites.filter((k) => k !== r.key) : [...this.favorites, r.key];
    saveFavorites(this.favorites);
    const n = this.rows().length;
    if (this.sel >= n) this.sel = Math.max(0, n - 1);
    this.notify(cx);
  }

  jump(n, cx) {
    const rows = this.rows();
    const key = this.jumpKeys(rows)[n - 1];
    const i = rows.findIndex((r) => r.key === key);
    if (i >= 0 && !rows[i].m?.unavailableReason) {
      this.sel = i;
      this.src.pick(rows[i].agent, rows[i].m, cx);
      this.enterEffort();
    }
    this.notify(cx);
  }

  // The search field's cursor, for ← → that aren't the picker's (the field's own keys are bound over).
  nudge(d) {
    const v = this.input.value();
    const r = this.input.selected_range();
    const at = r.start !== r.end ? (d < 0 ? r.start : r.end) : Math.max(0, Math.min(v.length, r.start + d));
    this.input.set_selected_range({ start: at, end: at });
  }

  // The view's key handler while the picker is open (main.js action); true when it took the key.
  action(a, cx) {
    const showRail = !this.searching() && this.entries().length > 0;
    if (this.area === "modes" && this.modesOpen) {
      const modes = this.src.modes?.()?.modes ?? [];
      if (a === "herdrchat_up" || a === "herdrchat_down") {
        const n = modes.length;
        if (n) this.modeSel = ((this.modeSel ?? 0) + (a === "herdrchat_up" ? -1 : 1) + n) % n;
      } else if (a === "herdrchat_enter") {
        const x = modes[this.modeSel ?? 0];
        this.openModes(false);
        if (x) this.src.setMode(x.id, cx);
      } else if (a === "herdrchat_tab") {
        this.openModes(false);
        this.area = "list";
      } else this.openModes(false);
      return this.notify(cx);
    }
    if (a.startsWith("herdrchat_jump_")) this.jump(Number(a.slice(15)), cx);
    else if (a === "herdrchat_escape") {
      if (this.modesOpen) this.openModes(false);
      else return this.src.close(cx);
    } else if (a === "herdrchat_up") this.move(-1);
    else if (a === "herdrchat_down") this.move(1);
    else if (a === "herdrchat_prev_provider") return this.stepTab(-1, cx);
    else if (a === "herdrchat_next_provider") return this.stepTab(1, cx);
    else if (a === "herdrchat_enter") {
      if (this.area === "rail") return this.selectTab(this.railItems()[this.railSel]?.id, cx);
      if (this.area === "effort") return this.pickEffort(this.effortSel ?? 0, cx);
      return this.choose(null, cx);
    } else if (a === "herdrchat_left") {
      if (this.area === "effort") this.area = "list";
      else if (this.area === "list" && showRail && !this.query) {
        this.area = "rail";
        this.railSel = Math.max(0, this.railItems().findIndex((x) => x.id === this.tab));
      } else if (this.area === "list") this.nudge(-1);
    } else if (a === "herdrchat_right") {
      if (this.area === "rail") this.area = "list";
      else if (this.area === "list") {
        const r = this.input.selected_range();
        if (r.start === r.end && r.end >= this.input.value().length) this.rightIntoEffort(cx);
        else this.nudge(1);
      }
    } else if (a === "herdrchat_tab") {
      if (this.area === "list") { if (!this.enterEffort()) this.openModes(true); }
      else if (this.area === "effort") { if (!this.openModes(true)) this.area = "list"; }
      else this.area = "list";
    } else if (a === "herdrchat_backtab") {
      if (this.area === "list" && showRail) {
        this.area = "rail";
        this.railSel = Math.max(0, this.railItems().findIndex((x) => x.id === this.tab));
      } else this.area = "list";
    }
    this.notify(cx);
  }

  // → at the end of the search: the highlighted model is picked first when it isn't the chat's, then the keys
  // go to its levels (T3's onFocusEffort).
  rightIntoEffort(cx) {
    const r = this.rows()[this.sel];
    const { agent, model } = this.src.active();
    if (r?.m?.unavailableReason) return;
    if ((r?.type === "model" || r?.type === "default") && !(r.agent === agent && r.m && `${r.m.provider}/${r.m.id}` === model)) {
      this.src.pick(r.agent, r.m, cx);
    }
    this.enterEffort();
  }

  // ---- windowing -------------------------------------------------------------------

  listBudget(height) {
    return height - SEARCH_H - 2 * LIST_PAD - (this.notice() ? NOTICE_H : 0);
  }

  // The rows from `top` that fit the list's height (whole rows: GPUI can't clip a row's half).
  windowOf(rows, budget) {
    this.top = Math.max(0, Math.min(this.top ?? 0, rows.length - 1));
    let h = 0;
    let end = this.top;
    while (end < rows.length) {
      const rh = (rows[end].type === "section" ? SECTION_H : ROW_H) + (end > this.top ? ROW_GAP : 0);
      if (h + rh > budget) break;
      h += rh;
      end++;
    }
    return { start: this.top, end: Math.max(end, Math.min(rows.length, this.top + 1)) };
  }

  follow(budget = this.budget ?? HEIGHT - SEARCH_H - 2 * LIST_PAD) {
    const rows = this.rows();
    if (this.sel < this.top) this.top = this.sel;
    for (;;) {
      const { end } = this.windowOf(rows, budget);
      if (this.sel < end || this.top >= this.sel) break;
      this.top++;
    }
  }

  wheel(dy) {
    if (this.area === "effort") return false;
    this.acc = (this.acc ?? 0) + dy;
    const steps = Math.trunc(this.acc / (ROW_H + ROW_GAP));
    if (!steps) return false;
    this.acc -= steps * (ROW_H + ROW_GAP);
    const rows = this.rows();
    const before = this.top ?? 0;
    // The last rows stay at the bottom: no scrolling past the end.
    let maxTop = rows.length - 1;
    while (maxTop > 0) {
      this.top = maxTop - 1;
      if (this.windowOf(rows, this.budget ?? 270).end < rows.length) break;
      maxTop--;
    }
    this.top = Math.max(0, Math.min(before - steps, maxTop));
    return this.top !== before;
  }

  // A line under the list about the tab's agent: still listing its models, or why it couldn't.
  notice() {
    if (this.searching() || this.tab === "favorites") return null;
    return this.src.models(this.tab)?.note ?? null;
  }

  // ---- the picture -----------------------------------------------------------------

  // o: {width: the room it may take, onOutside(cx), onWheel}
  view(t, actions, o = {}) {
    this.appearance = o.appearance;
    const width = Math.max(120, o.width ?? STACK_BELOW);
    this.width = width;
    const stacked = width < STACK_BELOW;
    const innerWidth = width - 2;
    const room = Math.max(48, (o.height || 800) - 84);
    const compact = room < 210;
    const panel = Math.max(162, room);
    const listH = compact ? panel : stacked ? Math.min(224, Math.max(72, Math.floor(room * 0.52))) : Math.min(HEIGHT, room);
    const effortH = compact ? panel : stacked ? Math.min(256, room - listH) : listH;
    this.budget = this.listBudget(listH);
    const rule = alpha(t.border, 0.7);
    const muted40 = t.secondary ? alpha(t.secondary, .4) : alpha(t.foreground, .012);
    let field = div().id("model-picker-input").key_context(MODEL_PICKER_CONTEXT);
    for (const a of [...MODEL_PICKER_ACTIONS, "herdrchat_paste"]) {
      field = field.on_action(a, (_e, cx) => {
        if (a === "herdrchat_paste") {
          const text = cx.read_from_clipboard();
          if (text) this.input.replace(text);
          return;
        }
        actions(a, cx);
      });
    }
    field = field.child(Input.new(this.input).h(26).pl(20).pr(0).text_size(uiSize(this, 14)).bg(alpha(t.background, 0)).border_0());
    // ComboboxSearchInput: a search icon at 55 %, the field, a rule that takes the ring color while it has the keys.
    const search = div().flex_none().px(12).pt(10).child(
      div().relative().pb(6).border_b_1().border_color(this.area === "list" ? t.accent : rule)
        .child(div().absolute().left(0).top(5).child(icon("search", 16).text_color(alpha(t.muted, 0.55))))
        .child(field));
    const rows = this.rows();
    if (this.sel >= rows.length) this.sel = Math.max(0, rows.length - 1);
    const { start, end } = this.windowOf(rows, this.budget);
    const jumps = new Map(this.jumpKeys(rows).map((k, i) => [k, jumpLabel(i + 1)]));
    const { agent: activeAgent, model: activeModel } = this.src.active();
    const list = rows.slice(start, end).map((r, k) => this.rowView(r, start + k, t, { jumps, activeAgent, activeModel }));
    this.fades = { top: start > 0, bottom: end < rows.length };
    const empty = this.src.agents() === null ? "Loading models..." : this.tab === "favorites" && !this.searching() ? "No favorites yet" : "No models found";
    const note = this.notice();
    const content = v_flex().flex_1().min_w(0).h(listH).bg(muted40)
      .when(!this.searching() && this.entries().length > 0, (e) => e.border_l_1().border_color(rule))
      .child(search)
      .child(div().relative().flex_1().min_h(0).flex().flex_col()
        .child(v_flex().id("model-picker-list").flex_1().min_h(0).pl(12).pr(10).py(LIST_PAD).gap(ROW_GAP).overflow_hidden()
          .on_scroll_wheel((e, cx) => { cx.stop_propagation(); if (this.wheel(e.delta.y / uiScale())) this.notify(cx); })
          .children(list)
          .when(!rows.length, (e) => e.child(div().p(8).text_size(uiSize(this, 14)).text_color(t.muted).flex().justify_center().child(empty))))
        // T3's scroll fades: rows past either edge fade out under it.
        .when(start > 0, (e) => e.child(listFade(t, "top")))
        .when(end < rows.length, (e) => e.child(listFade(t, "bottom"))))
      .when(Boolean(note), (e) => e.child(div().flex_none().border_t_1().border_color(rule).px(12).py(8).text_size(uiSize(this, 12)).line_height(1.375).text_color(t.muted).child(note)));
    const picker = h_flex().w(stacked ? innerWidth : innerWidth - EFFORT_W).h(listH).flex_none().overflow_hidden()
      .when(!this.searching() && this.entries().length > 0, (e) => e.child(this.railView(t)))
      .child(content);
    const effort = this.effortView(t, rule, muted40, stacked, effortH);
    const body = compact ? v_flex().id("short-model-scroll").h(room).overflow_y_scroll().child(stacked ? v_flex().flex_none().child(picker).child(effort) : h_flex().flex_none().child(picker).child(effort)) : stacked ? v_flex().w(innerWidth).child(picker).child(effort) : h_flex().h(listH).child(picker).child(effort);
    const footer = this.footerView(t, rule, muted40);
    let card = v_flex().id("model-picker").relative().w(width).rounded(8).border_1().border_color(glassBorder(t)).bg(glass(t, t.popover, true)).shadow_lg().overflow_hidden()
      .on_scroll_wheel((_e, cx) => cx.stop_propagation())
      .child(body)
      .when(Boolean(footer), (e) => e.child(footer));
    if (o.onOutside) card = card.on_mouse_down_out((_e, cx) => o.onOutside(cx));
    if (this.modesOpen) card = card.child(this.modesMenu(t).max_h(room).overflow_y_scroll());
    return card;
  }

  rowView(r, i, t, { jumps, activeAgent, activeModel }) {
    const hi = i === this.sel;
    const hl = alpha(t.foreground, 0.09);
    let row = h_flex().id(`pick-${i}`).w_full().flex_none().px(8).py(4).gap(8).items_center().rounded(4).cursor_pointer()
      .on_hover((h, cx) => { if (h && this.sel !== i) { this.sel = i; this.touched = true; this.notify(cx); } })
      .on_click((_e, cx) => { cx.stop_propagation(); this.area = "list"; this.choose(i, cx); });
    if (hi) row = row.bg(hl);
    if (r.type === "legacy") {
      return row.h(ROW_H).child(div().text_size(uiSize(this, 14)).line_height(1.375).text_color(hi ? t.foreground : t.muted).child(r.expanded ? "Show less" : "Show more"));
    }
    if (r.type === "section") {
      return row.h(SECTION_H)
        .child(v_flex().flex_1().min_w(0)
          .child(div().min_w(0).truncate().text_size(uiSize(this, 14)).line_height(1.375).text_color(t.foreground).child(r.name))
          .child(div().mt(4).text_size(uiSize(this, 12)).line_height(1.375).text_color(t.muted).child(`${r.count} ${r.count === 1 ? "model" : "models"}`)))
        .child(icon(r.expanded ? "chevron-down" : "chevron-right", 16).text_color(t.muted));
    }
    const selected = r.agent === activeAgent && (r.m ? `${r.m.provider}/${r.m.id}` === activeModel : !activeModel);
    const starOnHover = this.tab === "favorites" && !this.searching();
    const starShown = hi && r.type === "model" ? true : r.fav && !starOnHover;
    const jump = jumps.get(r.key);
    row = row.tooltip([r.name, r.sub, r.m?.unavailableReason ?? r.m?.description].filter(Boolean).join("\n"));
    if (r.m?.unavailableReason) row = row.opacity(0.64).cursor_default();
    return row.h(ROW_H)
      .child(r.m?.icon ? modelIcon(r.m.icon, r.agent, 16) : providerIcon(r.agent, 16))
      .child(h_flex().flex_1().min_w(0).gap(8).items_center()
        .child(div().min_w(0).truncate().text_size(uiSize(this, 14)).line_height(1.375).text_color(t.foreground).child(r.name))
        .when(Boolean(r.m?.isNew || r.m?.unavailableReason), e => e.child(div().flex_none().px(5).py(1).rounded(4).font_semibold().text_size(uiSize(this, 10))
          .when(Boolean(r.m?.unavailableReason), b => b.border_1().border_color(t.border))
          .when(!r.m?.unavailableReason, b => b.bg(alpha(t.accent, .1)))
          .text_color(r.m?.unavailableReason ? t.muted : t.accent).child(r.m?.unavailableReason ? "Unavailable" : "NEW")))
        .when(selected, (e) => e.child(icon("check", 14).text_color(t.foreground)))
        .when(Boolean(r.sub), (e) => e.child(div().min_w(0).truncate().text_size(uiSize(this, 12)).text_color(alpha(t.muted, 0.7)).child(r.sub))))
      .child(h_flex().flex_none().gap(6).items_center()
        .when(r.type === "model", (e) => e.child(div().id(`fav-${i}`).size(24).flex().items_center().justify_center().rounded(6).cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .tooltip(r.fav ? "Remove from favorites" : "Add to favorites")
          .on_click((_e, cx) => { cx.stop_propagation(); this.toggleFavorite(i, cx); })
          .child(icon(r.fav ? "star-filled" : "star", 12).text_color(r.fav ? t.blocked : t.muted).opacity(starShown ? 1 : 0))))
        .when(Boolean(jump), (e) => e.child(div().h(20).min_w(20).px(4).rounded(4).flex().items_center().justify_center()
          .bg(alpha(t.foreground, 0.07)).text_size(uiSize(this, 12)).font_medium().text_color(t.muted).child(jump))));
  }

  railView(t) {
    const items = this.railItems();
    // The bar beside the chosen tab: right-1, h-5, w-0.75, at the button's middle. Buttons are 36 px (aspect-square
    // in w-11 with p-1) with gap-1; the Favorites one has a rule under it.
    const idx = items.findIndex((x) => x.id === this.tab);
    const topOf = (k) => 4 + k * 40 + (k > 0 ? 5 : 0);
    const buttons = items.map((it, k) => {
      const focused = this.area === "rail" && this.railSel === k;
      let b = div().id(`rail-${it.id}`).w_full().h(36).flex_none().flex().items_center().justify_center().rounded(6)
        .tooltip(it.disabled ? `${it.name} is unavailable in this chat. Start a new chat to switch agents.` : it.name);
      if (it.disabled) b = b.opacity(0.5);
      else b = b.cursor_pointer().hover((s) => s.bg(alpha(t.foreground, 0.1))).on_click((_e, cx) => { cx.stop_propagation(); this.selectTab(it.id, cx); });
      if (focused) b = b.bg(alpha(t.foreground, 0.1));
      return b.child(it.id === "favorites" ? icon("star-filled", 20).text_color(t.foreground) : providerIcon(it.id, 20));
    });
    const col = v_flex().relative().w_full().p(4).gap(4).children([buttons[0], div().w_full().h(1).flex_none().bg(alpha(t.border, 0.7)), ...buttons.slice(1)]);
    return v_flex().w(RAIL_W).h_full().flex_none().child(div().id("model-picker-rail").flex_1().min_h(0).overflow_y_scroll().bg(t.secondary ? alpha(t.secondary, .3) : alpha(t.foreground, .009))
      .child(col.when(idx >= 0, (e) => e.child(div().id("active-provider").absolute().right(4).transition("top", { duration: this.appearance?.motion === false ? 0 : 200, easing: "ease-out" }).top(topOf(idx) + 8).h(20).w(3).rounded_full().bg(t.accent)))))
      .when(Boolean(this.src.manage), e => e.child(div().id("provider-settings").h(36).flex_none().flex().items_center().justify_center()
        .tooltip("Provider settings").cursor_pointer().hover(s => s.bg(t.hover)).child(icon("wrench", 16))
        .on_click((_, cx) => this.src.manage(cx))));
  }

  effortView(t, rule, muted40, stacked, effortH) {
    const sel = this.selectedModel();
    const e = this.src.effort(sel);
    const context = sel?.m.contextWindow ?? this.src.contextWindow?.();
    const levels = e?.levels?.length ? e.levels : [];
    const header = div().flex_none().px(12).pt(10).child(
      h_flex().h(33).pb(6).gap(8).items_center().border_b_1().border_color(rule).text_size(uiSize(this, 14))
        .child(div().text_color(t.muted).child("Effort"))
        .child(div().ml_auto().min_w(0).truncate().text_size(uiSize(this, 12)).text_color(t.muted).child(e?.modelLabel ?? this.src.modelLabel() ?? "")));
    const rows = levels.length
      ? levels.map((l, i) => {
        const selected = l === e.current;
        const focused = this.area === "effort" && this.effortSel === i;
        let row = h_flex().id(`effort-${i}`).h(32).w_full().flex_none().px(8).gap(8).items_center().rounded(4).cursor_pointer().text_size(uiSize(this, 14)).text_color(t.foreground)
          .hover((s) => s.bg(alpha(t.foreground, 0.09))).on_click((_e, cx) => { cx.stop_propagation(); this.area = "effort"; this.pickEffort(i, cx); })
          .child(div().flex_1().min_w(0).truncate().child(levelLabel(l)))
          .when(l === "ultracode", x => x.child(h_flex().w(28).h(16).px(2).items_center().rounded_full()
            .bg(selected ? t.accent : t.border).when(selected, b => b.justify_end()).child(div().size(12).rounded_full().bg(t.background))))
          .when(selected && l !== "ultracode", (x) => x.child(icon("check", 14).text_color(t.foreground)));
        if (sel?.m.defaultEffort === l) row = row.child(div().text_size(uiSize(this, 11)).text_color(t.muted).child("Default"));
        if (sel?.m.effortDescriptions?.[l]) row = row.tooltip(sel.m.effortDescriptions[l]);
        if (sel?.m.unavailableReason) row = row.opacity(0.64).cursor_default();
        if (focused) row = row.bg(alpha(t.foreground, 0.09));
        return row;
      })
      : [h_flex().h(32).px(8).items_center().text_size(uiSize(this, 14)).text_color(t.muted).child("No effort levels")];
    if (sel?.m.unavailableReason && this.src.manage) {
      rows.push(div().id("unavailable-settings").text_size(uiSize(this, 12)).px(8).py(6).text_color(t.accent)
        .cursor_pointer().tooltip(sel.m.unavailableReason).child("Provider settings").on_click((_, cx) => this.src.manage(cx)));
    }
    if (sel?.m.tiers?.length && this.src.canSetTier?.(sel)) {
      const current = this.src.tier();
      rows.push(div().px(8).pt(6).text_size(uiSize(this, 12)).text_color(t.muted).child("Speed"));
      for (const tier of [{ id: null, label: "Standard" }, ...sel.m.tiers]) {
        const active = current === tier.id;
        rows.push(h_flex().id("speed-" + tier.id).flex_none().items_center().h(28).px(8).rounded(5)
          .text_size(uiSize(this, 13)).child(tier.label).tooltip(tier.description || tier.label)
          .when(active, b => b.bg(t.hover).child(div().ml_auto().child(icon("check", 14))))
          .when(!active && !sel.m.unavailableReason, b => b.cursor_pointer().hover(s => s.bg(t.hover))
            .on_click((_, cx) => this.src.setTier(sel.m.id, tier.id, cx))));
      }
    }
    let col = v_flex().id("model-picker-effort").flex_none().bg(muted40).border_color(rule)
      .child(header)
      .child(v_flex().id("effort-options").flex_1().min_h(0).px(8).pt(10).pb(6).gap(2).overflow_y_scroll().children(rows)
        .when(Boolean(context), el => el.child(div().px(8).py(4).text_size(uiSize(this, 12)).text_color(t.muted).child("Context · " + context.toLocaleString() + " tokens"))));
    col = stacked ? col.w_full().h(effortH).border_t_1() : col.w(EFFORT_W).h(effortH).border_l_1();
    return col;
  }

  // ComposerPickerFooter: permissions one menu deeper, at the right. Only for an agent with modes;
  // while undecided or starting, a reserved slot of the same height keeps the popup from resizing.
  footerView(t, rule, muted40) {
    const m = this.src.modes();
    if (m?.modes?.length) {
      this.reserveFooter = true;
      const cur = m.modes.find((x) => x.id === m.current) ?? null;
      let trigger = h_flex().id("model-picker-modes").ml_auto().h(28).px(8).gap(6).items_center().rounded(6).cursor_pointer().text_size(uiSize(this, 12))
        .text_color(this.modesOpen ? t.foreground : t.muted).hover((s) => s.bg(alpha(t.foreground, 0.09)).text_color(t.foreground))
        .on_click((_e, cx) => { cx.stop_propagation(); this.openModes(!this.modesOpen); this.notify(cx); })
        .child(icon("shield", 14)).child(cur?.label ?? "Permissions").child(icon("chevron-up", 12));
      if (this.modesOpen) trigger = trigger.bg(alpha(t.foreground, 0.09));
      return h_flex().flex_wrap().items_center().gap(8).px(12).py(8).border_t_1().border_color(rule).bg(muted40).child(trigger);
    }
    if (!this.reserveFooter) return null;
    return h_flex().items_center().gap(8).px(12).py(8).border_t_1().border_color(rule).bg(muted40)
      .child(h_flex().ml_auto().h(28).px(8).gap(6).items_center().text_size(uiSize(this, 12)).text_color(t.dim).opacity(0.5)
        .child(icon("shield", 14)).child("Permissions"));
  }

  // The permissions menu, over the effort column above the footer (side top, align end).
  modesMenu(t) {
    const m = this.src.modes();
    return v_flex().id("model-picker-modes-menu").absolute().right(12).bottom(48).w(224).p(4).gap(2).rounded(8).border_1().border_color(glassBorder(t)).bg(glass(t, t.popover, true)).shadow_lg()
      .on_mouse_down_out((_e, cx) => { if (this.modesOpen) { this.openModes(false); this.notify(cx); } })
      .children((m?.modes ?? []).map((x, i) => h_flex().id(`mode-${i}`).h(32).px(8).gap(8).items_center().rounded(4).cursor_pointer().text_size(uiSize(this, 14)).text_color(t.foreground)
        .hover((s) => s.bg(alpha(t.foreground, 0.09)))
        .when(this.area === "modes" && this.modeSel === i, (e) => e.bg(alpha(t.foreground, 0.09)))
        .on_click((_e, cx) => { cx.stop_propagation(); this.openModes(false); this.src.setMode(x.id, cx); this.notify(cx); })
        .child(div().flex_1().min_w(0).truncate().child(x.label))
        .when(x.id === m.current, (e) => e.child(icon("check", 14).text_color(t.foreground)))));
  }

  // The debug dump: what main.js's pickerDump gives for the other pickers, plus the rail and the column.
  dump() {
    const rows = this.rows();
    const top = rows.slice(0, 12);
    const rail = this.railItems();
    return {
      kind: this.kind, width: this.width, sel: this.sel, top: this.top ?? 0, count: rows.length, hint: this.hint, query: this.query,
      items: top.map((r) => (r.m ? `${r.m.provider}/${r.m.id}` : r.key)), agents: top.map((r) => r.agent ?? null), labels: top.map((r) => r.name ?? r.key),
      types: top.map((r) => r.type), favorites: this.favorites,
      scope: rail.findIndex((x) => x.id === this.tab), scopeLabels: rail.map((x) => x.name), disabled: rail.filter((x) => x.disabled).map((x) => x.id),
      tab: this.tab, area: this.area, effort: this.effortRows(), effortSel: this.effortSel, locked: this.src.locked(),
      modesOpen: this.modesOpen, modeSel: this.modesOpen ? this.modeSel ?? null : null, fades: this.fades ?? null,
      loading: this.src.agents() === null, stale: false, progress: null,
    };
  }
}
