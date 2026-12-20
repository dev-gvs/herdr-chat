import { div } from "gpui-kit";
import { v_flex, h_flex, Popover } from "gpui-base";
import { copyImage } from "./mediamenu.js";
import { PLATFORM } from "./platform.js";
import { icon } from "./util.js";
import { FORMATS, toHtml, toPngPage } from "./mdtable.js";
import { owners } from "./codeview.js";

const COPIED_MS = 1200;
const menus = new Map(); // "<owner>|<table>" → open
const copied = new Map(); // "<owner>|<table>" → when

const keyOf = (owner, id) => `${owner ?? ""}|${id}`;

export function tableMenuItems(canPng) {
  return [...FORMATS.map(({ id, label }) => ({ id, label })), ...(canPng ? [{ id: "png", label: "Copy as PNG" }] : [])];
}

function done(k, cx) {
  copied.set(k, Date.now());
  cx.notify();
  if (typeof cx.spawn !== "function") return;
  cx.spawn(async (cx) => {
    await cx.sleep(COPIED_MS);
    if (Date.now() - (copied.get(k) ?? 0) >= COPIED_MS) copied.delete(k);
    cx.notify();
  });
}

export function copyTable(owner, id, table, format, cx) {
  const k = keyOf(owner, id);
  menus.delete(k);
  const chat = owners.get(owner);
  const fmt = FORMATS.find((f) => f.id === format);
  if (fmt) {
    const text = fmt.text(table);
    const plain = () => {
      try { return cx.write_to_clipboard(text) !== false; } catch { return false; }
    };
    let ok;
    if (format === "html" || format === "chat") {
      const html = '<meta charset="utf-8">' + toHtml(table);
      // Some hosts coerce every clipboard argument with String().
      const payload = Object.defineProperty({ text, html }, Symbol.toPrimitive, { value: () => text });
      let written;
      try {
        written = cx.write_to_clipboard(payload);
      } catch {
        written = false;
      }
      ok = written !== false || plain();
      if (written === false && ok) chat?.flash?.("Copied plain text only. Rich clipboard unavailable.", cx);
    } else ok = plain();
    if (!ok) {
      chat?.flash?.("Could not copy table", cx);
      cx.notify();
      return;
    }
    if (chat) chat.lastCopy = { id: `table:${id}`, format, len: text.length };
    return done(k, cx);
  }
  if (format !== "png" || !chat?.req) return;
  cx.notify();
  cx.spawn(async (cx) => {
    try {
      const r = await chat.req("html_preview", { html: toPngPage(table) }, cx);
      if (!r?.image) throw new Error(r?.error || "the host couldn't draw it");
      await copyImage(r.image);
      chat.lastCopy = { id: `table:${id}`, format, image: r.image };
      done(k, cx);
    } catch (e) {
      chat.flash?.(`Could not copy table as PNG: ${String(e?.message ?? e)}`, cx);
    }
  });
}

export function tableWithMenu(id, table, el, opts) {
  if (!opts?.t) return el;
  const t = opts.t;
  const k = keyOf(opts.owner, id);
  const chat = owners.get(opts.owner);
  const isCopied = copied.has(k) && Date.now() - copied.get(k) < COPIED_MS;
  const label = isCopied ? "Copied" : "Copy table";
  const items = tableMenuItems(Boolean(chat?.req) && !PLATFORM.win);
  const row = (it) => h_flex().id(`table-copy-${id}-${it.id}`).h(28).px(8).items_center().rounded(6).text_size(12.5).text_color(t.foreground)
    .cursor_pointer().hover((s) => s.bg(t.hover))
    .on_click((_e, cx) => { cx.stop_propagation(); copyTable(opts.owner, id, table, it.id, cx); })
    .child(it.label);
  const menu = Popover.new(`table-menu-${id}`).anchor("top_right").open(menus.get(k) === true)
    .on_open_change((open, cx) => { if (open) menus.set(k, true); else menus.delete(k); cx.notify(); })
    .trigger(h_flex().id(`table-copy-${id}`).w(24).h(24).items_center().justify_center().rounded(6).cursor_pointer()
      .text_color(isCopied ? t.ansi2 : t.muted).hover((s) => s.bg(t.hover).text_color(isCopied ? t.ansi2 : t.foreground))
      .tooltip(label).child(icon(isCopied ? "check" : "copy", 12)))
    .content(v_flex().min_w(180).p(4).gap(1).rounded(10).border_1().border_color(t.border).bg(t.popover).shadow_md().children(items.map(row)));
  return v_flex().min_w(0).child(el).child(div().mt(2).flex().justify_end().child(menu));
}

export const tableMenuState = () => ({ open: [...menus.keys()], copied: [...copied.keys()] });
