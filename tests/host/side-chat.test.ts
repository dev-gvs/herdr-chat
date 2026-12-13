// Ask in side chat (protocol.md v3.17), the same for every agent that has it:
// `side_chat` copies the whole session under a new id for a chat in another
// pane. This chat stays on its own session, and the side chat opens the copy
// with every message so far.
//
// What could go wrong: the chat moves to the copy (as /fork does); the copy
// loses the last answer or keeps the old id; the side chat's next prompt lands
// in the original session.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { idle, startHost } from "./harness.ts";
import { startClaude } from "../fake-claude/host.ts";
import { codexHost } from "../fake-codex/host.ts";

const users = (c: any) => c.items.filter((i: any) => i.kind === "user").map((i: any) => i.text);
const answers = (c: any) => c.items.filter((i: any) => i.kind === "assistant" && !i.streaming).length;

async function chat(c: any, prompts: string[]): Promise<void> {
  for (const text of prompts) {
    const n = answers(c);
    await c.req("send", { text });
    await c.waitFor((x: any) => idle(x) && answers(x) > n, 15_000, `the answer to "${text}"`);
  }
}

type Start = (o: { name: string; dir?: string; chat?: string; session?: string }) => Promise<any>;

async function sideChat(name: string, start: Start, original: (file: string) => string = (f) => readFileSync(f, "utf8")): Promise<void> {
  const h = await start({ name });
  let side: any = null;
  let fork: any = null;
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000, "started");
    assert.equal(c.state.capabilities.sideChat, true);
    await chat(c, ["first", "second"]);
    const before = c.state.sessionFile;
    const kept = original(before);

    const prompt = c.items.find((it: any) => it.kind === "user");
    const { key } = await c.req("prompt_link", { item: prompt.id });
    assert.equal((await c.req("prompt_link", { key })).item, prompt.id);
    const first = c.items.find((it: any) => it.kind === "assistant");
    const f = await c.req("side_chat", { after: first.id });
    fork = await start({ name: name + "-fork", dir: h.dir, chat: "fork", session: f.session });
    await fork.client.waitFor(idle, 10_000, "fork ready");
    assert.deepEqual(users(fork.client), ["first"]);
    await chat(fork.client, ["delta"]);
    const delta = await fork.client.req("branch_context", { session: f.session, base: f.base });
    assert.equal(delta.messages[0].text, "delta");
    assert.equal(delta.messages.length, 2);
    const r = await c.req("side_chat", {});
    assert.ok(r.session && r.session !== before, `a session of its own (${r.session})`);
    assert.equal(r.provider, h.opts.provider ?? "pi");
    assert.equal(c.state.sessionFile, before, "this chat stays on its session");
    assert.deepEqual(users(c), ["first", "second"]);

    side = await start({ name: `${name}-side`, dir: h.dir, chat: "side", session: r.session });
    const s = side.client;
    await s.waitFor((x: any) => idle(x) && users(x).length === 2, 10_000, "the side chat with the history");
    assert.deepEqual(users(s), ["first", "second"]);
    await chat(s, ["only in the side chat"]);
    assert.equal(original(before), kept, "the original session is untouched");
    if (existsSync(s.state.sessionFile)) assert.match(readFileSync(s.state.sessionFile, "utf8"), /only in the side chat/);
    await chat(c, ["third"]);
    assert.deepEqual(users(c), ["first", "second", "third"]);
    h.artifact(name);
  } finally {
    await fork?.stop();
    await side?.stop();
    await h.stop();
  }
}

test("pi: a side chat copies the session file; the chat stays on its own", async () => {
  await sideChat("side-pi", (o) => startHost({ ...o, speed: 4, scenario: { default: [{ assistant: { text: "ok" } }] } }));
});

test("claude: a side chat copies the transcript under a new id; the chat stays on its own", async () => {
  await sideChat("side-claude", (o) => startClaude({ ...o, speed: 4, scenario: { default: [{ text: "ok: {prompt}" }] } }));
});

test("codex: a side chat forks the whole thread, left unloaded here", async () => {
  // The rollout isn't the chat's to read: only the timelines are compared.
  await sideChat("side-codex", (o) => codexHost({ ...o, speed: 4, scenario: { default: [{ text: "ok" }] } }), () => "");
});
