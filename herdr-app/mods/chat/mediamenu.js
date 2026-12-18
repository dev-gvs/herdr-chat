// An image's right-click menu (T3 Code's MediaActions), on an answer's images
// (mdimages.js) and in the viewer (viewer.js): the items, wording and order are
// T3 Code's, with "Open in default app" for its "Open in file viewer".
//
//   Copy full path · Copy relative path   a local file (relative: inside the chat's folder)
//   Copy URL                              a web image
//   Open in default app                   the file, or the cached copy of a web image
//   Save image                            into a folder picked (no save dialog in Herdr):
//                                         under its own name, "name (2).png" when that is taken
//   Copy image                            the image's bytes, with its MIME type
//
// The menu is a Popup pinned to where the right press was. A source is
// {name, path (the cached file, under the app's home), file?, url?, cwd?}.
// Everything runs in the mod, so the viewer, which has no host connection,
// does the same.

import { div } from "gpui-kit";
import { v_flex, h_flex, Popup } from "gpui-base";
import { exec, pickFolder } from "herdr";
import { openWithSystem } from "./attach.js";
import { PLATFORM } from "./platform.js";
import { baseName, uiScale } from "./util.js";

const MIME = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", jfif: "image/jpeg", gif: "image/gif", webp: "image/webp", bmp: "image/bmp", svg: "image/svg+xml" };
const IMAGE_EXT = /\.(png|jpe?g|jfif|gif|webp|bmp|svg|avif|heic|heif|tiff?|ico)$/i;

const extOf = (p) => /\.(\w+)$/.exec(p ?? "")?.[1]?.toLowerCase() ?? "";

// T3 Code's mediaReferenceFileName: the source's own name, else the alt text; with the cached file's extension when it has none.
export function fileName(src) {
  let name = "";
  const from = src.file ?? src.url ?? "";
  if (from) {
    try {
      name = decodeURIComponent(baseName(from.replace(/[?#].*$/, "")));
    } catch {
      name = baseName(from.replace(/[?#].*$/, ""));
    }
  }
  name = (name || src.name || "image").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "_").trim() || "image";
  const ext = extOf(src.path);
  return IMAGE_EXT.test(name) || !ext ? name : `${name}.${ext}`;
}

// The path inside the chat's folder, or null.
function relative(file, cwd) {
  if (!file || !cwd) return null;
  const root = cwd.replace(/\/+$/, "");
  return file.startsWith(`${root}/`) ? file.slice(root.length + 1) : null;
}

// The menu's items for a source, as T3 Code lists them.
export function menuItems(src) {
  const ready = Boolean(src.path);
  const items = [];
  if (src.file) {
    items.push({ id: "copy-full-path", label: "Copy full path" });
    if (relative(src.file, src.cwd)) items.push({ id: "copy-relative-path", label: "Copy relative path" });
  } else if (src.url) items.push({ id: "copy-url", label: "Copy URL" });
  if (src.gallery) items.push({ id: "gallery", label: "Open in gallery" });
  items.push({ id: "open", label: "Open in default app", disabled: !ready && !src.file });
  items.push({ id: "save", label: "Save image", disabled: !ready });
  items.push({ id: "copy-image", label: "Copy image", disabled: !ready || PLATFORM.win });
  return items;
}

const FAILED = {
  "copy-full-path": "Could not copy full path", "copy-relative-path": "Could not copy relative path", "copy-url": "Could not copy URL",
  open: "Could not open in default app", save: "Could not save image", "copy-image": "Could not copy image",
};

// The image's bytes on the clipboard: wl-copy (Wayland) or xclip (X11) on Linux, AppleScript on macOS.
export async function copyImage(path) {
  const ext = extOf(path);
  const mime = MIME[ext] ?? "image/png";
  let r;
  if (PLATFORM.mac) {
    const cls = { png: "«class PNGf»", jpg: "JPEG picture", jpeg: "JPEG picture", jfif: "JPEG picture", gif: "GIF picture", bmp: "«class BMP »" }[ext];
    if (!cls) throw new Error(`a ${ext.toUpperCase()} image can't go on the clipboard here. Save the image instead.`);
    r = await exec("osascript", ["-e", `set the clipboard to (read (POSIX file ${JSON.stringify(path)}) as ${cls})`]);
  } else {
    // The copier stays behind to serve the clipboard: its output goes nowhere, or exec would wait on it.
    const script = 'if [ -n "$WAYLAND_DISPLAY" ] && command -v wl-copy >/dev/null 2>&1; then wl-copy --type "$1" <"$2" >/dev/null 2>&1; '
      + 'elif [ -n "$DISPLAY" ] && command -v xclip >/dev/null 2>&1; then xclip -selection clipboard -t "$1" -i "$2" >/dev/null 2>&1; '
      + 'else echo "Image copying needs wl-copy (Wayland) or xclip (X11)." >&2; exit 127; fi';
    r = await exec("sh", ["-c", script, "sh", mime, path], { timeout: 10_000 });
  }
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || "the clipboard refused it");
}

// The cached file copied into a picked folder, under a name not taken there: {dest, renamed}, or null when
// cancelled. By a shell, not the mod's fs: that writes only under the app's own folders.
export function saveAttachment(file) {
  return save(file, null, String(file.name).replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").replace(/^\.*$/, "attachment"));
}

async function save(src, into = null, attachment = null) {
  if (PLATFORM.win) throw new Error("saving isn't available on Windows yet");
  const folder = into ?? (await pickFolder({ prompt: attachment ? "Save file to" : "Save image to" }));
  if (!folder) return null;
  const name = attachment ?? fileName(src);
  const dot = name.lastIndexOf(".");
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  const script = 'dest="$1/$2"; n=2; while [ -e "$dest" ] || [ -L "$dest" ]; do dest="$1/$3 ($n)$4"; n=$((n+1)); done; cp -- "$5" "$dest" && printf %s "$dest"';
  const r = await exec("sh", ["-c", script, "sh", folder.replace(/\/+$/, ""), name, stem, ext, src.path], { timeout: 30_000 });
  if (r.code !== 0 || !r.stdout) throw new Error((r.stderr || r.stdout).trim() || `can't write in ${folder}`);
  return { dest: r.stdout, renamed: baseName(r.stdout) !== name };
}

export class MediaMenu {
  // say(text, cx): a line for the person (the chat's hint line, the viewer's header).
  // retry(itemId, cx): an answer's failed images fetched again (the chat's host; the viewer has none).
  constructor({ say, retry = null }) {
    this.say = say;
    this.retry = retry;
    this.open = null; // {on, x, y, src}: `on` is the image (or anything else) it opened on
    this.last = null; // what the last action did, for the debug dump
  }

  // A right press on `on` (an image): the menu at the pointer (layout px in the element the press landed on).
  show(on, e, src, cx) {
    const p = local(e);
    this.open = { on, x: p.x, y: p.y, src, n: (this.open?.n ?? 0) + 1 };
    cx.stop_propagation();
    cx.notify();
  }

  close(cx) {
    if (!this.open) return;
    this.open = null;
    cx?.notify();
  }

  // The menu, when it's open on `on`: put it in that element's relative() wrapper.
  view(on, t) {
    const o = this.open;
    if (!o || o.on !== on) return null;
    const rows = menuItems(o.src).map((it) => h_flex().id(`media-menu-${it.id}`).h(28).px(10).items_center().rounded(6).text_size(12.5)
      .when(Boolean(it.disabled), (e) => e.text_color(t.dim))
      .when(!it.disabled, (e) => e.text_color(t.foreground).cursor_pointer().hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { cx.stop_propagation(); void this.act(it.id, o.src, cx); }))
      .child(it.label));
    const card = v_flex().id("media-menu").min_w(180).p(4).gap(1).rounded(10).border_1().border_color(t.border).bg(t.popover).shadow_md()
      .on_mouse_down_out((_e, cx) => this.close(cx))
      .children(rows);
    return Popup.new(`media-menu-at-${o.n}`, div().w(0).h(0)).absolute().left(o.x).top(o.y).anchor("top_left").content(card);
  }

  // `into`: the folder to save in without asking (the E2E's command; no dialog can be driven there).
  async act(id, src, cx, into = null) {
    this.open = null;
    cx.notify();
    try {
      if (id === "gallery") return src.gallery(cx);
      if (id === "copy-full-path" || id === "copy-relative-path" || id === "copy-url") {
        const text = id === "copy-url" ? src.url : id === "copy-full-path" ? src.file : relative(src.file, src.cwd);
        cx.write_to_clipboard(text);
        this.done(id, `Copied ${id === "copy-url" ? "URL" : id === "copy-full-path" ? "full path" : "relative path"}`, cx);
      } else if (id === "open") {
        await openWithSystem(src.file ?? src.path);
        this.done(id, null, cx);
      } else if (id === "save") {
        this.say("Preparing image download…", cx);
        const r = await save(src, into);
        this.done(id, r ? (r.renamed ? `Saved as ${baseName(r.dest)}: ${fileName(src)} is already there` : `Saved ${r.dest}`) : "", cx);
      } else if (id === "copy-image") {
        this.say("Copying image…", cx);
        await copyImage(src.path);
        this.done(id, "Copied image", cx);
      }
    } catch (e) {
      this.last = { id, error: String(e?.message ?? e) };
      this.say(`${FAILED[id]}: ${this.last.error}`, cx);
    }
  }

  done(id, text, cx) {
    this.last = { id, ok: true, text };
    if (text !== null) this.say(text, cx);
  }

  dump() {
    return { open: this.open ? { name: this.open.src.name, items: menuItems(this.open.src).map((i) => (i.disabled ? `(${i.label})` : i.label)) } : null, last: this.last };
  }
}

// An event's point in the element it was delivered to, in layout px.
function local(e) {
  const k = uiScale();
  if (e.local_position) return { x: e.local_position.x / k, y: e.local_position.y / k };
  if (e.bounds) return { x: (e.position.x - e.bounds.x) / k, y: (e.position.y - e.bounds.y) / k };
  return { x: 0, y: 0 };
}
