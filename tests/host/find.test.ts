import { test } from "node:test";
import assert from "node:assert/strict";
import { startHost, idle } from "./harness.ts";
import { countOccurrences, findInItems, userSegments } from "../../host/find.ts";

test("find: counts over the whole timeline, history the client hasn't loaded included", async () => {
  const history: any[] = [];
  const turn = (q: string, a: string, ts: number) => {
    history.push({ role: "user", content: [{ type: "text", text: q }], timestamp: ts });
    history.push({ role: "assistant", content: [{ type: "text", text: a }], api: "x", provider: "anthropic", model: "claude-haiku-4-5", usage: {}, stopReason: "stop", timestamp: ts });
  };
  turn("Where is defaultOpen set?", "`defaultOpen` is in cards.js. DefaultOpen twice: defaultopen.", 1000);
  for (let i = 0; i < 260; i++) turn(`q${i}`, `a${i}`, 2000 + i);
  turn("And the code?", "Here:\n\n```js\nconst defaultOpen = true;\n```\n\nThat's all.", 9000);
  const h = await startHost({ name: "find", speed: 4, scenario: { history, historyAlways: true } });
  try {
    const c = h.client;
    await c.waitFor((x) => idle(x) && x.items.length === 200, 10_000, "history loaded");
    assert.equal(c.hasOlder, true);
    const first = history[0].content[0].text;
    assert.ok(!c.items.some((i: any) => i.text === first), "the first turn isn't in the snapshot");

    const r = await c.req("find", { query: "  DEFAULTOPEN " });
    assert.equal(r.total, 5, "case folded, the query trimmed, prose and code");
    assert.deepEqual(r.matches.map((m: any) => m.count), [1, 3, 1]);
    const preview = await c.req("find", { query: "defaultopen", incremental: true });
    assert.equal(preview.total, 4);
    assert.ok(preview.next);
    const rest = await c.req("find", { query: "defaultopen", incremental: true, after: preview.next });
    assert.deepEqual([...preview.matches, ...rest.matches], r.matches);
    const before = c.items[0].id;
    const page = await c.req("history_window", { target: preview.matches[0].id, gaps: [{ before }] });
    assert.equal(page.items.length, 100);
    assert.equal(page.earlier, false);
    assert.equal(page.later, true);
    const gap = await c.req("history_window", { target: before, gaps: [{ before, after: page.items.at(-1).id }] });
    assert.equal(gap.earlier, true);
    assert.equal(gap.later, false);
    assert.equal(gap.items.length, 100);
    const last = c.items.filter((i: any) => i.kind === "assistant").at(-1);
    assert.equal(r.matches[2].id, last.id, "the newest match is the loaded answer with the code block");
    const older = await c.req("history", { before: c.items[0].id, limit: 500 });
    const ids = older.items.map((i: any) => i.id);
    assert.deepEqual(r.matches.slice(0, 2).map((m: any) => m.id), ids.slice(0, 2), "older matches name items the client can page to");

    assert.deepEqual(await c.req("find", { query: "   " }), { matches: [], total: 0 });
    assert.deepEqual(await c.req("find", { query: "nowhere" }), { matches: [], total: 0 });
  } finally {
    await h.stop();
  }
});

test("find: a quoting message counts only what the chat shows of it", () => {
  const sent = 'See [assistant-quote-1] and this\n\n<assistant_citations>\nThe following excerpts…\n[{"id":"assistant-quote-1","citation":{"text":"quoted words"}}]\n</assistant_citations>';
  assert.deepEqual(userSegments(sent), ["See ", " and this"]);
  const reply = 'why?\n\n<herdr_context version="1">\n<context kind="response" id="response_x">\nstarts: why words\n</context>\n</herdr_context>';
  assert.deepEqual(userSegments(reply), ["why?"]);
  assert.equal(countOccurrences("’Twas it's", "'"), 2, "a straight apostrophe finds a curly one");
  assert.equal(countOccurrences("aaaa", "aa"), 2, "occurrences don't overlap");
});

test("find: counts matches in mermaid source blocks alongside prose and code", () => {
  const items: any[] = [
    {
      id: "a1",
      kind: "assistant",
      text: "Before\n\n```mermaid\nflowchart LR\n  A[Start] --> B[TargetNode]\n```\n\nAfter TargetNode",
    },
  ];
  const r = findInItems(items, "TargetNode");
  assert.equal(r.total, 2);
  assert.deepEqual(r.matches, [{ id: "a1", count: 2 }]);
});
