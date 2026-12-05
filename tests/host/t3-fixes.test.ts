// Fixes ported from T3 Code after the feature port: commands sent during a run
// wait for it, background work lost with Claude Code's process is told to the
// agent, and a usage delta's empty counts keep the known ones.
import { test } from "node:test";
import assert from "node:assert/strict";
import { idle } from "./harness.ts";
import { startClaude } from "../fake-claude/host.ts";
import { ClaudeMapper } from "../../host/providers/claude/mapper.ts";

const userTexts = (r: any): string[] => (typeof r.message.content === "string" ? [r.message.content] : r.message.content.filter((b: any) => b.type === "text").map((b: any) => b.text));

test("a slash command sent while the agent works waits for the run instead of steering it", async () => {
  const h = await startClaude({
    name: "t3-slash", speed: 2,
    scenario: { turns: [{ match: "long job", steps: [{ sleep: 1500 }, { text: "Job done." }] }] },
  });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    await c.req("send", { text: "Run the long job" });
    await c.waitFor((x) => x.state.phase === "working", 5000, "working");
    const r = await c.req("send", { text: "/context", mode: "steer" });
    assert.equal(r.disposition, "queued", "a command doesn't steer");
    assert.deepEqual(c.state.queue.followUp, ["/context"]);
    assert.equal(c.state.queue.steering.length, 0);
    assert.ok(!h.inputs().some((x) => x.type === "user" && userTexts(x).includes("/context")), "not sent during the run");
    await c.waitFor(() => h.inputs().some((r) => r.type === "user" && userTexts(r).includes("/context")), 15_000, "sent after the run");
  } finally {
    await h.stop();
  }
});

test("a held command moved to steer goes to the front of the follow-ups", async () => {
  const h = await startClaude({
    name: "t3-slash-front", speed: 2,
    scenario: { turns: [{ match: "long job", steps: [{ sleep: 3000 }, { text: "Job done." }] }] },
  });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    await c.req("send", { text: "Run the long job" });
    await c.waitFor((x) => x.state.phase === "working", 5000, "working");
    await c.req("send", { text: "first follow-up", mode: "followUp" });
    await c.req("send", { text: "/compact", mode: "followUp" });
    await c.waitFor((x) => x.state.queue.followUp.length === 2, 2000, "two held");
    const moved = await c.req("queue_move", { message: c.state.queue.followUpIds[1], to: "steer" });
    assert.deepEqual(moved, { held: true }, "the answer says it runs next");
    await c.waitFor((x) => x.state.queue.followUp[0] === "/compact", 2000, "the command first");
    assert.equal(c.state.queue.steering.length, 0, "not steered");
  } finally {
    await h.stop();
  }
});

test("a held skill message moved to steer says it runs next, and a plain one says it steered", async () => {
  const h = await startClaude({
    name: "t3-skill-front", speed: 2,
    scenario: { turns: [{ match: "long job", steps: [{ sleep: 3000 }, { text: "Job done." }] }] },
  });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    await c.req("send", { text: "Run the long job" });
    await c.waitFor((x) => x.state.phase === "working", 5000, "working");
    await c.req("send", { text: "plain follow-up", mode: "followUp" });
    await c.req("send", { text: "/tdd the parser", mode: "followUp" });
    await c.waitFor((x) => x.state.queue.followUp.length === 2, 2000, "two held");
    assert.deepEqual(await c.req("queue_move", { message: c.state.queue.followUpIds[1], to: "steer" }), { held: true });
    await c.waitFor((x) => x.state.queue.followUp[0] === "/tdd the parser", 2000, "the skill first");
    assert.ok(!h.inputs().some((x) => x.type === "user" && userTexts(x).some((t) => t.includes("/tdd"))), "not sent during the run");
    const plain = c.state.queue.followUpIds[c.state.queue.followUp.indexOf("plain follow-up")];
    assert.deepEqual(await c.req("queue_move", { message: plain, to: "steer" }), {});
    await c.waitFor(() => h.inputs().some((x) => x.type === "user" && userTexts(x).includes("plain follow-up")), 2000, "steered");
  } finally {
    await h.stop();
  }
});

test("claude: background work lost with the process is told to the agent with the next prompt, and history hides the note", async () => {
  const h = await startClaude({
    name: "t3-lost", speed: 4,
    scenario: {
      turns: [{
        match: "dev server",
        steps: [
          { bgTask: { id: "bdev", command: "npm run dev", description: "Launch vite", lines: ["ready"], everyMs: 200, forever: true } },
          { text: "Running." },
          { sleep: 300 },
          { crash: 1, stderr: "boom" },
        ],
      }],
    },
  });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    await c.req("send", { text: "Start the dev server" });
    await c.waitFor((x) => x.state.phase === "exited", 10_000, "crashed");
    assert.deepEqual(c.state.background, []);
    await c.req("send", { text: "is it up?" });
    await c.waitFor((x) => idle(x) && x.items.some((i) => i.kind === "assistant" && /ok: /.test(i.text)), 15_000, "answer after the restart");
    const prompts = h.inputs().filter((r) => r.type === "user");
    const texts = userTexts(prompts.at(-1));
    assert.match(texts[0]!, /^<background-work-lost>\nNote: the agent runtime process exited/);
    assert.match(texts[0]!, /- command: Launch vite/);
    assert.equal(texts.at(-1), "is it up?");
    assert.ok(!c.items.some((i) => i.kind === "user" && /background-work-lost/.test(i.text)), "the bubble has only the message");

    await c.req("send", { text: "and now?" });
    await c.waitFor((x) => idle(x) && x.items.filter((i) => i.kind === "assistant" && /ok: /.test(i.text)).length === 2, 15_000, "second answer");
    assert.ok(!userTexts(h.inputs().filter((r) => r.type === "user").at(-1)).some((t) => /background-work-lost/.test(t)), "told once");

    await c.req("send", { text: "/reload" });
    await c.waitFor((x) => idle(x) && x.items.some((i) => i.kind === "user" && i.text === "is it up?"), 15_000, "history again");
    assert.ok(!c.items.some((i) => i.kind === "user" && /background-work-lost/.test(i.text)), "history hides the note");
  } finally {
    await h.stop();
  }
});

test("claude: a usage delta with null or missing counts keeps the counts already known", () => {
  const m = new ClaudeMapper();
  const ev = (event: any) => m.map({ type: "stream_event", event });
  ev({ type: "message_start", message: { id: "m1", model: "claude-x", usage: { input_tokens: 120, cache_read_input_tokens: 30, output_tokens: 1 } } });
  ev({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
  ev({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "hi" } });
  ev({ type: "content_block_stop", index: 0 });
  ev({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { input_tokens: null, cache_read_input_tokens: null, output_tokens: 7 } });
  const end = ev({ type: "message_stop" }).find((e) => e.type === "assistant_end") as any;
  assert.deepEqual(end.usage, { input: 120, output: 7, cacheRead: 30, cacheWrite: 0, cost: null });
});
