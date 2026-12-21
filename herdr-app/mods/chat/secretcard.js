// Inline secret request card matching T3 Code's SecretRequestCard.tsx, backed by
// Bitwarden/Vaultwarden (auto-synced on unlock) or manual value entry.
// Pending requests show the rounded-xl card; resolved requests collapse in place to a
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
        placeholder: `Search ${it.vault === "work" ? "Work" : "Personal"} vault…`,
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
      bwItems: [],
      pwField,
      pwRevealed: false,
      unlocking: false,
      submitting: false,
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
        if (Array.isArray(res.items)) st.bwItems = res.items;
        if (res.error) st.error = res.error;
        if (st.bwStatus === "unauthenticated" || st.bwStatus === "error") {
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
        await this.v.req("secret_submit", { item: it.id, entries, lease: false }, cx);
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

  view(it, c) {
    const t = c.t;
    if (it.state !== "pending") {
      const saved = it.state === "saved";
      const detail = saved ? "Saved securely" : "Declined";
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
    const multiple = (it.vars?.length ?? 0) > 1;
    const canSubmit = !st.submitting && (st.source === "manual" || st.bwStatus === "unlocked");

    const saveBtn = h_flex().id(`sec-save-${it.id}`).h(32).px(12).items_center().rounded(7)
      .bg(t.solid).text_color(t.solid_foreground).text_size(12.5).font_medium()
      .when(!canSubmit, (e) => e.opacity(0.5))
      .when(canSubmit, (e) => e.cursor_pointer().hover((x) => x.opacity(0.9)).on_click((_e, cx) => this.submit(it, cx)))
      .child(st.submitting ? "Saving…" : "Save securely");

    const declineBtn = h_flex().id(`sec-decline-${it.id}`).h(32).px(10).items_center().rounded(7)
      .text_color(t.muted).text_size(12.5).font_medium()
      .when(st.submitting, (e) => e.opacity(0.5))
      .when(!st.submitting, (e) => e.cursor_pointer().hover((x) => x.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => this.decline(it, cx)))
      .child("Decline");

    // T3 Code button order & grouping: Save securely first, ghost Decline second.
    const actions = () => h_flex().ml_auto().gap(4).items_center().child(saveBtn).child(declineBtn);

    const sourceSelect = h_flex().id(`sec-src-${it.id}`).h(32).px(10).gap(6).items_center().rounded(7).cursor_pointer()
      .border_1().border_color(t.input).bg(t.surface).text_color(t.foreground).text_size(12.5)
      .hover((x) => x.bg(t.hover))
      .on_click((_e, cx) => {
        st.source = st.source === "bitwarden" ? "manual" : "bitwarden";
        st.error = null;
        if (st.source === "bitwarden" && (st.bwStatus === "error" || st.bwStatus === "unauthenticated")) {
          this.checkBwStatus(it, cx);
        }
        cx.notify();
      })
      .child(st.source === "bitwarden" ? "Bitwarden" : "Value")
      .child(icon("chevron-down", 12).text_color(t.dim));

    const fieldPill = (id, label, active, fn) => h_flex().id(id).h(22).px(8).items_center().rounded(5).text_size(11.5).font_medium()
      .cursor_pointer()
      .border_1().border_color(active ? alpha(t.foreground, 0.22) : alpha(t.border, 0.5))
      .bg(active ? t.raised : alpha(t.background, 0))
      .text_color(active ? t.foreground : t.muted)
      .hover((x) => x.bg(t.hover))
      .on_click(fn)
      .child(label);

    // Header: amber KeyRoundIcon + truncated label + Personal / Work.
    const header = h_flex().min_h(36).px(10).py(6).gap(8).items_center()
      .child(icon("key-round", 15).text_color(AMBER))
      .child(div().flex_1().min_w(0).truncate().text_size(13.5).font_medium().text_color(t.foreground).child(it.label || "Secret"))
      .child(div().text_size(12).text_color(isWork ? t.ansi1 : t.muted).child(isWork ? "Work" : "Personal"));

    const body = v_flex().gap(10).px(10).pt(8).pb(10).rounded(8).bg(t.background).border_1().border_color(alpha(t.border, 0.6));

    if (it.reason || it.url) {
      body.child(h_flex().px(4).gap(6).items_center().flex_wrap()
        .when(Boolean(it.reason), (e) => e.child(div().text_size(13).line_height("19px").text_color(t.muted).child(it.reason)))
        .when(Boolean(it.url), (e) => e.child(h_flex().id(`sec-url-${it.id}`).gap(3).items_center().cursor_pointer()
          .text_size(13).font_medium().text_color(t.foreground).hover((x) => x.underline())
          .on_click((_e, cx) => openUrl(it.url, cx))
          .child(hostOf(it.url)).child(icon("external-link", 11.5)))));
    }

    const manualGroup = (v) => {
      const vs = st.vars.get(v.name);
      return h_flex().flex_1().min_w(220).h(32).rounded(7).border_1().border_color(t.input).bg(t.surface).items_center()
        .child(h_flex().h_full().px(10).items_center().border_r_1().border_color(alpha(t.border, 0.7))
          .font_family(c.mono).text_size(12).text_color(t.muted).child(v.file ? `${v.name} (file)` : v.name))
        .child(div().id(`sec-man-${it.id}-${v.name}`).flex_1().min_w(0).key_context("HerdrChatDialog")
          .on_action("herdrchat_dialog_enter", (_e, cx) => this.submit(it, cx))
          .on_action("herdrchat_dialog_escape", (_e, cx) => this.decline(it, cx))
          .child(Input.new(vs.manualField).h(30).px(8).bg(alpha(t.background, 0)).font_family(c.mono).text_size(12.5)))
        .child(h_flex().id(`sec-eye-${it.id}-${v.name}`).w(30).h(30).items_center().justify_center().cursor_pointer()
          .text_color(t.dim).hover((x) => x.text_color(t.foreground))
          .tooltip(vs.revealed ? "Hide value" : "Reveal value")
          .on_click((_e, cx) => {
            vs.revealed = !vs.revealed;
            vs.manualField.set_masked?.(!vs.revealed);
            cx.notify();
          })
          .child(icon(vs.revealed ? "eye-off" : "eye", 13.5)));
    };

    const bwSearchGroup = (v, matches) => {
      const vs = st.vars.get(v.name);
      return h_flex().flex_1().min_w(220).h(32).rounded(7).border_1().border_color(t.input).bg(t.surface).items_center()
        .child(h_flex().h_full().px(10).items_center().border_r_1().border_color(alpha(t.border, 0.7))
          .font_family(c.mono).text_size(12).text_color(t.muted).child(v.file ? `${v.name} (file)` : v.name))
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
    };

    const bwPickerExtras = (v, matches) => {
      const vs = st.vars.get(v.name);
      const selected = st.bwItems.find((x) => x.id === vs.selectedItemId) ?? null;
      const box = v_flex().gap(6);
      if (matches.length) {
        const list = v_flex().gap(2).max_h(150).overflow_y_scroll().rounded(7).border_1().border_color(alpha(t.border, 0.5)).bg(t.surface).p(3);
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
        box.child(list);
      } else {
        box.child(div().text_size(11.5).text_color(t.dim).px(4).child("No matching vault items."));
      }
      if (selected && selected.fields.length > 0) {
        box.child(h_flex().gap(5).flex_wrap().items_center()
          .child(div().text_size(11).text_color(t.dim).child("Field:"))
          .children(selected.fields.map((f) => fieldPill(
            `sec-bw-f-${it.id}-${v.name}-${f.key}`,
            f.label,
            vs.selectedField === f.key,
            (_e, cx) => { vs.selectedField = f.key; cx.notify(); },
          ))));
      }
      return box;
    };

    if (st.source === "manual") {
      if (multiple) {
        body.child(v_flex().gap(8).children((it.vars ?? []).map((v) => manualGroup(v))));
        body.child(h_flex().gap(6).flex_wrap().items_center().child(sourceSelect).child(actions()));
      } else {
        const v0 = it.vars?.[0];
        body.child(h_flex().gap(6).flex_wrap().items_center()
          .child(sourceSelect)
          .children(v0 ? [manualGroup(v0)] : [])
          .child(actions()));
      }
    } else if (st.bwStatus === "loading") {
      body.child(h_flex().gap(6).flex_wrap().items_center()
        .child(sourceSelect)
        .child(h_flex().flex_1().min_w(160).gap(6).px(4).items_center().text_size(12).text_color(t.muted)
          .child(spinner(12, t.muted)).child("Checking vault…"))
        .child(actions()));
    } else if (st.bwStatus === "locked") {
      const unlockInput = h_flex().flex_1().min_w(200).h(32).rounded(7).border_1().border_color(t.input).bg(t.surface).items_center()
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
      const unlockBtn = h_flex().id(`sec-unlock-${it.id}`).h(32).px(12).items_center().rounded(7)
        .bg(t.solid).text_color(t.solid_foreground).text_size(12.5).font_medium()
        .when(st.unlocking, (e) => e.opacity(0.5))
        .when(!st.unlocking, (e) => e.cursor_pointer().hover((x) => x.opacity(0.9)).on_click((_e, cx) => this.unlock(it, cx)))
        .child(st.unlocking ? "Unlocking…" : "Unlock");
      body.child(h_flex().gap(6).flex_wrap().items_center()
        .child(sourceSelect)
        .child(unlockInput)
        .child(h_flex().ml_auto().gap(4).items_center().child(unlockBtn).child(declineBtn)));
    } else if (st.bwStatus === "unauthenticated" || st.bwStatus === "error") {
      body.child(h_flex().gap(6).flex_wrap().items_center()
        .child(sourceSelect)
        .child(div().flex_1().min_w(180).text_size(12).text_color(t.muted).child(`Not logged in to ${hostOf(it.vaultServer)}. Run \`bw login\` or switch to Value.`))
        .child(declineBtn));
    } else if (multiple) {
      for (const v of it.vars ?? []) {
        const vs = st.vars.get(v.name);
        const matches = filterBwItems(st.bwItems, vs.searchField.value(), 6);
        body.child(v_flex().gap(6).child(bwSearchGroup(v, matches)).child(bwPickerExtras(v, matches)));
      }
      body.child(h_flex().gap(6).flex_wrap().items_center().child(sourceSelect).child(actions()));
    } else {
      const v0 = it.vars?.[0];
      const vs0 = v0 ? st.vars.get(v0.name) : null;
      const matches = vs0 ? filterBwItems(st.bwItems, vs0.searchField.value(), 6) : [];
      body.child(h_flex().gap(6).flex_wrap().items_center()
        .child(sourceSelect)
        .children(v0 ? [bwSearchGroup(v0, matches)] : [])
        .child(actions()));
      if (v0) body.child(bwPickerExtras(v0, matches));
    }

    if (st.error) body.child(div().px(4).text_size(12).line_height("17px").text_color(t.ansi1).child(st.error));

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
