import { uiSize } from "./appearance.js";
import { div } from "gpui-kit";
import { h_flex, v_flex, Popover } from "gpui-base";
import * as herdr from "herdr";
import { exec } from "herdr";
import { alpha, icon } from "./util.js";
import { PLATFORM } from "./platform.js";

export const isPdf = (path) => /\.pdf$/i.test(path ?? "");

// The chat's copy is `<ms>-<hex>-<name>` (host/attachments.ts).
export const fileName = (path) => String(path ?? "").split("/").pop().replace(/^\d{10,}-[0-9a-f]{6}-/, "");

// T3 Code's formatAttachmentSize: the unit is picked after rounding, so 1023.5 KB reads "1.0 MB".
export function formatSize(bytes) {
  const kb = Math.max(1, Math.ceil(bytes / 1024));
  return kb >= 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${kb} KB`;
}

const extension = (name) => /\.([a-z0-9]{1,8})$/i.exec(name)?.[1]?.toUpperCase() ?? "File";

const video = path => /\.(mp4|webm|mkv|mov|m4v|avi)$/i.test(path);

function fileIcon(t, size = 14, path = "") {
  if (video(path)) return h_flex().size(size + 12).rounded(6).bg(t.background).items_center().justify_center().child(icon("play", size));
  if (!isPdf(path)) return icon("file-text", size).text_color(t.muted);
  return div().flex_none().text_color(t.ansi1).child(icon("file", size));
}

// The composer's file list: one row per file chip, its name (a click opens it), size and ✕.
// `chips`: [{chip, i}] with i the chip's index among all the composer's chips (its ids and E2E commands).
export function retryButton(ch, i, t, retry) {
  return h_flex().id(`retry-chip-${i}`).flex_none().w(20).h(20).items_center().justify_center().rounded(5)
    .bg(t.raised).text_color(retry ? t.foreground : t.dim).tooltip(`${ch.error} · Retry upload for ${ch.label}`)
    .when(Boolean(retry), e => e.cursor_pointer().hover(s => s.bg(t.hover))
      .on_click((_e, cx) => { cx.stop_propagation(); retry(ch, cx); }))
    .child(icon("rotate", 13));
}

export function composerFileRows(chips, t, { open, remove, retry, appearance }) {
  return v_flex().px(12).mb(12).gap(4).children(chips.map(({ chip, i }) => h_flex().id(`file-chip-${i}`).min_w(0).py(4).gap(8).items_center().text_size(uiSize({ appearance }, 14))
    .child(fileIcon(t, 14, chip.path))
    .child(div().id(`file-chip-open-${i}`).min_w(0).flex_1().truncate().text_color(t.foreground).cursor_pointer()
      .hover((s) => s.underline()).on_click((_e, cx) => open(chip.path, cx)).child(chip.label))
    .when(Boolean(chip.error), e => e.child(retryButton(chip, i, t, retry)))
    .child(div().flex_none().text_size(uiSize({ appearance }, 12)).text_color(chip.error ? t.ansi1 : t.muted).child(chip.error ? "Failed" : chip.pending ? "Preparing" : chip.bytes != null ? formatSize(chip.bytes) : extension(chip.label)))
    .child(h_flex().id(`chip-x-${i}`).flex_none().w(22).h(22).items_center().justify_center().rounded(6).cursor_pointer().text_color(t.muted)
      .hover((s) => s.text_color(t.foreground).bg(t.hover)).tooltip(`Remove ${chip.label}`)
      .on_click((_e, cx) => { cx.stop_propagation(); remove(i, cx); }).child(icon("x", 11)))));
}

// A sent message's files: a card each, "PDF · 1.2 MB" under the name; a click opens the file.
export function userFileCards(files, owner, t, open, download) {
  return v_flex().gap(6).children(files.map((f, i) => h_flex().id(`file-${owner}-${i}`).w(256).max_w_full().gap(10).items_center()
    .py(8).pl(8).pr(10).rounded(14).bg(alpha(t.background, 0.45)).cursor_pointer().tooltip(f.bytes == null ? `${f.path} (no longer there)` : f.path)
    .on_click((_e, cx) => open(f.path, cx))
    .child(h_flex().flex_none().w(36).h(36).items_center().justify_center().rounded(8).bg(alpha(t.background, 0.6)).child(fileIcon(t, 16, f.path)))
    .child(v_flex().min_w(0).flex_1()
      .child(div().truncate().text_size(13).text_color(t.foreground).font_medium().child(f.name))
      .child(div().text_size(11.5).text_color(t.dim).child(f.bytes == null ? extension(f.name) : `${extension(f.name)} · ${formatSize(f.bytes)}`)))
    .when(Boolean(download && f.bytes != null), el => el.child(h_flex().id(`download-${owner}-${i}`).p(5).rounded(6).tooltip("Download")
      .hover(s => s.bg(t.hover)).on_click((_, cx) => { cx.stop_propagation(); download(f, cx); }).child(icon("arrow-down", 15))))));
}

// The paperclip in the composer's footer.
export function attachButton(t, onClick, state, compact = false) {
  const folder = typeof herdr.pickFolder === "function";
  const trigger = h_flex().id("attach").flex_none().size(compact ? 32 : 28).items_center().justify_center().rounded(8).cursor_pointer()
    .text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
    .tooltip(folder ? "Attach files or a folder" : "Attach files").child(icon("paperclip", compact ? 18 : 16));
  if (!folder && !state.addSecret) return trigger.on_click((_e, cx) => onClick(cx));
  const setOpen = (open, cx) => { state.attachOpen = open; cx.notify(); };
  const row = (name, label, picker) => h_flex().id("attach-" + name).h(28).px(8).gap(8).items_center()
    .text_size(13).rounded(6).cursor_pointer().hover(s => s.bg(t.hover))
    .on_click((_e, cx) => { cx.stop_propagation(); setOpen(false, cx); if (name === "key-round") state.addSecret(cx); else onClick(cx, picker); })
    .child(icon(name, 14)).child(label);
  return Popover.new("attach-menu").anchor("bottom_left").open(Boolean(state.attachOpen))
    .on_open_change(setOpen).trigger(trigger)
    .content(v_flex().min_w(148).p(4).rounded(10).border_1().border_color(t.border).bg(t.popover).shadow_md()
      .child(row("file", "Files…")).when(folder, e => e.child(row("folder", "Folder…", herdr.pickFolder)))
      .when(Boolean(state.addSecret), e => e.child(row("key-round", "Add secret…"))));
}

/** The system's viewer for a file (Preview, the desktop's default). */
export async function openWithSystem(path) {
  const r = await exec(PLATFORM.mac ? "open" : "xdg-open", [path]);
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || `can't open ${path}`);
}

/** The system's file dialog, several files at once. [] when cancelled. */
export async function pickFiles(cwd) {
  const opts = { timeout: 600_000, ...(cwd ? { cwd } : {}) };
  if (PLATFORM.mac) {
    const script = [
      'set picked to choose file with prompt "Attach files" with multiple selections allowed',
      "set out to {}",
      "repeat with f in picked",
      "set end of out to POSIX path of f",
      "end repeat",
      "set AppleScript's text item delimiters to linefeed",
      "out as text",
    ];
    const r = await exec("osascript", script.flatMap((l) => ["-e", l]), opts);
    return r.code === 0 ? lines(r.stdout) : [];
  }
  for (const [cmd, args] of [
    ["zenity", ["--file-selection", "--multiple", "--separator=\n", "--title=Attach files"]],
    ["kdialog", ["--getopenfilename", cwd ?? ".", "--multiple", "--separate-output", "--title", "Attach files"]],
  ]) {
    let r;
    try {
      r = await exec(cmd, args, opts);
    } catch {
      continue; // not installed
    }
    return r.code === 0 ? lines(r.stdout) : [];
  }
  throw new Error("No file dialog: install zenity or kdialog");
}

const lines = (s) => String(s ?? "").split("\n").map((l) => l.trim()).filter((l) => l.startsWith("/"));
