import { appHome } from "herdr";
import { div, image } from "gpui-kit";
import { h_flex, v_flex, Popover, ScrollHandle } from "gpui-base";
import { homeRel, icon, relTime } from "./util.js";
import { parseSent, partText } from "./quote.js";

const KEY = "herdr-chat.stash";
export const STASH_MAX = 100; // T3's MAX_STASH_ENTRIES
const SNIPPET = 90;
const pictures = x => (x.images ?? []).filter(a => /\.(png|jpe?g|jfif|gif|webp)$/i.test(a.path));

function excerpt(text) {
  const groups = typeof Intl !== "undefined" && Intl.Segmenter
    ? new Intl.Segmenter().segment(text)
    : text.matchAll(/(?:\p{Regional_Indicator}{2}|.)(?:\p{M}|\p{Emoji_Modifier}|\u200d.)*/gu);
  let result = "", n = 0;
  for (const part of groups) {
    if (++n > SNIPPET) return result.trimEnd() + "…";
    result += part.segment ?? part[0];
  }
  return result;
}

export function stashEntries() {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(list) ? list.filter((x) => x && typeof x.id === "string" && typeof x.text === "string") : [];
  } catch {
    return [];
  }
}

function save(list) {
  const raw = localStorage.getItem(KEY);
  if (raw != null && !Array.isArray(JSON.parse(raw))) throw new Error("Unreadable stash");
  const value = JSON.stringify(list.slice(0, STASH_MAX));
  localStorage.setItem(KEY, value);
  if (localStorage.getItem(KEY) !== value) throw new Error("Could not verify stash");
}

export function snippet(entry) {
  const sent = parseSent(entry.text);
  const line = sent.parts.map((p) => (typeof p === "string" ? p : ` “${partText(p)}” `)).join("").replace(/\s+/g, " ").trim();
  if (line) return excerpt(line);
  const n = entry.images?.length ?? 0;
  return n ? `${n} attachment${n === 1 ? "" : "s"}` : "Empty prompt";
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

  transfer(entry, action, cx, done) {
    if (this.busy) return;
    if (!entry.images?.length) return done(entry, cx);
    this.busy = true;
    cx.spawn(async cx => {
      try {
        const { paths } = await this.v.req("stash_files", { entry: entry.id, action, paths: entry.images.map(x => x.path) }, cx);
        const images = entry.images.flatMap((x, i) => paths[i] ? [{ ...x, path: paths[i] }] : []);
        done({ ...entry, images }, cx);
        if (images.length !== paths.length) this.v.flash("Some attachments are no longer readable", cx);
      } catch (e) {
        this.v.flash("Could not " + action + " stash attachments · " + e.message, cx);
      } finally {
        this.busy = false;
        cx.notify();
      }
    });
  }

  discard(id) {
    this.v.req("stash_files", { entry: id, action: "delete" }).catch(() => {});
  }

  // Ctrl+S.
  key(cx) {
    const v = this.v;
    if (this.busy) return v.flash("Saving or restoring attachments…", cx);
    if (v.editingQueued?.saving || v.heldSend) return v.flash("Finish the pending send or edit first", cx);
    const c = v.composer;
    const text = c.value.replace(/\s+$/, "");
    const images = c.chips.filter((x) => !x.pending).map((x) => ({ path: x.path, size: x.size ?? null, bytes: x.bytes }));
    if (c.chips.some(x => x.error)) return v.flash("Retry or remove failed attachments before stashing", cx);
    if (c.chips.some((x) => x.pending)) return v.flash("An image is still being attached: stash again once it's in", cx);
    if (!text && !images.length) {
      const list = this.entries();
      if (!list.length) return v.flash("Nothing stashed yet.", cx);
      if (list.length === 1) return this.restore(list[0].id, cx);
      return this.setOpen(!this.open && list.length > 0, cx);
    }
    const list = this.entries();
    if (list.length >= STASH_MAX) return v.flash(`The stash holds ${STASH_MAX} prompts. Put one back or delete one to make room`, cx);
    const editing = v.editingQueued;
    const wire = v.quotes.wrap(text, c);
    const entry = { id: `s-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, text: wire, images, at: Date.now() };
    this.transfer(entry, "save", cx, (saved, cx) => {
      if (v.editingQueued !== editing || editing?.saving || v.heldSend || v.quotes.wrap(c.value.replace(/\s+$/, ""), c) !== wire || c.chips.length !== images.length || images.some((x, i) => x.path !== c.chips[i].path)) {
        this.discard(entry.id);
        return v.flash("Draft changed, stash again", cx);
      }
      this.commit(saved, cx);
    });
  }

  commit(entry, cx) {
    const v = this.v, c = v.composer;
    const list = this.entries();
    try {
      if (list.length >= STASH_MAX) throw new Error("Full");
      save([entry, ...list]);
    } catch {
      if (entry.images.length) this.discard(entry.id);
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
    this.discard(id);
  }

  restore(id, cx) {
    const v = this.v;
    const list = this.entries();
    const entry = list.find((x) => x.id === id);
    if (!entry) return;
    this.transfer(entry, "restore", cx, (saved, cx) => this.merge(saved, cx));
  }

  merge(entry, cx) {
    const v = this.v, c = v.composer, id = entry.id;
    const list = this.entries();
    const original = list.find(x => x.id === id);
    if (!original) return;
    if (!entry.text && !entry.images?.length) return v.flash("No readable attachments in this stash", cx);
    const now = c.value.trim() ? parseSent(v.quotes.wrap(c.value.replace(/\s+$/, ""), c)) : { parts: [], reply: null };
    const back = parseSent(entry.text);
    const parts = now.parts.length ? [...now.parts, "\n\n", ...back.parts] : back.parts;
    v.quotes.restoreParts(c, { parts, reply: now.reply ?? back.reply });
    const have = new Set(c.chips.map((x) => x.path));
    for (const img of entry.images ?? []) if (!have.has(img.path)) c.addChip(img.path, img);
    try { save(list.filter((x) => x.id !== id)); }
    catch { return v.flash("Draft restored, but could not remove the stash", cx); }
    if (original.images?.length) this.discard(id);
    this.open = false;
    c.focus();
    v.debug.mark();
    cx.notify();
  }

  remove(id, cx) {
    const list = this.entries().filter((x) => x.id !== id);
    if (this.busy) return;
    try { save(list); } catch { return this.v.flash("Could not remove stash", cx); }
    this.discard(id);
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

  badge(t, { tiny = false } = {}) {
    const list = this.entries();
    if (!list.length) return null;
    const chip = h_flex().id("chip-stash").h(24).bg(t.raised).border_1().border_color(t.border)
      .transition("opacity", { duration: 200, easing: "ease-out" }).opacity(this.open ? 1 : 0.9).px(tiny ? 6 : 8).gap(5).items_center().rounded(8).flex_none().cursor_pointer()
      .text_size(11.5).text_color(t.muted).hover((st) => st.bg(t.hover).text_color(t.foreground))
      .when(this.open, (e) => e.bg(t.hover))
      .tooltip(`${list.length} stashed prompt${list.length === 1 ? "" : "s"}`)
      .child(icon("bookmark", 12.5)).child(div().id("stash-count").w(7 * String(list.length).length)
        .transition("width", { duration: 180, easing: "ease-out" }).child(String(list.length)));
    return Popover.new("stash").track_focus(this.focus).anchor("bottom_right").open(this.open)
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
      .children(pictures(x).slice(0, 3).map((a, j) => {
        const path = homeRel(a.path, appHome());
        return path ? image(path).w(16).h(16).rounded(4).ml(j ? -14 : 0) : icon("image", 16);
      }))
      .child(v_flex().flex_1().min_w(0)
        .child(div().min_w(0).truncate().text_size(12.5).text_color(t.foreground).child(snippet(x)))
        .child(h_flex().gap(6).text_size(11).text_color(t.dim)
          .child(div().child(relTime(x.at, now)))
          .when((x.images?.length ?? 0) > 0, (e) => e.child(h_flex().gap(3).items_center().child(icon("paperclip", 10)).child([pictures(x).length && pictures(x).length + " img", x.images.length > pictures(x).length && (x.images.length - pictures(x).length) + " file(s)"].filter(Boolean).join(" · "))))))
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
