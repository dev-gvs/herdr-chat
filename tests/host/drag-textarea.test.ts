import assert from "node:assert/strict";
import { collectTexts } from "./chat-layout-stubs.ts";
import { test } from "node:test";
import { edges, navigate, pasteToComposer, restoreDraft, saveDraft } from "../../herdr-app/mods/chat/composer-nav.js";

const { default: HerdrChat } = await import("../../herdr-app/mods/chat/main.js");
const { bindComposerKeys } = await import("../../herdr-app/mods/chat/composer.js");
const cx = { notify() {}, stop_propagation() {} };

test("drag shows the attachment hint, leave and drop clear it", () => {
  const chat = Object.assign(Object.create(HerdrChat.prototype), {
    composer: { value: "", focus() {} }, debug: { mark() {} }, selection: {}, announcer: {},
    chipPopover: { view: () => null }, fileMenu: { view: () => null },
  });
  const shown = () => {
    const root = { _children: [] as unknown[], relative() { return this; }, child(el: unknown) { this._children.push(el); return this; } };
    return collectTexts(chat.hud(root)).includes("Drop files to attach");
  };
  for (const active of [true, false, true]) {
    chat.setFileDrag(active, cx);
    assert.equal(shown(), active);
  }
  chat.drop([], cx);
  assert.equal(shown(), false);
});

function pane() {
  return { modalOpen: () => false, store: { state: {} }, find: { open: false }, stash: {}, chipPopover: {}, fileMenu: {},
    media: {}, planCards: {}, mcpCards: { flows: new Map() }, composer: { focused: false, ta: {}, focus() {}, pasteKey() {} } };
}

test("only plain edge keys get Input bindings and scroll the timeline", () => {
  bindComposerKeys({ bind_keys(keys: { context: string; keystroke: string }[]) {
    const chords = keys.filter(k => k.context.startsWith("HerdrChatNav")).map(k => k.keystroke);
    assert.deepEqual(chords, ["home", "end", "pageup", "pagedown", "ctrl-z", "ctrl-shift-z"]);
  } });
  const moves: number[] = [];
  const chat = { ...pane(), timeline: { viewH: 100, total: 500, scrollBy: (n: number) => moves.push(n), toBottom: () => moves.push(-500) }, debug: { mark() {} } };
  const sel = { start: 1, end: 1 };
  const scroll = { can_scroll_up: true, can_scroll_down: true };
  const ta = chat.composer.ta = { selected_range: () => sel, value: () => "ab", scroll_state: () => scroll };
  assert.deepEqual(edges(ta), []);
  sel.start = 0;
  sel.end = 2;
  assert.deepEqual(edges(ta), []);
  sel.end = 0;
  scroll.can_scroll_up = false;
  assert.deepEqual(edges(ta), ["home", "pageup"]);
  for (const key of ["home", "pageup", "shift-home", "ctrl-pageup", "alt-home", "cmd-home", "end"]) navigate(chat, key, cx);
  sel.start = sel.end = 2;
  scroll.can_scroll_down = false;
  navigate(chat, "end", cx);
  navigate(chat, "pagedown", cx);
  chat.find.open = true;
  navigate(chat, "pagedown", cx);
  assert.deepEqual(moves, [500, 85, -500, -85]);
});

test("matching remount restores selection and both history directions", () => {
  const selection = { start: 1, end: 2 };
  const snapshot = { undo: ["a"], redo: ["abc"] };
  saveDraft("chat", { value: () => "ab", selected_range: () => selection, history_snapshot: () => snapshot });
  const restored: unknown[] = [];
  const ta = { value: () => "ab", restore_history: (s: unknown) => restored.push(s), set_selected_range: (s: unknown) => restored.push(s) };
  restoreDraft("chat", { ta }, "changed");
  restoreDraft("other", { ta }, "ab");
  assert.deepEqual(restored, []);
  restoreDraft("chat", { ta }, "ab");
  assert.deepEqual(restored, [snapshot, selection]);
});

test("pane paste redirects Ctrl+V with or without Shift only outside other inputs", () => {
  const chat = pane();
  const calls: string[] = [];
  chat.composer.focus = () => { calls.push("focus"); };
  chat.composer.pasteKey = () => { calls.push("paste"); };
  const paste = (modifiers = { control: true, shift: false }) =>
    pasteToComposer(chat, { key: "v", modifiers }, { ...cx, read_from_clipboard: () => "text" });
  paste();
  paste({ control: true, shift: true });
  paste({ control: false, shift: false });
  chat.composer.focused = true;
  paste();
  chat.composer.focused = false;
  chat.find.open = true;
  paste();
  chat.find.open = false;
  chat.mcpCards.flows.set("login", { field: {} });
  paste();
  chat.mcpCards.flows.clear();
  chat.modalOpen = () => true;
  paste();
  assert.deepEqual(calls, ["focus", "paste", "focus", "paste"]);
});

test("a remounted editor can undo and redo with the restored history", () => {
  const chat = { ...pane(), debug: { mark() {} } };
  let value = "";
  let history: string[] = [];
  const ta = chat.composer.ta = {
    value: () => value,
    restore_history: (saved: string[]) => { history = saved; },
    set_selected_range() {},
    undo() { value = history[0]!; },
    redo() { value = history[1]!; },
  };
  saveDraft("remount", { value: () => "ab", selected_range: () => ({ start: 1, end: 1 }), history_snapshot: () => ["a", "ab"] });
  restoreDraft("remount", { ta, set(text: string) { value = text; } }, null);
  assert.equal(value, "ab");
  navigate(chat, "undo", cx);
  assert.equal(value, "a");
  navigate(chat, "redo", cx);
  assert.equal(value, "ab");
});
