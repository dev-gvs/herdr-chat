// "Rewind to here" on a message (T3 Code's "Edit from here?", ChatOverlayHosts.tsx RevertConfirmHost):
// a confirmation over the composer that names what happens. The conversation goes back to before the
// message and its text returns to the composer; "Revert files too" also puts the chat folder's files back
// as that message found them, and the card lists them, the person's own edits among them called out.
// The host's preview (rewind_preview, protocol.md v3.15) says all of it.

import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { alpha, icon, plural, spinner } from "./util.js";
import { SPACE } from "./space.js";

// Files listed by name before "and N more".
const LISTED = 6;

const VERB = { modified: "reverted", added: "restored", deleted: "removed" };

// ask: {item, preview, busy}; act(kind, cx): "cancel" | "files" | "chat".
export function rewindCard(ask, t, c, act) {
  const p = ask.preview;
  const f = p.files ?? { restorable: false, reason: null };
  const busy = Boolean(ask.busy);
  const btn = (id, label, kind, style, { disabled = false, tip = null } = {}) => {
    const primary = style === "primary", destructive = style === "destructive";
    return h_flex().id(id).h(30).px(12).items_center().rounded(10).text_size(12.5).font_medium()
      .border_1().border_color(primary ? t.solid : destructive ? alpha(t.ansi1, 0.45) : t.input)
      .bg(primary ? t.solid : destructive ? alpha(t.ansi1, 0.08) : t.raised)
      .text_color(primary ? t.solid_foreground : destructive ? t.ansi1 : t.foreground)
      .when(Boolean(tip), (e) => e.tooltip(tip))
      .when(disabled || busy, (e) => e.opacity(0.5))
      .when(!disabled && !busy, (e) => e.cursor_pointer().hover((s) => s.opacity(0.88)).on_click((_e, cx) => act(kind, cx)))
      .child(label);
  };
  const muted = (text) => div().text_size(12.5).line_height("19px").text_color(t.muted).child(text);

  const lines = [muted("Rewind chat to before this message. Your prompt returns to the composer.")];
  if (p.conversation === "handoff") {
    lines.push(muted(`${p.agent} can't rewind its own session: it starts a new one that carries the conversation before this message.`));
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
    lines.push(v_flex().id("rewind-files").py(4).rounded(8).bg(t.background).border_1().border_color(alpha(t.border, 0.7))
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
  return v_flex().id("rewind-card").gap(SPACE.block).p(12).rounded(14).border_1().border_color(t.border).bg(t.popover).shadow_md()
    .child(h_flex().gap(8).items_center()
      .child(icon("undo-2", 14).text_color(t.muted))
      .child(div().flex_1().min_w(0).text_size(13).font_semibold().text_color(t.foreground).child("Rewind to here?"))
      .child(div().id("rewind-esc").cursor_pointer().text_size(11).text_color(t.dim).hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => act("cancel", cx)).child("Esc")))
    .children(lines)
    .child(h_flex().gap(8).justify_end().items_center().flex_wrap()
      .when(busy, (e) => e.child(h_flex().gap(6).items_center().mr_auto().text_size(12).text_color(t.dim).child(spinner(12)).child("Rewinding…")))
      .child(btn("rewind-cancel", "Cancel", "cancel", "outline"))
      .child(btn("rewind-files", "Revert files too", "files", "destructive", { disabled: Boolean(filesTip), tip: filesTip }))
      .child(btn("rewind-chat", "Revert and keep changes", "chat", "primary")));
}
