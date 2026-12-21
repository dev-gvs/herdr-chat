// Composer pasted-secret interceptor & chips (T3 Code's PastedSecretChips, 1-to-1).
// Detects raw API tokens or KEY=value env blocks pasted into the composer, pulls them out into
// amber `🔑 NAME ▾` chips with an inline inspect/rename/paste-as-is/remove popover, and stages
// them into RAM-only 0600 files via `secret_stage_pasted` when the user clicks "Secure all" or sends.
import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { alpha, icon } from "./util.js";

const AMBER = "#f59e0b";

const KNOWN_TOKEN_PATTERNS = [
  { re: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g, name: "ANTHROPIC_API_KEY" },
  { re: /\bsk-proj-[A-Za-z0-9_-]{20,}\b/g, name: "OPENAI_API_KEY" },
  { re: /\bsk-[A-Za-z0-9]{24,}\b/g, name: "OPENAI_API_KEY" },
  { re: /\b(?:ghp|gho|ghs|ghu)_[A-Za-z0-9]{24,}\b/g, name: "GITHUB_TOKEN" },
  { re: /\bgithub_pat_[A-Za-z0-9_]{30,}\b/g, name: "GITHUB_TOKEN" },
  { re: /\bglpat-[A-Za-z0-9_-]{18,}\b/g, name: "GITLAB_TOKEN" },
  { re: /\bxox[baprs]-[A-Za-z0-9-]{16,}\b/g, name: "SLACK_TOKEN" },
  { re: /\bAIza[0-9A-Za-z_-]{30,}\b/g, name: "GOOGLE_API_KEY" },
  { re: /\bAKIA[0-9A-Z]{16}\b/g, name: "AWS_ACCESS_KEY_ID" },
  { re: /\bhf_[A-Za-z0-9]{24,}\b/g, name: "HF_TOKEN" },
  { re: /\bnpm_[A-Za-z0-9]{24,}\b/g, name: "NPM_TOKEN" },
  { re: /\bpypi-[A-Za-z0-9_-]{24,}\b/g, name: "PYPI_TOKEN" },
];

const SECRET_KEY_HINT = /(?:KEY|TOKEN|SECRET|PASS(?:WORD)?|AUTH|CREDENTIAL|DSN|WEBHOOK|API_KEY|PRIVATE|BEARER|COOKIE|SESSION)/i;
const ENV_LINE_RE = /^\s*(?:export\s+)?([A-Z][A-Z0-9_]{2,})\s*=\s*(.+?)\s*$/;
const PEM_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]+?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;

function stripQuotes(val) {
  if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
    return val.slice(1, -1);
  }
  return val;
}

function uniqueName(base, used) {
  if (!used.has(base)) { used.add(base); return base; }
  let n = 2;
  while (used.has(`${base}_${n}`)) n++;
  const out = `${base}_${n}`;
  used.add(out);
  return out;
}

/**
 * Scan pasted text for secrets. Returns `{ secrets: [{ name, value, raw }], remainder }` or `null`
 * if nothing secret-like was found.
 */
export function detectPastedSecrets(text) {
  if (!text || text.length < 12 || text.length > 64_000) return null;
  const found = [];
  const usedNames = new Set();
  let work = text;

  // 1. Private key blocks.
  work = work.replace(PEM_RE, (match) => {
    found.push({ name: uniqueName("PRIVATE_KEY", usedNames), value: match, raw: match });
    return "";
  });

  // 2. KEY=value lines (env paste).
  const lines = work.split(/\r?\n/);
  const keptLines = [];
  for (const line of lines) {
    const m = ENV_LINE_RE.exec(line);
    if (m) {
      const key = m[1];
      const val = stripQuotes(m[2].trim());
      if (val.length >= 8 && !/^\$\{?[A-Za-z0-9_]+\}?$/.test(val) && (SECRET_KEY_HINT.test(key) || KNOWN_TOKEN_PATTERNS.some((p) => { p.re.lastIndex = 0; return p.re.test(val); }))) {
        found.push({ name: uniqueName(key, usedNames), value: val, raw: line });
        continue;
      }
    }
    keptLines.push(line);
  }
  work = keptLines.join("\n");

  // 3. Standalone known token prefixes in remaining text.
  for (const pat of KNOWN_TOKEN_PATTERNS) {
    pat.re.lastIndex = 0;
    work = work.replace(pat.re, (match) => {
      found.push({ name: uniqueName(pat.name, usedNames), value: match, raw: match });
      return "";
    });
  }

  if (!found.length) return null;
  return { secrets: found, remainder: work.replace(/\n{3,}/g, "\n\n").trim() };
}

function maskPreview(val) {
  if (!val) return "••••";
  if (val.length <= 10) return "••••••••";
  return `${val.slice(0, 4)}••••${val.slice(-4)}`;
}

let chipSeq = 0;

export class PastedSecrets {
  constructor() {
    this.items = []; // { id, name, value, raw }
    this.openId = null;
    this.revealed = false;
    this.nameField = null;
  }

  get count() {
    return this.items.length;
  }

  add(detected) {
    const used = new Set(this.items.map(item => item.name));
    for (const s of detected) {
      const name = uniqueName(s.name, used);
      this.items.push({ id: `ps-${++chipSeq}`, name, value: s.value, raw: s.raw });
    }
  }

  closePopover() {
    this.openId = null;
    this.revealed = false;
    this.nameField?.release?.();
    this.nameField = null;
  }

  openChip(item, cx) {
    if (this.openId === item.id) {
      this.closePopover();
      return cx?.notify?.();
    }
    this.closePopover();
    this.openId = item.id;
    this.revealed = false;
    this.nameField = InputState.new({ value: item.name, placeholder: "SECRET_NAME" });
    this.nameField.on?.("change", (_e, c) => {
      const next = this.nameField.value().toUpperCase().replace(/[^A-Z0-9_]/g, "_");
      if (next) item.name = next;
      c?.notify?.();
    });
    cx?.notify?.();
  }

  remove(id, cx) {
    if (this.openId === id) this.closePopover();
    this.items = this.items.filter((x) => x.id !== id);
    cx?.notify?.();
  }

  takeRaw(id) {
    const idx = this.items.findIndex((x) => x.id === id);
    if (idx < 0) return null;
    const [removed] = this.items.splice(idx, 1);
    if (this.openId === id) this.closePopover();
    return removed.raw;
  }

  takeAllRaw() {
    const text = this.items.map((x) => x.raw).join("\n");
    this.clear();
    return text;
  }

  clear() {
    this.editor?.close();
    this.closePopover();
    this.items = [];
  }

  // Exact T3 Code PastedSecretChips row: amber `🔑 NAME ▾` pills + Secure all + Paste as is.
  view(t, mono, { onSecureAll, onPasteAsIs, onPasteOne }) {
    if (!this.items.length) return null;
    const open = this.openId ? this.items.find((x) => x.id === this.openId) ?? null : null;

    const row = h_flex().id("pasted-secrets").px(12).pb(8).gap(6).flex_wrap().items_center()
      .children(this.items.map((item) => h_flex().id(`psec-chip-${item.id}`).h(24).px(8).gap(5).items_center().rounded(6).cursor_pointer()
        .border_1().border_color(alpha(AMBER, this.openId === item.id ? 0.65 : 0.35))
        .bg(alpha(AMBER, this.openId === item.id ? 0.2 : 0.12))
        .text_color(AMBER).text_size(11.5).font_family(mono).font_medium()
        .hover((x) => x.bg(alpha(AMBER, 0.22)))
        .on_click((_e, cx) => { cx.stop_propagation(); this.openChip(item, cx); })
        .child(icon("key-round", 11.5))
        .child(item.name)
        .child(icon("chevron-down", 11))))
      .child(h_flex().id("psec-secure-all").h(24).px(9).gap(4).items_center().rounded(6).cursor_pointer()
        .bg(t.solid).text_color(t.solid_foreground).text_size(11.5).font_medium()
        .hover((x) => x.opacity(0.9))
        .on_click((_e, cx) => { cx.stop_propagation(); onSecureAll?.(cx); })
        .child(icon("shield-check", 11.5)).child(this.items.length > 1 ? "Secure all" : "Secure"))
      .child(h_flex().id("psec-paste-all").h(24).px(8).items_center().rounded(6).cursor_pointer()
        .text_size(11.5).text_color(t.muted).hover((x) => x.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => { cx.stop_propagation(); onPasteAsIs?.(cx); })
        .child("Paste as is"));

    if (!open || !this.nameField) return row;

    const pop = v_flex().id(`psec-pop-${open.id}`).mx(12).mb(8).p(10).gap(8).rounded(9)
      .border_1().border_color(alpha(AMBER, 0.4)).bg(t.background)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .child(h_flex().gap(8).items_center()
        .child(div().text_size(11.5).text_color(t.muted).child("Name"))
        .child(div().flex_1().min_w(0).child(Input.new(this.nameField).h(26).px(7).rounded(6).border_1().border_color(t.input).bg(t.surface).font_family(mono).text_size(12)))
        .child(h_flex().id(`psec-pop-close-${open.id}`).w(22).h(22).items_center().justify_center().rounded(5).cursor_pointer()
          .text_color(t.dim).hover((x) => x.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => { cx.stop_propagation(); this.closePopover(); cx.notify(); })
          .child(icon("x", 12))))
      .child(h_flex().gap(8).items_center()
        .child(div().flex_1().min_w(0).truncate().px(8).py(4).rounded(6).bg(t.surface).font_family(mono).text_size(11.5).text_color(t.muted)
          .child(this.revealed ? open.value : maskPreview(open.value)))
        .child(h_flex().id(`psec-pop-eye-${open.id}`).w(26).h(26).items_center().justify_center().rounded(6).cursor_pointer()
          .text_color(t.dim).hover((x) => x.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => { cx.stop_propagation(); this.revealed = !this.revealed; cx.notify(); })
          .child(icon(this.revealed ? "eye-off" : "eye", 13))))
      .child(h_flex().gap(6).items_center()
        .child(h_flex().id(`psec-pop-raw-${open.id}`).h(24).px(8).items_center().rounded(6).cursor_pointer()
          .border_1().border_color(t.input).text_size(11.5).text_color(t.foreground).hover((x) => x.bg(t.hover))
          .on_click((_e, cx) => { cx.stop_propagation(); onPasteOne?.(open.id, cx); })
          .child("Paste as is"))
        .child(h_flex().id(`psec-pop-del-${open.id}`).h(24).px(8).items_center().rounded(6).cursor_pointer()
          .text_size(11.5).text_color(t.ansi1).hover((x) => x.bg(alpha(t.ansi1, 0.12)))
          .on_click((_e, cx) => { cx.stop_propagation(); this.remove(open.id, cx); })
          .child("Remove")));

    return v_flex().child(pop).child(row);
  }
}

export function secretNameError(name, taken) {
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(name) || detectPastedSecrets(name))
    return "Use a key name of up to 64 letters, numbers or underscores. Start with a letter or underscore.";
  return taken.some(x => x.name === name) ? "That name is already in use." : "";
}

export function sentSecrets(text) {
  const refs = [];
  const body = text.replace(/^\[Secret ([A-Za-z_][A-Za-z0-9_]{0,63}) saved securely to RAM file: ([^\r\n]+[\\/]pasted[\\/][^\r\n/\\]+[\\/][a-f0-9]{12}-\1)\]$/gm,
    (_, name, path) => { refs.push({ name, path }); return ""; });
  return { refs, text: refs.length ? body.trimEnd() : text };
}

export class SecretEditor {
  constructor(owner, cx) {
    this.owner = owner;
    this.key = InputState.new({ placeholder: "API_KEY" });
    this.value = InputState.new({ placeholder: "Secret value" });
    this.value.set_masked(true);
    this.key.on("submit", () => this.value.focus());
    this.value.on("submit", (_, ctx) => this.finish(ctx, true));
    for (const field of [this.key, this.value]) field.on("change", (_, ctx) => ctx.notify());
    cx.timer.after(0, () => { if (owner.editor === this) this.key.focus(); });
  }

  close() {
    this.owner.editor = null;
    this.value.set_value("");
    this.key.release();
    this.value.release();
  }

  finish(cx, add) {
    if (add) {
      const name = this.key.value().trim();
      const value = this.value.value();
      if (secretNameError(name, this.owner.items) || !value.trim() || value.includes("\0")) return;
      this.owner.add([{ name, value, raw: name + "=" + value }]);
    }
    this.close();
    this.owner.onFinish?.(cx);
    cx.notify();
  }

  view(t, mono) {
    const name = this.key.value().trim();
    const warning = name && secretNameError(name, this.owner.items);
    const enabled = Boolean(name && !warning && this.value.value().trim() && !this.value.value().includes("\0"));
    const field = state => Input.new(state).h(32).px(8).rounded(6).bg(t.surface)
      .border_1().border_color(t.input).font_family(mono).text_size(13);
    const button = (id, label, fn) => h_flex().id("secret-editor-" + id).h(28).px(10).rounded(6)
      .items_center().child(label).when(!!fn, el => el.cursor_pointer().hover(s => s.opacity(.86))
        .on_click((_, cx) => fn(cx)));
    return v_flex().id("add-secret").on_mouse_down("left", (_, cx) => cx.stop_propagation()).mx(10).mt(8).p(12).gap(8).rounded(10).bg(t.popover)
      .border_1().border_color(t.border).text_size(13).text_color(t.foreground)
      .child(h_flex().gap(6).items_center().child(icon("key-round", 14)).child("Add secret"))
      .child(field(this.key))
      .when(Boolean(warning), e => e.child(div().text_color(t.blocked).child(warning)))
      .child(field(this.value))
      .child(div().text_size(12).text_color(t.muted).child("The agent receives a temporary file path. Keep the value out of your message."))
      .child(h_flex().gap(6).items_center()
        .child(button("paste", "Paste value", cx => {
          const text = cx.read_from_clipboard();
          if (text) this.value.set_value(text);
          this.value.focus();
        }).bg(t.hover))
        .child(div().flex_1())
        .child(button("cancel", "Cancel", cx => this.finish(cx, false)))
        .child(button("add", "Add secret", enabled && (cx => this.finish(cx, true)))
          .bg(t.accent).text_color(t.accent_foreground ?? "#ffffff").opacity(enabled ? 1 : .5)));
  }
}
