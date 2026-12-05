// Checkpoint rewind (protocol.md v3.15, T3 Code's "Edit from here"): before each run the host snapshots
// the chat's folder under a private ref, and "Rewind to here" on a message puts the files back as that
// message found them and cuts the conversation to before it, the agent's session too.
//
// What could go wrong: the snapshot touches the person's branch, index or stash; an ignored file is
// captured or removed; an untracked file is lost; a file the person edited between turns goes without the
// confirmation naming it; files changed after the confirmation are overwritten; the agent's session keeps
// the rewound turns; a rewind runs mid-run; a folder that isn't a repository pretends to restore files.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Host, idle, ROOT } from "./harness.ts";
import { startClaude } from "../fake-claude/host.ts";
import { codexHost } from "../fake-codex/host.ts";

const FAKE_AGY = join(ROOT, "tests", "fake-agy", "fake-agy.mjs");
chmodSync(FAKE_AGY, 0o755);

const users = (c: any) => c.items.filter((i: any) => i.kind === "user" && !i.parent);
const texts = (c: any) => users(c).map((i: any) => i.text);
const answers = (c: any) => c.items.filter((i: any) => i.kind === "assistant" && !i.streaming).length;
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
const read = (cwd: string, f: string) => (existsSync(join(cwd, f)) ? readFileSync(join(cwd, f), "utf8") : null);

/** The snapshot a run's end takes is in (it follows the run's end by a few milliseconds). */
async function ended(h: Host, runs: number): Promise<void> {
  const file = join(h.stateDir, "checkpoints", `${h.chat}.json`);
  const count = () => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")).snaps.filter((s: any) => s.kind === "end").length : 0);
  for (let i = 0; i < 100 && count() < runs + 1; i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(count() >= runs + 1, "the run's end snapshot");
}

async function say(c: any, text: string): Promise<void> {
  const n = answers(c);
  await c.req("send", { text });
  await c.waitFor((x: any) => idle(x) && answers(x) > n, 15_000, `the answer to "${text}"`);
}

/** A repository with a commit, an ignored pattern, a staged change and an untracked file: the person's state. */
function repo(cwd: string): void {
  mkdirSync(cwd, { recursive: true });
  git(cwd, "init", "-q", "-b", "main");
  writeFileSync(join(cwd, "a.txt"), "a: committed\n");
  writeFileSync(join(cwd, "b.txt"), "b: committed\n");
  writeFileSync(join(cwd, ".gitignore"), "*.log\n");
  git(cwd, "add", ".");
  git(cwd, "commit", "-q", "-m", "init");
  writeFileSync(join(cwd, "staged.txt"), "staged by the person\n");
  git(cwd, "add", "staged.txt");
  writeFileSync(join(cwd, "untracked.txt"), "the person's untracked file\n");
}

test("pi in a git repo: rewind to the first message restores the files and cuts the conversation; the person's branch, index, stash and ignored files stay", async () => {
  const h = new Host({
    name: "rewind-pi", speed: 4,
    scenario: {
      prompts: [
        { match: "^first", steps: [{ write: { "a.txt": "a: turn 1\n", "made.txt": "made by turn 1\n" } }, { assistant: { text: "done 1" } }] },
        { match: "^second", steps: [{ write: { "a.txt": "a: turn 2\n", "b.txt": null } }, { assistant: { text: "done 2" } }] },
      ],
    },
  });
  repo(h.cwd);
  const head = git(h.cwd, "rev-parse", "HEAD").trim();
  await h.start();
  try {
    const c = h.client;
    await c.waitFor((x) => idle(x) && x.state.checkpoints?.available === true, 10_000, "checkpoints on");
    await say(c, "first: edit a");
    await ended(h, 1);
    // The person, between the turns: a tracked file the agent never touched, and an ignored one.
    writeFileSync(join(h.cwd, "notes.txt"), "the person's notes\n");
    writeFileSync(join(h.cwd, "build.log"), "ignored output\n");
    await say(c, "second: edit again");
    assert.ok(users(c).every((u: any) => typeof u.checkpoint === "number"), "each message that started a run has a checkpoint");

    // Nothing of the person's git state moved.
    assert.equal(git(h.cwd, "rev-parse", "HEAD").trim(), head);
    assert.equal(git(h.cwd, "symbolic-ref", "--short", "HEAD").trim(), "main");
    assert.equal(git(h.cwd, "diff", "--cached", "--name-only").trim(), "staged.txt", "the index holds only what the person staged");
    assert.equal(git(h.cwd, "stash", "list").trim(), "");
    assert.equal(git(h.cwd, "log", "--branches", "--tags", "--oneline").trim().split("\n").length, 1, "no commit on any branch or tag");
    assert.match(git(h.cwd, "for-each-ref", "refs/herdr-chat/"), /refs\/herdr-chat\/c-test\/\d+/, "the snapshots are private refs");

    const first = users(c)[0];
    const p = await c.req("rewind_preview", { item: first.id });
    assert.equal(p.text, "first: edit a");
    assert.equal(p.conversation, "native");
    assert.equal(p.files.restorable, true);
    const byPath = Object.fromEntries(p.files.changes.map((x: any) => [x.path, x.status]));
    assert.deepEqual(byPath, { "a.txt": "modified", "b.txt": "added", "made.txt": "deleted", "notes.txt": "deleted" });
    assert.equal(p.files.count, 4);
    assert.deepEqual(p.files.outside, ["notes.txt"], "the person's own edit between turns is named");

    const r = await c.req("rewind", { item: first.id, files: true, token: p.files.token });
    assert.deepEqual(r, { text: "first: edit a", restored: 4 });
    await c.waitFor((x) => idle(x) && texts(x).length === 0, 5000, "the conversation before the first message");
    assert.equal(read(h.cwd, "a.txt"), "a: committed\n");
    assert.equal(read(h.cwd, "b.txt"), "b: committed\n");
    assert.equal(read(h.cwd, "made.txt"), null);
    assert.equal(read(h.cwd, "notes.txt"), null);
    assert.equal(read(h.cwd, "build.log"), "ignored output\n", "an ignored file is never captured nor removed");
    assert.equal(read(h.cwd, "untracked.txt"), "the person's untracked file\n", "untracked before the message: still there");
    assert.equal(read(h.cwd, "staged.txt"), "staged by the person\n");
    assert.equal(git(h.cwd, "diff", "--cached", "--name-only").trim(), "staged.txt", "the index is untouched by the restore");
    assert.equal(git(h.cwd, "rev-parse", "HEAD").trim(), head);
    assert.match(git(h.cwd, "for-each-ref", "--format=%(refname)", "refs/herdr-chat/"), /rewound-\d+/, "the files before the rewind are kept");
    assert.ok(c.items.some((i: any) => i.kind === "notice" && /Rewound to before “first: edit a”\. 4 files are as they were then\./.test(i.text)));

    // The session follows: the next message goes to a session without the rewound turns.
    await say(c, "second: edit again, differently");
    assert.deepEqual(texts(c), ["second: edit again, differently"]);
    const prompts = h.piCommands().filter((x) => x.type === "fork");
    assert.equal(prompts.length, 1, "Pi rewinds with its own fork");
    h.artifact("rewind-pi");
  } finally {
    await h.stop();
  }
});

test("pi: files changed after the confirmation refuse the rewind, and nothing moves; a rewind mid-run is refused", async () => {
  const h = new Host({
    name: "rewind-pi-guard", speed: 4,
    scenario: { prompts: [{ match: "^slow", steps: [{ wait: 3000 }, { assistant: { text: "slow done" } }] }], default: [{ write: { "a.txt": "a: agent\n" } }, { assistant: { text: "ok" } }] },
  });
  repo(h.cwd);
  await h.start();
  try {
    const c = h.client;
    await c.waitFor((x) => idle(x) && x.state.checkpoints?.available === true, 10_000, "checkpoints on");
    await say(c, "one");
    await say(c, "two");
    const p = await c.req("rewind_preview", { item: users(c)[1].id });
    assert.deepEqual(p.files.changes.map((x: any) => x.path), [], "two changed nothing since one's run");
    writeFileSync(join(h.cwd, "late.txt"), "written after the confirmation\n");
    await assert.rejects(c.req("rewind", { item: users(c)[1].id, files: true, token: p.files.token }), /changed since this rewind was shown/);
    assert.deepEqual(texts(c), ["one", "two"], "the conversation stays");
    assert.equal(read(h.cwd, "late.txt"), "written after the confirmation\n");

    await c.req("send", { text: "slow" });
    await c.waitFor((x) => x.state.phase === "working", 5000, "working");
    await assert.rejects(c.req("rewind_preview", { item: users(c)[0].id }), /before rewinding/);
    await assert.rejects(c.req("rewind", { item: users(c)[0].id, files: false }), /before rewinding/);
    await c.waitFor((x) => idle(x) && answers(x) >= 3, 15_000, "the slow run ends");
  } finally {
    await h.stop();
  }
});

test("pi outside a repository: no checkpoints here, the conversation still rewinds", async () => {
  const h = new Host({ name: "rewind-nogit", speed: 4, scenario: { default: [{ assistant: { text: "ok" } }] } });
  await h.start();
  try {
    const c = h.client;
    await c.waitFor((x) => idle(x) && x.state.checkpoints?.reason === "not a git repository", 10_000, "no checkpoints here");
    assert.equal(c.state.checkpoints.available, false);
    await say(c, "one");
    await say(c, "two");
    const p = await c.req("rewind_preview", { item: users(c)[1].id });
    assert.deepEqual(p.files, { restorable: false, reason: "not a git repository" });
    await assert.rejects(c.req("rewind", { item: users(c)[1].id, files: true, token: "x" }), /needs the `token`/);
    const r = await c.req("rewind", { item: users(c)[1].id, files: false });
    assert.equal(r.restored, null);
    await c.waitFor((x) => idle(x) && texts(x).length === 1, 5000, "cut to before two");
    assert.deepEqual(texts(c), ["one"]);
  } finally {
    await h.stop();
  }
});

test("claude: rewind is Claude Code's own fork at the answer before the message", async () => {
  const h = await startClaude({ name: "rewind-claude", speed: 4, scenario: { default: [{ text: "ok: {prompt}" }] } });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000, "started");
    await say(c, "first");
    await say(c, "second");
    const second = users(c)[1];
    assert.equal(typeof second.checkpoint, "number");
    const p = await c.req("rewind_preview", { item: second.id });
    assert.equal(p.conversation, "native");
    const r = await c.req("rewind", { item: second.id, files: false });
    assert.equal(r.text, "second");
    const start = h.inputs().filter((x) => x.type === "_start").at(-1);
    assert.ok(start.argv.includes("--fork-session") && start.argv.includes("--resume-session-at"));
    await c.waitFor((x) => idle(x) && texts(x).length === 1, 5000, "the history before second");
    await say(c, "second, again");
    assert.deepEqual(texts(c), ["first", "second, again"]);
    assert.doesNotMatch(readFileSync(c.state.sessionFile, "utf8"), /"second"/);
  } finally {
    await h.stop();
  }
});

test("codex: rewind cuts the thread in place with thread/revert; a Codex without it forks", async () => {
  for (const noRevert of [false, true]) {
    const h = await codexHost({ name: `rewind-codex${noRevert ? "-fork" : ""}`, speed: 4, scenario: { noRevert, default: [{ text: "ok" }] } });
    try {
      const c = h.client;
      await c.waitFor(idle, 10_000, "started");
      await say(c, "first");
      await say(c, "second");
      await say(c, "third");
      const before = c.state.sessionFile;
      const target = users(c)[1];
      const r = await c.req("rewind", { item: target.id, files: false });
      assert.equal(r.text, "second");
      assert.equal(h.requests("thread/revert").length, 1);
      if (noRevert) {
        assert.equal(h.requests("thread/fork").length, 1, "refused: the rewind is a fork");
        assert.notEqual(c.state.sessionFile, before);
      } else {
        assert.equal(h.requests("thread/fork").length, 0);
        assert.equal(c.state.sessionFile, before, "the same thread, cut");
      }
      await c.waitFor((x) => idle(x) && texts(x).length === 1, 5000, "the history before second");
      await say(c, "second, again");
      assert.deepEqual(texts(c), ["first", "second, again"]);
    } finally {
      await h.stop();
    }
  }
});

test("agy: no native rewind, so a new session carries the kept conversation as a portable handoff", async () => {
  const h = new Host({ name: "rewind-agy", provider: "agy", agent: FAKE_AGY });
  const home = join(h.dir, "home");
  const agyDir = join(home, ".gemini", "antigravity-cli");
  mkdirSync(agyDir, { recursive: true });
  const log = join(h.dir, "agy-prompts.jsonl");
  h.opts.env = { HOME: home, AGY_SETTINGS_PATH: join(agyDir, "settings.json"), FAKE_AGY_LOG: log };
  await h.start();
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000, "started");
    await say(c, "first: plan the parser");
    await say(c, "second: write it");
    const before = c.state.sessionFile;
    const p = await c.req("rewind_preview", { item: users(c)[1].id });
    assert.equal(p.conversation, "handoff");
    const r = await c.req("rewind", { item: users(c)[1].id, files: false });
    assert.equal(r.text, "second: write it");
    await c.waitFor((x) => idle(x) && texts(x).length === 1, 5000, "the kept conversation");
    assert.deepEqual(texts(c), ["first: plan the parser"], "the kept part shows, as a segment");
    assert.ok(c.items.some((i: any) => i.kind === "notice" && /starts a new session with the conversation before it/.test(i.text)));

    await say(c, "second: write it in Rust");
    const sent = readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l)).at(-1);
    assert.notEqual(sent.sessionId, readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l))[0].sessionId, "a new conversation");
    assert.match(sent.text, /^<herdr_handoff version="1">/);
    assert.match(sent.text, /first: plan the parser/);
    assert.doesNotMatch(sent.text, /second: write it\n/, "the rewound message isn't carried");
    assert.ok(sent.text.endsWith("second: write it in Rust"));
    assert.deepEqual(texts(c), ["first: plan the parser", "second: write it in Rust"]);
    assert.notEqual(c.state.sessionFile, before);
  } finally {
    await h.stop();
  }
});

test("a message from an earlier agent's part (Pi → Antigravity): the segment is cut there and a new Antigravity session carries what's left", async () => {
  // As portable.test.ts starts each agent's host of one chat: HOME and the state in one dir.
  const host = async (dir: string | undefined, provider: "pi" | "agy", name: string): Promise<Host> => {
    const h = new Host({ name, speed: 4, ...(dir ? { dir } : {}), ...(provider === "agy" ? { provider: "agy", agent: FAKE_AGY } : { scenario: { default: [{ assistant: { text: "ok" } }] } }) });
    const home = join(h.dir, "home");
    const agyDir = join(home, ".gemini", "antigravity-cli");
    mkdirSync(agyDir, { recursive: true });
    if (provider === "pi") {
      h.opts.piArgs = ["--session-dir", join(h.dir, "sessions")];
      h.opts.hostArgs = ["--provider", "pi"];
    }
    h.opts.env = { HOME: home, AGY_SETTINGS_PATH: join(agyDir, "settings.json"), FAKE_AGY_LOG: join(h.dir, "agy-prompts.jsonl") };
    await h.start();
    await h.client.waitFor(idle, 10_000, `${name} idle`);
    return h;
  };
  let h = await host(undefined, "pi", "rewind-seg-pi");
  const dir = h.dir;
  try {
    await say(h.client, "one: pi plans");
    await say(h.client, "two: pi builds");
    await h.client.req("switch_agent", { provider: "agy" });
    await h.stop();
    h = await host(dir, "agy", "rewind-seg-agy");
    const c = h.client;
    await say(c, "three: agy reviews");
    assert.deepEqual(texts(c), ["one: pi plans", "two: pi builds", "three: agy reviews"]);
    const two = users(c)[1];
    assert.match(two.id, /^s0-/, "Pi's message is in a segment");
    assert.equal(typeof two.checkpoint, "number", "the checkpoint Pi's host took is found on the segment's message");
    const p = await c.req("rewind_preview", { item: two.id });
    assert.equal(p.conversation, "handoff");
    assert.equal((await c.req("rewind", { item: two.id, files: false })).text, "two: pi builds");
    await c.waitFor((x) => idle(x) && texts(x).length === 1, 5000, "cut inside Pi's part");
    assert.deepEqual(texts(c), ["one: pi plans"]);

    await say(c, "two: agy builds instead");
    const sent = readFileSync(join(dir, "agy-prompts.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    const last = sent.at(-1);
    assert.notEqual(last.sessionId, sent.at(-2).sessionId, "a new Antigravity session");
    assert.match(last.text, /agent=Pi;[^\n]*\]\none: pi plans/);
    assert.doesNotMatch(last.text, /two: pi builds|three: agy reviews/, "nothing after the rewind point is carried");
    assert.deepEqual(texts(c), ["one: pi plans", "two: agy builds instead"]);
  } finally {
    await h.stop();
  }
});
