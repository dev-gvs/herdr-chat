// Inline secret request card (T3 Code's SecretRequestCard, 1-to-1) backed by Bitwarden/Vaultwarden
// or manual entry. Pending requests show the rounded-xl card with amber KeyRoundIcon, privacy
// ShieldCheckIcon tooltip, reason + clickable HostLink, Bitwarden fuzzy item picker / inline unlock,
// or masked manual InputGroup with eye reveal toggle. Resolved requests collapse in place to a
// quiet WorkLogRow (`✓ LABEL · Saved securely` or `− LABEL · Declined`).
//
// InputState instances are created ONLY in `sync()` and event handlers, never inside `view()`.
import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { exec } from "herdr";
import { alpha, glass, icon, message, spinner } from "./util.js";
import { PLATFORM } from "./platform.js";

const AMBER = "#f59e0b";

function openUrl(url, cx) {
  if (!/^https?:\/\//i.test(url)) return;
  if (typeof cx.open_url === "function") cx.open_url(url);
  else void exec(PLATFORM.mac ? "open" : "xdg-open", [url]).catch(() => {});
}

function hostOf(url) {
  try {
    const m = /^https?:\/\/([^/?#]+)/i.exec(url);
    return m ? m[1] : url;
  } catch {
    return url;
  }
}

export function scoreBwItem(item, query) {
  const q = String(query ?? "").trim().toLowerCase();
  if (!q) return 1;
  const hay = [item.name, item.username, ...(item.uris ?? []), ...(item.fields ?? []).map((f) => f.label)].join(" ").toLowerCase();
  if (item.name.toLowerCase().startsWith(q)) return 4;
  if (hay.includes(q)) return 2;
  let i = 0;
  for (const ch of hay) if (ch === q[i]) i++;
  return i === q.length ? 1 : 0;
}

export function filterBwItems(items, query, limit = 6) {
  if (!Array.isArray(items) || !items.length) return [];
  const scored = [];
  for (const it of items) {
    const s = scoreBwItem(it, query);
    if (s > 0) scored.push({ it, s });
  }
  scored.sort((a, b) => b.s - a.s || a.it.name.localeCompare(b.it.name));
  return scored.slice(0, limit).map((x) => x.it);
}

export class SecretCards {
  constructor(v) {
    this.v = v;
    // itemId -> per-card live UI state
    this.cards = new Map();
  }

  hasFocusField() {
    return this.cards.size > 0;
  }

  drop(id) {
    const st = this.cards.get(id);
    if (!st) return;
    st.pwField?.release?.();
    for (const f of st.vars.values()) {
      f.manualField?.release?.();
      f.searchField?.release?.();
    }
    this.cards.delete(id);
  }

  releaseAll() {
    for (const id of [...this.cards.keys()]) this.drop(id);
  }

  // Called from record/snapshot handlers (event/task context, never inside render).
  sync(items, cx) {
    const activeIds = new Set();
    for (const it of items ?? []) {
      if (it?.kind !== "secret_request" || it.state !== "pending") continue;
      activeIds.add(it.id);
      if (this.cards.has(it.id)) continue;
      this.initCard(it, cx);
    }
    for (const id of [...this.cards.keys()]) {
      if (!activeIds.has(id)) this.drop(id);
    }
  }

  initCard(it, cx) {
    const pwField = InputState.new({ placeholder: `Master password for ${hostOf(it.vaultServer || "Bitwarden")}…` });
    pwField.set_masked?.(true);
    pwField.on?.("change", (_e, c) => { this.v.debug?.mark(); c?.notify?.(); });

    const vars = new Map();
    for (const v of it.vars ?? []) {
      const manualField = InputState.new({ placeholder: v.file ? "Paste secret file contents…" : "Paste secret value…" });
      manualField.set_masked?.(true);
      manualField.on?.("change", (_e, c) => { this.v.debug?.mark(); c?.notify?.(); });

      const searchField = InputState.new({
        placeholder: `Search ${it.vaultLabel || "Bitwarden"}…`,
        value: v.remembered?.itemName ?? "",
      });
      searchField.on?.("change", (_e, c) => { this.v.debug?.mark(); c?.notify?.(); });

      vars.set(v.name, {
        manualField,
        revealed: false,
        searchField,
        selectedItemId: v.remembered?.itemId ?? null,
        selectedItemName: v.remembered?.itemName ?? null,
        selectedField: v.remembered?.field ?? "login.password",
      });
    }

    const st = {
      item: it,
      source: "bitwarden", // "bitwarden" | "manual"
      bwStatus: "loading", // "loading" | "unlocked" | "locked" | "unauthenticated" | "error"
      bwEmail: null,
      bwItems: [],
      pwField,
      pwRevealed: false,
      unlocking: false,
      syncing: false,
      submitting: false,
      lease: false,
      showCmd: false,
      error: null,
      vars,
    };
    this.cards.set(it.id, st);
    if (cx) this.checkBwStatus(it, cx);
  }

  checkBwStatus(it, cx) {
    const st = this.cards.get(it.id);
    if (!st) return;
    st.bwStatus = "loading";
    st.error = null;
    cx.spawn(async (cx) => {
      try {
        const res = await this.v.req("secret_bw_status", { vault: it.vault }, cx);
        if (this.cards.get(it.id) !== st) return;
        st.bwStatus = res.status || "unauthenticated";
        st.bwEmail = res.userEmail ?? null;
        if (Array.isArray(res.items)) st.bwItems = res.items;
        if (res.error) st.error = res.error;
        if (st.bwStatus === "unauthenticated" || st.bwStatus === "error") {
          // Still let user switch back to Bitwarden after `bw login`, but start on Manual if not logged in.
          st.source = "manual";
        }
      } catch (e) {
        if (this.cards.get(it.id) !== st) return;
        st.bwStatus = "error";
        st.error = message(e);
        st.source = "manual";
      }
      this.v.debug?.mark();
      cx.notify();
    });
  }

  unlock(it, cx) {
    const st = this.cards.get(it.id);
    if (!st || st.unlocking) return;
    const password = st.pwField.value();
    if (!password) {
      st.error = "Enter your Bitwarden master password.";
      return cx.notify();
    }
    st.unlocking = true;
    st.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const res = await this.v.req("secret_bw_unlock", { vault: it.vault, password }, cx);
        if (this.cards.get(it.id) !== st) return;
        st.pwField.set_value("");
        st.bwStatus = "unlocked";
        st.bwItems = Array.isArray(res.items) ? res.items : [];
        st.unlocking = false;
      } catch (e) {
        if (this.cards.get(it.id) !== st) return;
        st.unlocking = false;
        st.error = message(e);
      }
      this.v.debug?.mark();
      cx.notify();
    });
  }

  syncVault(it, cx) {
    const st = this.cards.get(it.id);
    if (!st || st.syncing) return;
    st.syncing = true;
    st.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const res = await this.v.req("secret_bw_sync", { vault: it.vault }, cx);
        if (this.cards.get(it.id) !== st) return;
        st.bwItems = Array.isArray(res.items) ? res.items : [];
        st.syncing = false;
      } catch (e) {
        if (this.cards.get(it.id) !== st) return;
        st.syncing = false;
        st.error = message(e);
      }
      this.v.debug?.mark();
      cx.notify();
    });
  }

  lockVault(it, cx) {
    const st = this.cards.get(it.id);
    if (!st) return;
    cx.spawn(async (cx) => {
      await this.v.req("secret_bw_lock", { vault: it.vault }, cx).catch(() => {});
      if (this.cards.get(it.id) !== st) return;
      st.bwStatus = "locked";
      st.bwItems = [];
      st.error = null;
      this.v.debug?.mark();
      cx.notify();
    });
  }

  submit(it, cx) {
    const st = this.cards.get(it.id);
    if (!st || st.submitting) return;
    const entries = {};
    for (const v of it.vars ?? []) {
      const vs = st.vars.get(v.name);
      if (!vs) continue;
      if (st.source === "bitwarden") {
        if (!vs.selectedItemId) {
          st.error = `Pick a Bitwarden item for ${v.name}.`;
          return cx.notify();
        }
        entries[v.name] = {
          mode: "bw",
          itemId: vs.selectedItemId,
          field: vs.selectedField || "login.password",
          itemName: vs.selectedItemName || vs.selectedItemId,
        };
      } else {
        const val = vs.manualField.value();
        if (!val) {
          st.error = `Enter a value for ${v.name}.`;
          return cx.notify();
        }
        entries[v.name] = { mode: "manual", value: val };
      }
    }
    st.submitting = true;
    st.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await this.v.req("secret_submit", { item: it.id, entries, lease: st.lease }, cx);
        if (this.cards.get(it.id) === st) this.drop(it.id);
        this.v.composer?.focus();
      } catch (e) {
        if (this.cards.get(it.id) !== st) return;
        st.submitting = false;
        st.error = message(e);
      }
      this.v.debug?.mark();
      cx.notify();
    });
  }

  decline(it, cx) {
    const st = this.cards.get(it.id);
    if (st?.submitting) return;
    if (st) st.submitting = true;
    cx.notify();
    cx.spawn(async (cx) => {
      await this.v.req("secret_decline", { item: it.id }, cx).catch(() => {});
      this.drop(it.id);
      this.v.composer?.focus();
      this.v.debug?.mark();
      cx.notify();
    });
  }

  // Exact T3 Code collapsed WorkLogRow + pending SecretRequestCard.
  view(it, c) {
    const t = c.t;
    if (it.state !== "pending") {
      const saved = it.state === "saved";
      const detail = saved
        ? it.source === "lease" ? "Provided via 15m lease" : it.source === "bitwarden" ? "Saved securely · Bitwarden" : "Saved securely"
        : "Declined";
      return h_flex().id(`sec-${it.id}`).gap(6).py(2).items_center().text_size(12.5)
        .child(saved ? icon("check", 12.5).text_color(t.ansi2) : div().text_color(t.dim).child("−"))
        .child(div().min_w(0).truncate().font_medium().text_color(t.muted).child(it.label || "Secret"))
        .child(div().text_color(t.dim).child("·"))
        .child(div().min_w(0).truncate().text_color(t.dim).child(detail));
    }

    const st = this.cards.get(it.id);
    if (!st) {
      return h_flex().id(`sec-${it.id}`).gap(8).items_center().text_size(12.5).text_color(t.muted)
        .child(icon("key-round", 13).text_color(AMBER)).child(`Secret requested: ${it.label}`);
    }

    const isWork = it.vault === "work";
    const vaultTint = isWork ? t.ansi1 : AMBER;
    const btn = (id, label, primary, fn, { disabled = false, ic = null } = {}) => h_flex().id(id).h(28).px(11).gap(6).items_center().rounded(7)
      .border_1().border_color(primary ? t.solid : t.input).bg(primary ? t.solid : alpha(t.background, 0))
      .text_color(primary ? t.solid_foreground : t.foreground).text_size(12.5).font_medium()
      .when(disabled, (e) => e.opacity(0.5))
      .when(!disabled, (e) => e.cursor_pointer().hover((x) => x.bg(primary ? t.solid : t.hover).opacity(primary ? 0.9 : 1)).on_click(fn))
      .children(ic ? [icon(ic, 12.5)] : []).child(label);

    const pill = (id, label, active, fn) => h_flex().id(id).h(24).px(9).items_center().rounded(6).text_size(11.5).font_medium()
      .cursor_pointer()
      .border_1().border_color(active ? alpha(t.foreground, 0.22) : alpha(t.border, 0.5))
      .bg(active ? t.raised : alpha(t.background, 0))
      .text_color(active ? t.foreground : t.muted)
      .hover((x) => x.bg(t.hover))
      .on_click(fn)
      .child(label);

    // Outer card header (T3 Code: amber KeyRoundIcon, truncated label, right ShieldCheckIcon tooltip).
    const header = h_flex().px(10).py(7).gap(8).items_center()
      .child(icon("key-round", 14).text_color(AMBER))
      .child(div().flex_1().min_w(0).truncate().text_size(13).font_medium().text_color(t.foreground).child(it.label || "Secret"))
      .child(h_flex().px(7).h(20).items_center().rounded(5).border_1().border_color(alpha(vaultTint, 0.35)).bg(alpha(vaultTint, 0.1))
        .text_size(10.5).font_medium().text_color(vaultTint).child(isWork ? "Work Bitwarden" : "Vaultwarden"))
      .child(h_flex().id(`sec-shield-${it.id}`).w(22).h(22).items_center().justify_center().rounded(6)
        .text_color(t.dim).hover((x) => x.text_color(t.foreground).bg(t.hover))
        .tooltip("Private — injected directly into the command's environment (or RAM file) and redacted from output. Never shown to the model or saved in chat history.")
        .child(icon("shield-check", 14)));

    // Reason + optional clickable HostLink + collapsible command preview.
    const reasonRow = h_flex().gap(6).items_center().flex_wrap()
      .child(div().text_size(12.5).line_height("18px").text_color(t.muted).child(it.reason || "Provide secret to continue"))
      .when(Boolean(it.url), (e) => e.child(h_flex().id(`sec-url-${it.id}`).gap(3).items_center().cursor_pointer()
        .text_size(12).text_color(t.accent).hover((x) => x.underline())
        .on_click((_e, cx) => openUrl(it.url, cx))
        .child(hostOf(it.url)).child(icon("external-link", 11))));

    const cmdText = Array.isArray(it.command) && it.command.length ? `$ ${it.command.join(" ")}` : "";
    const cmdRow = cmdText ? h_flex().id(`sec-cmd-${it.id}`).px(8).py(4).gap(6).items_center().rounded(6)
      .bg(alpha(t.foreground, 0.04)).border_1().border_color(alpha(t.border, 0.45)).cursor_pointer()
      .on_click((_e, cx) => { st.showCmd = !st.showCmd; cx.notify(); })
      .child(icon("terminal", 11.5).text_color(t.dim))
      .child(div().flex_1().min_w(0).font_family(c.mono).text_size(11.5).text_color(t.dim)
        .when(!st.showCmd, (e) => e.truncate())
        .child(cmdText)) : null;

    // Source selector row (Bitwarden / Manual value + sync & lock when unlocked).
    const sourceRow = h_flex().gap(6).items_center()
      .child(pill(`sec-src-bw-${it.id}`, "Bitwarden", st.source === "bitwarden", (_e, cx) => {
        st.source = "bitwarden";
        st.error = null;
        if (st.bwStatus === "error" || st.bwStatus === "unauthenticated") this.checkBwStatus(it, cx);
        cx.notify();
      }))
      .child(pill(`sec-src-manual-${it.id}`, "Value", st.source === "manual", (_e, cx) => {
        st.source = "manual";
        st.error = null;
        cx.notify();
      }))
      .when(st.source === "bitwarden" && st.bwStatus === "unlocked", (e) => e
        .child(div().flex_1())
        .child(h_flex().id(`sec-sync-${it.id}`).h(24).px(7).gap(4).items_center().rounded(6).cursor_pointer()
          .text_size(11).text_color(t.muted).hover((x) => x.bg(t.hover).text_color(t.foreground))
          .tooltip("Sync Bitwarden vault")
          .on_click((_e, cx) => this.syncVault(it, cx))
          .child(st.syncing ? spinner(11, t.muted) : icon("rotate", 11.5)).child("Sync"))
        .child(h_flex().id(`sec-lock-${it.id}`).h(24).px(7).gap(4).items_center().rounded(6).cursor_pointer()
          .text_size(11).text_color(t.muted).hover((x) => x.bg(t.hover).text_color(t.foreground))
          .tooltip("Lock vault in memory")
          .on_click((_e, cx) => this.lockVault(it, cx))
          .child(icon("lock", 11.5)).child("Lock")));

    const body = v_flex().gap(10).p(12).rounded(8).bg(t.background).border_1().border_color(alpha(t.border, 0.45))
      .child(reasonRow)
      .children(cmdRow ? [cmdRow] : [])
      .child(sourceRow);

    // Body: Bitwarden mode vs Manual InputGroup mode.
    if (st.source === "bitwarden") {
      if (st.bwStatus === "loading") {
        body.child(h_flex().gap(8).py(6).items_center().text_size(12).text_color(t.muted)
          .child(spinner(12, t.muted)).child(`Checking ${it.vaultLabel}…`));
      } else if (st.bwStatus === "locked") {
        const unlockRow = h_flex().h(32).rounded(7).border_1().border_color(t.input).bg(t.surface).items_center()
          .child(h_flex().px(8).items_center().text_color(t.dim).child(icon("lock", 13)))
          .child(div().id(`sec-pw-${it.id}`).flex_1().min_w(0).key_context("HerdrChatDialog")
            .on_action("herdrchat_dialog_enter", (_e, cx) => this.unlock(it, cx))
            .on_action("herdrchat_dialog_escape", (_e, cx) => this.decline(it, cx))
            .child(Input.new(st.pwField).h(30).px(4).bg(alpha(t.background, 0)).text_size(12.5)))
          .child(h_flex().id(`sec-pw-eye-${it.id}`).w(28).h(28).items_center().justify_center().cursor_pointer()
            .text_color(t.dim).hover((x) => x.text_color(t.foreground))
            .on_click((_e, cx) => {
              st.pwRevealed = !st.pwRevealed;
              st.pwField.set_masked?.(!st.pwRevealed);
              cx.notify();
            })
            .child(icon(st.pwRevealed ? "eye-off" : "eye", 13.5)));
        body.child(h_flex().gap(8).items_center()
          .child(div().flex_1().min_w(0).child(unlockRow))
          .child(btn(`sec-unlock-${it.id}`, st.unlocking ? "Unlocking…" : "Unlock", true, (_e, cx) => this.unlock(it, cx), { disabled: st.unlocking })));
      } else if (st.bwStatus === "unauthenticated" || st.bwStatus === "error") {
        body.child(h_flex().gap(8).items_center().py(4)
          .child(div().flex_1().min_w(0).text_size(12).text_color(t.muted)
            .child(`Bitwarden CLI is not logged in for ${it.vaultServer}. Log in once with \`bw login\` or switch to Value.`))
          .child(btn(`sec-bw-retry-${it.id}`, "Retry", false, (_e, cx) => this.checkBwStatus(it, cx))));
      } else {
        // Unlocked: fuzzy item picker per requested var.
        for (const v of it.vars ?? []) {
          const vs = st.vars.get(v.name);
          if (!vs) continue;
          const q = vs.searchField.value();
          const matches = filterBwItems(st.bwItems, q, 6);
          const selected = st.bwItems.find((x) => x.id === vs.selectedItemId) ?? null;

          const inputGroup = h_flex().h(32).rounded(7).border_1().border_color(t.input).bg(t.surface).items_center()
            .child(h_flex().h_full().px(8).items_center().border_r_1().border_color(alpha(t.border, 0.7))
              .font_family(c.mono).text_size(11.5).text_color(t.muted).child(v.file ? `${v.name} (file)` : v.name))
            .child(h_flex().pl(8).items_center().text_color(t.dim).child(icon("search", 12.5)))
            .child(div().id(`sec-bw-q-${it.id}-${v.name}`).flex_1().min_w(0).key_context("HerdrChatDialog")
              .on_action("herdrchat_dialog_enter", (_e, cx) => {
                if (!vs.selectedItemId && matches[0]) {
                  vs.selectedItemId = matches[0].id;
                  vs.selectedItemName = matches[0].name;
                  vs.selectedField = matches[0].fields[0]?.key ?? "login.password";
                  vs.searchField.set_value(matches[0].name);
                  cx.notify();
                } else {
                  this.submit(it, cx);
                }
              })
              .on_action("herdrchat_dialog_escape", (_e, cx) => this.decline(it, cx))
              .child(Input.new(vs.searchField).h(30).px(6).bg(alpha(t.background, 0)).text_size(12.5)));

          const varBox = v_flex().gap(6).child(inputGroup);

          if (matches.length) {
            const list = v_flex().gap(2).max_h(160).overflow_y_scroll().rounded(7).border_1().border_color(alpha(t.border, 0.5)).bg(t.surface).p(3);
            for (const item of matches) {
              const picked = vs.selectedItemId === item.id;
              list.child(h_flex().id(`sec-bw-pick-${it.id}-${v.name}-${item.id}`).px(8).py(5).gap(8).items_center().rounded(5).cursor_pointer()
                .bg(picked ? alpha(t.accent, 0.16) : alpha(t.background, 0))
                .hover((x) => x.bg(picked ? alpha(t.accent, 0.22) : t.hover))
                .on_click((_e, cx) => {
                  vs.selectedItemId = item.id;
                  vs.selectedItemName = item.name;
                  if (!item.fields.some((f) => f.key === vs.selectedField)) {
                    vs.selectedField = item.fields[0]?.key ?? "login.password";
                  }
                  vs.searchField.set_value(item.name);
                  cx.notify();
                })
                .child(div().flex_1().min_w(0).truncate().text_size(12.5).font_medium().text_color(picked ? t.accent : t.foreground).child(item.name))
                .when(Boolean(item.username), (e) => e.child(div().max_w(160).truncate().text_size(11.5).text_color(t.dim).child(item.username)))
                .when(picked, (e) => e.child(icon("check", 12.5).text_color(t.accent))));
            }
            varBox.child(list);
          } else {
            varBox.child(div().text_size(11.5).text_color(t.dim).px(4).child("No matching vault items."));
          }

          if (selected && selected.fields.length > 0) {
            varBox.child(h_flex().gap(5).flex_wrap().items_center()
              .child(div().text_size(11).text_color(t.dim).child("Field:"))
              .children(selected.fields.map((f) => pill(
                `sec-bw-f-${it.id}-${v.name}-${f.key}`,
                f.label,
                vs.selectedField === f.key,
                (_e, cx) => { vs.selectedField = f.key; cx.notify(); },
              ))));
          }

          body.child(varBox);
        }
      }
    } else {
      // Exact T3 Code manual InputGroup: monospace VAR prefix + masked input + eye toggle.
      for (const v of it.vars ?? []) {
        const vs = st.vars.get(v.name);
        if (!vs) continue;
        const group = h_flex().h(34).rounded(7).border_1().border_color(t.input).bg(t.surface).items_center()
          .child(h_flex().h_full().px(9).items_center().border_r_1().border_color(alpha(t.border, 0.7))
            .font_family(c.mono).text_size(11.5).text_color(t.muted).child(v.file ? `${v.name} (file)` : v.name))
          .child(div().id(`sec-man-${it.id}-${v.name}`).flex_1().min_w(0).key_context("HerdrChatDialog")
            .on_action("herdrchat_dialog_enter", (_e, cx) => this.submit(it, cx))
            .on_action("herdrchat_dialog_escape", (_e, cx) => this.decline(it, cx))
            .child(Input.new(vs.manualField).h(32).px(8).bg(alpha(t.background, 0)).font_family(c.mono).text_size(12.5)))
          .child(h_flex().id(`sec-eye-${it.id}-${v.name}`).w(30).h(30).items_center().justify_center().cursor_pointer()
            .text_color(t.dim).hover((x) => x.text_color(t.foreground))
            .tooltip(vs.revealed ? "Hide value" : "Reveal value")
            .on_click((_e, cx) => {
              vs.revealed = !vs.revealed;
              vs.manualField.set_masked?.(!vs.revealed);
              cx.notify();
            })
            .child(icon(vs.revealed ? "eye-off" : "eye", 13.5)));
        body.child(group);
      }
    }

    // Footer: 15m scoped lease toggle + Decline + Save securely.
    const canSubmit = !st.submitting && (st.source === "manual" || st.bwStatus === "unlocked");
    const footer = h_flex().gap(8).items_center().pt(2)
      .child(h_flex().id(`sec-lease-${it.id}`).gap(6).items_center().cursor_pointer().text_size(11.5).text_color(st.lease ? t.foreground : t.dim)
        .hover((x) => x.text_color(t.foreground))
        .on_click((_e, cx) => { st.lease = !st.lease; cx.notify(); })
        .child(h_flex().w(14).h(14).items_center().justify_center().rounded(3.5).border_1()
          .border_color(st.lease ? t.accent : alpha(t.foreground, 0.3))
          .bg(st.lease ? t.accent : alpha(t.background, 0))
          .when(st.lease, (e) => e.child(icon("check", 10).text_color(t.background))))
        .child("Remember 15m in this folder"))
      .child(div().flex_1())
      .child(btn(`sec-decline-${it.id}`, "Decline", false, (_e, cx) => this.decline(it, cx), { disabled: st.submitting }))
      .child(btn(`sec-save-${it.id}`, st.submitting ? "Providing…" : "Save securely", true, (_e, cx) => this.submit(it, cx), { disabled: !canSubmit }));

    body.child(footer);
    if (st.error) body.child(div().text_size(12).line_height("17px").text_color(t.ansi1).child(st.error));

    return v_flex().id(`sec-${it.id}`).p(4).rounded(12).border_1().border_color(alpha(t.border, 0.7)).bg(glass(t, t.surface))
      .child(header)
      .child(body);
  }

  dump() {
    const out = {};
    for (const [id, st] of this.cards) {
      out[id] = {
        source: st.source,
        bwStatus: st.bwStatus,
        itemCount: st.bwItems.length,
        lease: st.lease,
        error: st.error,
        vars: Object.fromEntries([...st.vars.entries()].map(([k, v]) => [k, {
          selectedItemId: v.selectedItemId,
          selectedField: v.selectedField,
          hasManual: Boolean(v.manualField.value()),
        }])),
      };
    }
    return out;
  }
}
