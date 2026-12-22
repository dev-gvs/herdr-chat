// What sits around the composer (visual-v2.md §1, §4): the footer row's
// controls (model and thinking chips, the context meter, extension status
// chips with their "+N" popover), the widget trays, the queue
// lanes, the plan strip, and the empty state's title.
// Extension-agnostic: statuses and widgets are shown by key, as sent.

import { uiSize } from "./appearance.js";
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, Popover, Popup } from "gpui-base";
import { MOD, alpha, uiScale, icon, modelIcon, providerIcon, spans, spansText, unwrapHc, thumbnail, fileChip } from "./util.js";
import { parseSent, partText } from "./quote.js";
import { planProgress, planSteps, quotedBody } from "./cards.js";
import { limitsChip } from "./limits.js";
import { levelLabel } from "./modelpicker.js";

const STATUS_MAX = 28;
const STATUS_W = (text) => Math.min(STATUS_MAX, [...text].length) * 6.3 + 18;

function ring(pct, color) {
  const p = Math.max(0, Math.min(100, Math.round((pct ?? 0) / 5) * 5));
  return svg(`mods/${MOD}/icons/ring/${p}.svg`).size(14).flex_none().text_color(color);
}

// "124.6k": one decimal even above 10k, so the number visibly moves turn to turn.
function tokensK(n) {
  return n < 1e6 ? `${(n / 1000).toFixed(1)}k` : `${(n / 1e6).toFixed(2)}M`;
}

function chipEl(id, t, { tip, onClick, active } = {}) {
  let el = h_flex().id(id).h(28).px(8).gap(6).items_center().rounded(8).text_size(12).text_color(active ? t.foreground : t.muted)
    .flex_none();
  if (onClick) el = el.cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(onClick);
  if (active) el = el.bg(t.hover);
  if (tip) el = el.tooltip(tip);
  return el;
}

function surface(t) {
  return v_flex().p(4).gap(1).rounded(10).border_1().border_color(t.border).bg(t.popover).shadow_md();
}

// The composer footer's controls, left to right. `v` is the view (main.js).
// `width`: the room left of the send button. Narrow columns get narrower
// chips, never an overlap with the button (the row also clips):
//   xs (< 200 px, a ~240 px column): icons only (labels in the tooltips), every status in "+N";
//   sm (< 300 px): the model's short name, the level, a mode icon, no chevrons, every status in "+N";
//   md (< 520 px): shorter names; statuses as they fit;  full: everything.
// The context chip: the ring alone in xs, plus the tokens in sm, plus the percent from md.
export function footerTier(width) {
  return width < 200 ? "xs" : width < 300 ? "sm" : width < 520 ? "md" : "full";
}

export function footerControls(v, t, { width }) {
  const s = v.store.state;
  const caps = s.capabilities ?? null; // what this agent can do (null until the host says)
  const tier = footerTier(width);
  v.footerTier = tier;
  const drawn = []; // the chips drawn, by name (the dump: footerChips)
  const tiny = tier === "xs";
  const left = [];
  // T3 Code's model trigger (ProviderModelPicker on a ComposerControl): the agent's mark, the model, the effort
  // level after it in muted text. No agent yet (a new chat): "Choose model" alone. The picker opens above it.
  const undecided = v.undecided();
  const model = v.displayModel ? v.displayModel() : s.model;
  const thinking = v.displayThinking ? v.displayThinking() : s.thinking;
  const name = undecided ? "Choose model" : model?.name ?? model?.id ?? "Model";
  const provider = v.providerId();
  const small = tiny || tier === "sm";
  const effort = !undecided && (caps?.thinkingLevels?.length > 0 || model?.efforts?.length > 0);
  const shownName = tier === "sm" ? shortModel(name) : name;
  const effortLabel = effort ? levelLabel(thinking ?? "default") : null;
  const showEffort = Boolean(effortLabel) && effortLabel.toLowerCase() !== String(shownName).toLowerCase();
  const open = v.picker?.kind === "model";
  const scale = (v.appearance?.ui?.size ?? 13) / 13;
  let trigger = h_flex().id("chip-model").h(28 * scale).px(tiny ? 6 : 8).gap(6).items_center().flex_none().rounded(8).cursor_pointer()
    .when(open, e => e.bg(alpha(t.hover, .6))).text_size(14 * scale).font_medium().text_color(open ? t.foreground : alpha(t.foreground, 0.8))
    .hover((x) => x.bg(t.hover).text_color(t.foreground))
    .on_click((_e, cx) => v.control("chip:model", cx))
    .when(!undecided, (e) => e.child(model?.icon ? modelIcon(model.icon, provider, 16) : providerIcon(provider, 16)))
    // The effort sits a word space after the name (T3's -ms-0.5 on the trigger's 6 px gap).
    .when(!tiny || undecided, (e) => e.child(h_flex().flex_none().gap(4).items_center()
      .child(div().flex_none().max_w(tier === "sm" ? 72 : tier === "md" ? 120 : 224).truncate().child(shownName))
      .when(showEffort, (x) => x.child(div().id("chip-thinking").flex_none().max_w(96).truncate().text_color(t.muted).child(effortLabel)))));
  const catalog = v.liveModels?.agent === provider ? v.liveModels.list : v.catalogs?.get(provider)?.models;
  const selected = model && catalog?.find(m => m.provider === model.provider && m.id === model.id);
  const unavailable = selected?.unavailableReason || model?.unavailableReason || (!undecided && s.phase === "error" && !model ? "No provider available" : null);
  if ((selected?.isNew || model?.isNew) && !tiny && !unavailable) trigger = trigger.child(div().px(5).py(1).rounded(4).bg(alpha(t.accent, .1)).font_semibold().text_color(t.accent).text_size(10 * scale).child("NEW"));
  if (!undecided && !tiny && s.tier && !unavailable) {
    const speed = selected?.tiers?.find(option => option.id === s.tier);
    if (speed) trigger = trigger.child(div().id("speed-indicator").text_color(t.accent).tooltip(speed.label + " mode on").child(icon("zap", 13)));
  }
  if (unavailable && v.sub) trigger = trigger.tooltip(unavailable).child(icon("alert", 14).text_color(t.blocked));
  else if (unavailable) trigger = trigger.tooltip(unavailable).child(div().id("unavailable-provider")
    .tooltip("Open provider settings").cursor_pointer().p(2).child(icon("alert", 14).text_color(t.blocked))
    .on_click((_, cx) => { cx.stop_propagation(); v.pickerSource().manage(cx); }));
  if (open) trigger = trigger.bg(t.hover);
  drawn.push("model");
  if (showEffort) drawn.push("thinking");
  // The trigger sits right-aligned next to the send button, so pinning the popup's right edge keeps it
  // horizontally still as the trigger's label or effort chip changes width.
  left.push(open ? Popup.new("model-picker-anchor", trigger).flex_none().anchor("bottom_right")
    .content(div().pb(4).child(v.picker.view(t, (a, cx) => v.action(a, cx), { appearance: v.appearance, width: Math.max(120, v.colW() - 58 * scale), height: Math.max(96, v.heightPt / uiScale() - 34), onOutside: (cx) => v.outside(cx) }))) : trigger);
  const u = s.usage;
  const usage = [];
  if (u && (u.percent != null || u.contextTokens != null)) {
    const color = u.percent > 90 ? t.ansi1 : u.percent > 75 ? t.blocked : t.muted;
    usage.push(chipEl("chip-context", t).when(tiny, (e) => e.px(6)).text_color(color)
      .when(u.percent != null, (e) => e.child(ring(u.percent, color)))
      .when(!tiny && u.contextTokens != null, (e) => e.child(div().text_size(11.5).child(tokensK(u.contextTokens))))
      .when(!small && u.percent != null, (e) => e.child(div().text_size(11.5).text_color(t.dim).child(`${Math.round(u.percent)}%`))));
    drawn.push("context");
  }
  const limits = limitsChip(v, t, { tiny: small });
  if (limits) {
    usage.push(limits);
    drawn.push("limits");
  }
  v.footerChips = drawn;
  // Statuses: as many chips as fit, then "+N".
  const leftW = 28 + Math.min(name.length * 7.6, tier === "md" ? 120 : 224) + (effort ? 60 : 0) + (u ? (small ? 70 : 100) : 0);
  let room = tier === "xs" || tier === "sm" ? 0 : Math.max(0, width - leftW - 40);
  const list = caps?.extensionUi === false ? [] : v.visibleStatuses();
  const shown = [];
  for (const x of list) {
    const w = STATUS_W(x.text);
    if (w > room && shown.length < list.length) break;
    room -= w + 4;
    shown.push(x);
  }
  const extra = list.length - shown.length + (caps?.extensionUi === false ? 0 : v.hiddenStatuses().length);
  v.footerStatuses = { shown: shown.map((x) => x.key), extra }; // (the dump)
  const right = [];
  const chips = shown.map((x) => {
    const short = [...x.text].length > STATUS_MAX ? [...x.text].slice(0, STATUS_MAX - 1).join("") + "…" : x.text;
    return chipEl(`status-${x.key}`, t, { tip: `${x.key}: ${x.text}` }).px(6).text_size(11.5).cursor_pointer().hover((st) => st.bg(t.hover))
      .child(spans(short === x.text ? x.spans : [{ text: short }], t, t.dim));
  });
  if (extra > 0) chips.push(chipEl("status-more", t, { tip: "All extension statuses", active: v.statusesOpen }).px(6).text_size(11.5)
    .cursor_pointer().hover((st) => st.bg(t.hover).text_color(t.foreground)).child(`+${extra}`));
  // The chips are the popover's trigger: a click on any lists them all (and hides some).
  if (chips.length) {
    right.push(Popover.new("statuses").anchor("bottom_left").open(Boolean(v.statusesOpen))
      .on_open_change((open, cx) => v.setStatusesOpen(open, cx))
      .trigger(h_flex().id("statuses").gap(2).items_center().children(chips))
      .content(statusesPopover(v, t)));
  }
  // T3 Code's order: the pickers sit right, next to the send button; the context use and statuses take its attach button's place.
  return h_flex().flex_1().min_w(0).gap(2).items_center().overflow_hidden()
    .children(usage)
    .children(right)
    .child(div().flex_1().min_w(tiny ? 2 : 8))
    .children(left);
}

// "Claude Haiku 4.5" → "Haiku 4.5"; "GPT-5.6 Luna" → "GPT-5.6 Luna" (no vendor word to drop).
function shortModel(name) {
  return String(name).replace(/^(Claude|Anthropic|OpenAI|Google)\s+/i, "");
}

function statusesPopover(v, t) {
  const all = v.store.state.statuses.filter((x) => spansText(x.spans).trim());
  const hidden = new Set(v.hiddenStatuses().map((x) => x.key));
  const rows = all.filter((x) => v.showHidden || !hidden.has(x.key)).map((x) => {
    const off = hidden.has(x.key);
    return h_flex().id(`st-row-${x.key}`).min_h(30).px(8).py(4).gap(10).items_start().rounded(7).hover((s) => s.bg(t.hover))
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(div().text_size(11).text_color(t.dim).child(x.key))
        .child(div().text_size(12).opacity(off ? 0.5 : 1).child(spans(x.spans, t, t.foreground))))
      .child(div().id(`st-hide-${x.key}`).mt(2).p(3).rounded(5).cursor_pointer().text_color(t.dim).hover((s) => s.text_color(t.foreground).bg(t.raised))
        .tooltip(off ? "Show in the footer" : "Hide from the footer")
        .on_click((_e, cx) => v.control(`status:${off ? "show" : "hide"}:${x.key}`, cx)).child(icon(off ? "eye" : "eye-off", 12)));
  });
  return surface(t).w(340).max_h(360)
    .child(div().px(8).pt(4).pb(2).text_size(11).text_color(t.dim).child("Extension status"))
    .children(rows)
    .when(hidden.size > 0, (e) => e.child(h_flex().id("st-show-hidden").h(28).px(8).items_center().rounded(7).cursor_pointer().text_size(11.5).text_color(t.muted)
      .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => v.control("status:toggle-hidden", cx))
      .child(v.showHidden ? "Hide the hidden ones" : `Show hidden (${hidden.size})`)));
}

// A widget's summary: its first line that says something (not only
// box-drawing, dashes or blanks).
const DECOR = /^[\s\u2500-\u259f\-=_~*·•.:|+#]*$/;
const RULED = /^[\u2500-\u259f\-=_~]{2,}.*[\u2500-\u259f\-=_~]{2,}$/; // "── queue ──": a heading rule
export function widgetSummary(w) {
  const line = w.lines.map((l) => spansText(l).trim()).find((x) => x && !DECOR.test(x) && !RULED.test(x));
  return line ?? w.key;
}

// Widgets (setWidget). All closed: one quiet line of their summaries.
// One open: a tray, each widget a row (summary, key dim) that opens to its lines.
export function widgetTray(v, list, t) {
  if (!list.length) return null;
  if (!list.some((w) => v.widgetOpen(w.key))) {
    return h_flex().w_full().h(22).px(6).gap(6).items_center().text_size(11.5).text_color(t.dim)
      .children(list.map((w, i) => h_flex().id(`widget-${w.key}`).min_w(0).gap(5).items_center().px(4).rounded(5).cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.muted)).tooltip(`${w.key} · click to open`)
        .on_click((_e, cx) => v.control(`widget:${w.key}`, cx))
        .child(icon("chevron-right", 10)).child(div().min_w(0).truncate().child(widgetSummary(w)))));
  }
  return v_flex().w_full().rounded(10).border_1().border_color(t.border).bg(t.surface).overflow_hidden()
    .children(list.map((w, i) => {
      const open = v.widgetOpen(w.key);
      return v_flex().when(i > 0, (e) => e.border_t_1().border_color(alpha(t.border, 0.6)))
        .child(h_flex().id(`widget-${w.key}`).h(28).px(10).gap(8).items_center().cursor_pointer().text_size(12)
          .hover((s) => s.bg(t.hover)).on_click((_e, cx) => v.control(`widget:${w.key}`, cx))
          .child(icon(open ? "chevron-down" : "chevron-right", 11).text_color(t.dim))
          .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(open ? "" : widgetSummary(w)))
          .child(div().flex_none().text_size(10.5).text_color(t.dim).child(w.key)))
        .when(open, (e) => e.child(v_flex().px(10).pb(8).pl(29).gap(1).text_size(12).children(w.lines.map((l) => spans(l, t, t.muted)))));
    }));
}

// Queued steers and follow-ups: [label, text]. A subagent's report (an
// `hc send`, queue.steeringFrom / followUpFrom in protocol v3.1, else the
// text's `<hc from=…>` envelope) says so: "Report from t7 review".
export function queueLabels(s) {
  const label = (k, x, from) => {
    const env = unwrapHc(x);
    const who = from ?? env.from;
    return who ? [`Report from ${who}`, (env.from ? env.text : x).trim()] : [k, x];
  };
  return [...s.queue.steering.map((x, i) => label("Steer", x, s.queue.steeringFrom?.[i])),
    ...s.queue.followUp.map((x, i) => label("Follow-up", x, s.queue.followUpFrom?.[i]))];
}

const RTL = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]/u;

function queuedText(text, width) {
  const el = div().max_w(width);
  if (!RTL.test(text)) return el.child(text);
  const prose = text.replace(/(`{1,3}|~~~)[\s\S]*?(?:\1|$)|https?:\/\/\S+/gi, " ");
  const words = s => s.split(/[\s\u200b–—]+/).map(w => w.match(/\p{L}/u)?.[0]).filter(Boolean).map(l => RTL.test(l) ? 1 : -1);
  const vote = scores => Math.sign(scores.reduce((a, b) => a + b, 0));
  const sentences = prose.split(/[.!?؟．！？]\s+|\n+/).map(words).map(w => vote(w) || w[0] || 0);
  const all = words(prose);
  const rtl = (vote(sentences) || vote(all) || all[0]) === 1;
  return rtl ? el.text_right().child(text.split("\n").map(line => "\u2067" + line + "\u2069").join("\n")) : el.child(text);
}

export function queueChips(v, s, t, c) {
  const q = s.queue ?? {};
  const lane = (kind, texts, ids, removable, from) => (texts ?? []).map((text, i) => ({
    kind, text, id: ids?.[i], can: Boolean(ids?.[i] && removable?.[i]), from: from?.[i],
  }));
  const rows = [...lane("steer", q.steering, q.steeringIds, q.steeringRemovable, q.steeringFrom),
    ...lane("followUp", q.followUp, q.followUpIds, q.followUpRemovable, q.followUpFrom)];
  if (!rows.length) return null;
  const collapsed = rows.length > 3 && !v.queueOpen;
  const shown = collapsed ? rows.slice(0, 2) : rows;
  return v_flex().id("queued-runs").w_full().max_h(Math.max(120, v.heightPt * 0.35)).overflow_y_scroll()
    .items_end().gap(12).pb(8).children(shown.map(({ kind, text, id, can, from }, i) => {
      const key = "queued-" + (id ?? i);
      const editing = Boolean(id && id === q.editing);
      const steer = kind === "steer";
      const pos = q.heldIds?.indexOf(id) ?? -1;
      const env = unwrapHc(text);
      const who = from ?? env.from;
      const fresh = q.freshIds?.includes(id);
      const label = fresh ? "New session" : who ? "Report from " + who : steer ? "Steer · waiting to be read" : "Follow-up";
      const sent = parseSent(env.from ? env.text : text);
      const body = sent.parts.map(partText).join("");
      const width = Math.max(80, v.colW() * 0.8);
      const files = q.attachments?.[id] ?? [];
      const expanded = !who || v.expanded.has(key);
      const summary = body.split(/\r?\n/).find(line => line.trim()) ?? "";
      const previews = !expanded ? [] : files.map((path, j) => {
        const name = path.split(/[\\/]/).pop();
        const thumb = /\.pdf$/i.test(path) ? null : thumbnail(key + "-thumb-" + j, { path }, 32, 32, {
          ...c, enlarge: (p, size, cx) => { cx.stop_propagation(); c.enlarge(p, size, cx); },
        });
        return thumb ?? fileChip(key + "-file-" + j, name, t);
      });
      const action = (op, tip, glyph, title = "") => {
        const control = key + "-" + op;
        c.queueOrder?.push(control);
        const focus = c.queueFocus?.get(control);
        return h_flex().id(control)
        .when(!!focus, el => el.track_focus(focus).tab_stop(true).focus(s => s.bg(t.hover).text_color(t.foreground))
          .on_key_down((ev, cx) => {
            if (!["enter", "space"].includes(ev.key)) return;
            cx.stop_propagation();
            if (!ev.is_held) v.queueRow(op, id, cx);
          })).h(20).px(4).rounded(5).gap(4)
        .items_center().cursor_pointer().hover(st => st.bg(t.hover).text_color(t.foreground)).tooltip(tip)
        .on_click((_e, cx) => { cx.stop_propagation(); v.queueRow(op, id, cx); })
        .child(icon(glyph, 12)).when(Boolean(title), el => el.child(title));
      };
      const bubble = v_flex().id(key + "-body").max_w(width).gap(8).rounded(16).border_1()
        .border_color(editing ? alpha(t.accent, 0.6) : alpha(t.muted, 0.4)).px(12).py(8)
        .text_size(uiSize(v, 14)).line_height(uiSize(v, 20) + "px").text_color(editing ? t.foreground : t.muted)
        .when(can && !editing, e => e.cursor_pointer().tooltip("Edit queued message")
          .on_click((_e, cx) => v.queueRow("edit", id, cx)))
        .when(Boolean(who), e => e.child(h_flex().id(key + "-fold").items_center().gap(6).cursor_pointer()
          .on_click((_e, cx) => { cx.stop_propagation(); c.toggle(key, cx); })
          .child(icon("messages-square", 13)).child(div().font_medium().child(who))
          .child(div().flex_1().min_w(0).truncate().child(summary)).child(icon(expanded ? "chevron-up" : "chevron-down", 12))))
        .when(expanded && files.length > 0, e => e.child(h_flex().flex_wrap().gap(4).children(previews)))
        .when(expanded && Boolean(body || sent.reply || !files.length), e => e.child(
          sent.reply || sent.parts.some(p => typeof p !== "string")
            ? quotedBody({ id: key }, sent, null, c, width - 26)
            : queuedText(body || "Attachment", width - 26)));
      if (bubble.border_dashed) bubble.border_dashed();
      const controls = h_flex().gap(2).pr(4).items_center().text_size(12).text_color(t.dim);
      if (editing) {
        controls.child(div().px(4).text_color(t.foreground).child(v.editingQueued?.saving ? "Saving" : "Editing in the composer"))
          .child(action("cancel", "Cancel editing (Esc)", "x", "Cancel"));
      } else if (can) {
        controls.child(h_flex().gap(2).items_center().opacity(v.queueHover === key || v.colW() < 480 || [...(c.queueFocus ?? [])].some(([k, h]) => k.startsWith(key + "-") && h.is_focused()) ? 1 : 0)
          .transition("opacity", { duration: c.appearance?.motion === false ? 0 : 200, easing: "ease-out" })
          .when(pos > 0, e => e.child(action("up", "Move up", "chevron-up")))
          .when(pos >= 0 && pos + 1 < q.heldIds.length, e => e.child(action("down", "Move down", "chevron-down")))
          .when(!fresh && (steer || s.capabilities?.steer !== false), e => e.child(steer
            ? action("move", "Send after this run", "clock", "Queue")
            : action("move", "Steer the current run", "corner-up-right", "Send now")))
          .child(action("edit", "Edit queued message", "pencil"))
          .child(action("remove", "Remove from queue", "x")));
      }
      return v_flex().id(key).flex_none().max_w(v.colW()).items_end().gap(4)
        .on_hover((on, cx) => { if (on || v.queueHover === key) { v.queueHover = on ? key : null; cx.notify(); } })
        .child(bubble).child(controls.child(div().id(key + "-status").tooltip(steer ? "Waiting for the agent to read this. It reads steers between steps, after a running command finishes." : "Queued " + (i + 1) + " of " + rows.length + " · Not sent").child(label)));
    }))
    .when(rows.length > 3, e => e.child(div().id("queue-expand").pr(4).text_size(12).text_color(t.muted)
      .cursor_pointer().on_click((_e, cx) => { v.queueOpen = !v.queueOpen; cx.notify(); })
      .child(collapsed ? "Show all " + rows.length + " queued" : "Show fewer")));
}

// The plan strip, right above the composer: "2/5", a progress bar and the
// current step. A click opens the full list above it; another closes it.
export function planStrip(v, s, t) {
  const plan = s.plan;
  if (!plan?.steps?.length) return null;
  const { done, total, current } = planProgress(plan);
  const finished = done === total;
  const open = v.planOpen;
  const BAR = 56;
  const head = h_flex().id("plan-strip").h(28).px(10).gap(8).items_center().text_size(12).cursor_pointer()
    .hover((st) => st.bg(t.hover)).tooltip(open ? "Hide the steps" : "Show every step")
    .on_click((_e, cx) => v.control("plan", cx))
    .child(icon(finished ? "circle-check" : "list-checks", 12).text_color(finished ? t.ansi2 : t.dim))
    .child(div().flex_none().text_color(t.muted).child(finished ? `${total}/${total} done` : `${done}/${total}`))
    .child(div().flex_none().w(BAR).h(4).rounded(2).bg(alpha(t.muted, 0.2))
      .child(div().h_full().rounded(2).w(Math.round((BAR * done) / total)).bg(finished ? t.ansi2 : t.accent)))
    .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(finished ? "" : current ?? ""))
    .child(icon(open ? "chevron-down" : "chevron-up", 11).text_color(t.dim));
  return v_flex().w_full().rounded(10).border_1().border_color(t.border).bg(t.surface).overflow_hidden()
    .when(open, (e) => e.child(div().id("plan-steps").max_h(240).overflow_y_scroll().px(12).py(10).border_b_1().border_color(alpha(t.border, 0.6))
      .child(planSteps(plan, t))))
    .child(head);
}

// The branch of the chat's folder (host git.ts, state.git), right of the hint
// line under the composer; a detached HEAD shows its commit. A click copies it.
export function branchChip(v, t, { width }) {
  const g = v.store.state.git;
  const name = g?.name ?? null;
  v.branchShown = name;
  if (!name) return null;
  return h_flex().id("branch").flex_none().max_w(Math.max(60, Math.round(width * 0.45))).min_w(0).h(16).px(4).gap(4).items_center()
    .rounded(4).text_size(11).text_color(t.dim).cursor_pointer().hover((st) => st.bg(t.hover).text_color(t.muted))
    .on_click((_e, cx) => v.control("branch", cx))
    .child(icon(g.detached ? "git-commit" : "git-branch", 11))
    .child(div().min_w(0).truncate().child(name));
}

// A new chat: a question about the folder it runs in, right above the composer (T3 Code's draft hero).
export function emptyState(v, t) {
  const s = v.store.state;
  const cwd = (s.cwd || v.cwd || "").replace(/\/+$/, "");
  const name = cwd === v.homeDir || !cwd ? null : cwd.slice(cwd.lastIndexOf("/") + 1);
  const short = v.heightPt / uiScale() <= 448;
  const narrow = v.colW() < (26 + (name?.length ?? 0)) * uiSize(v, 15);
  if (short && !name) return div();
  if (short || narrow) return v_flex().w_full().items_center().pb(short ? 6 : 16).text_color(t.foreground)
    .when(!short, e => e.child(div().text_size(uiSize(v, 22)).child(name ? "What should we build in" : "What should we work on?")))
    .when(Boolean(name), e => e.child(div().max_w(v.colW()).truncate().font_medium().text_size(uiSize(v, 16)).tooltip(cwd).child(name + "?")));
  return h_flex().w_full().justify_center().flex_wrap().pb(16).text_size(uiSize(v, 30)).text_color(t.foreground)
    .child(div().child(name ? "What should we build in\u00a0" : "What should we work on?"))
    .when(Boolean(name), (e) => e.child(div().font_medium().child(`${name}?`)));
}

// Under an empty chat's composer: this folder's newest sessions, one click to resume one here.
export function recentSessions(v, rows, t) {
  if (!rows?.length) return null;
  const line = (id, onClick) => h_flex().id(id).h(26).px(8).gap(10).items_center().rounded(6).text_size(13).text_color(t.muted)
    .cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(onClick);
  return v_flex().w_full().mt(14)
    .child(h_flex().h(20).px(8).items_center().justify_between().text_size(12).text_color(t.dim)
      .child(div().child("Recent in this folder"))
      .child(h_flex().id("recent-all").px(4).rounded(4).text_color(t.muted).cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => v.control("recent:all", cx)).child("All sessions")))
    .children(rows.map((r, i) => line(`recent-${i}`, (_e, cx) => v.control(`recent:${i}`, cx)).tooltip(r.path)
      .child(div().flex_1().min_w(0).truncate().child(r.label))
      .child(div().flex_none().text_size(12).text_color(t.dim).child(r.meta))));
}

// Under the composer of a new chat: the folder, as T3 Code's context strip shows the project's.
export function folderChip(v, t) {
  const cwd = (v.store.state.activeCwd || v.store.state.cwd || v.cwd || "").replace(v.homeDir, "~");
  if (!cwd) return null;
  return h_flex().flex_1().min_w(0).gap(4).items_center().text_size(11).text_color(t.dim).tooltip(cwd)
    .child(icon("folder", 11)).child(div().min_w(0).truncate().child(cwd));
}
