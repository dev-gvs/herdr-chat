const drafts = new Map();

export function saveDraft(id, ta) {
  if (!id || typeof ta.history_snapshot !== "function" || typeof ta.selected_range !== "function") return;
  drafts.delete(id);
  try {
    drafts.set(id, { text: ta.value(), selection: ta.selected_range(), snapshot: ta.history_snapshot() });
    if (drafts.size > 50) drafts.delete(drafts.keys().next().value);
  } catch {}
}

export function restoreDraft(id, composer, draft) {
  const cached = drafts.get(id);
  const { ta } = composer;
  if (!cached || typeof ta.restore_history !== "function") return;
  const text = draft ?? (ta.value() || cached.text);
  if (text !== cached.text) return;
  try {
    if (ta.value() !== text) composer.set(text);
    ta.restore_history(cached.snapshot);
    ta.set_selected_range(cached.selection);
    composer.cursor = cached.selection.end;
  } catch {
    drafts.delete(id);
  }
}

export function blocked(chat) {
  return Boolean(chat.modalOpen() || (chat.store.state.dialog && !chat.store.state.dialog.review) || chat.specReview?.typing() || chat.picker || chat.find.open ||
    chat.composer.menu?.items?.length || chat.chipPopover.open || chat.stash.open ||
    chat.fileMenu.open || chat.media.open || chat.detailsOpen || chat.relatedOpen ||
    chat.limitsOpen || chat.statusesOpen || chat.planCards.menu || chat.planCards.save ||
    [...chat.mcpCards.flows.values()].some(f => f?.field) || chat.secretCards?.hasFocusField() || Boolean(chat.composer?.pastedSecrets?.openId || chat.composer?.pastedSecrets?.editor));
}

export function pasteToComposer(chat, e, cx) {
  const m = e.modifiers ?? {};
  if (e.key !== "v" || !(m.control || m.ctrl) || m.alt || m.platform || m.meta || m.function ||
      chat.composer.focused || blocked(chat) || typeof cx.read_from_clipboard !== "function") return;
  cx.stop_propagation();
  chat.composer.focus();
  chat.composer.pasteKey(cx);
}

export const navKeys = { home: "home", end: "end", pageup: "pageup", pagedown: "pagedown", undo: "ctrl-z", redo: "ctrl-shift-z" };

export function edges(ta) {
  const keys = [];
  const sel = typeof ta.selected_range === "function" && ta.selected_range();
  if (sel && sel.start === sel.end) {
    if (sel.start === 0) keys.push("home");
    if (sel.end === ta.value().length) keys.push("end");
  }
  if (typeof ta.scroll_state === "function") {
    const state = ta.scroll_state();
    if (state?.can_scroll_up === false) keys.push("pageup");
    if (state?.can_scroll_down === false) keys.push("pagedown");
  }
  if (typeof ta.undo === "function") keys.push("undo");
  if (typeof ta.redo === "function") keys.push("redo");
  return keys;
}

export function navigate(chat, key, cx) {
  if (blocked(chat) || !edges(chat.composer.ta).includes(key)) return;
  const t = chat.timeline;
  if (key === "undo" || key === "redo") chat.composer.ta[key]();
  else if (t.animateTo) {
    const page = t.viewH * 0.85;
    const y = key === "home" ? 0 : key === "end" ? Infinity : t.top + (key === "pageup" ? -page : page);
    t.animateTo(y, cx, key === "end");
  }
  else if (key === "end") t.toBottom();
  else if (key === "home") t.scrollBy(t.total);
  else t.scrollBy((key === "pageup" ? 1 : -1) * t.viewH * 0.85);
  cx.stop_propagation();
  chat.debug.mark();
  cx.notify();
}
