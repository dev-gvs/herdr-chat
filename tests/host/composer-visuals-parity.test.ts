import assert from "node:assert/strict";
import { test } from "node:test";
import { collectTexts } from "./chat-layout-stubs.ts";

const { default: Chat } = await import("../../herdr-app/mods/chat/main.js");
const { copyTable } = await import("../../herdr-app/mods/chat/tablemenu.js");
const { toChat, toHtml } = await import("../../herdr-app/mods/chat/mdtable.js");
const { fade, topFade } = await import("../../herdr-app/mods/chat/overlay.js");
const { bindFindKeys } = await import("../../herdr-app/mods/chat/findbar.js");
const { Timeline } = await import("../../herdr-app/mods/chat/timeline.js");
const { sendIcon } = await import("../../herdr-app/mods/chat/composer.js");
const { attachButton } = await import("../../herdr-app/mods/chat/attach.js");
const cx = { notify() {} };

test("rich table copies retain the format's plain text on both clipboard APIs", () => {
  const table = { header: ["Name"], rows: [["a & b"]], aligns: ["left"] };
  for (const format of ["html", "chat"]) {
    const text = format === "html" ? toHtml(table) : toChat(table);
    for (const legacy of [false, true]) {
      let clip: unknown;
      copyTable("chat", "table", table, format, { ...cx, write_to_clipboard(value: unknown) {
        if (legacy && typeof value !== "string") throw new TypeError();
        assert.equal(String(value), text);
        clip = value;
      } });
      assert.deepEqual(clip, legacy ? text : { text, html: '<meta charset="utf-8">' + toHtml(table) });
    }
  }
});

test("vertical fades use ordered stops and render without gradient support", () => {
  const calls: unknown[] = [];
  fade("#ffffff", 0, 0.8, 48, (...args: unknown[]) => calls.push(args));
  assert.deepEqual(calls, [[180, "#ffffff00", "#ffffffcc"]]);
  assert.ok(topFade({ background: "#ffffff" }));
});

test("find shortcuts step in both directions with field or bar focus", () => {
  bindFindKeys({ bind_keys(keys: { keystroke: string, action: string }[]) {
    for (const [key, action] of [["ctrl-g", "next"], ["ctrl-shift-g", "prev"]]) {
      assert.equal(keys.filter(k => k.keystroke === key && k.action === "herdrchat_find_" + action).length, 2);
    }
  } });
});

test("column presets center the content within responsive gutters", () => {
  const chat = Object.assign(Object.create(Chat.prototype), { widthPt: 1500 });
  assert.equal(chat.colW(), 736);
  chat.contentWidth = "wide";
  assert.equal(chat.colW(), 1152);
  chat.contentWidth = "full";
  assert.equal(chat.colW(), 1460);
  chat.widthPt = 639;
  assert.equal(chat.colW(), 615);
  chat.widthPt = 640;
  assert.equal(chat.colLeft(), 20);
});

test("scrubbing maps thumb travel to scroll range and sticks only at the end", () => {
  const timeline = new Timeline("chat", () => 2);
  timeline.viewPt = 800;
  timeline.contentTotal = 2000;
  timeline.anchorTurn("last");
  timeline.scrub(160, 80, cx);
  assert.equal(timeline.top, 800);
  assert.equal(timeline.turnAnchor, null);
  assert.equal(timeline.sticky, false);
  timeline.scrub(350, 80, cx);
  assert.equal(timeline.top, 1600);
  assert.equal(timeline.sticky, true);
  timeline.scrub(-5, 80, cx);
  assert.equal(timeline.top, 0);
});

test("send glyph reflects the action and pending work takes priority", () => {
  assert.equal(sendIcon({}), "arrow-up");
  assert.equal(sendIcon({ working: true }), "corner-up-right");
  assert.equal(sendIcon({ working: true, followUp: true }), "list-plus");
  assert.equal(sendIcon({ updating: true, followUp: true }), "check");
  assert.equal(sendIcon({ busy: true, updating: true }), "loader-2");
});

test("paperclip offers both dialogs and folder selection inserts a relative reference", async () => {
  const chat = Object.assign(Object.create(Chat.prototype), {
    cwd: "/repo", debug: { mark() {} }, composer: { value: "See", focus() {}, set(value: string) { this.value = value; } },
  });
  const menu = attachButton({}, () => {}, chat.composer);
  assert.deepEqual(collectTexts(menu), ["Files…", "Folder…"]);
  let task;
  chat.pickAttachments({ spawn(fn: Function) { task = fn(cx); } }, async () => "/repo/docs.pdf");
  await task;
  assert.equal(chat.composer.value, "See @docs.pdf ");
});

test("last-user opening respects saved positions and skips nested messages", async () => {
  const { rememberTimelinePosition } = await import("../../herdr-app/mods/chat/scrollmem.js");
  const open = (key: string, enabled: boolean) => {
    const timeline = new Timeline("chat", () => 1);
    const chat = Object.assign(Object.create(Chat.prototype), {
      timeline, openAtLastUserMessage: enabled, sessionKey: () => key, full: new Set(),
      workScroll: { restore() {} }, afterState() {}, syncCode() {}, announcer: { seed() {} },
      store: { snapshot() {}, state: {}, items: [
        { id: "first", kind: "user" }, { id: "last", kind: "user" },
        { id: "nested", kind: "user", parent: "task" }, { id: "answer", kind: "assistant" },
      ] },
    });
    chat.onRecord({ t: "snapshot" }, cx);
    return timeline;
  };
  assert.equal(open("default", false).sticky, true);
  assert.deepEqual(open("new", true).turnAnchor, { id: "last" });
  rememberTimelinePosition("saved", { scrollOffset: 125 });
  assert.equal(open("saved", true).top, 125);
});

test("HTML paste restores matching links without changing spacing, code or mismatched clipboard text", async () => {
  const { pasteLinks } = await import("../../herdr-app/mods/chat/pastelinks.js");
  const html = '<p>Guide: <a href="https://a.test/1"><b>Guide</b></a>, <a href="https://b.test/2">Guide</a>.</p>';
  assert.equal(pasteLinks("Guide:\nGuide, Guide.", html), "Guide:\n[Guide](https://a.test/1), [Guide](https://b.test/2).");
  assert.equal(pasteLinks("Guide", html), "Guide");
  for (const source of ['<a href="javascript:foo">Guide</a>', '<pre><a href="https://a.test">Guide</a></pre>', null])
    assert.equal(pasteLinks("Guide", source), "Guide");
});

test("paste lists, quotes and code only for matching clipboard fragments", async () => {
  const { pasteMarkdown } = await import("../../herdr-app/mods/chat/pastelinks.js");
  assert.equal(pasteMarkdown("• first\n• next", "<ul><li><b>first</b><ol start='3'><li>next</li></ol></li></ul>"), "- **first**\n    3. next");
  assert.equal(pasteMarkdown("word", "<blockquote><em>word</em></blockquote>"), "> *word*");
  assert.equal(pasteMarkdown("hello", "<b>different</b>"), "hello");
  assert.equal(pasteMarkdown("hello", "<b hidden>hello</b>"), "hello");
  assert.equal(pasteMarkdown("hello", "<code>hello</code>"), "`hello`");
});

test("active fence language change preserves code and focuses its end", async () => {
  const { activeFence } = await import("../../herdr-app/mods/chat/composer-markdown.js");
  const draft = "before\n~~~ts\nconst n = 0;\n~~~\nafter";
  const block = activeFence(draft, draft.indexOf("const"))!;
  assert.equal(draft.slice(block.start, block.end), "ts");
  assert.equal(block.caret, draft.indexOf(";") + 1);
  assert.equal(activeFence(draft, draft.length), null);
});

test("stash snippets preserve emoji sequences at the boundary", async () => {
  const { snippet } = await import("../../herdr-app/mods/chat/stash.js");
  const line = "a".repeat(89) + "👩‍💻";
  assert.equal(snippet({ text: line + "b" }), line + "…");
});

test("chatGrain packs tiles in a flex grid without absolute tile offsets", async () => {
  const { chatGrain } = await import("../../herdr-app/mods/chat/util.js");
  assert.equal(chatGrain(0, 600)._children.length, 0);
  const grid = chatGrain(800, 600);
  assert.equal(grid._absolute, true);
  assert.equal(grid._children.length, Math.ceil(600 / 256) + 1);
  for (const row of grid._children) {
    assert.equal(row._absolute, false);
    assert.equal(row._children.length, Math.ceil(800 / 256) + 1);
    for (const tile of row._children) {
      assert.equal(tile._kind, "image");
      assert.equal(tile._path, "mods/chat/grain-256.svg");
      assert.equal(tile._absolute, false);
    }
  }
});

test("rich paste keeps nested paragraphs, list numbering, nested emphasis and code delimiters", async () => {
  const { pasteMarkdown } = await import("../../herdr-app/mods/chat/pastelinks.js");
  assert.equal(pasteMarkdown("a b c d", "<ol><li value='12'><p>a</p><p>b</p><ul><li>c</li></ul>d</li></ol>"), "12. a\n\n    b\n    - c\n    d");
  assert.equal(pasteMarkdown("text", "<b><em>text</em></b>"), "***text***");
  assert.equal(pasteMarkdown("```", "<pre>```</pre>"), "````\n```\n````");
  assert.equal(pasteMarkdown("a b", "<b>a </b>b"), "**a** b");
});

test("skill hints resolve at the cursor outside fenced code only", async () => {
  const { Composer } = await import("../../herdr-app/mods/chat/composer.js");
  const wanted = (value: string) => Composer.prototype.wanted.call({
    value, cursor: value.length, tokens: () => [], tokenRanges: () => [],
  });
  assert.deepEqual(wanted("use $her"), { kind: "slash", query: "her", start: 4, skillsOnly: true, dollar: true });
  assert.deepEqual(wanted("use :her"), { kind: "slash", query: "her", start: 4, skillsOnly: true, dollar: true, expand: true });
  assert.notEqual(wanted("```sh\necho $HOME")?.kind, "slash");
});

test("skill search orders exact, boundary, description and fuzzy matches", async () => {
  const { slashItems } = await import("../../herdr-app/mods/chat/menus.js");
  const items = ["deploy", "pré-test", "t-e-s-t", "skill:test"].map(name => ({
    name, source: "skill", description: name === "deploy" ? "test" : "",
  }));
  assert.deepEqual(slashItems(items, "test").map((x: any) => x.name), ["skill:test", "pré-test", "deploy", "t-e-s-t"]);
});

test("diagram labels render basic notation without losing unsupported expressions", async () => {
  const { diagramLabels } = await import("../../host/mermaid.ts");
  assert.equal(diagramLabels("A[$$x_1^2 + \\pi$$] --> B[$$\\frac{a}{b}$$]"), "A[x₁² + π] --> B[$$\\frac{a}{b}$$]");
});

test("composer auto_grow caps rows within max-h-52 so scrolled text never overlaps the footer", async () => {
  const { Composer } = await import("../../herdr-app/mods/chat/composer.js");
  const calls: Array<[number, number]> = [];
  const comp = Object.assign(Object.create(Composer.prototype), {
    ta: { set_auto_grow(min: number, max: number) { calls.push([min, max]); }, value: () => "" },
    taMaxRows: 9,
    value: "line\n".repeat(12),
    cursor: 0,
    chips: [],
    pastedSecrets: { items: [], count: 0, editor: null },
    placeholder: "Ask anything",
    fenceAt: () => null,
    syncRich: () => {},
  });
  const t = { background: "#000000", foreground: "#ffffff", surface: "#111111", raised: "#111111", border: "#222222", muted: "#888888", dim: "#777777", accent: "#346bf1", hover: "#1a1a1a", ansi1: "#ff0000", ansi2: "#00ff00" };
  const base = { mono: "JetBrains Mono", width: 736, colW: 736, action() {}, guardSend: () => false, trackChip: (_: any, el: any) => el };
  // Default 14px prose (22.75px line-height, 208px max-h): 9 rows = 204.75px <= 208px
  comp.view(t, { ...base, appearance: {} });
  assert.equal(comp.taMaxRows, 9);
  assert.ok(comp.taMaxRows * (14 * 1.625) <= 208);
  // Larger 18px prompt font (29.25px line-height, 208px max-h): drops to 7 rows = 204.75px <= 208px
  comp.view(t, { ...base, appearance: { composer: { size: 18 } } });
  assert.equal(comp.taMaxRows, 7);
  assert.deepEqual(calls.at(-1), [2, 7]);
  assert.ok(comp.taMaxRows * (18 * 1.625) <= 208);
});
