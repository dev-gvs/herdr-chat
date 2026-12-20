import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { exec } from "herdr";
import { alpha, glass, icon, message, spinner } from "./util.js";
import { PLATFORM } from "./platform.js";

function openUrl(url, cx) {
  if (!/^https?:\/\//i.test(url)) return;
  if (typeof cx.open_url === "function") cx.open_url(url);
  else void exec(PLATFORM.mac ? "open" : "xdg-open", [url]).catch(() => {});
}

export class McpCards {
  // v: the view (main.js): its `req`, `copy`, `flash`, `composer`, `debug`.
  constructor(v) {
    this.v = v;
    // card id → { phase: "starting" | "ready" | "finishing", url, field, error }
    this.flows = new Map();
    this.opened = new Map(); // card id → how many times its page was opened (the dump)
  }

  flow(id) {
    return this.flows.get(id) ?? null;
  }

  drop(id) {
    if (this.active?.id === id) this.active = null;
    this.flows.get(id)?.field?.release?.();
    this.flows.delete(id);
  }

  begin(it, cx) {
    const f = this.flow(it.id);
    if (f && f.phase !== "ready" && !f.error) return;
    this.drop(it.id);
    const flow = { phase: "starting", url: null, field: null, error: null };
    this.flows.set(it.id, flow);
    this.active = it;
    this.v.modalFocus?.focus();
    cx.spawn(async (cx) => {
      try {
        const { url } = await this.v.req("mcp_sign_in_start", { item: it.id }, cx);
        if (this.flows.get(it.id) !== flow) return;
        if (!url) { this.drop(it.id); this.v.flash?.("Signed in to " + it.server, cx); } // signed in already: the host resolves the card
        else {
          flow.phase = "ready";
          flow.url = url;
          flow.field = InputState.new({ placeholder: "http://localhost:…/callback?code=…" });
          this.open(it, cx);
        }
      } catch (e) {
        if (this.flows.get(it.id) !== flow) return;
        flow.phase = "ready";
        flow.error = message(e);
      }
      this.v.debug?.mark();
      cx.notify();
    });
    cx.notify();
  }

  open(it, cx) {
    const f = this.flow(it.id);
    if (!f?.url) return;
    openUrl(f.url, cx);
    this.opened.set(it.id, (this.opened.get(it.id) ?? 0) + 1);
    this.v.debug?.mark();
  }

  copyLink(it, cx) {
    const f = this.flow(it.id);
    if (f?.url) this.v.copy(`mcp:${it.id}`, f.url, cx);
  }

  paste(it, text, cx) {
    this.flow(it.id)?.field?.set_value(text);
    cx.notify();
  }

  finish(it, cx) {
    const f = this.flow(it.id);
    if (!f?.field || f.phase === "finishing") return;
    const callbackUrl = f.field.value().trim();
    if (!callbackUrl) {
      f.error = "Paste the address of the page your browser opened.";
      return cx.notify();
    }
    f.phase = "finishing";
    f.error = null;
    cx.spawn(async (cx) => {
      try {
        const { done } = await this.v.req("mcp_sign_in_complete", { item: it.id, callbackUrl }, cx);
        if (this.flows.get(it.id) !== f) return;
        if (done) { this.drop(it.id); this.v.flash?.("Signed in to " + it.server, cx); this.v.composer?.focus(); }
        else {
          f.phase = "ready";
          f.error = "Not signed in yet. Paste the address your browser went to after you approved.";
        }
      } catch (e) {
        if (this.flows.get(it.id) !== f) return;
        f.phase = "ready";
        f.error = message(e);
      }
      this.v.debug?.mark();
      cx.notify();
    });
    cx.notify();
  }

  cancel(it, cx) {
    this.drop(it.id);
    this.v.composer?.focus();
    this.v.debug?.mark();
    cx.notify();
  }

  view(it, c) {
    const t = c.t;
    const server = it.server ?? "MCP server";
    if (it.state === "done" && this.flows.has(it.id) && !this.active) this.drop(it.id);
    if (it.state === "done" || !c.mcpSignIn) {
      return h_flex().id(`mcp-${it.id}`).gap(8).items_center().text_size(12.5)
        .child(icon("plug", 13).text_color(t.dim))
        .child(div().min_w(0).truncate().text_color(t.muted).child(it.state === "done" ? `Signed in to ${server}` : `${server} needs a sign-in in ${c.agentName}`))
        .children(it.state === "done" ? [icon("check", 13).text_color(t.ansi2)] : []);
    }
    const f = this.flow(it.id);
    if (this.active?.id === it.id && !c.signInDialog) return div().text_size(12).text_color(t.muted).child("Signing in to " + server);
    const btn = (id, label, primary, fn, { disabled = false, ic = null } = {}) => h_flex().id(id).h(28).px(10).gap(6).items_center().rounded(8)
      .border_1().border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised)
      .text_color(primary ? t.solid_foreground : t.foreground).text_size(12.5).font_medium()
      .when(disabled, (e) => e.opacity(0.5))
      .when(!disabled, (e) => e.cursor_pointer().hover((x) => x.opacity(0.88)).on_click(fn))
      .children(ic ? [icon(ic, 13)] : []).child(label);
    const muted = (text) => div().text_size(12.5).line_height("19px").text_color(t.muted).child(text);
    const error = f?.error ?? (it.state === "failed" ? it.error ?? `${server} didn't accept the sign-in. Start again.` : null);
    const head = h_flex().gap(12).items_center()
      .child(h_flex().w(36).h(36).flex_none().items_center().justify_center().rounded(8).border_1().border_color(alpha(t.border, 0.6)).bg(t.background)
        .child(icon("plug", 18).text_color(t.foreground)))
      .child(div().flex_1().min_w(0).truncate().text_size(13.5).font_medium().text_color(t.foreground).child(`Sign in to ${server}`))
      .children(!f?.url ? [f?.phase === "starting"
        ? h_flex().gap(6).items_center().text_size(12.5).text_color(t.muted).child(spinner(12, t.muted)).child("Starting the sign-in…")
        : btn(`mcp-start-${it.id}`, error ? "Try again" : "Sign in", true, (_e, cx) => this.begin(it, cx))] : []);
    const card = v_flex().id(`mcp-${it.id}`).gap(12).rounded(12).border_1().border_color(alpha(t.border, 0.6)).bg(glass(t, t.surface)).p(16)
      .child(head)
      .when(c.signInDialog && !f?.url, e => e.child(btn("mcp-close", "Cancel", false, (_, cx) => this.cancel(it, cx))));
    if (!f?.url) {
      card.child(muted(`${c.agentName} needs this sign-in to use the server. You'll finish it in your browser.`));
    } else {
      const finishing = f.phase === "finishing";
      card.child(muted("Approve access in your browser. If it then opens a page that doesn't load, copy that page's address and paste it here."))
        .child(h_flex().gap(8).flex_wrap()
          .child(btn(`mcp-open-${it.id}`, "Open sign-in page", false, (_e, cx) => this.open(it, cx), { ic: "globe" }))
          .child(btn(`mcp-copy-${it.id}`, c.copied(`mcp:${it.id}`) ? "Copied!" : "Copy link", false, (_e, cx) => this.copyLink(it, cx), { ic: c.copied(`mcp:${it.id}`) ? "check" : "copy" })))
        .child(div().text_size(12).font_medium().text_color(t.foreground).child("Address of the page your browser opened"))
        .child(div().id(`mcp-field-${it.id}`).key_context("HerdrChatDialog")
          .on_action("herdrchat_dialog_enter", (_e, cx) => this.finish(it, cx))
          .on_action("herdrchat_dialog_escape", (_e, cx) => this.cancel(it, cx))
          .child(Input.new(f.field).h(30).px(8).rounded(7).border_1().border_color(t.input).bg(t.background).text_size(12.5).font_family(c.mono)))
        .child(h_flex().gap(8).items_center()
          .child(h_flex().flex_1().min_w(0).gap(6).items_center().text_size(12).text_color(t.dim)
            .child(spinner(12, t.muted)).child(div().truncate().child(finishing ? "Finishing the sign-in…" : "Waiting for your browser…")))
          .child(btn(`mcp-cancel-${it.id}`, "Cancel", false, (_e, cx) => this.cancel(it, cx)))
          .child(btn(`mcp-finish-${it.id}`, finishing ? "Finishing…" : "Finish sign-in", true, (_e, cx) => this.finish(it, cx), { disabled: finishing })));
    }
    if (c.signInDialog && this.v.store?.state?.mcpIssues?.some(x => x.server === server)) {
      card.child(btn("mcp-turn-off", "Disable server", false, (_, cx) => {
        this.cancel(it, cx);
        this.v.fire("mcp_disable", { server }, cx);
      }));
    }
    if (error) card.child(div().text_size(12.5).line_height("19px").text_color(t.ansi1).child(error));
    return card;
  }

  dump() {
    const flows = {};
    for (const [id, f] of this.flows) flows[id] = { phase: f.phase, url: Boolean(f.url), error: f.error, pasted: f.field?.value()?.length ?? 0, opened: this.opened.get(id) ?? 0 };
    return { flows, opened: Object.fromEntries(this.opened) };
  }
}
