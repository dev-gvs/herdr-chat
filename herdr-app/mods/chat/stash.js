// The prompt stash (T3 Code's ComposerStashMenu and useComposerStash): Ctrl+S (⌘S) puts the composer's prompt
// aside, with its quotes, reply and images, and empties it; the stash's badge in the footer lists what's there,
// and a click puts one back.
//
// - T3's rules: at most 100 prompts, the newest first, shared by every chat; Ctrl+S on an empty composer puts
//   back the only one, else opens the list; a prompt put back goes after what the composer has, a blank line
//   between, and leaves the stash.
// - A prompt is kept as it would be sent (quote.js wrap): its quotes and reply come back with it.
// - Images are kept by path: one deleted since comes back as a chip of a missing file, as a dropped one would.

import { div } from "gpui-kit";
import { h_flex, v_flex, Popover, ScrollHandle } from "gpui-base";
import { icon, relTime } from "./util.js";
import { parseSent, partText } from "./quote.js";

const KEY = "herdr-chat.stash";
export const STASH_MAX = 100; // T3's MAX_STASH_ENTRIES
const SNIPPET = 90;

export function stashEntries() {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(list) ? list.filter((x) => x && typeof x.id === "string" && typeof x.text === "string") : [];
  } catch {
    return [];
  }
}

function save(list) {
  localStorage.setItem(KEY, JSON.stringify(list.slice(0, STASH_MAX)));
}

export function snippet(entry) {
  const sent = parseSent(entry.text);
  const line = sent.parts.map((p) => (typeof p === "string" ? p : ` “${partText(p)}” `)).join("").replace(/\s+/g, " ").trim();
  if (line) return line.length <= SNIPPET ? line : `${line.slice(0, SNIPPET).trimEnd()}…`;
  const n = entry.images?.length ?? 0;
  return n ? `${n} image${n === 1 ? "" : "s"}` : "Empty prompt";
}

export class Stash {
  constructor(view, focus) {
    this.focus = focus;
    this.v = view;
    this.scroll = ScrollHandle.new();
    this.index = 0;
    this.open = false;
  }

  entries() {
    return stashEntries();
  }

  // Ctrl+S.
  key(cx) {
    const v = this.v;
    if (v.editingQueued?.saving || v.heldSend) return v.flash("Finish the pending send or edit first", cx);
    const c = v.composer;
    const text = c.value.replace(/\s+$/, "");
    const images = c.chips.filter((x) => !x.pending).map((x) => ({ path: x.path, size: x.size ?? null }));
    if (c.chips.some(x => x.error)) return v.flash("Retry or remove failed attachments before stashing", cx);
    if (c.chips.some((x) => x.pending)) return v.flash("An image is still being attached: stash again once it's in", cx);
    if (!text && !images.length) {
      const list = this.entries();
      if (list.length === 1) return this.restore(list[0].id, cx);
      return this.setOpen(!this.open && list.length > 0, cx);
    }
    const list = this.entries();
    if (list.length >= STASH_MAX) return v.flash(`The stash holds ${STASH_MAX} prompts. Put one back or delete one to make room`, cx);
    const wire = v.quotes.wrap(text, c);
    const entry = { id: `s-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, text: wire, images, at: Date.now() };
    try {
      save([entry, ...list]);
    } catch {
      return v.flash("Could not save to the stash", cx);
    }
    if (v.editingQueued?.id) return v.finishRevision(cx, "stash", undefined, undefined, entry.id);
    v.editingQueued = null;
    c.clear();
    v.quotes.clear();
    v.flash(`Stashed · ${list.length + 1} in the stash`, cx);
  }

  rollback(id) {
    save(this.entries().filter(entry => entry.id !== id));
  }

  restore(id, cx) {
    const v = this.v;
    const list = this.entries();
    const entry = list.find((x) => x.id === id);
    if (!entry) return;
    const c = v.composer;
    const now = c.value.trim() ? parseSent(v.quotes.wrap(c.value.replace(/\s+$/, ""), c)) : { parts: [], reply: null };
    const back = parseSent(entry.text);
    const parts = now.parts.length ? [...now.parts, "\n\n", ...back.parts] : back.parts;
    v.quotes.restoreParts(c, { parts, reply: now.reply ?? back.reply });
    const have = new Set(c.chips.map((x) => x.path));
    for (const img of entry.images ?? []) if (!have.has(img.path)) c.addChip(img.path, { size: img.size });
    save(list.filter((x) => x.id !== id));
    this.open = false;
    c.focus();
    v.debug.mark();
    cx.notify();
  }

  remove(id, cx) {
    const list = this.entries().filter((x) => x.id !== id);
    save(list);
    if (!list.length) return this.setOpen(false, cx);
    this.index = Math.min(this.index, list.length - 1);
    this.scroll.scroll_to_item(this.index);
    this.v.debug.mark();
    cx.notify();
  }

  setOpen(on, cx) {
    this.open = on;
    this.index = 0;
    if (on) {
      this.scroll.scroll_to_item(0);
    }
    this.v.debug.mark();
    cx.notify();
  }

  navigate(action, cx) {
    const list = this.entries();
    if (!list.length || action === "escape") return this.setOpen(false, cx);
    const current = Math.min(this.index, list.length - 1);
    if (action === "enter") return this.restore(list[current].id, cx);
    if (action === "delete") return this.remove(list[current].id, cx);
    this.index = (current + (action === "up" ? -1 : 1) + list.length) % list.length;
    this.scroll.scroll_to_item(this.index);
    this.v.debug.mark();
    cx.notify();
  }

  // ComposerStashBadge: the count, in the footer; null with nothing stashed.
  badge(t, { tiny = false } = {}) {
    const list = this.entries();
    if (!list.length) return null;
    const chip = h_flex().id("chip-stash").h(28).px(tiny ? 6 : 8).gap(5).items_center().rounded(8).flex_none().cursor_pointer()
      .text_size(11.5).text_color(t.muted).hover((st) => st.bg(t.hover).text_color(t.foreground))
      .when(this.open, (e) => e.bg(t.hover))
      .tooltip(`${list.length} stashed prompt${list.length === 1 ? "" : "s"}`)
      .child(icon("bookmark", 12.5)).child(String(list.length));
    return Popover.new("stash").track_focus(this.focus).anchor("bottom_left").open(this.open)
      .on_open_change((on, cx) => this.setOpen(on, cx))
      .trigger(chip)
      .content(this.menu(t, list));
  }

  menu(t, list) {
    const now = Date.now();
    const rows = list.map((x, i) => h_flex().id(`stash-${x.id}`).flex_none().h(44).border_1().border_color(i === this.index ? t.accent : t.popover)
      .when(i === this.index, e => e.bg(t.hover))
      .on_mouse_move((_e, cx) => {
        if (i === this.index) return;
        this.index = i;
        this.v.debug.mark();
        cx.notify();
      }).px(8).py(4).gap(10).items_center().rounded(7).cursor_pointer()
      .hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.restore(x.id, cx))
      .child(v_flex().flex_1().min_w(0)
        .child(div().min_w(0).truncate().text_size(12.5).text_color(t.foreground).child(snippet(x)))
        .child(h_flex().gap(6).text_size(11).text_color(t.dim)
          .child(div().child(relTime(x.at, now)))
          .when((x.images?.length ?? 0) > 0, (e) => e.child(h_flex().gap(3).items_center().child(icon("image", 10)).child(String(x.images.length))))))
      .child(div().id(`stash-del-${x.id}`).p(3).rounded(5).text_color(t.dim).cursor_pointer()
        .hover((s) => s.text_color(t.foreground).bg(t.raised)).tooltip("Delete")
        .on_click((_e, cx) => { cx.stop_propagation(); this.remove(x.id, cx); })
        .child(icon("x", 12))));
    return v_flex().id("stash-list").track_focus(this.focus).key_context("HerdrChatStash")
      .on_action("herdrchat_stash_up", (_e, cx) => this.navigate("up", cx))
      .on_action("herdrchat_stash_down", (_e, cx) => this.navigate("down", cx))
      .on_action("herdrchat_stash_restore", (_e, cx) => this.navigate("enter", cx))
      .on_action("herdrchat_stash_delete", (_e, cx) => this.navigate("delete", cx))
      .w(360).max_h(360).p(4).gap(1).rounded(10).border_1().border_color(t.border).bg(t.popover).shadow_md().overflow_hidden()
      .child(h_flex().px(8).pt(4).pb(2).text_size(11).text_color(t.dim)
        .child(div().flex_1().child("Stashed prompts")).child(div().child("Enter to put back · Ctrl+Backspace to delete")))
      .child(v_flex().id("stash-scroll").max_h(315).overflow_y_scroll().track_scroll(this.scroll).gap(1).children(rows));
  }

  dump() {
    return { open: this.open, index: this.index, entries: this.entries().map((x) => ({ id: x.id, snippet: snippet(x), images: x.images?.length ?? 0 })) };
  }
}

// Type to focus (T3's composerFocusRedirect): a letter typed while the keys are elsewhere in the chat (the
// timeline, a card's button) goes into the composer instead of being lost.
export function typedChar(e) {
  const m = e?.modifiers ?? {};
  if (m.control || m.platform || m.alt || m.function) return null;
  const ch = e?.key_char;
  return typeof ch === "string" && [...ch].length === 1 && /\P{C}/u.test(ch) && ch !== " " ? ch : null;
}
