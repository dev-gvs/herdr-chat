import { codeHeight, font, remPx, uiSize } from "./appearance.js";
import { settings } from "herdr";
import { pasteMarkdown } from "./pastelinks.js";
import { SecretEditor, PastedSecrets, detectPastedSecrets } from "./pastedsecrets.js";
// The composer: a growing Textarea, its key bindings, the slash and @file
// menus, image chips and prompt history. The view owns what Enter, Esc and
// the menus do (main.js `actions`); this keeps the text state and the keys.
//
// Keys (spike d): the Textarea takes Up/Down/Enter before any on_key_down,
// but bindings in a context of ours *around* it ("HerdrChatMenu > Input") win,
// so the wrapper's key_context says which keys we want right now:
//   HerdrChatMenu     a menu is open: ↑ ↓ Enter Tab Esc drive it
//   HerdrChatEmpty    nothing typed (or a recalled prompt): ↑ ↓ walk history
//   HerdrChatComposer text typed: Enter sends (steers while working), Alt+Enter
//                  queues a follow-up, Shift+Enter is a newline
//   HerdrChatAsk      a permission card is open and nothing is typed: 1–9
//                  choose, ↑ ↓ move, Enter answers, Esc denies
//   HerdrChatQuestions the same for a questions card, and Space ticks
// Esc is ours in all of them.
//
// Markdown (composer-markdown.js) works on the source in any of them: Shift+Enter
// continues a list, opens a fence or keeps a code line's indent; Tab and Shift+Tab
// indent a list item or code lines, in the extra contexts HerdrChatMdList and
// HerdrChatMdCode beside HerdrChatComposer; Mod+B, I, E and Shift+X wrap the selection.
// With the rich setting on, finished formatting shows as it reads: the Textarea can't
// style a range, so each span becomes an inline token whose text is its source (the
// message and undo see the Markdown) and whose label is drawn formatted. A click on
// one gives its source back to edit; a task's box toggles instead.

import { div } from "gpui-kit";
import { shared, setShared } from "herdr";
import { v_flex, h_flex, TextareaState, Textarea } from "gpui-base";
import { glass, mixRgb, alpha, baseName, fileChip, icon, providerIcon, thumbnail } from "./util.js";
import { retryButton, attachButton, composerFileRows, fileName, isPdf } from "./attach.js";
import { follow } from "./menus.js";
import { keyHint } from "./shortcuts.js";
import { quoteChip } from "./quote.js";
import { grouped } from "./changedtree.js";
import { PLATFORM } from "./platform.js";
import { navKeys } from "./composer-nav.js";
import { codeIndentEdit, activeFence, filterCodeLanguages, inCodeBlock, innerRange, isListLine, languageEdit, languageQueryAt, listIndent, listOutdent,
  markdownSpans, newlineEdit, spanEndingAt, toggleWrap } from "./composer-markdown.js";

const CONTEXTS = ["HerdrChatMenu", "HerdrChatEmpty", "HerdrChatComposer", "HerdrChatAsk", "HerdrChatQuestions"];
const CARDS = ["HerdrChatAsk", "HerdrChatQuestions"];
const DIGITS = ["1", "2", "3", "4", "5", "6", "7", "8", "9"];
export const RICH_TEXT_KEY = "herdr-chat.composer.richText";
export const richText = () => shared(RICH_TEXT_KEY) !== false;
export const setRichText = (on) => setShared(RICH_TEXT_KEY, Boolean(on));

const MOD = PLATFORM.mac ? "cmd" : "ctrl";
const WRAPS = { bold: "**", italic: "*", code: "`", strike: "~~" };

// The character cap a provider send takes (t3code's PROVIDER_SEND_TURN_MAX_INPUT_CHARS).
export const PROMPT_MAX_CHARS = 120_000;

// The warning an oversized send gets (t3code's composerSubmission.ts): the larger of the trimmed
// prompt and its citation-expanded form, so it counts what the provider would receive.
export function promptLengthMessage(text, expanded) {
  const excess = Math.max(text.trim().length, expanded.length) - PROMPT_MAX_CHARS;
  if (excess <= 0) return null;
  const n = grouped(excess);
  return `Prompt is ${n} character${excess === 1 ? "" : "s"} over the ${grouped(PROMPT_MAX_CHARS)}-character limit. Shorten or split it before sending.`;
}
const MD_ACTIONS = ["herdrchat_md_newline", "herdrchat_md_indent", "herdrchat_md_outdent", ...Object.keys(WRAPS).map((k) => `herdrchat_md_${k}`)];
const MD_KIND = /^md:(\w+):/;
const CARET_KEYS = new Set(["up", "down", "left", "right", "home", "end", "pageup", "pagedown"]);
let mdSerial = 0;

export const ACTIONS = ["herdrchat_enter", "herdrchat_up", "herdrchat_down", "herdrchat_tab", "herdrchat_escape", "herdrchat_space", ...DIGITS.map((d) => `herdrchat_digit_${d}`)];

// The composer's bindings in the app's keymap (keymap.js says when).
export function bindComposerKeys(cx) {
  const b = Object.entries(navKeys).map(([key, keystroke]) => ({
    keystroke, action: `herdrchat_nav_${key}`, context: `HerdrChatNav${key} > Input`,
  }));
  for (const ctx of CONTEXTS) {
    // Sending (Enter steers, Alt+Enter queues a follow-up) is the `steer` and `followUp` shortcuts
    // (shortcuts.js), so the person can rebind them; in a menu and on an approval card Enter stays ours.
    if (ctx === "HerdrChatMenu" || CARDS.includes(ctx)) b.push({ keystroke: "enter", action: "herdrchat_enter", context: `${ctx} > Input` });
    b.push({ keystroke: "escape", action: "herdrchat_escape", context: ctx });
    // An Input's own Esc (a picker's filter field) would win over the context around it.
    b.push({ keystroke: "escape", action: "herdrchat_escape", context: `${ctx} > Input` });
  }
  for (const ctx of CARDS) for (const d of DIGITS) b.push({ keystroke: d, action: `herdrchat_digit_${d}`, context: `${ctx} > Input` });
  // Handled by the composer (pasteKey) and the picker's search field (menus.js), the two fields in these contexts.
  for (const ctx of CONTEXTS) for (const k of PLATFORM.pasteChords) b.push({ keystroke: k, action: "herdrchat_paste", context: `${ctx} > Input` });
  b.push({ keystroke: "space", action: "herdrchat_space", context: "HerdrChatQuestions > Input" });
  for (const ctx of ["HerdrChatMenu", "HerdrChatEmpty", ...CARDS]) {
    b.push({ keystroke: "up", action: "herdrchat_up", context: `${ctx} > Input` });
    b.push({ keystroke: "down", action: "herdrchat_down", context: `${ctx} > Input` });
  }
  b.push({ keystroke: "tab", action: "herdrchat_tab", context: "HerdrChatMenu" });
  b.push({ keystroke: "tab", action: "herdrchat_tab", context: "HerdrChatSuggestion > Input" });
  for (const ctx of ["HerdrChatComposer", "HerdrChatMenu"]) b.push({ keystroke: "shift-enter", action: "herdrchat_md_newline", context: `${ctx} > Input` });
  for (const ctx of ["HerdrChatMdList", "HerdrChatMdCode"]) {
    b.push({ keystroke: "tab", action: "herdrchat_md_indent", context: `${ctx} > Input` });
    b.push({ keystroke: "shift-tab", action: "herdrchat_md_outdent", context: `${ctx} > Input` });
  }
  const wraps = { bold: `${MOD}-b`, italic: `${MOD}-i`, code: `${MOD}-e`, strike: `${MOD}-shift-x` };
  for (const ctx of ["HerdrChatComposer", "HerdrChatEmpty"]) {
    for (const [k, keystroke] of Object.entries(wraps)) b.push({ keystroke, action: `herdrchat_md_${k}`, context: `${ctx} > Input` });
  }
  // The dialog card: Enter submits an input; Esc cancels (an editor keeps Enter).
  b.push({ keystroke: "enter", action: "herdrchat_dialog_enter", context: "HerdrChatDialog > Input" });
  b.push({ keystroke: "escape", action: "herdrchat_dialog_escape", context: "HerdrChatDialog" });
  b.push({ keystroke: "escape", action: "herdrchat_dialog_escape", context: "HerdrChatEditor" });
  b.push({ keystroke: PLATFORM.submitChord, action: "herdrchat_dialog_enter", context: "HerdrChatEditor > Input" });
  cx.bind_keys(b);
}

// Fuzzy-ish rank: prefix > word start > substring > subsequence.
export function rank(name, q) {
  if (!q) return 1;
  const n = name.toLowerCase();
  q = q.toLowerCase();
  if (n.startsWith(q)) return 4 - n.length / 1000;
  if (n.split(/[-:_/ ]/).some((w) => w.startsWith(q))) return 3 - n.length / 1000;
  if (n.includes(q)) return 2 - n.length / 1000;
  let i = 0;
  for (const ch of n) if (ch === q[i]) i++;
  return i === q.length ? 1 - n.length / 1000 : 0;
}

// A skill in the text is a pill (an inline token): its text is the command
// (`/skill:diagnose`), so the value reads as typed; the pill shows its name.
export const skillToken = (s) => ({ id: `skill:${s.command}`, text: `/${s.command}`, label: s.name });

// A `@model` mention pill: its text is `@<agent>/<id>`, its chip shows provider icon and display name.
export const modelToken = (m) => ({
  id: `model:${m.agent}:${m.id}`,
  text: `@${m.agent}/${m.id}`,
  label: m.label ?? m.name ?? m.id,
  agent: m.agent,
  detail: m.detail ?? "",
});

// An image chip's thumbnail: a fixed box, so the composer keeps its height while the image loads.
const THUMB = 64;

export function sendIcon({ busy = false, resume = false, updating = false, followUp = false, working = false }) {
  if (busy) return "loader-2";
  if (resume) return "play";
  if (updating) return "check";
  if (followUp) return "list-plus";
  return working ? "corner-up-right" : "arrow-up";
}

export class Composer {
  // `skills()`: the chat's skill commands, [{command, name}] (main.js).
  // `onRemoveChip(chip)`: an image chip's ✕.
  constructor(cx, { onChange, onBlur, onPasteOther, onRemoveChip, placeholder, skills }) {
    this.placeholder = placeholder ?? "Message…";
    this.ta = TextareaState.new();
    this.taMaxRows = 9;
    this.ta.set_auto_grow(2, this.taMaxRows);
    this.skills = skills ?? (() => []);
    this.onRemoveChip = onRemoveChip;
    this.value = "";
    this.cursor = 0; // where the last edit ended: the state has no getter for it
    this.chips = []; // {path, size, label, pending}: `size` as the host reads it (protocol.md v3.7), else null
    this.pastedSecrets = new PastedSecrets();
    this.pastedSecrets.onFinish = () => this.focus();
    this.menu = null; // {kind: "slash"|"files", query, items, sel, start}
    this.history = null; // {list, i, text}
    this.focused = false;
    this.held = null; // {digit, at}: the digit key a card took, until its key-up
    this.richShown = richText(); // what the tokens in the text show: the setting can change in another chat
    this.ta.on("change", (_e, cx) => {
      const before = this.value;
      this.value = this.ta.value();
      this.cursor = editEnd(before, this.value);
      if (this.history && this.value !== this.history.text) this.history = null;
      this.pillTyped(before);
      this.formatTyped(before);
      onChange?.(cx);
    });
    this.ta.on("focus", (_e, cx) => { this.focused = true; cx.notify(); });
    this.ta.on("blur", (_e, cx) => { this.focused = false; onBlur?.(cx); cx.notify(); });
    this.onPasteOther = onPasteOther;
    this.draftChanged = onChange;
    this.ta.on("paste_other", (_e, cx) => this.onPasteOther?.(cx));
  }

  // One of PLATFORM.pasteChords: the clipboard's text where the cursor is, as Ctrl+V puts it (the
  // field's change event follows), else what a paste of no text does (an image).
  pasteKey(cx) {
    const text = cx.read_from_clipboard();
    if (!text) return this.onPasteOther?.(cx);
    const inFence = inCodeBlock(this.value, this.selection().start, this.tokenRanges());
    if (!inFence) {
      const detected = detectPastedSecrets(text);
      if (detected) {
        this.pastedSecrets.add(detected.secrets);
        if (detected.remainder) this.ta.replace(detected.remainder);
        cx.notify();
        return;
      }
    }
    this.ta.replace(inFence ? text : pasteMarkdown(text, cx.read_clipboard_html?.()));
  }

  focus() {
    (this.fenceEdit?.field ?? this.ta).focus();
  }

  // Whether a digit action is the key's auto-repeat (t3code: a held digit answers once). GPUI runs a
  // bound action before any on_key_down and stops there, so the action can't see `is_held`: the digit
  // counts as held until its key-up, or a second without a repeat if the key-up went elsewhere.
  repeatedDigit(digit) {
    const now = Date.now();
    const held = this.held?.digit === digit && now - this.held.at < 1000;
    this.held = { digit, at: now };
    return held;
  }

  // The text, with its skill commands as pills.
  set(text) {
    if (this.fenceEdit) {
      for (const f of this.fenceEdit.fields) f.release();
      this.fenceEdit = null;
    }
    const skills = this.skillSpans(text);
    this.richShown = richText();
    const md = this.richShown ? markdownSpans(text, { tokens: skills.map((x) => x.range) })
      .map((sp) => ({ range: { start: sp.start, end: sp.end }, token: mdToken(sp.kind, text.slice(sp.start, sp.end), sp.inner) })) : [];
    const tokens = [...skills, ...md].sort((a, b) => a.range.start - b.range.start);
    this.ta.set_value(tokens.length ? { text, tokens } : text);
    this.value = text;
    this.cursor = text.length;
    this.ta.set_selected_range({ start: text.length, end: text.length });
  }

  // Where `/command` of a known skill stands as a word in `text`.
  skillSpans(text) {
    const out = [];
    for (const s of this.skills()) {
      const word = `/${s.command}`;
      const re = new RegExp(`(^|\\s)${escapeRe(word)}(?=\\s|$)`, "g");
      for (const m of text.matchAll(re)) out.push({ range: { start: m.index + m[1].length, end: m.index + m[1].length + word.length }, token: skillToken(s) });
    }
    return out.sort((a, b) => a.range.start - b.range.start);
  }

  tokens() {
    return this.ta.tokens?.() ?? [];
  }

  // What to send: the skill pills become the message's leading `/command`s,
  // in the order they stand, and the rest follows. A pill inside the text
  // leaves its name there; the same skill twice runs once.
  message() {
    const text = this.value;
    const pills = this.skillPills();
    if (!pills.length) return text;
    let rest = "";
    let at = 0;
    for (const { range, token } of pills) {
      rest += text.slice(at, range.start);
      if (rest.trim()) rest += token.label ?? token.text.slice(1);
      at = range.end;
    }
    rest = (rest + text.slice(at)).trim();
    const lead = [...new Set(pills.map((p) => p.token.text))].join(" ");
    return `${lead}${rest ? ` ${rest}` : ""}`;
  }

  // The skill pills in the text, in order.
  skillPills() {
    return this.tokens().filter((t) => t.token.id.startsWith("skill:")).sort((a, b) => a.range.start - b.range.start);
  }

  // A skill command typed out in full, then a space or newline: a pill.
  pillTyped(before) {
    if (this.value.length !== before.length + 1 || !/\s/.test(this.value[this.cursor - 1] ?? "")) return;
    const head = this.value.slice(0, this.cursor - 1);
    const m = /(^|\s)\/(\S+)$/.exec(head);
    const s = m && this.skills().find((x) => x.command === m[2]);
    if (!s) return;
    const start = head.length - m[2].length - 1;
    if (this.tokens().some((t) => t.range.start < head.length && t.range.end > start)) return;
    this.ta.set_selected_range({ start, end: head.length });
    this.ta.replace_with_token(skillToken(s));
    this.ta.set_selected_range({ start: this.cursor, end: this.cursor });
    this.value = this.ta.value();
  }

  // A skill picked from the menu: a pill in place of the "/query" being typed, then a space.
  insertSkill(s) {
    const m = this.menu;
    const start = m?.start ?? 0;
    const end = start + 1 + (m?.query?.length ?? 0);
    this.ta.set_selected_range({ start, end });
    this.ta.replace_with_token(skillToken(s));
    this.ta.replace(" ");
    this.value = this.ta.value();
    this.cursor = start + skillToken(s).text.length + 1;
    this.menu = null;
  }

  tokenRanges() {
    return this.tokens().map((x) => x.range);
  }

  selection() {
    try {
      return this.ta.selected_range();
    } catch {
      return { start: this.cursor, end: this.cursor };
    }
  }

  applyEdit(e, { format = false } = {}) {
    this.ta.set_selected_range({ start: e.start, end: e.end });
    this.applying = true;
    try {
      this.ta.replace(e.replacement);
    } finally {
      this.applying = false;
    }
    this.value = this.ta.value();
    if (format) this.formatRange(e.start, e.start + e.replacement.length);
    const start = e.selStart ?? e.cursorAfter;
    const end = e.selEnd ?? start;
    this.ta.set_selected_range({ start, end });
    this.cursor = end;
  }

  safeEdit(make) {
    const ranges = this.tokenRanges();
    const hits = (e) => e && ranges.some((r) => r.start < e.end && r.end > e.start);
    let e = make({ renumber: true });
    if (hits(e)) e = make({ renumber: false });
    return hits(e) ? null : e;
  }

  mdAction(a, cx) {
    if (a === "herdrchat_md_newline") this.newline();
    else if (a === "herdrchat_md_indent") this.indent("in");
    else if (a === "herdrchat_md_outdent") this.indent("out");
    else this.wrapSelection(a.slice("herdrchat_md_".length));
    cx.notify();
  }

  newline() {
    const sel = this.selection();
    const ranges = this.tokenRanges();
    const e = sel.start === sel.end ? this.safeEdit((o) => newlineEdit(this.value, sel.start, ranges, o)) : null;
    if (e) this.applyEdit(e, { format: true });
    else this.ta.replace("\n");
  }

  indent(dir) {
    const sel = this.selection();
    const ranges = this.tokenRanges();
    let e = null;
    if (inCodeBlock(this.value, sel.start, ranges)) e = this.safeEdit(() => codeIndentEdit(this.value, sel.start, sel.end, dir));
    else if (sel.start === sel.end) e = this.safeEdit((o) => (dir === "in" ? listIndent : listOutdent)(this.value, sel.start, ranges, o));
    if (e) this.applyEdit(e);
  }

  wrapSelection(kind) {
    const sel = this.selection();
    const e = this.safeEdit(() => toggleWrap(this.value, sel.start, sel.end, WRAPS[kind]));
    if (e) this.applyEdit(e);
  }

  mdContext() {
    if (this.context() !== "HerdrChatComposer") return [];
    const sel = this.selection();
    if (inCodeBlock(this.value, sel.start, this.tokenRanges())) return ["HerdrChatMdCode"];
    return sel.start === sel.end && isListLine(this.value, sel.start) ? ["HerdrChatMdList"] : [];
  }

  codeMenu() {
    const q = languageQueryAt(this.value, this.cursor, this.tokenRanges());
    if (!q?.query) return null;
    const items = filterCodeLanguages(q.query);
    const prev = this.menu?.kind === "code" && this.menu.query === q.query ? this.menu : null;
    return { kind: "code", query: q.query, items, sel: prev && items.length ? Math.min(prev.sel, items.length - 1) : 0 };
  }

  insertLanguage(item) {
    this.menu = null;
    const q = languageQueryAt(this.value, this.cursor, this.tokenRanges());
    if (q) this.applyEdit(languageEdit(this.value, q, item.id));
  }

  // Reformatting on shrink would undo an undo.
  formatTyped(before) {
    if (richText() !== this.richShown) return this.syncRichText();
    const v = this.value;
    if (this.applying || !this.richShown || v === before || v.length < before.length) return;
    let a = 0;
    while (a < before.length && a < v.length && before[a] === v[a]) a++;
    this.formatRange(Math.min(a, this.cursor), this.cursor);
  }

  formatRange(a, b, all = false) {
    if (!this.richShown || !this.ta.replace_range_with_token) return;
    const v = this.value;
    const from = all ? 0 : v.lastIndexOf("\n", a - 1) + 1;
    const nl = v.indexOf("\n", b);
    const to = all || nl === -1 ? v.length : nl;
    const spans = markdownSpans(v, { from, to, tokens: this.tokenRanges() }).filter((sp) => {
      if (all) return true;
      if (/^h\d$/.test(sp.kind) || sp.kind === "quote" || sp.kind === "rule") {
        const end = v.indexOf("\n", sp.start);
        return end !== -1 && end < b;
      }
      return sp.end <= a || sp.start >= b || sp.end === b || (sp.start >= a && sp.end <= b);
    });
    if (!spans.length) return;
    const caret = this.selection();
    for (const sp of spans) this.ta.replace_range_with_token({ start: sp.start, end: sp.end }, mdToken(sp.kind, v.slice(sp.start, sp.end), sp.inner));
    this.ta.set_selected_range(caret);
  }

  syncRichText() {
    const on = richText();
    if (on === this.richShown) return;
    this.richShown = on;
    if (on) return this.formatRange(0, this.value.length, true);
    const caret = this.selection();
    const md = this.tokens().filter((x) => MD_KIND.test(x.token.id)).sort((a, b) => b.range.start - a.range.start);
    for (const { range, token } of md) {
      this.ta.set_selected_range(range);
      this.ta.replace(token.text);
    }
    this.value = this.ta.value();
    this.ta.set_selected_range(caret);
  }

  tokenClick(e) {
    const kind = MD_KIND.exec(e.token.id)?.[1];
    if (!kind) return false;
    if (kind === "task" || kind === "done") {
      this.ta.replace_range_with_token(e.range, mdToken(kind === "task" ? "done" : "task", kind === "task" ? "[x]" : "[ ]", ""));
      this.value = this.ta.value();
      this.ta.set_selected_range({ start: e.range.end, end: e.range.end });
      return true;
    }
    this.ta.set_selected_range(e.range);
    this.ta.replace(e.token.text);
    this.value = this.ta.value();
    const r = innerRange(kind, e.range.start, e.token.text);
    this.ta.set_selected_range(r);
    this.cursor = r.end;
    return true;
  }

  // `pending`: a dropped file the host is still copying (main.js attachImage); it gets the thumbnail's box.
  // A PDF (attach.js) is a row of the file list: `bytes` its size when the host says.
  addChip(path, { pending = false, size = null, bytes = null } = {}) {
    const pdf = isPdf(path);
    const file = !/\.(png|jpe?g|jfif|gif|webp)$/i.test(path);
    const chip = { path, size, file, label: file ? fileName(path) : baseName(path), pending, ...(file ? { pdf, bytes } : {}) };
    this.chips.push(chip);
    return chip;
  }

  removeChip(i) {
    const [ch] = this.chips.splice(i, 1);
    if (ch) this.onRemoveChip?.(ch);
  }

  addSecret(cx) {
    const secrets = this.pastedSecrets;
    secrets.closePopover();
    secrets.editor ??= new SecretEditor(secrets, cx);
    cx.notify();
  }

  clear() {
    this.set("");
    this.chips = [];
    this.pastedSecrets.clear();
    this.menu = null;
    this.history = null;
  }

  context() {
    // A menu, or a select/confirm dialog while nothing is typed: ↑ ↓ Enter choose.
    if (this.menu?.items?.length || (this.dialogKeys && !this.value.trim())) return "HerdrChatMenu";
    if (this.askCard && !this.value.trim()) return this.askCard === "questions" ? "HerdrChatQuestions" : "HerdrChatAsk";
    if (!this.value.trim() || (this.history && this.value === this.history.text)) return "HerdrChatEmpty";
    return "HerdrChatComposer";
  }

  // Up/Down through the prompts sent before (newest first).
  recall(list, dir, quotes) {
    if (!this.history && (!list.length || dir > 0)) return false;
    const history = this.history ?? { list, i: -1, draft: { text: quotes.wrap(this.value, this), attachments: this.chips, selection: this.selection(), tokens: this.ta ? this.tokens() : [], value: this.value } };
    const i = history.i - dir;
    if (i >= history.list.length) return false;
    const entry = i < 0 ? history.draft : history.list[i];
    quotes.clear();
    if (/<(?:herdr_context|assistant_citations)\b/.test(entry.text)) quotes.restore(this, entry.text);
    else this.set(entry.text);
    this.chips = [];
    if (i < 0) {
      this.chips = history.draft.attachments;
      const draft = history.draft;
      if (this.ta && draft.value === this.value) {
        const spans = draft.tokens.filter(t => /^(skill|md|model):/.test(t.token.id));
        const restored = this.tokens().filter(t => !spans.some(s => s.range.start < t.range.end && s.range.end > t.range.start));
        if (spans.length) this.ta.set_value({ text: this.value, tokens: [...restored, ...spans].sort((a, b) => a.range.start - b.range.start) });
        this.ta.set_selected_range(draft.selection);
        this.cursor = draft.selection.end;
      }
    } else for (const file of entry.attachments) this.addChip(file.path, file);
    history.i = i;
    history.text = this.value;
    this.history = i < 0 ? null : history;
    return true;
  }

  wanted() {
    const v = this.value;
    const inPill = (at) => this.tokens().some((t) => t.range.start <= at && t.range.end > at);
    const slash = /^(\s*)\/([^\s]*)$/.exec(v);
    if (slash && !inPill(slash[1].length)) return { kind: "slash", query: slash[2], start: slash[1].length };
    const head = v.slice(0, this.cursor);
    const skill = /(^|\s)[$:]([\w-]*)$/.exec(head);
    if (skill && !inCodeBlock(v, this.cursor, this.tokenRanges())) {
      const start = head.length - skill[2].length - 1;
      if (!inPill(start)) return { kind: "slash", query: skill[2], start, skillsOnly: true, dollar: true, ...(head[start] === ":" ? { expand: true } : {}) };
    }
    const mid = /(^|\s)\/([^\s/]*)$/.exec(head);
    if (mid) {
      const start = head.length - mid[2].length - 1;
      if (!inPill(start)) return { kind: "slash", query: mid[2], start, skillsOnly: true };
    }
    const at = /(^|\s)@([^\s@]*)$/.exec(head);
    if (at) {
      const start = head.length - at[2].length - 1;
      if (!inPill(start)) return { kind: "files", query: at[2], start };
    }
    return null;
  }

  moveSel(d) {
    const m = this.menu;
    if (!m?.items?.length) return;
    m.sel = (m.sel + d + m.items.length) % m.items.length;
    follow(m);
  }

  // Replace "@query" at the cursor with "@path " or a `@model` mention pill.
  insertFile(item) {
    const m = this.menu;
    const start = m?.start ?? Math.max(0, this.value.lastIndexOf("@"));
    const end = start + 1 + (m?.query?.length ?? 0);
    if (item && typeof item === "object" && item.type === "model") {
      const tok = modelToken(item);
      this.ta.set_selected_range({ start, end });
      this.ta.replace_with_token(tok);
      this.ta.replace(" ");
      this.value = this.ta.value();
      this.cursor = start + tok.text.length + 1;
      this.menu = null;
      return;
    }
    const path = typeof item === "string" ? item : item?.path ?? "";
    const replacement = `@${path} `;
    this.ta.set_selected_range({ start, end });
    this.ta.replace(replacement);
    this.value = this.ta.value();
    this.cursor = start + replacement.length;
    this.menu = null;
  }

  editFence(block, cx) {
    if (!block.closing || this.tokenRanges().some(r => r.start < block.closing.end && r.end > block.from)) return;
    const field = TextareaState.new();
    field.set_auto_grow(2, 10);
    const body = this.value.slice(block.end + 1, block.caret);
    field.set_value(body);
    field.set_selected_range({ start: body.length, end: body.length });
    const edit = this.fenceEdit = { block, field, fields: [field], source: this.value, language: block.info };
    const prose = (first, last, before) => {
      if (last <= first || this.tokenRanges().some(r => r.start < last && r.end > first)) return null;
      const part = TextareaState.new();
      part.set_auto_grow(1, 4);
      part.set_value(this.value.slice(first, last));
      part.on("focus", (_, cx) => { this.focused = true; cx.notify(); });
      part.on("blur", (_, cx) => { this.focused = false; cx.notify(); });
      part.on("change", (_, cx) => {
        if (edit !== this.fenceEdit || edit.source !== this.value) return;
        const b = edit.block;
        const start = before ? 0 : b.closing.end + 1;
        const end = before ? b.from - 1 : this.value.length;
        const replacement = part.value();
        const delta = before ? replacement.length - end : 0;
        this.applyEdit({ start, end, replacement, cursorAfter: b.caret + delta });
        edit.source = this.value;
        if (delta) {
          const shift = line => ({ ...line, start: line.start + delta, end: line.end + delta });
          edit.block = { ...shift(b), from: b.from + delta, caret: b.caret + delta, closing: shift(b.closing) };
        }
        this.draftChanged?.(cx);
        cx.notify();
      });
      edit.fields.push(part);
      return part;
    };
    edit.before = prose(0, block.from - 1, true);
    edit.after = prose(block.closing.end + 1, this.value.length, false);
    field.on("focus", (_, cx) => { this.focused = true; cx.notify(); });
    field.on("blur", (_, cx) => { this.focused = false; cx.notify(); });
    field.on("change", (_, cx) => this.updateFence(edit, cx));
    cx.timer.after(0, () => { if (this.fenceEdit === edit) field.focus(); });
    cx.notify();
  }

  updateFence(edit, cx) {
    if (edit !== this.fenceEdit || edit.source !== this.value) return;
    const { field, block, language } = edit;
    const body = field.value();
    let marker = block.fence;
    for (const line of body.split("\n")) {
      const run = line.trim();
      if (run.length >= marker.length && run === marker[0].repeat(run.length)) marker = marker[0].repeat(run.length + 1);
    }
    const replacement = marker + language + "\n" + body + "\n" + marker;
    const start = block.start - block.fence.length;
    const caret = start + marker.length + language.length + 1 + body.length;
    this.applyEdit({ start, end: block.closing.end, replacement, cursorAfter: caret });
    edit.source = this.value;
    const next = activeFence(this.value, caret, this.tokenRanges());
    if (next?.closing && next.from === block.from) edit.block = next;
    else {
      this.fenceEdit = null;
      cx.timer.after(0, () => { for (const f of edit.fields) f.release(); this.focus(); });
    }
    this.draftChanged?.(cx);
    cx.notify();
  }

  view(t, c) {
    const files = this.chips.map((chip, i) => ({ chip, i })).filter((x) => x.chip.file);
    const chips = this.chips.map((ch, i) => {
      if (ch.file) return null;
      const x = div().id(`chip-x-${i}`).cursor_pointer().rounded(4).hover((s) => s.text_color(t.foreground).bg(t.hover))
        .on_click((_e, cx) => { cx.stop_propagation(); this.removeChip(i); cx.notify(); }).child(icon("x", 11));
      const thumb = ch.pending || ch.error
        ? h_flex().id(`chip-${i}`).flex_none().rounded(10).border_1().border_color(t.border)
          .child(h_flex().w(THUMB).h(THUMB).items_center().justify_center().text_color(t.muted).child(icon("image", 16)))
        : thumbnail(`chip-${i}`, ch, THUMB, THUMB, c);
      if (thumb) {
        return div().relative().flex_none().child(thumb.size(THUMB).rounded(8).border_color(alpha(t.border, 0.8)).tooltip(ch.label))
          .when(ch.pending, e => e.child(div().absolute().bottom(0).left(0).right(0).text_center().px(4).bg(alpha(t.background, .85)).text_color(t.foreground).text_size(uiSize(c, 10)).child("Preparing")))
          .when(Boolean(ch.error), e => e.child(div().absolute().left(4).top(4).text_color(t.blocked)
            .tooltip("Draft attachment could not be saved locally and may be lost on navigation.").child(icon("alert", 12)))
            .child(retryButton(ch, i, t, c.retryAttachment).absolute().left(4).bottom(4)))
          .child(x.absolute().top(4).right(4).p(1).bg(t.raised).border_1().border_color(t.border).text_color(t.muted));
      }
      return fileChip(`chip-${i}`, ch.label, t).pr(6).bg(t.raised).child(x);
    }).filter(Boolean);
    if (this.fenceEdit && this.fenceEdit.source !== this.value) {
      const stale = this.fenceEdit;
      this.fenceEdit = null;
      for (const f of stale.fields) c.discardField?.(f);
    }
    const edit = this.fenceEdit;
    const block = edit?.block ?? (this.focused && this.value.includes("\n") ? activeFence(this.value, this.selection().start, this.tokenRanges()) : null);
    const nav = c.nav?.() ?? [];
    let wrap = div().id("composer-box").w_full().min_w(0).key_context([this.context(), ...this.mdContext(), ...nav.map(k => `HerdrChatNav${k}`)].join(" "));
    for (const key of nav) wrap = wrap.on_action(`herdrchat_nav_${key}`, (_e, cx) => c.navigate(key, cx));
    const suggestion = !this.pastedSecrets.editor && !this.value && !this.chips.length && !this.pastedSecrets.count && !edit && !this.menu && c.suggestion;
    const accept = cx => {
      if (this.pastedSecrets.editor || this.ta.value() || this.chips.length || this.pastedSecrets.count || !c.acceptSuggestion(suggestion)) return;
      this.ta.replace(suggestion);
      this.focus();
      cx.notify();
    };
    if (suggestion) wrap = wrap.key_context("HerdrChatEmpty HerdrChatSuggestion");
    for (const a of ACTIONS) wrap = wrap.on_action(a, (_e, cx) =>
      a === "herdrchat_tab" && suggestion ? accept(cx) : c.action(a, cx));
    for (const a of MD_ACTIONS) wrap = wrap.on_action(a, (_e, cx) => this.mdAction(a, cx));
    if (PLATFORM.pasteChords.length) wrap = wrap.on_action("herdrchat_paste", (_e, cx) => this.pasteKey(cx));
    // A digit still held once its card has closed isn't bound any more: its repeats would type it.
    wrap = wrap.on_key_down((e, cx) => {
      if (e.is_held && e.key === this.held?.digit) { this.held.at = Date.now(); cx.stop_propagation(); }
    }).on_key_up((e, cx) => {
      if (e.key === this.held?.digit) this.held = null;
      if (CARET_KEYS.has(e.key)) cx.notify();
    }).on_mouse_up("left", (_e, cx) => cx.notify());
    const hint = suggestion && h_flex().absolute().left(0).right(0).top(0).gap(6).items_center().text_color(t.dim)
      .child(font(div().min_w(0).truncate().child(suggestion), c.appearance?.composer, 14))
      .child(div().id("accept-suggestion").flex_none().px(4).rounded(4).border_1().border_color(t.border).text_size(11)
        .cursor_pointer().on_click((_e, cx) => accept(cx)).child("Tab"));
    const onlyCode = block && block.start <= 6 && !this.value.slice(block.caret).trim().replace(/^[~`]+$/, "");
    const style = onlyCode ? { family: c.mono, size: c.appearance?.code?.size ?? 14 } : c.appearance?.composer;
    const maxH = 13 * remPx(c.appearance);
    const proseLineH = (c.appearance?.composer?.size ?? 14) * 1.625;
    const lineH = onlyCode ? codeHeight(c.appearance) : proseLineH;
    const maxRows = Math.max(2, Math.floor(maxH / lineH));
    if (this.taMaxRows !== maxRows) {
      this.taMaxRows = maxRows;
      this.ta.set_auto_grow?.(2, maxRows);
    }
    let fieldBox = div().relative().w_full().overflow_hidden();
    if (!suggestion && !this.value) fieldBox = fieldBox.child(font(div().absolute().left(0).right(0).top(0).truncate()
      .line_height(`${lineH}px`).text_color(t.placeholder ?? t.dim).child(c.placeholder || this.placeholder), c.appearance?.composer, 14));
    fieldBox = fieldBox.child(font(Textarea.new(this.ta).w_full().max_h(maxH).overflow_hidden().line_height(`${lineH}px`), style, 14)
      .text_color(t.foreground).bg(alpha(t.background, 0))
      .token((tok, _cx) => mdTokenEl(tok, t, c.mono, c.appearance) ?? skillPillEl(tok, t, c) ?? modelPillEl(tok, t, c) ?? c.trackChip(tok.token.id, quoteChip(tok, t)))
      .on_token_click((e, cx) => { if (this.tokenClick(e)) cx.notify(); else c.tokenClick?.(e, cx); }));
    if (hint) fieldBox = fieldBox.child(hint.line_height(`${lineH}px`));
    wrap = onlyCode
      ? wrap.mx(10).w_auto().px(8).pt(4).pb(4).border_b_1().border_color(t.border).rounded_b(8).bg(t.background).child(fieldBox)
      : wrap.px(16).pt(c.width < 640 ? 14 : 16).pb(8).child(fieldBox);
    if (edit) {
      const codeLineH = codeHeight(c.appearance);
      const editMaxRows = Math.max(2, Math.floor(maxH / codeLineH));
      if (edit.maxRows !== editMaxRows) {
        edit.maxRows = editMaxRows;
        edit.field.set_auto_grow?.(2, editMaxRows);
      }
      const partMaxRows = Math.max(1, Math.floor(96 / proseLineH));
      if (edit.partMaxRows !== partMaxRows) {
        edit.partMaxRows = partMaxRows;
        edit.before?.set_auto_grow?.(1, partMaxRows);
        edit.after?.set_auto_grow?.(1, partMaxRows);
      }
      wrap = div().mx(10).mb(6).px(10).py(8).rounded_b(8).bg(t.background).overflow_hidden()
        .child(Textarea.new(edit.field).w_full().max_h(maxH).overflow_hidden().font_family(c.mono)
          .text_color(t.foreground).text_size(c.appearance?.code?.size ?? 14).line_height(`${codeLineH}px`).bg(alpha(t.background, 0)));
    }
    const working = c.working;
    const typed = Boolean(this.value.trim() || this.chips.length || this.pastedSecrets.count);
    const shell = Boolean(c.shell);
    const tokens = c.compactTokens && (c.compactTokens >= 1e6 ? (c.compactTokens / 1e6).toFixed(1) + "M" : Math.round(c.compactTokens / 1000) + "k");
    const busy = c.busy || c.held;
    const resume = !typed && c.resumable && !working && !c.question && !c.editing;
    const enabled = !this.pastedSecrets.editor && (typed || resume) && !busy && !c.promptLengthError;
    const size = Math.round((c.width < 640 ? 36 : c.question ? 28 : 32) * (c.appearance?.ui?.size ?? 13) / 13);
    const name = sendIcon({ ...c, busy, resume });
    const hover = enabled && this.sendHover && c.appearance?.motion !== false;
    const extent = size * (enabled && this.sendPressed && c.appearance?.motion !== false ? .97 : hover ? 1.05 : 1);
    const glyph = icon(name, Math.round((name === "arrow-up" ? 14 : 16) * (c.appearance?.ui?.size ?? 13) / 13));
    const alternate = working && c.canSteer && !c.editing && !shell && !c.question;
    const label = busy ? "Please wait" : resume ? "Resume thread" : c.updating ? "Update queued message" : shell ? "Run (Enter)"
      : c.followUp ? "Queue follow-up" : working ? "Steer (Enter)" + (alternate ? "\n" + (PLATFORM.mac ? "Cmd" : "Ctrl") + "-click to queue instead" : "")
      : tokens && !c.keepHistory ? `Compact and send\nSummarize ${tokens} tokens of history, then send` : "Send (Enter)";
    const action = shell ? t.ansi2 : t.message_action ?? t.accent;
    const actionInk = shell ? t.accent_foreground : t.message_action_foreground ?? t.accent_foreground;
    const actionHover = (shell ? null : t.message_action_hover) ?? alpha(action, .9);
    const send = h_flex().id("send").flex_none().size(extent).rounded_full()
      .when(enabled, el => el.on_mouse_down("left", (_, cx) => { this.sendPressed = true; cx.notify(); })
        .on_window_mouse_up("left", (_, cx) => { if (this.sendPressed) { this.sendPressed = false; cx.notify(); } }))
      .on_hover((over, cx) => { if (!over) this.sendPressed = false; if (over !== this.sendHover) { this.sendHover = over; cx.notify(); } })
      .transition("width", { duration: c.appearance?.motion === false ? 0 : 150, easing: "ease-out" }).transition("height", { duration: c.appearance?.motion === false ? 0 : 150, easing: "ease-out" }).items_center().justify_center()
      .bg(enabled ? action : alpha(t.foreground, 0.12))
      .text_color(enabled ? actionInk ?? "#ffffff" : t.muted).tooltip(label)
      .transition("opacity", { duration: 150, easing: "ease-out" })
      .when(!enabled, e => e.cursor_default())
      .when(enabled, e => e.cursor_pointer().shadow_xs().hover(s => s.bg(actionHover)).active(s => s.border_1().border_color(alpha("#000000", .24)))
        .on_click((ev, cx) => {
          if (c.guardSend()) return;
          if (alternate && (PLATFORM.mac ? ev.modifiers?.platform : ev.modifiers?.control)) c.queue(cx);
          else c.action("herdrchat_enter", cx);
        }))
      .child(busy && typeof glyph.spin === "function" ? glyph.spin(900) : glyph);
    const showSend = typed || busy || !working || c.editing || c.question;
    const showStop = working && !c.question && (!showSend || c.stopPhase || c.editing);
    const dark = settings()?.dark !== false;
    const branded = dark && ["t3-chat", "t3-chat-dark"].includes(settings()?.theme);
    const outline = (dark ? 0.05 : 0.08) + (c.appearance?.contrast ? 0.12 : 0);
    const custom = Boolean(t.toolbar_border && t.input && t.raised);
    const baseBorder = branded ? "#241e28" : custom
      ? dark ? mixRgb(t.background, t.input, .3) : t.toolbar_border
      : alpha(dark ? "#ffffff" : "#000000", outline);
    const border = c.appearance?.contrast && (branded || custom)
      ? mixRgb(baseBorder, t.foreground, 0.12)
      : baseBorder;
    const highlight = branded ? alpha("#432d48", .12) : custom ? alpha(t.input, .12) : alpha("#ffffff", .03);
    return v_flex().id("composer-card").relative().w_full().rounded(16).border_1()
      .border_color(shell ? alpha(t.ansi2, 0.5) : border)
      .bg(glass(t, (dark || custom ? t.raised : t.surface) ?? t.surface))
      .when(!dark, e => e.shadow_xs())
      .when(dark, e => e.child(div().absolute().inset_0().rounded(15).border_t_1()
        .border_color(highlight)))
      .on_mouse_down("left", (_e, cx) => { if (!edit && !this.pastedSecrets.editor) { this.ta.focus(); cx.timer.after(0, () => this.ta.focus()); } })
      .when(Boolean(edit?.before || (edit && this.value.slice(0, block.from).trim())), el => el.child(div().px(16).pt(10).overflow_hidden().child(font(edit.before
        ? Textarea.new(edit.before).w_full().max_h(96).overflow_hidden().line_height(`${proseLineH}px`).text_color(t.foreground).bg(alpha(t.background, 0))
        : div().truncate().text_color(t.muted).child(this.value.slice(0, block.from).trim()), c.appearance?.composer, 14))))
      .when(Boolean(block), el => el.child(h_flex().id("fence-language").mx(10).mt(8).px(8).py(4).gap(6).items_center().rounded(6)
        .bg(t.background).text_color(t.muted).text_size(12).cursor_pointer().tooltip("Change code language")
        .on_click((_, cx) => {
          cx.stop_propagation();
          const source = this.value;
          c.chooseLanguage(filterCodeLanguages(""), block.info, (id) => {
            if (source !== this.value) return;
            if (edit) {
              edit.language = id;
              this.updateFence(edit, cx);
              const end = edit.field.value().length;
              edit.field.set_selected_range({ start: end, end });
              edit.field.focus();
              return;
            }
            this.applyEdit({ start: block.start, end: block.end, replacement: id, cursorAfter: block.caret + id.length - (block.end - block.start) });
            this.focus();
          }, cx);
        }).child(icon("code", 14)).child(block?.info || "Plain text").child(icon("chevron-down", 12))
        .when(Boolean(block?.closing), e => e.child(div().id("edit-fence").ml_auto().px(8).py(2).rounded(4)
          .hover(s => s.bg(t.hover)).on_click((_, cx) => {
            cx.stop_propagation();
            if (!edit) return this.editFence(block, cx);
            this.fenceEdit = null;
            for (const f of edit.fields) f.release();
            cx.timer.after(0, () => this.focus());
            cx.notify();
          }).child(edit ? "Done" : "Edit code")))))
      .child(wrap)
      .when(Boolean(edit?.after || (edit && this.value.slice(block.closing.end).trim())), el => el.child(div().px(16).pb(6).overflow_hidden().child(font(edit.after
        ? Textarea.new(edit.after).w_full().max_h(96).overflow_hidden().line_height(`${proseLineH}px`).text_color(t.foreground).bg(alpha(t.background, 0))
        : div().truncate().text_color(t.muted).child(this.value.slice(block.closing.end).trim()), c.appearance?.composer, 14))))
      .when(files.length > 0, (e) => e.child(composerFileRows(files, t, { appearance: c.appearance, retry: c.retryAttachment, open: (p, cx) => c.openAttachment?.(p, cx), remove: (i, cx) => { this.removeChip(i); cx.notify(); } })))
      .when(chips.length > 0, (e) => e.child(h_flex().px(12).mb(12).gap(8).flex_wrap().children(chips)))
      .when(Boolean(this.pastedSecrets.editor), e => e.child(this.pastedSecrets.editor.view(t, c.mono)))
      .when(this.pastedSecrets.count > 0, (e) => e.child(this.pastedSecrets.view(t, c.mono, {
        onSecureAll: (cx) => c.securePastedSecrets?.(cx),
        onPasteAsIs: (cx) => {
          const raw = this.pastedSecrets.takeAllRaw();
          if (raw) this.ta.replace(raw);
          cx.notify();
        },
        onPasteOne: (id, cx) => {
          const raw = this.pastedSecrets.takeRaw(id);
          if (raw) this.ta.replace(raw);
          cx.notify();
        },
      })))
      .when(Boolean(c.promptLengthError), (e) => e.child(div().id("prompt-length-warning").w_full().px(12).pb(8).text_size(12).text_color(t.blocked).child(c.promptLengthError)))
      .child(h_flex().pt(c.question ? 8 : 0).px(8).pb(8).gap(8).items_center()
        .children(c.attach ? [attachButton(t, c.attach, this, c.width < 640)] : [])
        .child(h_flex().flex_1().min_w(0).gap(2).items_center().overflow_hidden().child(c.footer ?? div())) // clips, never under the button
        .when(Boolean(tokens), e => e.child(h_flex().id("compact-toggle").h(28).px(8).gap(6).rounded(7).items_center().flex_none()
          .cursor_pointer().text_size(12).text_color(t.muted).when(!c.keepHistory, b => b.bg(t.hover)).hover(s => s.bg(t.raised))
          .tooltip(c.keepHistory ? `Next send keeps all ${tokens} tokens.\nClick to compact first` : `Next send compacts ${tokens} tokens first.\nClick to keep full history`)
          .on_click((_e, cx) => c.toggleCompact(cx)).child(icon("minimize-2", 16))
          .when(c.colW >= 480, b => b.child(c.keepHistory ? "Keep" : "Compact")).child(tokens)))
        .when(showSend, e => e.child(h_flex().flex_none().size(size).items_center().justify_center().child(send)))
        .when(showStop, e => e.child(stopButton(t, c.abort, c.question && c.width >= 640 ? 28 : 32, c.stopPhase))));
  }
}

export function stopButton(t, abort, size, phase) {
  const pending = phase === "pending" || phase === "forcing";
  const shortcut = keyHint("stop", { inFields: true });
  return h_flex().id("stop").flex_none().w(size).h(size).rounded(size / 2).items_center().justify_center()
    .bg(alpha(t.ansi1, 0.9)).text_color("#ffffff")
    .when(pending, e => e.opacity(0.64))
    .when(!pending, e => e.cursor_pointer().hover(s => s.bg(t.ansi1)).on_click((_e, cx) => abort(cx)))
    .tooltip(pending ? "Stopping…" : shortcut ? `Interrupt (${shortcut})` : "Interrupt")
    .child(div().w(8).h(8).rounded(1.5).bg("#ffffff"));
}

// The pill a skill token draws in the text (cards.js draws the same in a sent message).
function skillPillEl(tok, t, c) {
  if (!tok.token.id.startsWith("skill:")) return null;
  const h = Math.max(18, Math.min(22, Math.round(tok.line_height) - 2));
  return h_flex().h(h).px(6).gap(4).items_center().rounded(5).text_size(uiSize(c, 12.5)).font_medium()
    .bg(alpha(t.accent, tok.selected ? 0.3 : 0.14)).text_color(t.accent)
    .child(icon("book", 11.5)).child(tok.token.label ?? tok.token.text);
}

// A `@model` mention pill in the composer (T3 Code's ModelMentionChip).
function modelPillEl(tok, t, c) {
  if (!tok.token.id.startsWith("model:")) return null;
  const h = Math.max(18, Math.min(22, Math.round(tok.line_height) - 2));
  const agent = tok.token.agent ?? tok.token.id.split(":")[1] ?? "";
  return h_flex().h(h).px(6).gap(4).items_center().rounded(5).text_size(uiSize(c, 12.5)).font_medium()
    .bg(alpha(t.foreground, tok.selected ? 0.18 : 0.08)).border_1().border_color(alpha(t.border, 0.7)).text_color(t.foreground)
    .child(providerIcon(agent, 12)).child(tok.token.label ?? tok.token.text);
}

const mdToken = (kind, text, label) => ({ id: `md:${kind}:${++mdSerial}`, text, label });

function mdTokenEl(tok, t, mono, appearance) {
  const size = appearance?.composer?.size ?? 14;
  const kind = MD_KIND.exec(tok.token.id)?.[1];
  if (!kind) return null;
  if (kind === "task" || kind === "done") {
    const s = Math.max(12, Math.min(15, Math.round(tok.line_height) - 6));
    const done = kind === "done";
    return h_flex().w(s).h(s).mx(1).flex_none().items_center().justify_center().rounded(3).border_1().cursor_pointer()
      .border_color(done ? t.accent : alpha(t.foreground, tok.selected ? 0.6 : 0.35)).bg(done ? t.accent : alpha(t.foreground, 0))
      .text_color(t.background).when(done, (e) => e.child(icon("check", s - 3)));
  }
  let el = div().flex_none().max_w(Math.max(40, tok.available_width)).truncate().text_size(size).text_color(t.foreground)
    .child(tok.token.label || tok.token.text);
  if (kind === "boldItalic") el = el.font_bold().italic();
  else if (kind === "bold") el = el.font_bold();
  else if (kind === "italic") el = el.italic();
  else if (kind === "strike") el = el.line_through().text_color(t.muted);
  else if (kind === "code") el = el.font_family(mono).text_size(appearance?.code?.size ?? size * .92).px(4).rounded(4).bg(alpha(t.foreground, 0.08));
  else if (kind === "quote") el = el.border_l_2().border_color(t.dim).pl(8).text_color(t.muted);
  else if (kind === "rule") el = div().w(Math.max(20, tok.available_width - 8)).h(1).bg(t.border);
  else if (kind === "link") el = el.text_color(t.accent).underline();
  else el = el.font_bold().text_size(size * ({ h1: 1.22, h2: 1.11 }[kind] ?? 1));
  return tok.selected ? el.bg(alpha(t.accent, 0.25)) : el;
}

// Where an edit from `a` to `b` ends in `b`: after what was typed or pasted.
function editEnd(a, b) {
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let s = 0;
  while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  return b.length - s;
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
