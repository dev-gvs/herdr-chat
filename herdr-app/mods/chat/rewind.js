import { settings } from "herdr";
import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { glassBorder, alpha, glass, icon, plural, spinner } from "./util.js";
import { SPACE } from "./space.js";

// Files listed by name before "and N more".
const LISTED = 6;

const VERB = { modified: "reverted", added: "restored", deleted: "removed" };

export function rewindCard(ask, t, c, act, height) {
  const p = ask.preview;
  const f = p.files ?? { restorable: false, reason: null };
  const busy = Boolean(ask.busy);
  const btn = (id, label, kind, style, { disabled = false, tip = null } = {}) => {
    const primary = style === "primary", destructive = style === "destructive";
    return h_flex().id(id).h(32).px(12).items_center().rounded(8).text_size(13).font_medium()
      .border_1().border_color(ask.selected === kind ? t.accent : primary ? t.solid : destructive ? alpha(t.ansi1, 0.45) : t.input)
      .bg(primary ? t.solid : destructive ? alpha(t.ansi1, 0.08) : t.raised)
      .text_color(primary ? t.solid_foreground : destructive ? t.ansi1 : t.foreground)
      .when(Boolean(tip), (e) => e.tooltip(tip))
      .when(disabled || busy, (e) => e.opacity(0.5))
      .when(!disabled && !busy, (e) => e.cursor_pointer().hover((s) => s.opacity(0.88)).on_click((_e, cx) => act(kind, cx)))
      .child(label);
  };
  const muted = (text) => div().text_size(12.5).line_height("19px").text_color(t.muted).child(text);

  const restore = ask.attachments.length ? "Your prompt and attachments return" : "Your prompt returns";
  const lines = [muted(`Rewind chat to before this message. ${restore} to the composer.`)];
  if (p.conversation === "handoff") {
    lines.push(muted(`${p.agent} will start a new session with the messages before this one.`));
  }
  if (!f.restorable) {
    lines.push(h_flex().gap(6).items_center().text_size(12).text_color(t.dim)
      .child(icon("info", 12)).child(div().child(`No checkpoints here${f.reason ? ` (${f.reason})` : ""}: the files stay as they are.`)));
  } else if (!f.count) {
    lines.push(muted("The files are already as they were before it."));
  } else {
    lines.push(muted(`“Revert files too” also puts ${plural(f.count, "file")} back as they were before it (+${f.added} −${f.removed}).`));
    const rows = f.changes.slice(0, LISTED).map((ch) => h_flex().h(22).px(8).gap(8).items_center()
      .child(div().flex_1().min_w(0).font_family(c.mono).text_size(11.5).text_color(f.outside.includes(ch.path) ? t.blocked : t.foreground).truncate().child(ch.path))
      .when(ch.added != null, (e) => e.child(div().text_size(11).text_color(t.ansi2).child(`+${ch.added}`)).child(div().text_size(11).text_color(t.ansi1).child(`−${ch.removed}`)))
      .child(div().w(54).text_size(11).text_color(t.dim).child(VERB[ch.status] ?? ch.status)));
    const more = f.count - Math.min(f.count, LISTED);
    lines.push(v_flex().id("rewind-file-list").py(4).rounded(8).bg(t.background).border_1().border_color(alpha(t.border, 0.7))
      .children(rows)
      .when(more > 0, (e) => e.child(div().px(8).h(20).text_size(11).text_color(t.dim).child(`and ${more} more`))));
    if (f.outsideCount) {
      const names = f.outside.slice(0, 3).join(", ") + (f.outsideCount > 3 ? ` and ${f.outsideCount - 3} more` : "");
      lines.push(h_flex().gap(8).items_start().px(10).py(6).rounded(8).bg(alpha(t.blocked, 0.08)).border_1().border_color(alpha(t.blocked, 0.35))
        .child(icon("alert", 12).text_color(t.blocked).mt(3))
        .child(div().flex_1().min_w(0).text_size(12).line_height("18px").text_color(t.foreground)
          .child(`This also undoes your own edits made outside the chat: ${names}.`)));
    }
  }

  const filesTip = !f.restorable ? `No checkpoints here${f.reason ? `: ${f.reason}` : ""}` : !f.count ? "Nothing to put back" : null;
  return v_flex().id("rewind-card").w_full().max_w(530).max_h(Math.max(100, height - 32))
    .gap(SPACE.block).p(20).rounded(14).border_1().border_color(glassBorder(t, true)).bg(glass(t)).shadow_2xl().relative()
    .when(settings()?.dark !== false, e => e.child(div().absolute().inset_0().rounded(13).border_t_1().border_color(alpha("#ffffff", .04))))
    .child(div().flex_none().text_size(16).font_semibold().text_color(t.foreground).child("Edit from here?"))
    .child(v_flex().id("rewind-content").min_h(0).overflow_y_scroll().gap(8).children(lines))
    .child(h_flex().gap(8).justify_end().items_center().flex_none().flex_wrap()
      .when(busy, (e) => e.child(h_flex().gap(6).items_center().mr_auto().text_size(12).text_color(t.dim).child(spinner(12)).child("Rewinding…")))
      .child(btn("rewind-cancel", "Cancel", "cancel", "outline"))
      .child(btn("rewind-files", "Revert files too", "files", "destructive", { disabled: Boolean(filesTip), tip: filesTip }))
      .child(btn("rewind-chat", "Revert and keep changes", "chat", "primary")));
}
