import { uiSize } from "./appearance.js";
// Sub-agent approvals in the parent chat: a sub-agent chat (a host started with
// `hc run … pi-chat`, whose parent is this chat's host) that waits on a
// permission shows it above this chat's composer, with its answer buttons. The
// answer goes to the sub-agent's own host, as its own chat would send it.
//
// Only a sub-agent whose terminal reports `blocked` is connected to: its
// whole chat (snapshot and patches) comes with the connection, and an idle or
// working one has nothing to show here.

import { div } from "gpui-kit";
import { v_flex, h_flex, Popup } from "gpui-base";
import { terminals, openOverlay } from "herdr";
import { Connection, runsHost } from "./connection.js";
import { Store } from "./store.js";
import { glassBorder, alpha, glass, message, icon } from "./util.js";

const isChild = (t, parent) => t.parent === parent && t.state === "live" && Boolean(t.labels?.["herdr-chat.chat"]) && runsHost(t);

// What the person approves, in one block: the command, else the tool's title,
// else the agent's message (a plan to approve).
function detailOf(d) {
  const x = d.tool?.detail;
  if (x?.type === "bash" && x.command) return { text: [x.command, x.cwd].filter(Boolean).join("\n"), usedMessage: false };
  if (x?.path) return { text: [x.path, x.diff].filter(Boolean).join("\n"), usedMessage: false };
  if (x?.server || x?.app) {
    const title = [...new Set([x.app, x.server, d.tool.title].filter(Boolean))].join(" · ");
    const args = typeof d.tool.args === "string" ? d.tool.args.trim() : "";
    return { text: args && args !== "{}" ? title + "\n" + args : title, usedMessage: false };
  }
  if (typeof d.tool?.args === "string" && d.tool.args.trim() && d.tool.args !== "{}") {
    return { text: [d.tool.title, d.tool.args].filter(Boolean).join("\n"), usedMessage: false };
  }
  if (d.tool?.title) return { text: d.tool.title, usedMessage: false };
  if (d.message) return { text: d.message, usedMessage: true };
  return { text: d.title, usedMessage: false };
}

class Child {
  constructor(address, chat, o) {
    this.address = address;
    this.chat = chat;
    this.store = new Store();
    this.responding = false;
    this.error = null;
    this.moreOpen = false;
    this.conn = new Connection({
      chat, cwd: "/", attachOnly: true,
      onRecord: (rec, cx) => {
        if (rec.t === "snapshot") this.store.snapshot(rec);
        else if (rec.t === "patch" && !this.store.patch(rec)) return this.conn.resync();
        else return;
        if (this.store.state.dialog?.id !== this.dialogId) {
          this.dialogId = this.store.state.dialog?.id ?? null;
          this.error = null;
          this.moreOpen = false;
        }
        o.onChange(cx);
      },
      onChange: (cx) => o.onChange(cx),
      log: (m) => o.log(`sub-agent ${address}: ${m}`),
    });
  }

  dialog() {
    const d = this.store.state.dialog;
    return d?.method === "permission" || d?.method === "questions" ? d : null;
  }
}

export class ChildApprovals {
  // o: {onChange(cx), log(m)}
  constructor(o) {
    this.o = o;
    this.kids = new Map(); // sub-agent terminal address → Child
  }

  // From the chat's tick: connect to the sub-agents that wait, drop the rest.
  // `parent`: this chat's host terminal address.
  sync(parent, cx) {
    const live = parent ? terminals().filter((t) => isChild(t, parent)) : [];
    let changed = false;
    for (const t of live) {
      if (t.status !== "blocked" || this.kids.has(t.address)) continue;
      const k = new Child(t.address, t.labels["herdr-chat.chat"], { onChange: (cx) => this.o.onChange(cx), log: this.o.log });
      this.kids.set(t.address, k);
      k.conn.start(cx);
      changed = true;
    }
    for (const [addr, k] of this.kids) {
      const t = live.find((x) => x.address === addr);
      // Kept until its dialog is gone too, so an answer's card doesn't vanish before the host says so.
      if (t && (t.status === "blocked" || k.dialog())) {
        k.title = t.name || t.template || k.store.state.sessionName || k.store.state.title || addr;
        continue;
      }
      k.conn.close();
      this.kids.delete(addr);
      changed = true;
    }
    return changed;
  }

  pending() {
    return [...this.kids.values()].filter((k) => k.dialog());
  }

  close() {
    for (const k of this.kids.values()) k.conn.close();
    this.kids.clear();
  }

  respond(addr, choiceId, cx) {
    const k = this.kids.get(addr);
    const d = k?.dialog();
    const ch = d?.choices?.find((x) => x.id === choiceId);
    if (!ch || k.responding || k.conn.status !== "connected") return;
    k.responding = true;
    k.error = null;
    k.moreOpen = false;
    this.o.onChange(cx);
    cx.spawn(async (cx) => {
      try {
        await k.conn.req("dialog_answer", { dialog: d.id, choice: ch.id });
      } catch (e) {
        k.error = message(e) || "Failed to submit approval decision.";
        this.o.log(`sub-agent ${addr}: dialog_answer: ${k.error}`);
      }
      k.responding = false;
      this.o.onChange(cx);
    });
  }

  // `chat.click:child:<address>:<choice id>` (E2E) and `child:<address>:more`.
  control(rest, cx) {
    const i = rest.indexOf(":");
    const addr = rest.slice(0, i), what = rest.slice(i + 1);
    const k = this.kids.get(addr);
    if (!k) return;
    if (what === "more") {
      k.moreOpen = !k.moreOpen;
      return this.o.onChange(cx);
    }
    this.respond(addr, what, cx);
  }

  debugState() {
    return this.pending().map((k) => ({ address: k.address, chat: k.chat, title: k.title, dialog: k.dialog().id, method: k.dialog().method,
      choices: (k.dialog().choices ?? []).map((x) => x.id), connection: k.conn.status, responding: k.responding, error: k.error, moreOpen: k.moreOpen }));
  }

  view(t, c, { hideAttention = false } = {}) {
    const list = this.pending();
    if (!list.length) return null;
    const items = list.map((k) => {
      const question = k.dialog().method === "questions";
      const open = () => openOverlay({ mod: "chat", kind: "dialog", width: 0.8, height: 0.8, props: { chat: k.chat, peek: k.address } });
      const line = hideAttention ? null : h_flex().px(4).gap(6).items_center().text_size(uiSize(c, 12)).min_h(24).bg(t.background).text_color(t.muted)
        .child(icon(question ? "message" : "shield", 14).text_color(t.accent))
        .child(div().flex_none().child(question ? "Subagent needs input" : "Approval needed from"))
        .child(div().flex_1().min_w(0).truncate().text_color(alpha(t.muted, 0.72)).cursor_pointer()
          .hover((s) => s.text_decoration_1()).on_click(open).child(k.title))
        .child(div().id("open-child-" + k.chat).flex_none().ml(6).cursor_pointer().text_color(t.accent)
          .hover((s) => s.text_decoration_1()).on_click(open)
          .child(question ? "Open question" : "Open approval"));
      if (question) return line;
      return line ? v_flex().gap(4).child(line).child(this.card(k, t, c)) : this.card(k, t, c);
    }).filter(Boolean);
    if (!items.length) return null;
    return v_flex().id("child-approvals").gap(8).max_h(320).overflow_y_scroll().children(items);
  }

  card(k, t, c) {
    const d = k.dialog();
    const detail = detailOf(d);
    const reason = detail.usedMessage ? null : d.message ?? null;
    const choices = d.choices ?? [];
    // Decline and Approve as buttons, the rest (Always allow…) under More.
    const deny = choices.find((x) => x.kind === "deny");
    const allow = choices.find((x) => x.kind === "allow");
    const primary = [deny, allow].filter(Boolean);
    const more = choices.filter((x) => !primary.includes(x));
    const disconnected = k.conn.status !== "connected" || ["error", "exited"].includes(k.store.state.phase);
    const canRespond = !disconnected && !k.responding;
    const id = (s) => `child-${k.address}-${s}`;
    const button = (ch) => h_flex().items_center().gap(4).id(id(`choice-${ch.id}`)).flex_none().text_size(uiSize(c, 12)).font_medium()
      .rounded(6).px(10).py(5).bg(ch.kind === "allow" ? t.solid : t.raised)
      .text_color(ch.kind === "allow" ? t.solid_foreground : t.foreground)
      .when(canRespond, (e) => e.cursor_pointer().hover((s) => s.underline())
        .on_click((_e, cx) => this.respond(k.address, ch.id, cx)))
      .when(!canRespond, (e) => e.opacity(0.64))
      .when(Boolean(ch.warning || ch.description), (e) => e.tooltip(ch.warning || ch.description))
      .child(ch.label).when(Boolean(ch.warning), e => e.child(icon("alert", 12).text_color(t.blocked)));
    const trigger = div().id(id("more")).flex_none().text_size(uiSize(c, 12)).font_medium().text_color(t.muted)
      .when(canRespond, (e) => e.cursor_pointer().hover((s) => s.underline())
        .on_click((_e, cx) => this.control(`${k.address}:more`, cx)))
      .when(!canRespond, (e) => e.opacity(0.64))
      .child("More");
    const menu = v_flex().id(id("more-menu")).p(4).min_w(160).rounded(10).border_1().border_color(glassBorder(t)).bg(glass(t, t.popover, true)).shadow_md()
      .on_mouse_down_out((_e, cx) => { k.moreOpen = false; this.o.onChange(cx); })
      .children(more.map((ch) => h_flex().id(id(`more-${ch.id}`)).px(8).py(5).rounded(6).text_size(uiSize(c, 12.5)).text_color(t.foreground)
        .cursor_pointer().hover((s) => s.bg(t.hover)).when(Boolean(ch.warning || ch.description), (e) => e.tooltip(ch.warning || ch.description))
        .on_click((_e, cx) => this.respond(k.address, ch.id, cx)).child(ch.label).when(Boolean(ch.warning), e => e.child(icon("alert", 12).text_color(t.blocked)))));
    return v_flex().id(id("card")).p(12).rounded(8).border_1().border_color(t.border).bg(t.background).text_size(uiSize(c, 12))
      .child(div().mb(8).font_medium().text_color(t.foreground).child(`Approval needed from ${k.title}`))
      .child(div().id(id("detail")).max_h(160).overflow_y_scroll().font_family(c.mono).text_color(t.foreground).child(detail.text))
      .when(disconnected, e => e.child(div().mt(8).text_color(t.blocked)
        .child("Provider disconnected. Open the child chat and interrupt or restart it to respond.")))
      .children([...new Set(choices.map(x => x.description).filter(text => text && text !== reason && text !== detail.text))]
        .map(text => div().mt(4).text_color(t.muted).child(text)))
      .children([...new Set(choices.map(x => x.warning).filter(Boolean))].map(w => div().mt(4).text_color(t.blocked).child(w)))
      .when(Boolean(reason), (e) => e.child(div().mt(8).text_color(t.muted).child(reason)))
      .child(h_flex().mt(8).gap(8).flex_wrap().items_center()
        .children(primary.map(button))
        .when(more.length > 0, (e) => e.child(Popup.new(id("more-popup"), trigger).anchor("bottom_right")
          .when(k.moreOpen && canRespond, (p) => p.content(div().pb(4).child(menu))))))
      .when(k.error != null, (e) => e.child(div().mt(8).text_color(t.ansi1).child(k.error)));
  }
}
