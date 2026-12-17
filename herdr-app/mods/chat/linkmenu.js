// Right-click context menu for file paths and links (T3 Code's MarkdownFileLink menu):
//   Open in editor · Open diff (when in a turn diff) · Reveal in File Manager ·
//   Copy relative path · Copy full path

import { div } from "gpui-kit";
import { v_flex, h_flex, Popup } from "gpui-base";
import { openWithSystem } from "./attach.js";
import { icon, uiScale } from "./util.js";

function parentDir(abs) {
  const clean = String(abs ?? "").replace(/[\\/]+$/, "");
  const i = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"));
  return i > 0 ? clean.slice(0, i) : clean || "/";
}

function withPos(path, line) {
  return line && line > 1 ? `${path}:${line}` : path;
}

function localPos(e, root) {
  const k = uiScale();
  const p = e?.position ?? e?.local_position ?? { x: 0, y: 0 };
  const rx = e?.position && root ? root.x : 0;
  const ry = e?.position && root ? root.y : 0;
  return { x: Math.max(8, Math.round(((p.x ?? 0) - rx) / k)), y: Math.max(8, Math.round(((p.y ?? 0) - ry) / k)) };
}

export function fileMenuItems(target) {
  if (target?.url) return [
    { id: "browser", label: "Open in browser", icon: "globe" },
    { id: "copy-link", label: "Copy link", icon: "copy" },
  ];
  const items = [];
  if (target?.openDiff) items.push({ id: "open-diff", label: "Open diff", icon: "file-diff" });
  items.push({ id: "open-editor", label: "Open in editor", icon: "pencil" });
  items.push({ id: "reveal", label: "Reveal in File Manager", icon: "folder" });
  if (target?.rel) items.push({ id: "copy-relative", label: "Copy relative path", icon: "copy" });
  items.push({ id: "copy-full", label: "Copy full path", icon: "copy" });
  return items;
}

export class FileLinkMenu {
  constructor({ openFile, say }) {
    this.openFile = openFile;
    this.say = say;
    this.open = null; // { id, x, y, target }
    this.last = null;
  }

  show(id, e, target, cx, root = null) {
    if (!target?.abs && !target?.url) return;
    const p = localPos(e, root);
    this.open = { id, x: p.x, y: p.y, target, n: (this.open?.n ?? 0) + 1 };
    cx?.stop_propagation?.();
    cx?.notify?.();
  }

  close(cx) {
    if (!this.open) return;
    this.open = null;
    cx?.notify?.();
  }

  run(action, cx) {
    const target = this.open?.target;
    this.open = null;
    if (!target) return;
    this.last = { action, path: target.abs, line: target.line ?? null };
    if (action === "browser" && target.url) {
      openWithSystem(target.url).catch(e => this.say?.(String(e), cx));
    } else if (action === "copy-link" && target.url) {
      cx.write_to_clipboard(target.url);
      this.say?.("Copied link", cx);
    } else if (action === "open-diff" && target.openDiff) {
      target.openDiff(cx);
    } else if (action === "open-editor") {
      this.openFile(target.abs, target.line ?? 1, cx);
    } else if (action === "reveal") {
      openWithSystem(parentDir(target.abs)).catch((e) => this.say?.(`Could not reveal file: ${e?.message ?? e}`, cx));
    } else if (action === "copy-relative" && target.rel) {
      cx.write_to_clipboard(withPos(target.rel, target.line));
      this.say?.("Copied relative path", cx);
    } else if (action === "copy-full") {
      cx.write_to_clipboard(withPos(target.abs, target.line));
      this.say?.("Copied full path", cx);
    }
    cx.notify();
  }

  view(t) {
    if (!this.open) return null;
    const { x, y, target, n } = this.open;
    const items = fileMenuItems(target);
    const card = v_flex().id(`file-menu-${n}`).min_w(196).p(4).gap(1).rounded(10).border_1().border_color(t.border).bg(t.popover).shadow_md()
      .on_mouse_down_out((_e, cx) => this.close(cx))
      .children(items.map((it) => h_flex().id(`file-menu-act-${it.id}`).h(28).px(8).gap(8).items_center().rounded(6)
        .text_size(12.5).text_color(t.foreground).cursor_pointer().hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { cx.stop_propagation(); this.run(it.id, cx); })
        .child(icon(it.icon, 13).text_color(t.muted))
        .child(it.label)));
    return Popup.new(`file-menu-pop-${n}`, div().w(0).h(0)).absolute().left(x).top(y).anchor("top_left").content(card);
  }

  dump() {
    return {
      open: this.open ? { id: this.open.id, path: this.open.target.abs, rel: this.open.target.rel, line: this.open.target.line ?? null, items: fileMenuItems(this.open.target).map((x) => x.id) } : null,
      last: this.last,
    };
  }
}
