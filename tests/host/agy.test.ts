// Antigravity (`agy acp`) through the real host and a real client, on tests/fake-agy. Its HOME is
// the test's own temp dir: the conversation "files" (and the chat's locks beside them) live under
// $HOME/.gemini/antigravity-cli/conversations/, never in the runner's home.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Host, idle, sleep, ROOT } from "./harness.ts";
import type { HostOptions } from "./harness.ts";
import { lockPath } from "../../host/registry.ts";
import { parseUsageJson, supportsUsage } from "../../host/providers/agy/limits.ts";

const FAKE_AGY = join(ROOT, "tests", "fake-agy", "fake-agy.mjs");
chmodSync(FAKE_AGY, 0o755);

const running = (x: any) => x.items.some((i: any) => i.kind === "tool" && i.status === "running");
const answered = (re: RegExp) => (x: any) => idle(x) && x.items.some((i: any) => i.kind === "assistant" && re.test(i.text) && !i.streaming);
const users = (c: any) => c.items.filter((i: any) => i.kind === "user").map((i: any) => `${i.source}:${i.text}`);
const errors = (c: any) => c.items.filter((i: any) => i.kind === "notice" && i.level === "error").map((i: any) => i.text);

/** The host on fake-agy, HOME (and agy's settings.json: default model and mode) in its own temp dir. */
async function start(name: string, settings?: object, more: Partial<HostOptions> = {}): Promise<Host> {
  const h = new Host({ name, provider: "agy", agent: FAKE_AGY, ...more });
  const home = join(h.dir, "home");
  const agyDir = join(home, ".gemini", "antigravity-cli");
  mkdirSync(agyDir, { recursive: true });
  if (settings) writeFileSync(join(agyDir, "settings.json"), JSON.stringify(settings));
  h.opts.env = { HOME: home, AGY_SETTINGS_PATH: join(agyDir, "settings.json"), ...(more.env ?? {}) };
  await h.start();
  await h.client.waitFor(idle, 10_000);
  return h;
}

test("agy: a turn streams, its tool card ends, and the conversation becomes resumable (file, lock) only at its first turn", async () => {
  const h = await start("agy-turn", { model: "Orchestrator (Neon)", agentMode: "accept-edits" });
  try {
    const c = h.client;
    assert.equal(c.state.provider, "agy");
    assert.equal(c.state.capabilities.steer, false);
    // agy's own defaults, applied before turn 1 (agy acp ignores its settings.json).
    assert.equal(c.state.model?.id, "gemini-pro-orchestrator-neon");
    assert.equal(c.state.permissionMode, "accept-edits");
    assert.equal(c.state.sessionFile, null, "no conversation file before the first turn: a restart now starts a new one");
    await c.req("send", { text: "check the repo" });
    await c.waitFor(answered(/Hello world!/), 10_000, "answered");
    const home = h.opts.env!.HOME!;
    const file = join(home, ".gemini", "antigravity-cli", "conversations", "sess-new-1.db");
    assert.equal(c.state.sessionFile, file, "the file is announced at the first turn");
    assert.ok(existsSync(lockPath(file)), "the chat's lock is in the test's HOME");
    const tool = c.items.find((i: any) => i.kind === "tool");
    assert.equal(tool?.status, "done");
    assert.deepEqual(users(c), ["composer:check the repo"]);
    assert.equal(c.state.permissionMode, "accept-edits", "a config update after the turn keeps the mode");
    assert.deepEqual(errors(c), []);
    h.artifact("agy-turn");
  } finally {
    await h.stop();
  }
});

test("agy: the mode set from the chip survives a later model change (agy's config update)", async () => {
  const h = await start("agy-mode");
  try {
    const c = h.client;
    await c.req("set_permission_mode", { mode: "plan" });
    await c.waitFor((x) => x.state.permissionMode === "plan", 3000, "plan");
    await c.req("set_model", { model: "antigravity/gemini-3.8-flash" });
    await c.waitFor((x) => x.state.model?.id === "gemini-3.8-flash", 3000, "model changed");
    await sleep(200);
    assert.equal(c.state.permissionMode, "plan", "the model change didn't put the old mode back");
    h.artifact("agy-mode");
  } finally {
    await h.stop();
  }
});

test("agy: Enter while it works is held as a follow-up (agy takes no steers), sent after the run, below the reply before it", async () => {
  const h = await start("agy-hold");
  try {
    const c = h.client;
    await c.req("send", { text: "SLOW first" });
    await c.waitFor(running, 5000, "tool running");
    assert.equal((await c.req("send", { text: "ECHO: second" })).disposition, "queued");
    await c.waitFor((x) => x.state.queue.followUp.length === 1, 2000, "held");
    assert.deepEqual(c.state.queue.steering, []);
    assert.deepEqual(c.state.queue.followUpRemovable, [true], "the chat holds it: it can still be taken back");
    await assert.rejects(c.req("queue_move", { message: c.state.queue.followUpIds[0], to: "steer" }), /takes no steers/);
    assert.deepEqual(c.state.queue.followUp, ["ECHO: second"], "a refused move leaves it held");
    await c.waitFor(answered(/^ok: second/), 10_000, "the held one answered after the run");
    const seen = c.items.filter((i: any) => i.kind === "user" || i.kind === "assistant").map((i: any) => `${i.kind}:${i.text}`);
    assert.deepEqual(seen, ["user:SLOW first", "assistant:ok: SLOW first", "user:ECHO: second", "assistant:ok: second"]);
    assert.deepEqual(errors(c), [], "no prompt sent while one ran (fake-agy refuses a second one)");
    h.artifact("agy-hold");
  } finally {
    await h.stop();
  }
});

test("agy: Esc with a held message gives it back unsent, and the run ends aborted", async () => {
  const h = await start("agy-abort");
  try {
    const c = h.client;
    await c.req("send", { text: "HANG" });
    await c.waitFor((x) => x.state.phase === "working" && x.items.some((i: any) => i.kind === "thinking"), 5000, "thinking");
    await c.req("send", { text: "after the hang" });
    await c.waitFor((x) => x.state.queue.followUp.length === 1, 2000, "held");
    const { restored } = await c.req("abort");
    assert.deepEqual(restored, ["after the hang"]);
    await c.waitFor(idle, 5000, "idle after abort");
    await sleep(300);
    assert.deepEqual(users(c), ["composer:HANG"], "never sent");
    assert.deepEqual(c.state.queue, { steering: [], followUp: [] });
    assert.equal(c.items.filter((i: any) => i.kind === "assistant").at(-1)?.stopReason, "aborted");
    assert.deepEqual(errors(c), []);
    h.artifact("agy-abort");
  } finally {
    await h.stop();
  }
});

test("agy: a permission card answered, then the run settles", async () => {
  const h = await start("agy-perm");
  try {
    const c = h.client;
    await c.req("send", { text: "ASK_PERM" });
    await c.waitFor((x) => x.state.dialog?.method === "permission", 5000, "card");
    await c.req("dialog_answer", { dialog: c.state.dialog.id, choice: "allow_once" });
    await c.waitFor(answered(/Allowed and ran/), 5000, "ran");
    assert.equal(c.items.find((i: any) => i.kind === "tool")?.status, "done");
    h.artifact("agy-perm");
  } finally {
    await h.stop();
  }
});

test("agy: agy exits mid-turn: the run closes with the exit, a held message comes back, the next send restarts it", async () => {
  const h = await start("agy-crash");
  try {
    const c = h.client;
    await c.req("send", { text: "CRASH now" });
    await c.waitFor((x) => x.state.phase === "exited", 8000, "exited");
    assert.match(c.state.error ?? "", /crashing mid-turn|exited/);
    assert.ok(c.items.every((i: any) => !i.streaming), "nothing left streaming");
    const r = await c.req("send", { text: "ECHO: back" });
    assert.ok(["started", "pending"].includes(r.disposition));
    await c.waitFor(answered(/^ok: back/), 10_000, "answered after the restart");
    h.artifact("agy-crash");
  } finally {
    await h.stop();
  }
});

test("agy: /resume replays a conversation's history and names the chat with its title", async () => {
  const h = await start("agy-resume");
  try {
    const c = h.client;
    let list = await c.req("sessions", { scope: "cwd" });
    for (let i = 0; list.loading && i < 50; i++) {
      await sleep(50);
      list = await c.req("sessions", { scope: "cwd" });
    }
    const s = list.sessions.find((x: any) => /sess-old-1\.db$/.test(x.path));
    assert.ok(s, `listed: ${JSON.stringify(list).slice(0, 300)}`);
    await c.req("switch_session", { path: s.path });
    await c.waitFor((x) => x.items.some((i: any) => i.kind === "user" && i.text === "Old question"), 5000, "history");
    assert.equal(c.state.sessionName, "Previous Session");
    assert.ok(c.items.some((i: any) => i.kind === "assistant" && /Old answer/.test(i.text)));
    h.artifact("agy-resume");
  } finally {
    await h.stop();
  }
});

test("agy: /compact is offered when advertised, sends bare /compact, and updates the compaction notice", async () => {
  const h = await start("agy-compact");
  const log = join(h.dir, "prompts.jsonl");
  try {
    // Re-start with prompt logging enabled so we can verify the exact prompt sent.
    await h.stop();
  } catch {}
  const h2 = await start("agy-compact-logged", undefined, { env: { FAKE_AGY_LOG: log } });
  try {
    const c = h2.client;
    await c.waitFor((x) => x.state.capabilities.compact === true, 3000, "compact advertised");
    assert.ok(c.state.commands.some((cmd: any) => cmd.name === "compact"), "/compact is in the slash menu");
    await c.req("send", { text: "check the repo" });
    await c.waitFor(answered(/Hello world!/), 10_000, "answered");
    const beforeAssistants = c.items.filter((i: any) => i.kind === "assistant").length;
    await c.req("compact", {});
    await c.waitFor(
      (x) => idle(x) && x.items.some((i: any) => i.kind === "notice" && i.source === "compaction" && /Compacted the conversation/.test(i.text)),
      5000,
      "compacted",
    );
    const notice = c.items.find((i: any) => i.kind === "notice" && i.source === "compaction");
    assert.equal(notice.text, "Compacted the conversation (2k tokens before).", "no after-count from the summarization call's usage");
    assert.ok(!(c.state.usage?.contextTokens > 2000), "the summarization call's usage isn't the context after it");
    assert.equal(c.items.filter((i: any) => i.kind === "assistant").length, beforeAssistants, "compaction does not add a stray assistant bubble");
    const prompts = readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l).text);
    assert.equal(prompts.length, 2);
    assert.match(prompts[0], /^<herdr_chat_instructions>[\s\S]*<\/herdr_chat_instructions>\n\ncheck the repo$/);
    assert.equal(prompts[1], "/compact");
    assert.deepEqual(errors(c), []);
    h2.artifact("agy-compact");
  } finally {
    await h2.stop();
  }
});

test("agy: /compact is hidden and rejected when the runtime does not advertise it", async () => {
  const h = await start("agy-no-compact", undefined, { env: { FAKE_AGY_NO_COMPACT: "1" } });
  try {
    const c = h.client;
    assert.equal(c.state.capabilities.compact, false);
    assert.ok(!c.state.commands.some((cmd: any) => cmd.name === "compact"), "/compact is not in the slash menu");
    await c.req("compact", {});
    await c.waitFor(
      (x) => x.items.some((i: any) => i.kind === "notice" && i.level === "error" && /does not advertise \/compact/.test(i.text)),
      5000,
      "rejected",
    );
    h.artifact("agy-no-compact");
  } finally {
    await h.stop();
  }
});

test("agy: usage limits parser maps buckets, drops epoch-zero resets, and checks minimum version", () => {
  assert.equal(supportsUsage("1.5.25"), true);
  assert.equal(supportsUsage("1.5.24"), true);
  assert.equal(supportsUsage("1.5.25-test"), true);
  assert.equal(supportsUsage("1.5.23"), false);
  assert.equal(supportsUsage("1.5.14-test"), false);
  assert.equal(supportsUsage(null), false);

  const single = parseUsageJson(JSON.stringify({
    status: "SUCCESS",
    command: {
      name: "usage",
      data: {
        groups: [{
          name: "Gemini Models",
          buckets: [
            { id: "gemini-5h", window: "5h", remaining_fraction: 0.75, reset_time: "2026-12-06T21:24:15Z" },
            { id: "gemini-weekly", window: "weekly", remaining_fraction: 1, reset_time: "1970-01-01T00:00:00Z" },
          ],
        }],
      },
    },
  }));
  assert.deepEqual(single, [
    { id: "gemini-5h", kind: "session", label: "Session", usedPercent: 25, windowDurationMins: 300, resetsAt: Date.parse("2026-12-06T21:24:15Z") },
    { id: "gemini-weekly", kind: "weekly", label: "Weekly", usedPercent: 0, windowDurationMins: 10080 },
  ]);

  assert.throws(
    () => parseUsageJson(JSON.stringify({ status: "ERROR", error: "Usage is unavailable with an API key." })),
    /Usage is unavailable with an API key/,
  );
});

test("agy: usage limits are never fetched at startup, only on refresh_limits, and concurrent refreshes share one run", async () => {
  const h = await start("agy-limits", undefined, { env: { FAKE_AGY_USAGE_DELAY_MS: "120" } });
  const usageLog = join(h.dir, "usage.jsonl");
  // Restart with usage log pointing inside the test dir (h.dir is created in Host constructor).
  await h.stop();
  const h2 = await start("agy-limits-logged", undefined, {
    env: { FAKE_AGY_USAGE_LOG: usageLog, FAKE_AGY_USAGE_DELAY_MS: "120" },
  });
  try {
    const c = h2.client;
    assert.equal(c.state.capabilities.limits, true, "agy >= 1.5.24 advertises on-demand limits");
    assert.equal(c.state.limits, null, "no limits fetched before the user clicks");
    await sleep(200);
    assert.equal(existsSync(usageLog), false, "agy usage --json must not run at startup");

    // Two concurrent clicks share a single `agy usage --json` subprocess.
    const [r1, r2] = await Promise.all([c.req("refresh_limits", {}), c.req("refresh_limits", {})]);
    const calls = readFileSync(usageLog, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(calls.length, 1, "concurrent refreshes deduplicate to one subprocess");
    assert.deepEqual(calls[0].argv, ["usage", "--json"]);
    assert.equal(calls[0].disableAutoUpdate, "true");

    await c.waitFor((x) => x.state.limits?.windows?.length === 4, 3000, "four quota windows");
    assert.equal(r1.limits.windows.length, 4);
    assert.equal(r2.limits.windows.length, 4);
    assert.deepEqual(
      c.state.limits.windows.map((w: any) => [w.id, w.kind, w.label, Math.round(w.usedPercent), w.windowDurationMins, w.resetsAt ?? null]),
      [
        ["gemini-5h", "session", "Session · Gemini", 3, 300, Date.parse("2026-12-06T21:24:15Z")],
        ["3p-5h", "session", "Session · Claude/GPT", 0, 300, null],
        ["gemini-weekly", "weekly", "Weekly · Gemini", 31, 10080, Date.parse("2026-12-12T21:51:40Z")],
        ["3p-weekly", "weekly", "Weekly · Claude/GPT", 0, 10080, null],
      ],
    );
    assert.deepEqual(errors(c), []);
    h2.artifact("agy-limits");
  } finally {
    await h2.stop();
  }
});

test("agy: older CLI (< 1.5.24) hides on-demand limits and rejects refresh_limits", async () => {
  const h = await start("agy-limits-old", undefined, { env: { FAKE_AGY_VERSION: "1.5.23-test" } });
  try {
    const c = h.client;
    assert.equal(c.state.capabilities.limits, false);
    assert.equal(c.state.limits, null);
    await assert.rejects(c.req("refresh_limits", {}), /1\.5\.24 or newer/);
    h.artifact("agy-limits-old");
  } finally {
    await h.stop();
  }
});

test("agy: refresh_limits surfaces errors from agy usage without disturbing the ACP session", async () => {
  const h = await start("agy-limits-err", undefined, { env: { FAKE_AGY_USAGE_ERROR: "No subscription quota for API key" } });
  try {
    const c = h.client;
    assert.equal(c.state.capabilities.limits, true);
    await assert.rejects(c.req("refresh_limits", {}), /No subscription quota for API key/);
    assert.equal(c.state.limits, null);
    // The ACP session itself stays healthy.
    await c.req("send", { text: "ECHO: still alive" });
    await c.waitFor(answered(/^ok: still alive/), 5000, "acp still works");
    h.artifact("agy-limits-err");
  } finally {
    await h.stop();
  }
});

test("agy: resuming a session without model metadata does not emit a fake 'default' model or 'default → model' switch", async () => {
  const h = await start("agy-load-no-meta", undefined, {
    session: "sess-old-1.db",
    env: { FAKE_AGY_LOAD_NO_META: "1" },
  });
  try {
    const c = h.client;
    await c.waitFor((x) => idle(x) && x.items.some((i: any) => i.kind === "user" && i.text === "Old question"), 5000, "loaded");
    assert.equal(c.state.model, null, "no placeholder default model emitted when session/load omits metadata");
    assert.equal(c.items.filter((i: any) => i.kind === "assistant").some((i: any) => i.model === "antigravity/default"), false);
    await c.req("send", { text: "ECHO: before config update" });
    await c.waitFor(answered(/^ok: before config update/), 5000, "turn before config update");
    await c.req("compact", {});
    await c.waitFor((x) => idle(x) && x.state.model?.id === "gemini-4-neon", 5000, "late config_option_update");
    await c.req("send", { text: "ECHO: after config update" });
    await c.waitFor(answered(/^ok: after config update/), 5000, "turn after config update");
    const switches = c.items.filter((i: any) => i.modelSwitch);
    assert.deepEqual(switches, [], "late discovery of real model must not synthesize a default → model switch");
    h.artifact("agy-load-no-meta");
  } finally {
    await h.stop();
  }
});
