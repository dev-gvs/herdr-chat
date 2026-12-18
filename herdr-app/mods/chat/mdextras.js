const alertMarker = /^ {0,3}>[ \t]*\[!(note|tip|important|warning|caution)\](?:\\|<br\s*\/?>)?[ \t]*$/i;
const insight = /^( {0,3})(`?)★ Insight[ \t]+─{3,}\2[ \t]*$/u;
const endInsight = /^( {0,3})(`?)─{3,}\2[ \t]*$/u;
const details = /^ {0,3}<details(\s+open(?:=(?:"[^"]*"|'[^']*'|open))?)?\s*>/i;
const note = /^ {0,3}\[\^([^\]\s]+)\]:[ \t]*(.*)$/;

// The media pass can rebuild a markdown block from its source, so both sides
// need the same boundaries and the same visible strings for Find.
export function readExtra(lines, start) {
  const line = lines[start];
  const marker = alertMarker.exec(line);
  let end = start + 1;
  if (marker) {
    while (end < lines.length && /^ {0,3}>/.test(lines[end])) end++;
    const body = lines.slice(start + 1, end).map(s => s.replace(/^ {0,3}>[ \t]?/, "")).join("\n").trimEnd();
    return { end, block: { kind: "alert", alertKind: marker[1].toLowerCase(), body } };
  }
  const opening = details.exec(line);
  const star = insight.exec(line);
  if (opening || star) {
    let depth = 1;
    let fence = null;
    const bodyLines = [];
    for (end = start; end < lines.length; end++) {
      const s = end === start ? line.slice((opening ?? star)[0].length) : lines[end];
      const run = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(s);
      if (fence) {
        if (run && run[1].startsWith(fence) && !run[2].trim()) fence = null;
      } else if (run) fence = run[1];
      else if (star) {
        if (endInsight.exec(s)?.[1] === star[1]) { end++; break; }
      } else {
        if (details.test(s)) depth++;
        const close = /<\/details>\s*$/i.exec(s);
        if (close && --depth === 0) {
          bodyLines.push(s.slice(0, close.index));
          end++;
          break;
        }
      }
      bodyLines.push(s);
    }
    const raw = bodyLines.join("\n").replace(/^\s*\n/, "").trimEnd();
    if (star) return { end, block: { kind: "alert", alertKind: "insight", body: raw } };
    const summary = /^\s*<summary>([\s\S]*?)<\/summary>/i.exec(raw);
    const body = raw.slice(summary?.[0].length ?? 0).replace(/^\s*\n/, "");
    return { end, block: { kind: "details", open: !!opening[1], summary: summary?.[1].trim() || "Details", body } };
  }
  if (!note.test(line)) return null;
  const items = [];
  end = start;
  while (end < lines.length) {
    const match = note.exec(lines[end]);
    if (!match) break;
    const parts = [match[2]];
    end++;
    while (end < lines.length && /^(?: {4}|\t|\s*$)/.test(lines[end])) {
      parts.push(lines[end++].replace(/^(?: {4}|\t)/, ""));
    }
    items.push({ id: match[1], label: match[1], body: parts.join("\n").trimEnd() });
  }
  return { end, block: { kind: "footnotes", items } };
}

export function nestedBlocks(text) {
  const lines = text.split("\n"), parts = [];
  let start = 0, fence = null;
  for (let i = 0; i < lines.length;) {
    const run = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(lines[i]);
    if (run) {
      if (!fence) fence = run[1];
      else if (run[1].startsWith(fence) && !run[2].trim()) fence = null;
    }
    const extra = !fence && readExtra(lines, i);
    if (!extra) { i++; continue; }
    const before = lines.slice(start, i).join("\n").trimEnd();
    if (before) parts.push({ text: before });
    parts.push(extra.block);
    i = start = extra.end;
  }
  if (!parts.length) return [{ text }];
  const tail = lines.slice(start).join("\n").trimEnd();
  if (tail) parts.push({ text: tail });
  return parts;
}

export function extraSegments(b, depth = 0) {
  if (b.kind === "details" || b.kind === "alert") {
    const body = depth >= 16 ? [b.body] : nestedBlocks(b.body).flatMap(child => extraSegments(child, depth + 1));
    return b.kind === "details" ? [b.summary, ...body] : body;
  }
  if (b.kind === "footnotes") return b.items.flatMap(item => [item.label, item.body]);
  return [b.text];
}

const presentations = {
  insight: ["star"],
  note: ["info", "#3b82f6", "#60a5fa", "#2563eb"],
  tip: ["lightbulb", "#10b981", "#34d399", "#059669"],
  important: ["message-square-warning", "#a855f7", "#c084fc", "#9333ea"],
  warning: ["triangle-alert", "#f59e0b", "#f59e0b", "#d97706"],
  caution: ["octagon-alert", "#ef4444", "#f87171", "#dc2626"],
};

const disclosures = new Map();

export function extraView(key, b, c, marks, render, { div, h_flex, v_flex, alpha, icon }) {
  const t = c.t;
  const scale = (c.appearance?.prose?.size ?? 14) / 14;
  const ink = alpha(t.foreground, 0.9);
  const line = alpha(t.border, 0.6);
  if (b.kind === "alert") {
    const [name, border, dark, light] = presentations[b.alertKind];
    const rgb = /^#(..)(..)(..)/.exec(t.background)?.slice(1).map(x => parseInt(x, 16));
    const isLight = rgb && rgb[0] * .2126 + rgb[1] * .7152 + rgb[2] * .0722 >= 128;
    const color = (isLight ? light : dark) ?? t.accent;
    return v_flex().min_w(0).my(4).border_l_2().border_color(border ? alpha(border, .7) : color)
      .pl(12).gap(6).text_color(ink)
      .child(h_flex().items_center().gap(6).font_medium().text_color(color).child(icon(name, 14 * scale).text_color(color))
        .child(b.title ?? b.alertKind[0].toUpperCase() + b.alertKind.slice(1)))
      .when(!!b.body, el => el.child(render("body", b.body)));
  }
  if (b.kind === "footnotes") {
    return v_flex().min_w(0).mt(20).pt(12).border_t_1().border_color(line).gap(6).text_size(12 * scale).text_color(t.muted)
      .children(b.items.map(({ label, body }, i) => h_flex().items_start().gap(6)
        .child(div().min_w(16).text_center().text_size(11 * scale).font_semibold().child(render("label-" + i, label)))
        .child(div().min_w(0).flex_1().child(render("note-" + i, body)))
        .child(div().id(key + "-back-" + i).min_w(16).text_center().rounded(4).text_size(11 * scale).font_semibold().text_color(t.accent).hover(s => s.bg(t.hover))
          .when(c.noteRefs?.has(b.items[i].id), e => e.cursor_pointer().tooltip("Back to reference")
            .on_click((_, cx) => c.jumpNote(c.noteRefs.get(b.items[i].id), cx))).child("↩"))));
  }
  const id = c.owner + "|" + key;
  let open = disclosures.get(id) ?? b.open;
  const summary = render("summary", b.summary);
  if (!open && marks) {
    const start = marks.n;
    for (const segment of extraSegments(b, c.depth ?? 0).slice(1)) marks.skip(segment);
    if (marks.active >= start && marks.active < marks.n) {
      marks.n = start;
      open = true;
      disclosures.set(id, true);
    }
  }
  if (c.noteTarget && b.body.includes("[^" + c.noteTarget + "]")) open = true;
  return v_flex().min_w(0).my(8).border_t_1().border_b_1().border_color(line)
    .child(h_flex().id("details-" + key).w_full().py(8).gap(8).items_center().cursor_pointer()
      .text_size(14 * scale).font_medium().text_color(t.foreground)
      .on_click((_e, cx) => { disclosures.set(id, !open); cx.notify(); })
      .child(icon(open ? "chevron-down" : "chevron-right", 16).text_color(t.muted))
      .child(div().flex_1().min_w(0).child(summary)))
    .when(open && !!b.body, el => el.child(div().pb(12).pl(24).text_color(ink).child(render("body", b.body))));
}
