// Timeline rows → elements: user bubbles, assistant prose and rich blocks,
// thinking, tool cards (bash, read, edit diff, write, search, generic),
// work groups, notices, the turn footer, the hover action row and the live
// activity line (visual-v2.md §2, §3, §5, §6).
//
// `c` is the render context from main.js: theme `t`, `mono`, sets/maps of
// UI state (`expanded`, `full`), the column width `colW`, and the actions
// (toggle, more, copy, copied, enlarge, svgSize, openFile, editResend,
// hover, setHover, svgHover, setSvgHover, groupOpen, modelName, now), and
// traceThumb, debug only: the box each thumbnail is drawn at (the dump's thumbsSeen).

import { upcoming } from "./limits.js";
import { sentSecrets } from "./pastedsecrets.js";
import { fade } from "./overlay.js";
import { program, artwork } from "./workicons.js";
import { font, uiSize } from "./appearance.js";
import { clampLines, userWhitespace } from "./textstyle.js";
import * as kit from "gpui-kit";
import { div, image } from "gpui-kit";
import { appHome } from "herdr";
import { v_flex, h_flex, TextView } from "gpui-base";
import { uiScale, homeRel, formatChatTimestampTooltip, alpha, baseName, count, duration, fileChip, icon, money, plural, providerIcon, formatDayAwareTimestamp, tabular, shortPath, skillsOf, spinner, thumbnail, typedText, unwrapHc } from "./util.js";
import { compactCount } from "./changedtree.js";
import { blocks, diffView, outputBox, prose, textDiff } from "./rich.js";
import { cardLive, groupCards, groupSummary } from "./rows.js";
import { collageRows, corners, fileList, imageCount, messageSurface } from "./usermedia.js";
import { SPACE } from "./space.js";
import { userFileCards } from "./attach.js";
import { changedCard } from "./changed.js";
import { QUOTE_MAX, parseSent, quoteCard, contextCard } from "./quote.js";
import { shellCard } from "./shell.js";
import { plainLine } from "./plaintext.js";
import { modelSwitchNote, switchRow } from "./switchrow.js";
import { questionAnswerPreview, shellCommandBlock, toolBodyView } from "./toolresults.js";
import { subagentPreview } from "./related.js";
import { withA11y } from "./announcer.js";
import { levelLabel } from "./modelpicker.js";

const MAX_LINES = 400;

const secsSince = (ts, c) => Math.max(0, Math.floor((c.now + (c.clockOffset ?? 0) - ts) / 1000));

function mono(text, c, color, size = 12) {
  return div().font_family(c.mono).text_size(size).line_height("18px").text_color(color ?? c.t.muted).child(text);
}

const asLines = (text) => (text ?? "").replace(/\n$/, "").split("\n").map((l) => [{ text: l }]);

// A row of the timeline (rows.js) → its element, before the column wrapper.
// Rows carry no vertical padding of their own: `r.gap` (space.js) is the
// space above each one.
export function row(r, c) {
  return div().pt(r.gap ?? 0).child(rowBody(r, c));
}

function rowBody(r, c) {
  if (r.kind === "failedDelivery") {
    const f = r.failed;
    return v_flex().items_end().gap(4)
      .child(div().max_w(c.colW * .8).rounded(14).px(12).py(10).bg(c.t.raised).text_size(uiSize(c, 14)).child(f.text))
      .child(h_flex().id(f.id).mr(4).gap(6).items_center().rounded_full().px(6).py(2).border_1().border_color(alpha(c.t.ansi1, .25)).bg(alpha(c.t.ansi1, .08))
        .text_color(c.t.ansi1).text_size(uiSize(c, 10)).font_medium().tooltip(f.error).child(icon("alert", 12))
        .child(f.steer ? "Steer failed" : "Not sent")
        .when(!f.historical, el => el.child(div().id("dismiss-" + f.id).cursor_pointer().tooltip("Dismiss").on_click((_, cx) => c.dismissFailure(cx)).child(icon("x", 12)))));
  }
  if (r.kind === "gap" && c.gapStatus?.get(r.id) === "loading") return v_flex().id(r.id).gap(6).py(8)
    .children([80, 60, 70].map(w => div().h(12).w(w + "%").bg(c.t.hover).rounded(5)));
  if (r.kind === "gap") return div().id(r.id).py(8).text_center().text_color(c.t.accent).cursor_pointer()
    .hover(s => s.bg(c.t.hover)).on_click((_e, cx) => c.fillGap(r, cx)).child(c.gapStatus?.has(r.id) ? "Couldn't load work. Click to retry." : "Load missing messages");
  if (r.kind === "group") return group(r, c);
  if (r.kind === "created") return h_flex().items_center().gap(8).py(6).text_size(uiSize(c, 12)).text_color(c.t.muted)
    .child(icon("messages-square", 14)).child(div().min_w(0).truncate().child("Created thread · " + r.title))
    .child(div().id(r.id).flex_none().cursor_pointer().text_color(c.t.accent)
      .on_click((_e, cx) => c.openSource(r.target, cx)).child("Open chat"));
  if (r.kind === "interrupt" || r.kind === "session" || r.kind === "fork") {
    const [glyph, label] = r.kind === "interrupt" ? ["circle-stop", "Run interrupted"]
      : r.kind === "session" ? ["eraser", "New session"] : ["git-fork", r.source ? "Forked from conversation" : "Conversation fork"];
    return h_flex().id(r.id).items_center().gap(8).py(6).text_size(uiSize(c, 12)).text_color(c.t.muted)
      .when(Boolean(r.source || r.target), e => e.tooltip(r.source ? "Open source conversation" : "Open fork").cursor_pointer().hover(s => s.text_color(c.t.foreground))
        .on_click((_e, cx) => c.openSource(r.source ?? r.target, cx)))
      .child(icon(glyph, 14)).child(label);
  }
  if (r.kind === "footer") return div().px(4).child(actions(r.answer, r.footer, c, { pinned: true }));
  if (r.kind === "activity") return activity(c);
  if (r.kind === "fold") return fold(r, c);
  if (r.kind === "working") return workingRow(r, c);
  if (r.kind === "changed") return changedCard(r.changed, c);
  if (r.kind === "switch") return switchRow(r, c);
  if (r.item.kind === "user") return user(r.item, c, r);
  return item(r.item, c, r.footer, r.slot, r.changed, r.suppressEmptyResponse);
}

// `slot`: an answer that ends its turn keeps its actions and footer in a row
// under it (inside the turn gap); otherwise they show over its last line on hover.
export function item(it, c, footer, slot = true, changed = null, suppressEmptyResponse = false) {
  switch (it.kind) {
    case "user": return user(it, c);
    case "assistant": return assistant(it, c, footer, slot, changed, suppressEmptyResponse);
    case "thinking": return thinking(it, c);
    case "tool": return it.shell ? shellCard(it, c) : tool(it, c);
    case "notice": return notice(it, c);
    case "custom": return custom(it, c);
    case "plan": return plan(it, c);
    case "proposed_plan": return c.planCards.view(it, c);
    case "mcp_sign_in": return c.mcpCards.view(it, c);
    case "secret_request": return c.secretCards.view(it, c);
    default: return div().text_color(c.t.dim).child(`(${it.kind})`);
  }
}

// Thumbnails of image files within 320 × 320 and 60 % of the column, never
// enlarged; a click enlarges. `sizes`: each file's pixel size from the host
// (protocol.md v3.7), so the row has its final height in its first frame.
// Without one (an older host), a 16:10 box. A file image() can't show
// (outside the app home) is a named chip.
function images(paths, sizes, owner, c) {
  if (!paths?.length) return null;
  const maxW = Math.min(320, c.colW * 0.6);
  return h_flex().gap(8).flex_wrap().children(paths.map((path, i) => {
    const size = sizes?.[i] ?? null;
    const k = size && Math.min(1, maxW / size.w, 320 / size.h);
    const [w, h] = (size ? [size.w * k, size.h * k] : [maxW, (maxW * 10) / 16]).map((v) => Math.max(1, Math.round(v)));
    return thumbnail(`img-${owner}-${i}`, { path, size }, w, h, c)
      ?? fileChip(`img-${owner}-${i}`, baseName(path), c.t).cursor_pointer().on_click((_e, cx) => c.enlarge(path, size, cx));
  }));
}

const copyErrors = new WeakMap();

function messageCopy(it, c, text, link = false) {
  const id = (link ? "link:" : "msg:") + it.id;
  const done = c.copied(id);
  const t = c.t;
  const click = (_e, cx) => {
    if (c.copied(id)) return;
    try {
      if (link) c.promptLink(it, cx);
      else c.copy(id, text, cx);
      copyErrors.delete(it);
    } catch {
      const error = { id };
      copyErrors.set(it, error);
      cx.notify();
      cx.timer.after(1000, cx => {
        if (copyErrors.get(it) === error) {
          copyErrors.delete(it);
          cx.notify();
        }
      });
    }
  };
  return h_flex().id(link ? `link-${it.id}` : `copy-${id}`).relative().h(24).w(24).items_center().justify_center().rounded(6)
    .tooltip(done ? "Copied" : link ? "Copy prompt link" : "Copy message").text_color(done ? t.accent : t.dim)
    .when(!done, e => e.cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground)).on_click(click))
    .child(icon(done ? "check" : link ? "corner-up-right" : "copy", 12))
    .when(copyErrors.get(it)?.id === id, e => e.child(div().absolute().bottom(26).w(110).rounded(6).px(6).py(4)
      .bg(t.surface).text_color(t.ansi1).text_size(uiSize(c, 12)).child("Failed to copy")));
}

function actions(it, footer, c, { align = "start", text, float = false, pinned = false } = {}) {
  const t = c.t;
  const on = it && (pinned || c.hover === it.id || c.messageFocus?.get(it.id)?.is_focused());
  const btn = (id, ic, tip, fn) => h_flex().id(id).h(24).w(24).items_center().justify_center().rounded(6).cursor_pointer()
    .text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(tip).on_click(fn).child(icon(ic, 12));
  const timestamp = it && tabular(div()).id(`ts-${it.id}`).line_height("16px").text_size(uiSize(c, 12)).text_color(t.dim)
    .tooltip([formatChatTimestampTooltip(it.ts, c.clock ?? c.appearance?.clock),
      footer?.model && c.modelName?.(footer.model), footer?.ms && duration(footer.ms),
      footer?.output && `${count(footer.input)} in · ${count(footer.output)} out`,
      footer?.cache && `${count(footer.cache)} cached`,
      footer?.cost != null && c.showCost !== false && money(footer.cost)].filter(Boolean).join("\n")).child(formatDayAwareTimestamp(it.ts, c.now + (c.clockOffset ?? 0), c.clock ?? c.appearance?.clock));
  const acts = it ? h_flex().id("actions-" + it.id).gap(it.kind === "assistant" ? 8 : 2).items_center()
    .when(float, e => e.max_w(c.colW * 0.2 - 8).flex_wrap().justify_end())
    .opacity(on ? 1 : 0).transition("opacity", { duration: c.appearance?.motion === false ? 0 : 200, easing: "ease-out" })
    .when(it.kind !== "assistant", e => e.child(timestamp))
    .when(on && it.kind === "user" && it.checkpoint != null && Boolean(c.rewind), (e) => e.child(c.rewindBusy ? div().id(`rewind-${it.id}`).w(24).opacity(.5).tooltip("Wait for this turn to finish before editing from here").child(icon("pencil", 13))
      : btn(`rewind-${it.id}`, "pencil", "Edit from here", (_e, cx) => c.rewind(it, cx))))
    .when(on && (it.kind !== "assistant" || Boolean(it.text?.trim())), (e) => e.child(messageCopy(it, c, text ?? it.text ?? ""))
      .when(it.kind === "user" && Boolean(c.promptLink), (x) => x.child(messageCopy(it, c, null, true)))
      .when(it.kind === "user" && (it.checkpoint == null || !c.rewind), (x) => x.child(btn(`edit-${it.id}`, "corner-up-right", "Edit and resend", (_e, cx) => c.editResend(it, cx))))
      .when(it.kind === "assistant" && Boolean(c.reply) && Boolean(it.text?.trim()), (x) => x.children(answerActions(it, c, btn))))
    .when(it.kind === "assistant", e => e.child(timestamp))
    : null;
  return h_flex().when(!float, e => e.h(SPACE.slot)).gap(8).items_center().when(align === "end", (e) => e.justify_end())
    .children(acts ? [acts] : []);
}

// An answer's Reply, and Quote selection while the clipboard holds a passage of it: on a Herdr whose TextView
// doesn't report its selection (selection.js has the toolbar where it does).
function answerActions(it, c, btn) {
  const out = [btn(`reply-${it.id}`, "reply", "Reply to this response", (_e, cx) => c.reply(it, cx))];
  if (c.forkAnswer && !it.streaming && !it.parent) out.unshift(btn(`fork-${it.id}`, "git-branch", "Fork from this response", (_e, cx) => c.forkAnswer(it, cx)));
  const cite = c.quotable?.(it);
  if (!cite) return out;
  const t = c.t;
  const long = cite.text.length > QUOTE_MAX;
  out.push(h_flex().id(`quote-${it.id}`).h(22).px(6).gap(5).items_center().rounded(6).text_size(uiSize(c, 11.5)).text_color(t.dim)
    .tooltip(long ? "Selection is too long to cite" : "Cite selection in composer")
    .when(!long, (e) => e.cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => c.quote(it, cx)))
    .when(long, (e) => e.opacity(0.5))
    .child(icon("quote", 12)).child(long ? "Shorten selection" : "Quote selection"));
  return out;
}

function hoverable(el, it, c) {
  c.messageOrder?.push(it.id);
  const handle = c.messageFocus?.get(it.id);
  if (handle) el = el.track_focus(handle).tab_stop(true);
  return el.id(`msg-${it.id}`).on_hover((h, cx) => c.setHover(it.id, h, cx));
}

const USER_FOLD_H = 176; // 11rem (T3 max-h-44)
const USER_FOLD_AT = 352; // 22rem (2x folded height)

function estimateUserHeight(text, maxW) {
  if (!text) return 0;
  const cols = Math.max(20, Math.floor(Math.max(200, maxW) / 7.8));
  let lines = 0;
  for (const para of text.split("\n")) lines += Math.max(1, Math.ceil(para.length / cols));
  return lines * SPACE.lineH;
}

function userBottomFade(bg) {
  return fade(bg, 0, 1, 1.75 * (globalThis.window?.rem_size?.() ?? 16)).absolute().left(0).right(0).bottom(0);
}

function sentImages(it, c, width, above, below) {
  const paths = it.imagePaths;
  const tile = (i, w, h) => {
    const path = paths[i], size = it.imageSizes?.[i];
    const scale = size && Math.max(w / size.w, h / size.h);
    const id = `img-${it.id}-${i}`;
    const thumb = thumbnail(id, { path, size }, scale ? size.w * scale : w, scale ? size.h * scale : h, c);
    return h_flex().w(w).h(h).flex_none().overflow_hidden().justify_center().items_center()
      .child(thumb ? thumb.rounded(0).border_0() : fileChip(id, baseName(path), c.t).max_w(w)
        .cursor_pointer().on_click((_e, cx) => c.enlarge(path, size, cx)));
  };
  const frame = corners(v_flex().gap(1).overflow_hidden().border_1().border_color(c.t.border).bg(c.t.border), paths.length === 1 ? 16 : 12, above, below);
  if (paths.length === 1) {
    const size = it.imageSizes?.[0] ?? { w: 320, h: 200 };
    const k = Math.min(1, (width - 2) / size.w, 192 / size.h);
    return frame.child(tile(0, size.w * k, size.h * k));
  }
  return frame.w(width).children(collageRows(paths.length, width - 2).map((row, i) =>
    h_flex().gap(1).children(row.map(([w, h], j) => paths.length === 3 && j === 1
      ? v_flex().gap(1).child(tile(1, w, h)).child(tile(2, w, h))
      : tile(i * 2 + j, w, h)))));
}

function sentFiles(it, c, width) {
  const key = `user-files:${it.id}`;
  const { visible, label } = fileList(it.files, c.expanded.has(key));
  return v_flex().items_end().gap(4).max_w(width)
    .child(userFileCards(visible, it.id, c.t, c.openAttachment, c.downloadAttachment).max_w(width).rounded(14).bg(c.t.raised))
    .when(Boolean(label), (e) => e.child(div().id(key).cursor_pointer().px(8).py(4).rounded(6)
      .text_size(uiSize(c, 12)).text_color(c.t.muted).hover((s) => s.bg(c.t.hover))
      .on_click((_e, cx) => { cx.stop_propagation(); c.toggle(key, cx); }).child(label)));
}

function user(it, c, row = { groupedWithPrevious: false, groupedWithNext: false }) {
  const t = c.t.message_foreground ? { ...c.t, foreground: c.t.message_foreground } : c.t;
  const env = unwrapHc(it.text);
  const from = it.from ?? env.from;
  const sent = env.from ? null : parseSent(it.text);
  const raw = env.from ? env.text : sent.parts.map((p) => (typeof p === "string" ? p : "")).join("");
  const { text, refs } = !env.from && !sent.reply && sent.parts.length === 1 ? sentSecrets(raw) : { text: raw, refs: [] };
  if (from) return report(it, from.normalize?.("NFC") ?? from, text, c); // an `hc send` report (external, or queued first)
  const tags = refs.map(({ name, path }, i) => {
    const id = `secret-ref-${it.id}-${i}`;
    return h_flex().id(id).items_center().gap(4).px(6).py(3).rounded(6).cursor_pointer()
      .bg(t.hover).text_color(t.foreground).tooltip(c.copied(id) ? "Copied" : "Copy secret reference")
      .on_click((_, cx) => c.copy(id, `[Secret ${name} saved securely to RAM file: ${path}]`, cx))
      .child(icon(c.copied(id) ? "check" : "key-round", 12)).child(name);
  });
  if (it.source === "external") tags.push(div().child("Sent externally"));
  else if (it.source === "extension") tags.push(div().child("from an extension"));
  if (it.steer && !row.sameSteer) tags.push(h_flex().id("steer-" + it.id).items_center().gap(4)
    .tooltip(it.promoted ? "Originally queued, then promoted to steer the active turn" : "Steered the active turn").child(icon("corner-up-right", 12)).child("Steer"));
  else if (!it.steer && it.source === "queued") tags.push(div().child("queued"));
  if (imageCount(it)) tags.push(h_flex().gap(4).items_center().child(icon("image", 11)).child(plural(it.images, "image")));
  const b = SPACE.bubble;
  const marks = c.find?.(it.id);
  const quoted = sent && (sent.reply || sent.parts.length > 1);
  const body = (key) => quoted ? quotedBody(it, sent, marks, c) : proseBox(c).child(prose(`md-${it.id}${key}`, userWhitespace(text || " "), null, c.openLink, c.openLinkMenu, marks, { ...c, t, surface: "user" }));
  const skills = skillsOf(it);
  // What the agent got for each skill opened, under the pills.
  const skillBody = skills.flatMap((s, i) => (s.body && c.expanded.has(skillKey(it, i))
    ? [div().pl(12).border_l_1().border_color(t.border).text_size(uiSize(c, 12.5)).line_height("19px").text_color(t.muted).child(prose(`skill-${it.id}-${i}`, s.body))]
    : []));
  // Skills: their pills, then the message: beside them when that is one short line,
  // else under them (as the bubble's own rows: a nested column sizes the text too narrow).
  const pills = () => h_flex().gap(6).flex_wrap().items_center().children(skills.map((s, i) => skillPill(it, s, i, c)));
  let content;
  if (!skills.length) content = text || quoted ? [body("")] : [];
  else if (!text) content = [pills(), ...skillBody];
  // One pill sits beside a short line; several wrap as a row of their own (beside the text, it can't size itself).
  else if (skills.length === 1 && !text.includes("\n") && text.length <= 80) content = [h_flex().gap(8).items_center().child(skillPill(it, skills[0], 0, c)).child(body("-i").flex_1().min_w(0)), ...skillBody];
  else content = [pills(), ...skillBody, body("-s")];
  const foldKey = `user-fold:${it.id}`;
  const maxBubbleW = c.colW * 0.80;
  const bg = messageSurface(t);
  const hasImages = Boolean(it.imagePaths?.length);
  const hasFiles = Boolean(it.files?.length);
  const hasBubble = Boolean(content.length || tags.length);
  const { groupedWithPrevious, groupedWithNext } = row;
  const measured = c.userBodyH?.(it.id) ?? 0;
  const est = content.length ? estimateUserHeight(text, maxBubbleW - 2 * b.x) : 0;
  const canFold = content.length > 0 && (measured > 0 ? measured : est) >= USER_FOLD_AT;
  const isExpanded = c.expanded.has(foldKey);
  const collapsed = canFold && !isExpanded;
  const bodyWrap = canFold
    ? v_flex().relative().w_full().min_w(0).gap(6)
      .when(collapsed, (e) => e.max_h(USER_FOLD_H).overflow_hidden())
      .child(v_flex().w_full().min_w(0).gap(6).children(content)
        .when(!collapsed && Boolean(c.measureUserBody), (e) => e.on_size_change((sz, cx) => c.measureUserBody(it.id, sz.height, cx))))
      .when(collapsed, (e) => e.child(userBottomFade(bg)))
    : null;
  const foldBtn = canFold
    ? h_flex().mt(2).justify_end()
      .child(h_flex().id(`user-fold-btn-${it.id}`).h(22).px(8).items_center().rounded(6).cursor_pointer()
        .text_size(uiSize(c, 12)).text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => { cx.stop_propagation(); c.toggle(foldKey, cx); })
        .child(isExpanded ? "Show less" : "Show full message"))
    : null;
  const bubble = corners(v_flex(), b.r, groupedWithPrevious || hasImages || hasFiles, groupedWithNext)
    .max_w(maxBubbleW).when(canFold, (e) => e.w(maxBubbleW)).gap(6).px(b.x).py(b.y).bg(bg).text_color(t.foreground)
    .when(tags.length > 0, (e) => e.child(h_flex().flex_wrap().gap(8).text_size(uiSize(c, 11)).text_color(t.dim).children(tags)))
    .children(bodyWrap ? [bodyWrap] : content)
    .children(foldBtn ? [foldBtn] : []);
  const stack = v_flex().items_end().gap(SPACE.grouped).max_w(maxBubbleW)
    .when(hasImages, (e) => e.child(sentImages(it, c, Math.min(320, maxBubbleW), groupedWithPrevious, hasFiles || hasBubble || groupedWithNext)))
    .when(hasFiles, (e) => e.child(sentFiles(it, c, maxBubbleW)))
    .when(hasBubble, (e) => e.child(bubble));
  const speakerHeading = withA11y(div().id(`spk-u-${it.id}`).w(0).h(0).overflow_hidden(), { role: "heading", level: 3, label: "You" });
  const float = groupedWithNext && c.colW >= 37 * (globalThis.window?.rem_size?.() ?? 16);
  const buttons = actions(it, null, c, { align: "end", text: typedText(it, raw), float });
  const layout = float
    ? h_flex().gap(8).items_center().justify_end().child(buttons).child(stack)
    : v_flex().items_end().gap(4).child(stack).child(div().pr(4).child(buttons));
  const bubbleRow = withA11y(hoverable(layout, it, c), { role: "article", label: "You" }).child(speakerHeading.absolute());
  const note = modelSwitchNote(it.modelSwitch, c, `ms-${it.id}`);
  return note ? v_flex().items_end().gap(4).child(bubbleRow).child(note) : bubbleRow;
}

// The key in `c.expanded` that opens a message's i-th skill.
const skillKey = (it, i) => `skill:${it.id}:${i}`;

// A skill a message ran: a tinted pill with its name. Its file shows on
// hover; a click shows what the agent got (when the agent says).
function skillPill(it, s, i, c) {
  const t = c.t;
  const key = skillKey(it, i);
  const open = c.expanded.has(key);
  const tip = [s.path ? s.path.replace(/^(\/(?:Users|home)\/[^/]+|[A-Za-z]:[\\/]Users[\\/][^\\/]+)/, "~") : `/${s.command}`, s.body ? (open ? "click to hide it" : "click to read it") : null].filter(Boolean).join(" · ");
  return h_flex().id(`skill-pill-${it.id}-${i}`).flex_none().h(22).px(7).gap(5).items_center().rounded(6)
    .bg(alpha(t.accent, 0.14)).text_color(t.accent).text_size(uiSize(c, 12)).font_medium().tooltip(tip)
    .when(Boolean(s.body), (e) => e.cursor_pointer().hover((x) => x.bg(alpha(t.accent, 0.22))).on_click((_e, cx) => c.toggle(key, cx)))
    .child(icon("book", 12)).child(s.name)
    .when(Boolean(s.body), (e) => e.child(icon(open ? "chevron-up" : "chevron-down", 10)));
}

// A message another agent sent with `hc send` (a subagent's report, `<hc from=…>`):
// left-aligned like the agent's side, a card headed "↩ from t7 review", the body as
// markdown, folded to its first lines when long (a click on the header or "Show all" opens it).
const REPORT_LINES = 10;
// A message that quotes or replies to answers (quote.js): the reply's card,
// then its text with each quote's card where its chip was.
export function quotedBody(it, sent, marks, c, w = c.colW * 0.80 - 2 * SPACE.bubble.x) {
  const kids = [];
  if (sent.reply) kids.push(quoteCard(`reply-card-${it.id}`, sent.reply, c.t, c.goTo, w, c.replyTitle?.(sent.reply.messageId), c.appearance?.prose?.size));
  sent.parts.forEach((p, i) => {
    if (p.context) return kids.push(contextCard(`context-${it.id}-${i}`, p.context, c.t));
    if (typeof p !== "string") return kids.push(quoteCard(`quote-card-${it.id}-${i}`, p.quote, c.t, c.goTo, w, "", c.appearance?.prose?.size));
    if (p.trim()) kids.push(proseBox(c).child(prose(`md-${it.id}-q${i}`, userWhitespace(p), null, null, null, marks, { t: c.t, surface: "user" })));
  });
  // Cards fill their width, so the bubble is as wide as a bubble gets.
  return v_flex().w(w).min_w(0).gap(6).children(kids);
}

function report(it, from, text, c) {
  const t = c.t;
  const lines = (text ?? "").split("\n");
  const long = lines.length > REPORT_LINES + 2 || (text ?? "").length > 1200;
  const open = !long || c.expanded.has(`report:${it.id}`);
  const shown = open ? text : lines.slice(0, REPORT_LINES).join("\n").slice(0, 1000).trimEnd() + "\n\n…";
  const marks = c.find?.(it.id);
  const body = shown || " ";
  // Its actions sit in the header (a click there doesn't fold the card): no row under it.
  const acts = h_flex().id(`report-acts-${it.id}`).flex_none().on_click((_e, cx) => cx.stop_propagation()).child(actions(it, null, c, { text }));
  return hoverable(v_flex(), it, c)
    .child(v_flex().id(`report-${it.id}`).w_full().rounded(10).border_1().border_color(t.border).bg(t.surface).overflow_hidden()
      .child(h_flex().id(`report-head-${it.id}`).h(30).px(10).gap(7).items_center().text_size(uiSize(c, 12)).text_color(t.muted)
        .when(long, (e) => e.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => c.toggle(`report:${it.id}`, cx)))
        .child(icon("corner-up-right", 12).text_color(t.dim))
        .child(div().flex_none().child("from"))
        .child(div().flex_1().min_w(0).truncate().font_medium().text_color(t.foreground).child(from))
        .child(acts)
        .when(long, (e) => e.child(h_flex().flex_none().gap(4).items_center().text_size(uiSize(c, 11.5)).text_color(t.dim)
          .child(open ? "Fold" : plural(lines.length, "line")).child(icon(open ? "chevron-up" : "chevron-down", 11)))))
      .child(div().border_t_1().border_color(c.line).px(12).py(8).text_size(uiSize(c, 13.5)).line_height("20px")
        .child(prose(`rp-${it.id}-${open ? 1 : 0}`, body, null, c.openLink, c.openLinkMenu, marks, { ...c, t })))
      .when(long && !open, (e) => e.child(div().id(`report-more-${it.id}`).px(12).pb(8).text_size(uiSize(c, 11.5)).text_color(t.accent).cursor_pointer()
        .on_click((_e, cx) => c.toggle(`report:${it.id}`, cx)).child("Show all"))));
}

// `slot`: the actions and footer in a row under the answer (it ends its turn:
// the row sits inside the turn gap); else, on hover, over its last line's end.
function assistant(it, c, footer, slot, changed, suppressEmptyResponse) {
  const t = c.t;
  const over = !slot && !it.streaming && (c.hover === it.id || c.messageFocus?.get(it.id)?.is_focused());
  const stopped = it.interrupted || it.stopReason === "interrupted" || it.stopReason === "aborted";
  const empty = !it.text?.trim() && !it.streaming && !suppressEmptyResponse && !it.suppressEmptyResponse && !stopped && !it.error
    && !changed && !it.toolCalls?.length && !it.blocks?.length && (!it.stopReason || it.stopReason === "stop");
  const speaker = c.agentName || "Assistant";
  const speakerHeading = withA11y(div().id(`spk-a-${it.id}`).w(0).h(0).overflow_hidden(), { role: "heading", level: 3, label: speaker });
  return withA11y(hoverable(v_flex().relative().px(4).py(2).gap(SPACE.slotGap), it, c), { role: "article", label: speaker })
    .child(speakerHeading.absolute())
    .when(Boolean(it.autonomous), (e) => e.child(h_flex().gap(5).items_center().text_size(uiSize(c, 11)).text_color(t.dim).child(icon("rotate", 11)).child("on its own")))
    .when(Boolean(it.text?.trim()), (e) => e.child(proseBox(c).text_color(c.appearance?.contrast ? t.foreground : alpha(t.foreground, 0.9)).child(blocks(it, c))))
    .when(empty, e => e.child(div().text_size(uiSize(c, 14)).italic().text_color(t.muted).child("(empty response)")))
    .when(stopped, e => e.child(h_flex().child(div().rounded(99).border_1().border_color(alpha(t.border, 0.7))
      .px(6).py(2).font_family(c.mono).text_size(uiSize(c, 10)).text_color(t.muted).child(it.stopReason === "aborted" ? "Stopped" : "Interrupted"))))
    .when(it.stopReason === "length", (e) => e.child(div().text_size(uiSize(c, 11.5)).text_color(t.blocked).child("Stopped at the length limit")))
    .when(it.stopReason !== "aborted" && (Boolean(it.error) || it.stopReason === "error"), (e) => e.child(h_flex().gap(6).items_center().text_size(uiSize(c, 12)).text_color(t.ansi1)
      .child(icon("alert", 12)).child(div().min_w(0).flex_1().child(it.error ?? "The model returned an error"))))
    .when(Boolean(changed), (e) => e.child(changedCard(changed, c)))
    .when(slot && !it.streaming, (e) => e.child(actions(it, footer, c)))
    .when(over, (e) => e.child(h_flex().absolute().right(0).bottom(0).pl(4).rounded(8).bg(t.background).child(actions(it, null, c))));
}

// Work rows, as t3code draws them: flat 24 px lines, a muted 16 px icon in a
// 24 px slot, one truncated 14 px label, no success mark, and no spinner: the
// step at work shimmers its label instead.
const WORK_H = 24;
const ROW_H = 28; // a standalone work row: 24 px plus 2 px above and below
function workIcon(name, c, color) {
  return h_flex().size(24).flex_none().items_center().justify_center()
    .child(icon(name, uiSize(c, 16)).text_color(color ?? c.t.dim).opacity(color ? 1 : 0.7));
}
function shine(el, on, c, id, text) {
  if (c.appearance?.motion === false || !on || !text || !c.shineLabels || c.shineLabels.has(id)) return el;
  const ink = c.t.foreground, muted = c.t.muted;
  c.shineLabels.set(id, { text, ink, muted, key: JSON.stringify([text, ink, muted]) });
  return c.shineViews?.get(id)?.entity ?? el;
}
function workButton(el, id, c) {
  c.workOrder.push(id);
  const handle = c.workFocus.get(id);
  const pointer = c.workPointer ?? {};
  el = el.rounded(6).hover(s => s.bg(c.t.hover))
    .on_mouse_down("left", (e) => { pointer.press = { id, start: e.position }; })
    .on_mouse_move(e => {
      const p = pointer.press;
      if (p?.id === id && e.pressed_button && p.start &&
          Math.hypot(e.position.x - p.start.x, e.position.y - p.start.y) > 4 * uiScale()) p.dragged = true;
    }).on_hover((h, cx) => c.setHover(`w:${id}`, h, cx))
    .on_click((_e, cx) => {
      const p = pointer.press;
      pointer.press = null;
      if (p && (p.id !== id || p.dragged)) return;
      handle?.focus();
      c.toggle(id, cx);
    });
  if (!handle) return el;
  el = el.track_focus(handle).tab_stop(true).key_context("HerdrChatWork")
    .focus((s) => s.bg(c.t.hover).border_1().border_color(alpha(c.t.accent, 0.7)));
  for (const action of ["toggle", "leave", "prev", "next", "first", "last"]) {
    el = el.on_action(`herdrchat_work_${action}`, (_e, cx) => c.workKey(id, action, cx));
  }
  return el;
}

function chevron(id, open, c, size) {
  const start = c.chevrons?.get(id);
  if (!start || !kit.PathBuilder || !globalThis.window?.paint_path) return icon(open ? "chevron-down" : "chevron-right", size);
  const progress = 1 - (1 - Math.min(1, (Date.now() - start) / 200)) ** 3;
  const angle = (open ? progress : 1 - progress) * Math.PI / 2;
  const point = (x, y) => [size * (.5 + x * Math.cos(angle) - y * Math.sin(angle)), size * (.5 + x * Math.sin(angle) + y * Math.cos(angle))];
  const path = kit.PathBuilder.stroke(size / 12).add_polygon([point(-.125, .25), point(.125, 0), point(-.125, -.25)], false).build();
  return globalThis.window.paint_path(path, c.t.dim).size(size);
}

function workTail(id, ts, c, open, persistent = false) {
  const active = persistent || c.hover === `w:${id}` || c.workFocus.get(id)?.is_focused();
  let tail = h_flex().flex_1().gap(6).items_center().justify_end();
  if (active && ts) {
    const full = formatChatTimestampTooltip(ts, c.clock ?? c.appearance?.clock);
    const short = formatDayAwareTimestamp(ts, c.now + (c.clockOffset ?? 0), c.clock ?? c.appearance?.clock);
    tail = tail.child(tabular(div()).id(`when-${id}`).flex_none().text_size(uiSize(c, 12)).text_color(c.t.dim).tooltip(full).child(short));
  }
  if (open != null) tail = tail.child(chevron(id, open, c, 12).text_color(c.t.dim).opacity(active || open || c.chevrons?.has(id) ? 0.7 : 0));
  return tail;
}

const oneLine = (s) => String(s ?? "").replace(/\s+/g, " ").trim();

function thoughtPreview(text, c) {
  const paras = String(text).split(/\n\s*\n/).map((p) => p.replace(/[*_`#>]/g, "").replace(/\s+/g, " ").trim()).filter(Boolean);
  const last = paras.at(-1) ?? "";
  const perLine = Math.max(20, Math.floor(((c.colW ?? 700) - 30) / 7.2));
  const max = perLine * 4;
  return last.length > max ? last.slice(0, max - 1).replace(/\s+\S*$/, "") + "…" : last;
}

function workTime(total) {
  if (total < 60) return `${total}s`;
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor(total / 60) % 60;
  const seconds = total % 60;
  if (!hours) return `${minutes}m ${seconds}s`;
  if (minutes) return `${hours}h ${minutes}m ${seconds}s`;
  return seconds ? `${hours}h ${seconds}s` : `${hours}h`;
}

function fold(r, c) {
  const t = c.t;
  const time = !r.ms ? null : r.ms < 1000 ? Math.round(r.ms) + "ms" : r.ms < 10000 ? Math.round(r.ms / 100) / 10 + "s" : workTime(Math.round(r.ms / 1000));
  const label = r.whole ? "All work" + (time ? " · " + time : "") : r.cut ? "Cut off by a steer" : r.continued && !r.stopped ? time ? "Continued for " + time : "Continued" : r.stopped ? (time ? `You stopped after ${time}` : "You stopped this response") : time ? `Worked for ${time}` : "Worked";
  // t3code: the divider, then 6 px before what follows (MessagesTimeline.tsx pb-1.5).
  return div().pb(6).child(div().pt(4).pb(8).border_b_1().border_color(alpha(t.border, 0.6))
    .child(workButton(h_flex().id(r.id).h(WORK_H).px(4).gap(4).items_center().cursor_pointer().text_size(uiSize(c, 14)).text_color(t.muted)
      .hover((s) => s.text_color(t.foreground))
      .child(tabular(div()).flex_none().child(label))
      .child(chevron(r.id, r.open, c, 14).flex_none()), r.id, c)));
}

function workingRow(r, c) {
  const t = c.t;
  const action = r.compacting ? "Compacting" : "Working";
  const text = r.since == null ? action + "…" : action + " for " + workTime(secsSince(r.since, c));
  const agents = r.agents ?? [];
  const open = c.expanded.has("active-agents");
  const head = tabular(h_flex()).h(WORK_H).px(4).gap(6).items_center().text_size(uiSize(c, 14)).text_color(t.muted)
    .when(r.compacting, e => e.child(icon("minimize-2", 14)))
    .child(shine(div().child(text), r.compacting || !r.since, c, "timer", text))
    .when(agents.length > 0, e => workButton(e.id("active-agents").cursor_pointer()
      .child("· " + plural(agents.length, "active agent")).child(icon(open ? "chevron-down" : "chevron-right", 14)), "active-agents", c));
  // t3code: the divider, then 6 px before what follows (MessagesTimeline.tsx pb-1.5).
  return div().pb(6).child(div().pt(4).pb(8).border_b_1().border_color(alpha(t.border, 0.6))
    .child(v_flex().child(head).children(open ? agents.map(a => div().id("live-" + a.id).pl(20).py(3).truncate()
      .text_size(uiSize(c, 13)).cursor_pointer().text_color(t.muted).hover(s => s.text_color(t.foreground))
      .on_click((_, cx) => c.openAgent(a.id, cx)).child(a.detail.description || a.title || "Subagent")) : [])));
}

export function thinking(it, c) {
  const t = c.t;
  const open = c.expanded.has(it.id);
  const text = oneLine(it.text);
  let label = it.streaming ? "Thinking" : "Thought";
  if (!open && !it.streaming) {
    if (text) label = clampLines(TextView.markdown(`th-row-${it.id}`, it.text), 1, () => text);
    else if (it.interrupted) label = "Stopped thinking";
    else if (it.durationMs != null) label = `Thought for ${duration(Math.max(1000, it.durationMs)).replace(/\.\d+s$/, "s")}`;
  }
  if (!open && it.streaming && text) {
    const latest = it.text.trim().split(/\n\s*\n/).at(-1);
    return workButton(v_flex().id(`think-${it.id}`).cursor_pointer()
      .child(h_flex().items_start().gap(6).text_size(uiSize(c, 14)).line_height("22.75px")
        .child(div().pt(0).child(workIcon("brain", c)))
        .child(div().flex_1().min_w(0).text_color(t.muted).child(clampLines(TextView.markdown(`th-live-${it.id}`, latest), 4, () => thoughtPreview(it.text, c)))))
      .child(h_flex().h(WORK_H).pl(30).items_center().text_size(uiSize(c, 14))
        .child(shine(div().flex_none().text_color(t.muted).child("Thinking"), true, c, it.id, "Thinking"))), it.id, c);
  }
  return v_flex()
    .child(workButton(h_flex().id(`think-${it.id}`).min_h(ROW_H).gap(6).items_center().cursor_pointer().text_size(uiSize(c, 14))
      .child(workIcon("brain", c))
      .child(shine(tabular(div()).min_w(0).truncate().text_color(t.muted).child(label), it.streaming, c, it.id, label))
      .when(Boolean(it.interrupted && text), (e) => e.child(div().flex_none().text_size(uiSize(c, 11.5)).text_color(t.dim).child("Stopped")))
      .child(workTail(it.id, it.ts, c, text ? open : null)), it.id, c))
    .when(open && Boolean(text), (e) => e.child(div().ml(30).mb(6).text_size(uiSize(c, 13)).line_height("20px")
      .id(`th-scroll-${it.id}`).max_h(384).overflow_y_scroll()
      .text_color(t.foreground).child(prose(`th-${it.id}`, it.text || " ", null, null, null, null, { t }))));
}

const TOOL_ICON = { bash: "terminal", read: "eye", edit: "square-pen", write: "square-pen", search: "search", web: "globe", agent: "bot" };
const VERB = { read: "Read", edit: "Edit", write: "Write" };

export function statusIcon(status, t, size = 13) {
  if (status === "running" || status === "pending") return spinner(size - 1, t.working);
  if (status === "error") return icon("x", size).text_color(t.ansi1);
  if (status === "declined") return icon("ban", size - 1).text_color(t.blocked);
  return icon("check", size).text_color(t.ansi2);
}

function chip(text, color, t) {
  return div().flex_none().h(18).px(6).rounded(6).flex().items_center().text_size(11).text_color(color).bg(alpha(color, 0.13)).child(text);
}

// The line a file tool opens at: read's offset, the edit's first hunk.
export function lineOf(d) {
  if (d.type === "read") return d.offset ?? 1;
  if (d.type === "edit") return d.diffLines?.find((l) => l.new != null && l.kind !== "hunk")?.new ?? Number(/@@ -\d+(?:,\d+)? \+(\d+)/.exec(d.diff ?? "")?.[1] ?? 1);
  return 1;
}

// The suffix after a file tool's path (a Read range `:10-40`, a multi-file `(+2)`).
function fileToolRest(it, d, cwd) {
  const afterVerb = (it.title ?? "").replace(/^\S+\s+/, "");
  const shown = shortPath(d.path, cwd);
  const rest = afterVerb.startsWith(shown) ? afterVerb.slice(shown.length)
    : afterVerb.startsWith(String(d.path)) ? afterVerb.slice(String(d.path).length)
    : "";
  return rest.trim();
}

// A tool's one-line title, detail-aware: "$ cmd", "Read <path link> :10-40",
// "mcp server · tool". `it`: a tool item, or a permission dialog's `tool`.
export function toolTitle(it, d, c) {
  const t = c.t;
  if (VERB[d.type] && d.path) {
    const rest = fileToolRest(it, d, c.cwd);
    const shown = shortPath(d.path, c.cwd);
    return h_flex().flex_1().min_w(0).gap(6).items_center()
      .child(div().flex_none().text_size(uiSize(c, 12.5)).text_color(t.muted).child(VERB[d.type]))
      .child(div().id(`path-${it.id}`).min_w(0).truncate().font_family(c.mono).text_size(uiSize(c, 12.5)).text_color(t.foreground).cursor_pointer()
        .hover((s) => s.text_color(t.accent).text_decoration_1()).tooltip(`Open ${shown}`)
        .on_click((_e, cx) => { cx.stop_propagation(); c.openFile(d.path, lineOf(d), cx); })
        .when(Boolean(c.openFileMenu), (e) => e.on_mouse_down("right", (ev, cx) => c.openFileMenu(`path-${it.id}`, ev, {
          path: d.path, line: lineOf(d),
        }, cx)))
        .child(shown))
      .when(Boolean(rest), (e) => e.child(div().flex_none().font_family(c.mono).text_size(uiSize(c, 12)).text_color(t.dim).child(rest)));
  } else {
    return div().flex_1().min_w(0).truncate().font_family(c.mono).text_size(uiSize(c, 12.5)).text_color(t.foreground).child(it.title || it.name);
  }
}

function proseBox(c) {
  const style = c.appearance?.prose;
  return font(div(), style, 14).line_height(String((style?.size ?? 14) * 1.625) + "px");
}

export function toolIcon(d, name) {
  if (Object.hasOwn(TOOL_ICON, d?.type)) return TOOL_ICON[d.type];
  const key = String(d?.tool || name || d?.type || "").toLowerCase().replace(/[-_ ]/g, "");
  if (/pullrequest|gitreview|reviewpr|^pr$/.test(key)) return "git-pull-request";
  if (/screenshot|computeruse|desktop|openapp|browser|playwright/.test(key)) return "browser";
  if (/android|iossimulator|device|smartphone|mobile/.test(key)) return "smartphone";
  if (/jsrepl|javascriptrepl|runcode|evaluatecode/.test(key)) return "code";
  if (/createthread|threadcreate|^t3code/.test(key)) return "t3-code";
  if (/^check$|^success$|^completed$/.test(key)) return "check";
  if (/^error$|^failed$/.test(key)) return "alert";
  if (/^cancel|^stop$|^decline/.test(key)) return "x";
  if (/backgroundtask|notification|^trigger/.test(key)) return "zap";
  if (/build|compile|dynamictool|^update$/.test(key)) return "hammer";
  if (/thinking|reasoning/.test(key)) return "brain";
  if (/database|sql|server/.test(key)) return "cpu";
  if (/web|fetch/.test(key)) return "globe";
  if (/todo|plan/.test(key)) return "list-todo";
  if (/^ask|message/.test(key)) return "message-circle";
  if (/agent|task/.test(key)) return "bot";
  if (/bash|shell|terminal|execcommand/.test(key)) return "terminal";
  if (/grep|find|search|glob/.test(key)) return "search";
  if (/edit|write|patch/.test(key)) return "square-pen";
  if (/read|view|inspect/.test(key)) return "eye";
  if (/image|photo/.test(key)) return "image";
  if (/gitbranch|checkout/.test(key)) return "git-branch";
  if (/commit/.test(key)) return "git-commit";
  if (/folder|directory/.test(key)) return "folder";
  if (/permission|approval/.test(key)) return "shield";
  return d?.server || /^mcp/.test(key) ? "plug" : "wrench";
}

export function tool(it, c) {
  const t = c.t;
  const d = it.detail ?? { type: "generic", tool: it.name };
  if (d.type === "agent") return agentCard(it, d, c);
  const added = d.added ?? null, removed = d.removed ?? null;
  const running = it.status === "running" || it.status === "pending";
  const details = running || Boolean(oneLine(it.output) || it.outputTruncated || it.result || it.images?.length ||
    d.diffLines?.length || d.diff || d.command || d.bytes != null || !/^(?:\{\s*\}|\[\s*\]|null)?$/.test(oneLine(it.args)));
  const failed = it.status === "error";
  const isFileTool = Boolean(VERB[d.type] && d.path);
  const fileShown = isFileTool ? shortPath(d.path, c.cwd) : "";
  const fileRest = isFileTool ? fileToolRest(it, d, c.cwd) : "";
  const label = running && d.type === "bash" && program(d.command) ? `Running ${program(d.command)}`
    : d.type === "bash" ? oneLine(d.command ?? String(it.title ?? "").replace(/^\$\s*/, "")) || it.name
    : isFileTool ? `${VERB[d.type]} ${fileShown}${fileRest}` : oneLine(it.title) || it.name;
  const measured = c.toolWidths?.get(it.id);
  const clipped = !details && (measured?.text === label && measured.natural && measured.room
    ? measured.natural > measured.room + 1 : Array.from(label || "").length * uiSize(c, 7) > (c.colW ?? 640) - 74);
  const measure = part => (size, cx) => {
    if (!c.toolWidths) return;
    const old = c.toolWidths.get(it.id);
    const width = size.width / uiScale();
    if (old?.text === label && old[part] === width) return;
    c.toolWidths.set(it.id, { ...(old?.text === label ? old : {}), text: label, [part]: width });
    cx.notify();
  };
  const expandable = details || clipped || failed;
  const open = expandable && c.expanded.has(it.id);
  const failure = failed ? [it.output, it.result, it.error].filter(Boolean).join("\n") || label : "";
  const limited = /rate.limit|quota (?:exceeded|exhausted)|billing[_ ]hard[_ ]limit|credit balance is too low|usage limit|too many requests|resource_exhausted|insufficient_quota|(?:http|status)\s*429/i.test(failure);
  const workspace = /(?:working directory|workspace|worktree).{0,60}(?:does not exist|not found|unavailable|failed to (?:prepare|create))|failed to prepare (?:the )?(?:workspace|worktree)/i.test(failure);
  const auth = /unauthenticated|authentication (?:required|failed)|account verification|verify your account|invalid[_ -]api[_ -]key|invalid_grant|authentication_error|invalid authentication credentials|(?:http|status)\s*401|sign in again|token (?:has )?expired/i.test(failure);
  const severe = failed && (auth || limited || workspace);
  const severityInk = limited ? t.blocked ?? t.ansi3 : t.ansi1;
  const reset = c.limitStop?.resetAt;
  const showReset = limited && reset > c.now && Math.abs(c.limitStop.stoppedAt - (it.ts + (it.durationMs ?? 0))) < 60000;
  const warning = showReset ? "Usage limit reached. Retry after " + upcoming(reset, c.now) + "." : "Usage limit reached";
  const qaPreview = !open ? questionAnswerPreview(it) : null;
  const titleEl = isFileTool
    ? h_flex().min_w(0).gap(4).items_center()
      .when(!details && !!c.toolWidths, e => e.flex_1().relative().on_size_change(measure("room"))
        .child(h_flex().absolute().left(0).top(0).gap(4).opacity(0).whitespace_nowrap().on_size_change(measure("natural"))
          .child(VERB[d.type]).child(div().font_family(c.mono).child(fileShown))
          .when(Boolean(fileRest), x => x.child(div().font_family(c.mono).text_size(uiSize(c, 12)).child(fileRest)))))
      .text_color(severe ? severityInk : t.muted)
      .child(div().flex_none().child(VERB[d.type]))
      .child(div().id(`tool-path-${it.id}`).min_w(0).truncate().cursor_pointer()
        .hover((s) => s.text_color(t.accent).text_decoration_1()).tooltip(`Open ${fileShown}`)
        .on_click((_e, cx) => { cx.stop_propagation(); c.openFile?.(d.path, lineOf(d), cx); })
        .when(Boolean(c.openFileMenu), (e) => e.on_mouse_down("right", (ev, cx) => c.openFileMenu(`tool-path-${it.id}`, ev, {
          path: d.path, line: lineOf(d),
        }, cx)))
        .child(fileShown))
      .when(Boolean(fileRest), (e) => e.child(div().flex_none().font_family(c.mono).text_size(uiSize(c, 12)).text_color(t.dim).child(fileRest)))
    : div().min_w(0).truncate().text_color(severe ? severityInk : t.muted).tooltip(d.command || label).child(label)
      .when(!details && !!c.toolWidths, e => e.flex_1().relative().on_size_change(measure("room"))
        .child(div().absolute().left(0).top(0).opacity(0).whitespace_nowrap().on_size_change(measure("natural")).child(label)));
  const art = artwork(it, c);
  const logo = art && homeRel(art.path, appHome());
  const glyph = it.art?.kind ? "browser" : toolIcon(d, it.name);
  const marker = severe ? workIcon("alert", c, severityInk)
    : logo ? h_flex().size(24).flex_none().items_center().justify_center()
      .child(image(logo).size(uiSize(c, art.size)).rounded(2).opacity(running ? 1 : 0.7))
    : workIcon(glyph, c, failed ? alpha(t.ansi1, 0.4) : it.status === "declined" ? alpha(t.blocked, 0.7) : null);
  const head = h_flex().id(`tool-${it.id}`).min_h(ROW_H).gap(6).items_center().text_size(uiSize(c, 14))
    .when(expandable, e => workButton(e.cursor_pointer(), it.id, c))
    .when(!expandable, e => e.on_hover((h, cx) => c.setHover(`w:${it.id}`, h, cx)))
    .when(Boolean(d.path && c.openFileMenu), (e) => e.on_mouse_down("right", (ev, cx) => c.openFileMenu(`tool-${it.id}`, ev, { path: d.path, line: lineOf(d) }, cx)))
    .child(marker)
    .child(limited ? div().min_w(0).font_medium().text_color(severityInk).child(warning)
      : shine(titleEl, running && !isFileTool, c, it.id, label))
    .when(Boolean(logo && failed && !severe), e => e.child(icon("x", 12).flex_none().text_color(alpha(t.ansi1, 0.4))))
    .when(Boolean(qaPreview), (e) => e.child(div().min_w(0).truncate().text_size(uiSize(c, 12.5)).text_color(t.foreground).child(`· ${qaPreview}`)))
    .when((open || !details) && d.type === "edit" && (added != null || removed != null), (e) => e.child(h_flex().flex_none().gap(6).font_family(c.mono).text_size(uiSize(c, 12))
      .child(tabular(div()).text_color(t.diffAdd ?? t.ansi2).child(`+${compactCount(added ?? 0)}`)).child(tabular(div()).text_color(t.diffDelete ?? t.ansi1).child(`-${compactCount(removed ?? 0)}`))))
    .when(d.type === "bash" && d.exitCode != null && d.exitCode !== 0, (e) => e.child(div().flex_none().text_size(uiSize(c, 12)).text_color(t.ansi1).child(`exit ${d.exitCode}`)))
    .when(it.status === "declined", (e) => e.child(div().flex_none().text_size(uiSize(c, 12)).text_color(t.blocked).child("Declined")))
    .child(workTail(it.id, it.ts, c, expandable ? open : null, severe));
  const body = open && !details ? div().text_size(uiSize(c, 14)).text_color(t.muted).child(label) : open ? toolBodyView(it.result && !it.output ? { ...it, output: String(it.result) } : it, d, c, lineOf) : null;
  return v_flex()
    .child(head)
    .when(open && failed, el => el.child(h_flex().ml(30).gap(8).items_center().text_size(uiSize(c, 12))
      .when(!limited, el => el.child(div().text_color(severe ? severityInk : t.muted).child(auth ? "Check account access" : workspace ? "Check the working directory" : "Tool failed")))
      .child(div().id("copy-failure-" + it.id).cursor_pointer().text_color(t.accent)
        .on_click((_, cx) => c.copy("failure-" + it.id, String(it.output || it.result || it.error || label), cx))
        .child(c.copied?.("failure-" + it.id) ? "Copied" : "Copy error"))
      .when(Boolean((auth || limited) && c.recoverAccount), e => e.child(div().id("account-settings-" + it.id).cursor_pointer()
        .text_color(t.accent).child("Provider settings").on_click((_, cx) => c.recoverAccount(cx))))
      .when(Boolean(d.command && c.canRetry && !auth && !limited), e => e.child(div().id("retry-command-" + it.id).cursor_pointer().text_color(t.accent)
        .tooltip("Review before running again").on_click((_, cx) => c.retryCommand(d.command, cx)).child("Retry…")))
      .when(Boolean(d.command), e => e.child(div().id("revise-command-" + it.id).cursor_pointer().text_color(t.accent)
        .on_click((_, cx) => c.reviseCommand(d.command, cx)).child("Edit command")))))
    .children(body ? [div().ml(30).mt(2).mb(6).child(body)] : [])
    .children(it.images?.length ? [div().ml(30).pb(6).child(images(it.images, it.imageSizes, it.id, c))] : []);
}

// A bash command in full, syntax-highlighted (a tool card's body, a permission card's command).
export function commandLine(command, c) {
  return shellCommandBlock(command, c);
}

// A work group: one summary row; open, its cards (6 px apart). The running
// group shows its live card; a finished one is closed unless it failed.
function group(r, c) {
  const t = c.t;
  const s = groupSummary(r.items);
  const open = c.groupOpen(r.id) ?? false;
  const cards = groupCards(r, open, c.children);
  const members = open || !c.foreground ? cards : r.items.filter(it => cards.includes(it) || c.foreground[it.toolCallId]);
  // As t3code's group header: the kind's icon and the summary, no chevron; the
  // step at work (shown while closed) shimmers on its own row.
  const renderMember = m => m.taskResult ? notice(m, c) : m.kind === "thinking" ? thinking(m, c) : tool(m, c);
  const kinds = new Set(r.items.map(x => x.taskResult ? "terminal" : x.kind === "thinking" ? "brain" : x.art?.kind ? "browser" : toolIcon(x.detail, x.name)));
  const kindIcon = kinds.size === 1 ? [...kinds][0] : "hammer";
  const head = workButton(h_flex().id(`grp-${r.id}`).h(ROW_H).gap(6).items_center().cursor_pointer()
    .text_size(uiSize(c, 14)).text_color(t.muted).hover((x) => x.text_color(t.foreground)), r.id, c)
    .child(workIcon(kindIcon, c, s.failed ? alpha(t.ansi1, 0.6) : null))
    .child(div().min_w(0).truncate().child(s.text))
    .child(workTail(r.id, r.items[0]?.ts, c));
  const body = !members.length ? null
    : open && c.workScroll
      ? c.workScroll.render(r.id, members, renderMember, c)
      : v_flex().id(`grp-cards-${r.id}`).flex_none().pl(16)
          .children(members.map(renderMember));
  const collapsedImgs = !open ? r.items.flatMap((m) => (m.images ?? []).map((p, idx) => ({ p, sz: m.imageSizes?.[idx] ?? null }))) : [];
  return v_flex()
    .child(head)
    .children(body ? [body] : [])
    .when(collapsedImgs.length > 0, (e) => e.child(div().ml(16).pb(6).child(images(collapsedImgs.map((x) => x.p), collapsedImgs.map((x) => x.sz), `grp-${r.id}`, c))));
}

// While Pi works: what it's doing now, at the bottom of the timeline.
function activity(c) {
  const t = c.t;
  const a = c.activity;
  if (!a) return div();
  return h_flex().h(ROW_H).gap(6).items_center().text_size(uiSize(c, 14)).text_color(t.muted)
    .child(a.waiting ? workIcon("alert", c, t.blocked) : a.starting
      ? h_flex().size(24).flex_none().items_center().justify_center().child(providerIcon(c.provider, uiSize(c, 16)))
      : workIcon(a.bot ? "bot" : "brain", c))
    .child(shine(div().min_w(0).truncate().child(a.text), !a.waiting, c, "activity", a.text));
}

export function workflowRows(members, id, c) {
  const t = c.t;
  return (members ?? []).map(m => {
    const key = "workflow-" + id + "-" + m.index + "-" + m.attempt;
    const open = c.expanded.has(key);
    return v_flex().id(key).pl(18).gap(4).text_size(uiSize(c, 12))
      .child(h_flex().items_center().gap(6).text_color(t.muted)
        .when(Boolean(m.result), e => e.cursor_pointer().hover(s => s.text_color(t.foreground)).on_click((_, cx) => c.toggle(key, cx))
          .child(icon(open ? "chevron-down" : "chevron-right", 12)))
        .child(div().flex_1().truncate().child([m.phase, m.label, m.attempt > 1 ? "Attempt " + m.attempt : ""].filter(Boolean).join(" · ")))
        .child(div().text_color(m.state === "Failed" ? t.ansi1 : t.muted).child(m.state)))
      .when(open && Boolean(m.result), e => e.child(div().pl(18).text_color(t.foreground).child(m.result)));
  });
}

function notice(it, c) {
  const t = c.t;
  if (it.delivery) return rowBody({ kind: "failedDelivery", failed: { ...it.delivery, id: it.id, error: it.text, historical: true } }, c);
  if (it.taskResult) {
    const { item, status, exitCode } = it.taskResult;
    return v_flex().gap(4).child(h_flex().id("result-" + it.id).gap(6).items_center().text_size(uiSize(c, 13)).text_color(t.muted)
      .when(!!item, e => e.cursor_pointer().hover(s => s.text_color(t.foreground)).on_click((_, cx) => c.openAgent(item, cx)))
      .child(icon(status === "Failed" ? "alert" : status === "Stopped" ? "square" : status === "Ended" ? "info" : "check", 14))
      .child(div().min_w(0).flex_1().truncate().tooltip(it.text).child(it.text)).child(div().flex_none().text_color(status === "Failed" ? t.ansi1 : t.muted).child(status + (exitCode != null ? " · exit " + exitCode : "")))
      .child(tabular(div()).flex_none().text_size(uiSize(c, 11)).child(formatDayAwareTimestamp(it.ts, c.now + (c.clockOffset ?? 0), c.clock ?? c.appearance?.clock)))).children(workflowRows(it.taskResult.members, it.id, c));
  }
  if (it.source === "compaction") {
    const m = it.compaction;
    const count = n => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    const label = m?.outcome === "done" && m.before != null
      ? "Context compacted · " + count(m.before) + (m.after == null ? " tokens before" : " → " + count(m.after) + " tokens") : it.text;
    const failed = it.level === "error";
    return h_flex().items_center().gap(8).py(8).text_size(uiSize(c, 12)).text_color(failed ? t.ansi1 : t.muted)
      .child(div().flex_1().h(1).bg(t.border)).child(icon(failed ? "alert" : "minimize-2", 14))
      .child(tabular(div()).min_w(0).child(label)).child(div().flex_1().h(1).bg(t.border));
  }
  const rejected = it.source === "notify" && /^Codex tool error: exec_command failed: CreateProcess.*Rejected\(/.test(it.text);
  const color = it.level === "error" ? t.ansi1 : it.level === "warning" ? t.blocked : t.dim;
  return h_flex().gap(8).items_start().text_size(uiSize(c, 12))
    .child(div().pt(2).child(icon(it.source === "plan" ? "list-checks" : it.level === "info" ? "info" : "alert", 12).text_color(color)))
    .child(div().flex_1().min_w(0).text_color(it.level === "info" ? t.muted : color).child(rejected ? "Codex blocked a shell command." : it.spans?.length ? spansOrText(it, c, color) : it.text ?? ""))
    .when(it.level === "error" && Boolean(it.ts), e => e.child(tabular(div()).text_color(t.dim).child(formatDayAwareTimestamp(it.ts, c.now + (c.clockOffset ?? 0), c.clock ?? c.appearance?.clock))));
}

function spansOrText(it, c, base) {
  return h_flex().flex_wrap().children(it.spans.map((s) => div().text_color(s.fg ? c.color(s.fg) ?? base : base).child(s.text ?? "")));
}

function custom(it, c) {
  const t = c.t;
  return v_flex()
    .child(v_flex().gap(4).px(12).py(8).rounded(10).border_1().border_color(t.border)
      .child(div().text_size(uiSize(c, 11)).text_color(t.dim).child(it.customType ?? "message"))
      .child(div().text_size(uiSize(c, 13.5)).child(TextView.markdown(`cu-${it.id}`, it.text || " ").selectable(true))));
}

function agentCard(it, d, c) {
  const t = c.t;
  const kids = (c.children?.get(it.id) ?? []).filter((k) => k.kind !== "assistant" || k.text?.trim());
  const open = c.expanded.has(`kids:${it.id}`);
  const live = open ? [] : cardLive(it, c.children);
  const foreground = c.foreground?.[it.toolCallId];
  const task = it.taskOutcome ? null : c.background?.find(x => x.item === it.id && (x.kind === "subagent" || x.members?.length)) ?? (foreground ? { id: foreground } : null);
  const stopping = task && (c.stopping?.has(task.id) || c.stopping?.has("*"));
  const running = !it.taskOutcome && (Boolean(task) || it.status === "running" || it.status === "pending");
  const needsApproval = !it.taskOutcome && (it.status === "blocked" || Boolean(c.childNeedsApproval?.(it)));
  const elapsedMs = running && it.ts ? Math.max(0, c.now + (c.clockOffset ?? 0) - it.ts) : it.durationMs ?? null;
  const title = plainLine(d.description) || it.title || it.name;
  const preview = !open ? subagentPreview(it, c.children) : "";
  const statusWord = needsApproval ? "Needs approval" : running ? "Running" : it.taskOutcome ?? (it.status === "error" ? "Failed" : it.status === "declined" ? "Stopped" : "Finished");
  const effortLabel = d.reasoningEffort ? levelLabel(d.reasoningEffort) : null;
  const modelDisplay = [d.model ? c.modelName?.(d.model) ?? d.model : null, effortLabel].filter(Boolean).join(" · ");
  const tipParts = [
    title,
    [d.agentType, modelDisplay || null, statusWord, elapsedMs != null && elapsedMs >= 100 ? duration(elapsedMs) : null, plural(kids.length, "step")].filter(Boolean).join(" · "),
    preview && preview !== title ? preview : null,
  ].filter(Boolean);
  const avatar = c.provider
    ? div().w(24).h(ROW_H).flex_none().flex().items_center().justify_center().child(providerIcon(c.provider, uiSize(c, 15)))
    : workIcon("bot", c);
  const expandable = kids.length > 0;
  const headBase = h_flex().id(`agent-${it.id}`).min_h(ROW_H).gap(6).items_center()
    .text_size(uiSize(c, 14)).text_color(t.muted).tooltip(tipParts.join("\n"));
  const head = (expandable
    ? workButton(headBase.cursor_pointer().hover((s) => s.text_color(t.foreground)), `kids:${it.id}`, c)
    : headBase.rounded(6).on_hover((h, cx) => c.setHover(`w:kids:${it.id}`, h, cx)))
    .child(avatar)
    .child(div().flex_none().max_w(260).truncate().font_medium().text_color(t.foreground).child(title))
    .when(!running && !needsApproval, e => e.child(div().flex_none().text_size(uiSize(c, 12)).text_color(it.status === "error" ? t.ansi1 : t.muted).child(statusWord)))
    .when(needsApproval, (e) => e.child(div().flex_none().text_size(uiSize(c, 12)).font_medium().text_color(t.blocked).child("Needs approval")))
    .when(!needsApproval && Boolean(preview) && preview !== title, (e) => e.child(div().flex_1().min_w(0).truncate().text_size(uiSize(c, 12.5)).text_color(t.muted).child(preview)))
    .when(Boolean(d.agentType), (e) => e.child(chip(d.agentType, t.muted, t)))
    .when(Boolean(modelDisplay), (e) => e.child(div().flex_none().text_size(uiSize(c, 11)).text_color(t.dim).child(modelDisplay)))
    .child(h_flex().flex_none().gap(4).items_center().text_size(uiSize(c, 11.5)).text_color(t.dim).child(plural(kids.length, "step")))
    .when(elapsedMs != null && elapsedMs >= 100, (e) => e.child(tabular(div()).flex_none().font_family(c.mono).text_size(uiSize(c, 11)).text_color(t.dim).child(duration(elapsedMs))))
    .when(!!task, e => e.child(div().id("stop-" + it.id).text_size(uiSize(c, 12)).child(stopping ? "Stopping…" : "Stop")
      .when(!stopping, x => x.cursor_pointer().on_click((event, cx) => { cx.stop_propagation(); c.stopAgent(task.id, cx); }))))
    .when(!running && it.taskOutcome === "Ended", e => e.child(icon("info", 12)))
    .when(running || it.taskOutcome !== "Ended", e => e.child(statusIcon(needsApproval ? "declined" : running ? "running" : it.status, t)))
    .child(workTail(`kids:${it.id}`, it.ts, c, expandable ? open : null));
  let body = null;
  if (open && kids.length) {
    body = v_flex().ml(12).border_l_1().border_color(c.line).pl(12).py(4).gap(6)
      .children(kids.map((k) => (k.kind === "tool" ? tool(k, c) : k.kind === "thinking" ? thinking(k, c)
        : k.kind === "assistant" ? div().px(2).text_size(uiSize(c, 13.5)).line_height("20px").child(blocks(k, c)) : item(k, c))));
  } else if (live.length) {
    body = v_flex().ml(12).border_l_1().border_color(c.line).pl(12).py(4).gap(4).children(live.map((k) => liveRow(k, c)));
  }
  return v_flex()
    .child(head)
    .children(body ? [body] : []);
}

function liveRow(k, c) {
  const t = c.t;
  const row = h_flex().gap(8).items_center().text_size(uiSize(c, 12)).text_color(t.dim).loop("opacity", { from: 0.45, to: 1, period: 1100 });
  if (k.kind === "thinking") return row.child(div().flex_none().text_color(t.muted).child("Thinking…")).child(div().flex_none().child(`${secsSince(k.ts, c)}s`));
  return row.child(div().flex_1().min_w(0).truncate().font_family(c.mono).child(k.title || k.name));
}

// A subagent's plan (item kind "plan"), replaced in place as it changes.
function plan(it, c) {
  const t = c.t;
  const { done, total } = planProgress(it);
  return v_flex().rounded(10).border_1().border_color(t.border).bg(t.surface).px(12).py(10).gap(6)
    .child(h_flex().gap(8).items_center()
      .child(icon("list-checks", 13).text_color(t.dim))
      .child(div().flex_1().text_size(uiSize(c, 12.5)).font_medium().text_color(t.foreground).child("Plan"))
      .child(div().text_size(uiSize(c, 11.5)).text_color(t.dim).child(`${done} of ${total} done`)))
    .child(planSteps(it, t));
}

// A plan's progress (a subagent's card, or the strip's state.plan): how many
// steps are done, and the step it's on (in progress, else the first pending one).
export function planProgress(plan) {
  const steps = plan.steps ?? [];
  const done = steps.filter((x) => x.status === "completed").length;
  const current = steps.find((x) => x.status === "in_progress") ?? steps.find((x) => x.status === "pending") ?? null;
  return { done, total: steps.length, current: current?.text ?? null };
}

// Whether `next` carries on `prev` (a step's text kept), as the host's markers count it.
export function samePlan(prev, next) {
  return Boolean(prev && next) && next.steps.some((x) => prev.steps.some((y) => y.text === x.text));
}

export function planSteps(p, t) {
  return v_flex().gap(6)
    .when(Boolean(p.explanation), (e) => e.child(div().text_size(12.5).text_color(t.muted).child(p.explanation)))
    .child(v_flex().gap(3).children((p.steps ?? []).map((x) => {
      const st = x.status;
      const mark = st === "completed" ? icon("circle-check", 13).text_color(t.ansi2)
        : st === "in_progress" ? icon("circle-half", 13).text_color(t.accent) : icon("circle", 13).text_color(t.dim);
      return h_flex().gap(8).items_start().text_size(13)
        .child(div().pt(3).child(mark))
        .child(div().flex_1().min_w(0).line_height("20px")
          .text_color(st === "completed" ? t.dim : st === "in_progress" ? t.foreground : t.muted)
          .when(st === "completed", (e) => e.line_through())
          .when(st === "in_progress", (e) => e.font_medium())
          .child(x.text));
    })));
}
