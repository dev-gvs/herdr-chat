// Find in chat (t3code's ThreadFindBar, useThreadFind, threadFindHighlights):
// a bar over the top right of the timeline. The host counts the matches in
// the whole timeline (protocol.md v3.8 `find`), loaded here or not, so the
// count covers history this chat hasn't paged in yet; stepping to such a
// match requests a page around its message. Matches in prose, user
// messages, fenced code, mermaid source and folded content are highlighted,
// the current one stronger; stepping to a match in a folded block expands it.

import { passageRange, sourceTint, positionFraction } from "./passage.js";
import { div } from "gpui-kit";
import { h_flex, InputState, Input } from "gpui-base";
import { settings } from "herdr";
import { buildRows, findStart } from "./rows.js";
import { alpha, icon, message } from "./util.js";

const MAX_QUERY = 200;
const DEBOUNCE = 100; // ms after the last keystroke before the host is asked
const REFRESH = 300; // ms after the timeline changed before an open find counts again
const PAGE = 200; // items per history page while paging to a match
const ACTIONS = ["herdrchat_find_next", "herdrchat_find_prev", "herdrchat_find_close"];

// t3code's search-match colors (index.css ::highlight(t3-thread-find)). A <mark>
// colors only the background, so the dark theme's current match is a darker
// amber than t3code's, which pairs it with dark text.
const MARKS = { light: ["#ffde8b", "#eea52b"], dark: ["#8c6c1f", "#c96900"] };

// The find field's keys: Enter next, Shift+Enter previous, Esc closes.
export function bindFindKeys(cx) {
  const b = [];
  for (const context of ["HerdrChatFind > Input", "HerdrChatFind"]) {
    b.push({ keystroke: "enter", action: "herdrchat_find_next", context });
    b.push({ keystroke: "shift-enter", action: "herdrchat_find_prev", context });
    b.push({ keystroke: "ctrl-g", action: "herdrchat_find_next", context });
    b.push({ keystroke: "ctrl-shift-g", action: "herdrchat_find_prev", context });
    b.push({ keystroke: "escape", action: "herdrchat_find_close", context });
  }
  cx.bind_keys(b);
}

// A typed straight apostrophe finds a curly one.
const foldCharacters = (text) => text.replace(/ς/g, "σ").replace(/[‘’]/g, "'");

// Lowercase that keeps every UTF-16 offset (host/find.ts has the same).
export function foldCase(text) {
  const lowered = foldCharacters(text.toLowerCase());
  if (lowered.length === text.length) return lowered;
  let folded = "";
  for (const ch of text) {
    const low = foldCharacters(ch.toLowerCase()).replace("i\u0307", "i");
    folded += low.length === ch.length ? low : ch;
  }
  return folded;
}

export function occurrences(text, query) {
  const out = [];
  if (!text || !query) return out;
  const hay = foldCase(text);
  const needle = foldCase(query);
  for (let at = hay.indexOf(needle); at !== -1; at = hay.indexOf(needle, at + needle.length)) out.push(at);
  return out;
}

// Where a <mark> can't go in markdown source without changing what it draws:
// fenced code, link destinations, autolinks and raw HTML tags. A match in one
// is counted but not marked. Inline code (`code: true`) takes no <mark>
// inside it either, so its whole span is marked instead.
function unsafeRanges(text) {
  const out = [];
  let fence = null;
  let pos = 0;
  for (const line of text.split("\n")) {
    const end = pos + line.length;
    const f = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fence) {
      out.push({ s: pos, e: end });
      if (f && f[1][0] === fence[0] && f[1].length >= fence.length) fence = null;
    } else if (f) {
      fence = f[1];
      out.push({ s: pos, e: end });
    }
    pos = end + 1;
  }
  const re = /(`+)[\s\S]*?\1|\]\([^)]*\)|<[A-Za-z/!][^>\n]*>/g;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    out.push({ s: m.index, e: m.index + m[0].length, code: m[0][0] === "`" && !out.some((r) => r.s <= m.index && r.e >= m.index) });
  }
  return out;
}

// One message's marks: occurrence numbers run on across its pieces (an
// answer's blocks, a message's text between its quotes) as the host counts them.
export class Marker {
  constructor(query, active, colors) {
    this.query = query;
    this.active = active; // occurrence in this message to draw stronger, or -1
    this.colors = colors;
    this.n = 0;
    this.reveal = null;
    this.tint = null;
    this.drew = false; // a mark went into drawn markdown (the e2e reads it)
  }

  apply(el, text, fallback) {
    if (typeof el.highlight_range !== "function") {
      const md = this.markdown(text);
      return md === text ? el : fallback(md);
    }
    if (this.tint) {
      const range = passageRange(text, this.tint.text);
      if (range) {
        el.highlight_range(range.start, range.end, this.tint.color);
        if (this.revealPassage && typeof el.reveal_range === "function") el.reveal_range(range.start, range.end, this.revealPassage);
        this.tint = null;
      }
    }
    for (const start of occurrences(text, this.query)) {
      const active = this.n++ === this.active;
      const end = start + this.query.length;
      el.highlight_range(start, end, this.colors[active ? 1 : 0]);
      this.drew = true;
      if (active && this.reveal && typeof el.reveal_range === "function") {
        el.reveal_range(start, end, this.reveal);
      }
    }
    return el;
  }

  markdown(text) {
    const at = occurrences(text, this.query);
    if (!at.length) return text;
    const bad = unsafeRanges(text);
    const len = this.query.length;
    const color = (active) => (active ? this.colors[1] : this.colors[0]);
    const spans = []; // [start, end, active]
    for (const a of at) {
      const k = this.n++;
      const r = bad.find((x) => a < x.e && a + len > x.s);
      if (!r) { spans.push([a, a + len, k === this.active]); continue; }
      if (!r.code || a < r.s || a + len > r.e) continue;
      const prev = spans[spans.length - 1];
      if (prev && prev[0] === r.s) prev[2] ||= k === this.active;
      else spans.push([r.s, r.e, k === this.active]);
    }
    if (spans.length) this.drew = true;
    let out = "";
    let last = 0;
    for (const [s, e, active] of spans) {
      out += `${text.slice(last, s)}<mark color="${color(active)}">${text.slice(s, e)}</mark>`;
      last = e;
    }
    return out + text.slice(last);
  }

  // A piece drawn without marks: its matches still take their numbers.
  skip(text) {
    this.n += occurrences(text, this.query).length;
  }

  // Per-line highlight ranges for a code or mermaid source block, advancing `this.n`.
  // Returns { byLine: Map<line, [{start, end, active}]>, colors } or null when empty.
  codeHighlights(code) {
    const at = occurrences(code, this.query);
    if (!at.length) return null;
    const len = this.query.length;
    const byLine = new Map();
    const starts = [0];
    for (let i = 0; i < code.length; i++) if (code[i] === "\n") starts.push(i + 1);
    const lineOf = (pos) => {
      let lo = 0, hi = starts.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (starts[mid] <= pos) lo = mid;
        else hi = mid - 1;
      }
      return lo;
    };
    for (const a of at) {
      const k = this.n++;
      const active = k === this.active;
      const b = a + len;
      let l = lineOf(a);
      while (l < starts.length) {
        const ls = starts[l];
        const le = l + 1 < starts.length ? starts[l + 1] - 1 : code.length;
        const s = Math.max(a, ls) - ls;
        const e = Math.min(b, le) - ls;
        if (e > s) {
          let arr = byLine.get(l);
          if (!arr) { arr = []; byLine.set(l, arr); }
          arr.push({ start: s, end: e, active });
        }
        if (b <= le + 1) break;
        l++;
      }
    }
    if (byLine.size) this.drew = true;
    return byLine.size ? { byLine, colors: this.colors } : null;
  }
}

export class FindBar {
  // view: the chat view (main.js): store, timeline, expanded, req, composer, debug.
  constructor(view) {
    this.view = view;
    this.open = false;
    this.input = null;
    this.query = ""; // as typed
    this.result = null; // {matches: [{id, count}], total} for `searched`
    this.searched = null; // the trimmed query `result` answers
    this.index = 0; // the current match, 0-based over every match
    this.status = null; // "loading" | "error" | null
    this.gen = 0; // bumps per search: a reply to an older one is dropped
    this.seenVersion = null;
    this.seenSnapshots = null;
    this.paging = false;
  }

  trimmed() {
    return this.query.trim().slice(0, MAX_QUERY);
  }

  // The find shortcut: opens the bar, or refocuses it; its text is selected so typing replaces it.
  show(cx) {
    if (!this.input) {
      this.input = InputState.new({ placeholder: "Find in thread" });
      this.input.on("change", (_e, cx) => {
        const v = this.input.value();
        if (v.length > MAX_QUERY) return this.input.set_value(v.slice(0, MAX_QUERY));
        if (v === this.query) return;
        this.query = v;
        this.search(cx, { fromView: true, debounce: true });
      });
    }
    if (!this.open && this.view.appearance?.motion !== false && cx.timer?.after) {
      this.entering = true;
      cx.timer.after(16, (cx) => { this.entering = false; cx.notify(); });
    }
    this.open = true;
    this.seenSnapshots = this.view.store.snapshots;
    this.input.focus();
    this.input.set_selected_range({ start: 0, end: this.input.value().length });
    // A query kept from before: searched again from what's on screen now.
    if (this.trimmed()) this.search(cx, { fromView: true });
    this.view.debug.mark();
    cx.notify();
  }

  close(cx) {
    if (!this.open) return;
    this.open = false;
    this.gen++;
    this.status = null;
    this.view.composer.focus();
    this.view.debug.mark();
    cx.notify();
  }

  // Asks the host for the matches. fromView: the current match becomes the first
  // at or after the top of the timeline (t3code's readThreadFindPosition); else the
  // current one is kept when it's still there (a refresh while the agent writes).
  search(cx, { fromView = false, debounce = false } = {}) {
    const q = this.trimmed();
    const gen = ++this.gen;
    const keep = fromView ? null : this.current();
    const top = fromView ? this.view.timeline.firstShown?.() ?? null : null;
    const start = top == null ? null : findStart(this.view.rows ?? [], top);
    if (!q) {
      this.result = null;
      this.searched = null;
      this.status = null;
      this.view.debug.mark();
      cx.notify();
      return;
    }
    if (this.searched !== q) this.status = "loading";
    cx.spawn(async (cx) => {
      if (debounce) await cx.sleep(DEBOUNCE);
      if (gen !== this.gen) return;
      let r;
      try {
        r = { matches: [], total: 0 };
        let after, previewed = false;
        do {
          const page = await this.view.req("find", { query: q, incremental: true, after }, cx);
          if (gen !== this.gen || !this.open) return;
          r.matches.push(...(page?.matches ?? []));
          r.total += page?.total ?? 0;
          after = page?.next;
          if (after && r.total && !previewed && this.searched !== q) {
            this.result = r;
            this.index = 0;
            this.searched = q;
            this.status = "counting";
            previewed = true;
            this.go(cx);
            cx.notify();
          }
        } while (after);
      } catch (e) {
        if (gen !== this.gen) return;
        this.status = "error";
        this.view.log?.(`find: ${message(e)}`);
        this.view.debug.mark();
        cx.notify();
        return;
      }
      if (gen !== this.gen || !this.open) return;
      const moved = this.status !== "counting" && (this.searched !== q || fromView);
      this.result = { matches: r?.matches ?? [], total: r?.total ?? 0 };
      this.searched = q;
      this.status = null;
      this.index = moved ? this.indexFrom(start) : keep ? this.indexOf(keep) : 0;
      if (moved) this.go(cx);
      this.view.debug.mark();
      cx.notify();
    });
    this.view.debug.mark();
    cx.notify();
  }

  // {id, occurrence} of the current match, or null.
  current() {
    const r = this.result;
    if (!r?.total) return null;
    let k = Math.min(this.index, r.total - 1);
    for (const m of r.matches) {
      if (k < m.count) return { id: m.id, occurrence: k };
      k -= m.count;
    }
    return null;
  }

  indexOf(match) {
    let base = 0;
    for (const m of this.result.matches) {
      if (m.id === match.id) return base + Math.min(match.occurrence, m.count - 1);
      base += m.count;
    }
    return Math.min(this.index, Math.max(0, this.result.total - 1));
  }

  // The first match in `startId` or after it; past the last, the first of all.
  indexFrom(startId) {
    const store = this.view.store;
    const at = startId == null ? undefined : store.index.get(startId);
    if (at === undefined) return 0;
    let base = 0;
    for (const m of this.result.matches) {
      const i = store.index.get(m.id);
      if (i !== undefined && i >= at) return base;
      base += m.count;
    }
    return 0;
  }

  step(delta, cx) {
    const total = this.result?.total ?? 0;
    if (!total || this.status === "loading" || this.status === "counting") return;
    this.index = (((this.index + delta) % total) + total) % total;
    this.go(cx);
    this.view.debug.mark();
    cx.notify();
  }

  // Brings the current match on screen.
  go(cx) {
    const m = this.current();
    if (!m) return;
    this.bring(m.id, cx, () => {
      const now = this.current();
      const text = this.view.store.get(now?.id)?.text ?? "";
      const at = now && occurrences(text, this.searched)[now.occurrence];
      return positionFraction(text, at);
    }, m.occurrence);
  }

  jump(id, cx, text) {
    this.bring(id, cx, () => {
      if (!text) return 0;
      const source = this.view.store.get(id)?.text ?? "";
      const pulse = this.pulse = { id, text, until: Date.now() + 1600 };
      cx.spawn(async ctx => {
        while (this.pulse === pulse) {
          await ctx.sleep(40);
          if (this.pulse !== pulse) return;
          if (Date.now() >= pulse.until) this.pulse = null;
          ctx.notify();
        }
      });
      return positionFraction(source, passageRange(source, text)?.start);
    });
  }

  get visibility() {
    const mode = this.view.visibility;
    return this.open && mode === "zen" ? "hideAll" : mode;
  }

  bring(id, cx, frac = () => 0, occurrence = null) {
    const v = this.view;
    this.bringing = id;
    this.destination = { id, frac, occurrence };
    if (v.store.get(id)) return this.reveal(id, frac(), occurrence, cx);
    if (this.paging || !(v.store.gaps?.().length ?? v.store.hasOlder)) return;
    this.paging = true;
    cx.spawn(async (cx) => {
      try {
        const snapshot = v.store.snapshots;
        if (v.store.gaps) {
          try {
            const page = await v.req("history_window", { target: id, gaps: v.store.gaps() }, cx);
            if (snapshot !== v.store.snapshots) return;
            if (v.store.insertWindow(page)) {
              v.syncIcons?.(page.items, cx);
              if (!page.after) v.timeline.prepended(page.items);
            }
          } catch (e) {
            if (!/unknown|unsupported/i.test(message(e))) throw e;
          }
        }
        while (this.bringing === id && !v.store.get(id) && v.store.hasOlder) {
          const d = await v.req("history", { before: v.store.items[0]?.id, limit: PAGE }, cx);
          if (snapshot !== v.store.snapshots) return;
          const older = d?.items ?? [];
          v.timeline.prepended(older);
          v.store.prepend(older, d?.hasOlder);
          v.syncIcons?.(older, cx);
          if (!older.length) break;
        }
      } catch (e) {
        v.flash?.(`history: ${message(e)}`, cx);
      } finally {
        this.paging = false;
      }
      const want = this.bringing;
      if (want !== id && want) this.bring(want, cx, this.destination.frac, this.destination.occurrence);
      else if (v.store.get(id)) this.reveal(id, frac(), occurrence, cx);
      v.debug.mark();
      cx.notify();
    });
  }

  // Expands a collapsed code block, mermaid source, or report holding `occurrence`.
  expandForMatch(id, occurrence, cx) {
    if (occurrence == null || !this.searched) return;
    const v = this.view;
    const it = v.store.get(id);
    if (!it) return;
    if (it.kind === "user") {
      if (it.from || /^\s*<hc from="[^"]*"/.test(it.text ?? "")) v.expanded.add(`report:${id}`);
      else v.expanded.add(`user-fold:${id}`);
      return;
    }
    if (it.kind === "proposed_plan") {
      v.expanded.add(`plan:${id}`);
      return;
    }
    if (it.kind !== "assistant") return;
    const list = it.blocks?.length ? it.blocks : [{ type: "markdown", text: it.text ?? "" }];
    let seen = 0;
    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      const seg = b.type === "code" ? (b.code ?? "") : b.type === "mermaid" ? (b.source ?? "") : (b.text ?? "");
      const at = occurrences(seg, this.searched);
      if (occurrence < seen + at.length) {
        const pos = at[occurrence - seen];
        const line = seg.slice(0, pos).split("\n").length - 1;
        if (b.type === "code" && line >= 30) {
          v.expanded.add(`code:${id}:${i}`);
          v.setCodeProps?.(`${id}:${i}`, b, cx);
        } else if (b.type === "mermaid") {
          v.expanded.add(`src:${id}:${i}`);
          if (line >= 30) v.expanded.add(`code:${id}:${i}:src`);
        }
        break;
      }
      seen += at.length;
    }
  }

  reveal(id, frac, occurrence = null, cx = null) {
    const v = this.view;
    const rows = buildRows(v.store.items, v.store.state, (x) => v.expanded.has(x));
    if (!rows.some((r) => r.id === id)) {
      // Folded into a finished run's "Worked for …" row: open the fold before it.
      const all = buildRows(v.store.items, v.store.state, () => true);
      const i = all.findIndex((r) => r.id === id);
      for (let k = i - 1; k >= 0; k--) {
        if (all[k].kind === "fold") { v.expanded.add(all[k].id); if (all[k].parentFold) v.expanded.add(all[k].parentFold); break; }
        if (all[k].kind === "item" && all[k].item.kind === "user") break;
      }
    }
    this.expandForMatch(id, occurrence, cx);
    this.pendingReveal = occurrence == null ? null : id;
    v.timeline.reveal(id, frac);
    v.debug.mark();
  }

  // From render: counts again a while after the timeline changed; a new session closes the bar.
  watch(cx) {
    this.marked = [];
    const s = this.view.store;
    if (!this.open) return;
    if (this.seenSnapshots !== s.snapshots) {
      this.seenSnapshots = s.snapshots;
      this.result = null;
      this.searched = null;
      this.close(cx);
      return;
    }
    if (this.seenVersion === s.version) return;
    this.seenVersion = s.version;
    if (!this.searched || this.refreshing) return;
    this.refreshing = true;
    cx.spawn(async (cx) => {
      await cx.sleep(REFRESH);
      this.refreshing = false;
      if (this.open && this.searched === this.trimmed() && !this.paging && this.status !== "loading" && this.status !== "counting") this.search(cx);
    });
  }

  // For the rows (cards.js, rich.js): the marks of message `id`, or null.
  marker(id, accent) {
    const tint = sourceTint(this.view, id, this.pulse, accent);
    const found = this.open && this.searched && this.result?.matches.some(m => m.id === id);
    if (!found && !tint) return null;
    const cur = found && this.current();
    const colors = MARKS[settings()?.dark === false ? "light" : "dark"];
    const m = new Marker(found ? this.searched : "", cur?.id === id ? cur.occurrence : -1, colors);
    m.tint = tint;
    const pulse = this.pulse;
    if (pulse?.id === id && !pulse.revealed && tint?.text === pulse.text) m.revealPassage = (bounds, cx) => {
      if (pulse !== this.pulse || pulse.revealed) return;
      pulse.revealed = true;
      const t = this.view.timeline;
      t.animateTo(t.top + (bounds.y - (this.view.selection.root?.y ?? 0)) / t.scale() - 48, cx);
    };
    if (this.pendingReveal === id) m.reveal = (bounds, cx) => {
      if (this.pendingReveal !== id || this.current()?.occurrence !== m.active) return;
      const timeline = this.view.timeline;
      const scale = timeline.scale();
      const top = (bounds.y - (this.view.selection.root?.y ?? 0)) / scale;
      const height = bounds.height / scale;
      const bottom = timeline.viewH - timeline.pad - 8;
      const inset = this.open ? 56 : 8;
      if (bottom <= inset) return;
      this.pendingReveal = null;
      const dy = top < inset || height > bottom - inset ? inset - top : Math.min(0, bottom - top - height);
      timeline.scrollBy(dy);
      cx.notify();
    };
    this.marked?.push([id, m]);
    return m;
  }

  action(a, cx) {
    if (a === "herdrchat_find_next") this.step(1, cx);
    else if (a === "herdrchat_find_prev") this.step(-1, cx);
    else if (a === "herdrchat_find_close") this.close(cx);
  }

  label() {
    if (this.status === "counting") return "1/…";
    if (this.status === "loading") return "Searching…";
    if (this.status === "error") return "Search failed";
    if (!this.trimmed()) return "";
    const total = this.result?.total ?? 0;
    return total ? `${Math.min(this.index, total - 1) + 1}/${total}` : "0/0";
  }

  // The bar, t3code's InputGroup "popover": the field, the count, ↑ ↓ ✕.
  bar(t, width) {
    if (!this.open) return null;
    const total = this.result?.total ?? 0;
    const none = Boolean(this.trimmed()) && !this.status && total === 0;
    const navOff = total === 0 || this.status === "loading" || this.status === "counting";
    const btn = (id, ic, tip, off, fn) => h_flex().id(id).size(22).flex_none().items_center().justify_center().rounded(6)
      .text_color(t.dim).tooltip(tip)
      .when(!off, (e) => e.cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => { cx.stop_propagation(); fn(cx); }))
      .when(off, (e) => e.opacity(0.5))
      .child(icon(ic, 14));
    let field = div().id("find-input").flex_1().min_w(0).key_context("HerdrChatFind");
    for (const a of ACTIONS) field = field.on_action(a, (_e, cx) => this.action(a, cx));
    field = field.child(Input.new(this.input).h(28).px(4).text_size(13).bg(alpha(t.background, 0)).border_0());
    return h_flex().id("find-bar").opacity(this.entering ? 0 : 1)
      .transition("opacity", { duration: this.view.appearance?.motion === false ? 0 : 150, easing: "ease-out" }).w(width).h(36).pl(8).pr(4).gap(2).items_center()
      .rounded(10).border_1().border_color(t.input).bg(t.popover).shadow_md().text_color(t.foreground)
      .child(field)
      .child(div().id("find-count").min_w(40).text_center()
        .map(e => typeof e.tabular_nums === "function" ? e.tabular_nums() : e).flex_none().text_size(12).text_color(none ? t.ansi1 : t.dim).child(this.label()))
      .when(this.status === "error", (e) => e.child(h_flex().id("find-retry").h(22).px(6).items_center().rounded(6).cursor_pointer().text_size(12)
        .text_color(t.foreground).hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.search(cx)).child("Retry")))
      .child(btn("find-prev", "chevron-up", "Previous match", navOff, (cx) => this.step(-1, cx)))
      .child(btn("find-next", "chevron-down", "Next match", navOff, (cx) => this.step(1, cx)))
      .child(btn("find-close", "x", "Close find", false, (cx) => this.close(cx)));
  }

  dump() {
    return { open: this.open, query: this.query, searched: this.searched, total: this.result?.total ?? null,
      matches: this.result?.matches ?? null, index: this.index, current: this.current(), status: this.status, label: this.label(), paging: this.paging, marked: (this.marked ?? []).filter(([, m]) => m.drew).map(([id]) => id) };
  }
}
