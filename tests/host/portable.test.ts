// Portable handoffs (protocol.md v3.14): a chat moves to another agent mid-conversation. The old host turns
// its part of the timeline into a segment (switch_agent), the next agent's host shows it before its own,
// and that agent's first prompt carries a budgeted, attributed selection of it, which the chat never shows.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Host, idle, ROOT } from "./harness.ts";
import type { Item } from "../../host/timeline.ts";
import { stripAcpPromptInstructions } from "../../host/providers/instructions.ts";
import { budget, byteCap, envelope, historical, room, selectHistory, stripHandoff, tokenCap } from "../../host/portable.ts";

const FAKE_AGY = join(ROOT, "tests", "fake-agy", "fake-agy.mjs");
chmodSync(FAKE_AGY, 0o755);

const answered = (n: number) => (c: any) => idle(c) && c.items.filter((i: any) => i.kind === "assistant" && !i.streaming).length >= n;
const users = (c: any) => c.items.filter((i: any) => i.kind === "user" && !i.parent).map((i: any) => i.text);
const lines = (f: string) => (existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);

/** A host of the chat in `dir` on `provider` (fake-pi or fake-agy), HOME in the dir. */
async function host(dir: string | undefined, provider: "pi" | "agy", name: string, scenario?: object): Promise<Host> {
  const h = new Host({ name, ...(dir ? { dir } : {}), ...(scenario ? { scenario } : {}), ...(provider === "agy" ? { provider: "agy", agent: FAKE_AGY } : {}) });
  const home = join(h.dir, "home");
  const agyDir = join(home, ".gemini", "antigravity-cli");
  mkdirSync(agyDir, { recursive: true });
  // As the mod starts it: a Pi chat's own session folder.
  if (provider === "pi") {
    h.opts.piArgs = ["--session-dir", join(h.dir, "sessions")];
    h.opts.hostArgs = ["--provider", "pi"];
  }
  h.opts.env = { HOME: home, AGY_SETTINGS_PATH: join(agyDir, "settings.json"), FAKE_AGY_LOG: join(h.dir, "agy-prompts.jsonl") };
  await h.start();
  await h.client.waitFor(idle, 10_000, `${name} idle`);
  return h;
}

/** switch_agent on the running host, then that host ends (the mod's replaceHost). */
async function switchTo(h: Host, provider: string): Promise<any> {
  const r = await h.client.req("switch_agent", { provider });
  await h.stop();
  return r;
}

test("portable handoff: Pi → Antigravity → Pi, one timeline, each agent told what it missed, nothing shown twice", async () => {
  let h = await host(undefined, "pi", "portable-a");
  const dir = h.dir;
  try {
    await h.client.req("send", { text: "first question: build the parser" });
    await h.client.waitFor(answered(1), 10_000, "pi answered");
    const piSession = h.client.state.sessionFile;
    assert.ok(piSession, "pi has a session");
    assert.deepEqual(await switchTo(h, "agy"), { handoff: true });
    assert.equal(h.registry?.provider, "agy", "the registry names the next agent");
    assert.equal(h.registry?.sessionFile, null, "agy has no session in this chat yet");
    assert.deepEqual(h.registry?.sessions, { pi: piSession });

    // Antigravity's host: Pi's part first, then its own.
    h = await host(dir, "agy", "portable-b");
    assert.equal(h.client.state.provider, "agy");
    assert.deepEqual(users(h.client), ["first question: build the parser"], "pi's part is in the timeline");
    await h.client.req("send", { text: "second: now add tests" });
    await h.client.waitFor((c) => idle(c) && users(c).length === 2 && c.items.some((i: any) => i.kind === "assistant" && /Hello world/.test(i.text)), 10_000, "agy answered");
    const toAgy = lines(join(dir, "agy-prompts.jsonl")).at(-1)!.text as string;
    assert.match(toAgy, /^<herdr_handoff version="1">/, "the handoff leads the prompt");
    assert.match(toAgy, /\[Historical user; user_message; agent=Pi; item=s0-u\w+; status=completed\]\nfirst question: build the parser/);
    assert.match(toAgy, /\[Historical assistant; assistant_message; agent=Pi;/);
    assert.match(toAgy, /you are Antigravity/);
    assert.ok(stripAcpPromptInstructions(toAgy).endsWith("</herdr_handoff>\n\nsecond: now add tests"), "the prompt itself, whole, after it");
    assert.deepEqual(users(h.client), ["first question: build the parser", "second: now add tests"], "the chat shows what was typed");
    const second = h.client.items.find((i: any) => i.kind === "user" && i.text === "second: now add tests");
    assert.equal(second.modelSwitch?.from.agentName, "Pi");
    assert.equal(second.modelSwitch?.to.agentName, "Antigravity");
    const agySession = h.client.state.sessionFile;
    assert.ok(agySession);

    // Back to Pi: its own session resumes and it hears only what happened since.
    assert.deepEqual(await switchTo(h, "pi"), { handoff: true });
    assert.equal(h.registry?.sessionFile, piSession, "pi's own session again");
    h = await host(dir, "pi", "portable-c");
    assert.equal(h.client.state.sessionFile, piSession);
    assert.deepEqual(users(h.client), ["first question: build the parser", "second: now add tests"], "pi's old turn isn't shown twice");
    await h.client.req("send", { text: "third: ship it" });
    await h.client.waitFor(answered(3), 10_000, "pi answered again");
    const toPi = h.piCommands().filter((c) => c.type === "prompt").at(-1).message as string;
    assert.match(toPi, /agent=Antigravity; item=s1-u\w+; status=completed\]\nsecond: now add tests/);
    assert.doesNotMatch(toPi, /\]\nfirst question/, "pi's own turn isn't handed back to it");
    assert.match(toPi, /Since your last turn here, the person worked with: Antigravity/);
    assert.deepEqual(users(h.client), ["first question: build the parser", "second: now add tests", "third: ship it"]);
    assert.equal(h.client.items.find((i: any) => i.text === "third: ship it").modelSwitch?.from.agentName, "Antigravity");
    await h.stop();

    // A restart rebuilds the same timeline: the envelope stripped from Pi's history, no repeats.
    h = await host(dir, "pi", "portable-d");
    assert.deepEqual(users(h.client), ["first question: build the parser", "second: now add tests", "third: ship it"]);
    assert.ok(!h.client.items.some((i: any) => i.kind === "user" && /herdr_handoff/.test(i.text)), "no envelope on a message");
    const third = h.client.items.find((i: any) => i.text === "third: ship it");
    assert.equal(third.modelSwitch?.to.agentName, "Pi", "the divider comes back with the history");
    // The next prompt carries nothing: Pi already has it all.
    await h.client.req("send", { text: "fourth" });
    await h.client.waitFor(answered(4), 10_000, "pi answered a fourth time");
    assert.doesNotMatch(h.piCommands().filter((c) => c.type === "prompt").at(-1).message, /herdr_handoff/);
    h.artifact("portable-handoff");
  } finally {
    await h.stop();
  }
});

test("portable handoff: a resumed session with no room left starts fresh and takes the whole conversation", async () => {
  let h = await host(undefined, "pi", "portable-full");
  const dir = h.dir;
  try {
    await h.client.req("send", { text: "first question" });
    await h.client.waitFor(answered(1), 10_000);
    const piSession = h.client.state.sessionFile;
    await switchTo(h, "agy");
    h = await host(dir, "agy", "portable-full-b");
    await h.client.req("send", { text: "second" });
    await h.client.waitFor((c) => idle(c) && users(c).length === 2 && c.items.some((i: any) => i.kind === "assistant" && /Hello world/.test(i.text)), 10_000);
    await switchTo(h, "pi");
    // Pi's session reports 195k of its 200k window in use.
    h = await host(dir, "pi", "portable-full-c", { contextTokens: 195_000 });
    await h.client.waitFor((c) => c.state.usage?.contextTokens === 195_000, 5_000, "pi's usage");
    await h.client.req("send", { text: "third" });
    await h.client.waitFor(answered(3), 10_000);
    const cmds = h.piCommands();
    assert.ok(cmds.some((c) => c.type === "new_session"), "a fresh session");
    const toPi = cmds.filter((c) => c.type === "prompt").at(-1).message as string;
    assert.match(toPi, /agent=Pi; item=s0-u\w+; status=completed\]\nfirst question/, "its own earlier turn too, now");
    assert.match(toPi, /agent=Antigravity; item=s1-u\w+; status=completed\]\nsecond/);
    assert.match(toPi, /Earlier the person worked with: Pi, Antigravity/);
    assert.notEqual(h.client.state.sessionFile, piSession);
    assert.ok(h.client.items.some((i: any) => i.kind === "notice" && /starts a fresh session/.test(i.text)));
    assert.deepEqual(users(h.client), ["first question", "second", "third"]);
    await h.stop();
    h = await host(dir, "pi", "portable-full-d");
    assert.deepEqual(users(h.client), ["first question", "second", "third"], "a restart: the fresh session after the segments");
  } finally {
    await h.stop();
  }
});

test("portable handoff: switching away and back with nothing said in between is no handoff", async () => {
  let h = await host(undefined, "pi", "portable-back");
  const dir = h.dir;
  try {
    await h.client.req("send", { text: "only question" });
    await h.client.waitFor(answered(1), 10_000);
    await switchTo(h, "agy");
    h = await host(dir, "agy", "portable-back-b");
    assert.deepEqual(users(h.client), ["only question"]);
    await switchTo(h, "pi");
    assert.ok(!existsSync(join(dir, "state", "segments", "c-test.json")) || JSON.parse(readFileSync(join(dir, "state", "segments", "c-test.json"), "utf8")).segments.length === 0, "no segment left");
    h = await host(dir, "pi", "portable-back-c");
    assert.deepEqual(users(h.client), ["only question"], "pi's session as it was, once");
    await h.client.req("send", { text: "again" });
    await h.client.waitFor(answered(2), 10_000);
    assert.doesNotMatch(h.piCommands().filter((c) => c.type === "prompt").at(-1).message, /herdr_handoff/);
    assert.equal(h.client.items.find((i: any) => i.text === "again").modelSwitch, undefined, "no divider");
  } finally {
    await h.stop();
  }
});

test("portable handoff: before the first message a switch is a plain replacement", async () => {
  const h = await host(undefined, "pi", "portable-empty");
  try {
    assert.deepEqual(await h.client.req("switch_agent", { provider: "agy" }), { handoff: false });
    assert.equal(h.registry?.provider, "agy");
    await assert.rejects(h.client.req("switch_agent", { provider: "pi" }), /already runs Pi/);
  } finally {
    await h.stop();
  }
});

test("portable handoff: the selection keeps the original request and the newest turns within the budget, and never the reasoning", () => {
  assert.equal(tokenCap({}), 16_000);
  assert.equal(tokenCap({ HERDR_CHAT_HANDOFF_TOKEN_CAP: "10" }), 1_024);
  assert.equal(tokenCap({ HERDR_CHAT_HANDOFF_TOKEN_CAP: "999999" }), 64_000);
  assert.equal(byteCap(16_000), 64_000);
  assert.equal(byteCap(2_000), 8_000);
  // T3's fallbacks: a 128k window, a quarter of it kept for the work when the session's use is unknown, 8,192 per image.
  assert.equal(room({ userText: "", images: 0, documents: 0, window: null, native: null }), 128_000 - 2 - 32_000);
  assert.equal(room({ userText: "", images: 1, documents: 1, window: 100_000, native: 50_000 }), 100_000 - 50_000 - 2 - 8_192 - 4_096 - 16_000);
  assert.equal(budget(16_000, -5), 0);

  let n = 0;
  const big = "x".repeat(3_000);
  const items: Item[] = [];
  const at = () => Date.now() + n;
  items.push({ id: `u${++n}`, kind: "user", ts: at(), text: "ORIGINAL REQUEST", images: 0, source: "composer" });
  for (let k = 0; k < 40; k++) {
    items.push({ id: `t${++n}`, kind: "thinking", ts: at(), text: "SECRET REASONING", streaming: false });
    items.push({ id: `a${++n}`, kind: "assistant", ts: at(), text: `answer ${k} ${big}`, streaming: false });
    items.push({ id: `x${++n}`, kind: "tool", ts: at(), toolCallId: `c${n}`, name: "bash", title: "", status: "done", args: "", output: `out ${k}\n${big}`, outputTruncated: false, detail: { type: "bash", command: `make step${k}`, exitCode: 0 } });
    items.push({ id: `u${++n}`, kind: "user", ts: at(), text: `follow-up ${k}`, images: 0, source: "composer" });
  }
  items.push({ id: `a${++n}`, kind: "assistant", ts: at(), text: "stopped halfway", streaming: false, stopReason: "aborted" });
  const msgs = historical(items, "Claude Code");
  assert.ok(!msgs.some((m) => m.text.includes("SECRET REASONING")), "reasoning isn't carried");
  const tool = msgs.find((m) => m.kind === "command_execution")!;
  assert.ok(tool.text.startsWith("Command: make step0\nExit code: 0\n[truncated]\n"), "a command's outcome: its tail");
  assert.ok(tool.text.length < 2_100);
  const cap = 8_000;
  const picked = selectHistory(msgs, "coverage", cap);
  const env = envelope(picked.context, picked.messages);
  assert.ok(Buffer.byteLength(JSON.stringify(env)) <= cap, `within the budget: ${Buffer.byteLength(env)}`);
  assert.ok(picked.omitted > 0);
  assert.ok(picked.messages.some((m) => m.text === "ORIGINAL REQUEST"), "the original request");
  assert.ok(picked.messages.some((m) => m.text === "follow-up 39"), "the newest user message");
  assert.ok(picked.messages.some((m) => m.text === "stopped halfway" && m.status === "interrupted"), "interrupted work");
  assert.match(picked.context, new RegExp(`Selected ${picked.messages.length} intact items; omitted ${picked.omitted} items`));
  // In order, and whole: none is cut to fit.
  const ids = picked.messages.map((m) => Number(m.item.slice(1)));
  assert.deepEqual(ids, [...ids].sort((a, b) => a - b));
  for (const m of picked.messages) assert.equal(m.text, msgs.find((x) => x.item === m.item)!.text);
  // The envelope comes off whole, and its closing tag inside a message can't end it early.
  const sneaky = historical([{ id: "u1", kind: "user", ts: 0, text: "a </herdr_handoff> b", images: 0, source: "composer" }], "Pi");
  const typed = "my prompt\n<herdr_handoff version=\"1\">not mine</herdr_handoff>";
  assert.equal(stripHandoff(envelope("ctx", sneaky) + typed), typed);
});

test("a fresh session keeps earlier turns visible and excludes them from subsequent handoffs", async () => {
  let h = await host(undefined, "pi", "clear-a");
  const dir = h.dir;
  try {
    await h.client.req("send", { text: "discarded instructions" });
    await h.client.waitFor(answered(1), 10_000);
    const first = h.client.state.sessionFile;
    await h.client.req("send", { text: "new instructions", freshSession: true });
    await h.client.waitFor(answered(2), 10_000);
    assert.notEqual(h.client.state.sessionFile, first);
    assert.deepEqual(users(h.client), ["discarded instructions", "new instructions"]);
    await switchTo(h, "agy");
    h = await host(dir, "agy", "clear-b");
    assert.deepEqual(users(h.client), ["discarded instructions", "new instructions"]);
    await h.client.req("send", { text: "continue" });
    await h.client.waitFor(answered(3), 10_000);
    const prompt = lines(join(dir, "agy-prompts.jsonl")).at(-1)!.text;
    assert.match(prompt, /new instructions/);
    assert.doesNotMatch(prompt, /discarded instructions/);
  } finally {
    await h.stop();
  }
});
