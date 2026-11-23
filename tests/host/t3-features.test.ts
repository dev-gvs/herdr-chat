// T3 Code's usage limits (windows, resume at reset, snooze), the proposed plan
// as a card that stays, sending during an approval (decline and redirect), and
// the model switch divider, on fake Claude Code and fake Codex.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { idle } from "./harness.ts";
import { startClaude } from "../fake-claude/host.ts";
import { codexHost } from "../fake-codex/host.ts";

const bash = (command: string, out = "ok") => ({ tool: "Bash", input: { command, description: `Run ${command}` }, result: { content: out } });
const user = (c: any) => c.items.filter((i: any) => i.kind === "user");

test("claude: the plan's windows from get_usage and the stream; a run stopped on the limit resumes at the reset", async () => {
  const reset = new Date(Date.now() + 3 * 3600_000).toISOString();
  const h = await startClaude({
    name: "t3-claude-limits", speed: 4,
    scenario: {
      usage: { rate_limits_available: true, rate_limits: { five_hour: { utilization: 40, resets_at: reset }, seven_day: { utilization: 12, resets_at: reset }, model_scoped: [{ display_name: "Fable", utilization: 30, resets_at: reset }] } },
      turns: [
        { match: "heavy", steps: [{ rateLimit: "allowed", info: { utilization: 0.62 } }, { text: "Done." }] },
        { match: "limit", steps: [{ rateLimit: "rejected", resetsIn: 3, info: { utilization: 1 } }, { apiError: "rate_limit", text: "You've hit your limit" }] },
      ],
    },
  });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    await c.waitFor((x) => x.state.limits?.windows.length === 3, 5000, "get_usage's windows");
    assert.deepEqual(c.state.limits.windows.map((w: any) => [w.id, w.kind, w.label, w.usedPercent, w.windowDurationMins, w.resetsAt]), [
      ["five_hour", "session", "Session", 40, 300, Date.parse(reset)],
      ["seven_day", "weekly", "Weekly", 12, 10080, Date.parse(reset)],
      ["seven_day_model:fable", "weekly", "Weekly · Fable", 30, 10080, Date.parse(reset)],
    ]);

    await c.req("send", { text: "heavy work" });
    await c.waitFor((x) => idle(x) && x.items.some((i) => i.text === "Done."), 5000);
    assert.equal(c.state.limits.windows.find((w: any) => w.id === "five_hour").usedPercent, 62, "the stream's event updates its window, the other stays");
    assert.equal(c.state.limits.windows.length, 3);
    assert.equal(c.state.limitStop, null, "an allowed run leaves no stop");

    await c.req("send", { text: "hit the limit" });
    await c.waitFor((x) => idle(x) && x.state.limitStop !== null, 5000, "the stop");
    const stop = c.state.limitStop;
    assert.ok(stop.resetAt > Date.now() && stop.resetAt < Date.now() + 5000, "the reset the event named");
    assert.deepEqual([stop.autoResume, stop.snoozed], [false, false]);
    assert.match(c.items.find((i) => i.kind === "notice" && /usage limit/.test(i.text)).text, /^Claude usage limit reached\. This turn is paused until the 5-hour limit resets in 1m\.$/);
    await h.waitStatus(/^error/);

    await c.req("limit_recovery", { snooze: true });
    await c.waitFor((x) => x.state.limitStop?.snoozed === true, 2000);
    await h.waitStatus(/^idle/, 2000);
    await c.req("limit_recovery", { autoResume: true });
    await c.waitFor((x) => user(x).some((i: any) => i.text === "Continue where you left off."), 8000, "auto-resume at the reset");
    await c.waitFor((x) => idle(x) && x.state.limitStop === null, 5000, "the new run ends the stop");
    h.artifact("t3-claude-limits");
  } finally {
    await h.stop();
  }
});

test("claude: a stop with no reset can't be scheduled; a new message ends it", async () => {
  const h = await startClaude({ name: "t3-claude-noreset", speed: 4, scenario: { turns: [{ match: "limit", steps: [{ apiError: "rate_limit", text: "You've hit your limit" }] }] } });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    assert.equal(c.state.limits, null, "no get_usage answer (an API key): no windows");
    await c.req("send", { text: "hit the limit" });
    await c.waitFor((x) => idle(x) && x.state.limitStop !== null, 5000);
    assert.equal(c.state.limitStop.resetAt, null);
    await assert.rejects(c.req("limit_recovery", { autoResume: true }), /reset time is unknown/);
    await c.req("send", { text: "try again" });
    await c.waitFor((x) => idle(x) && x.state.limitStop === null && x.items.some((i) => i.text === "ok: try again"), 5000);
  } finally {
    await h.stop();
  }
});

test("codex: rate limits read at start and updated; a turn failed on the limit resets when the full window does", async () => {
  const resetsAt = Math.floor(Date.now() / 1000) + 7200;
  const h = await codexHost({
    name: "t3-codex-limits",
    scenario: {
      rateLimits: { limitId: "codex", primary: { usedPercent: 61, windowDurationMins: 300, resetsAt }, secondary: { usedPercent: 23, windowDurationMins: 10080, resetsAt: resetsAt + 86400 } },
      prompts: [{ match: "limit", steps: [{ rateLimits: { limitId: "codex", primary: { usedPercent: 100, windowDurationMins: 300, resetsAt }, secondary: null } }, { fail: "You've hit your usage limit.", failInfo: "usageLimitExceeded" }] }],
    },
  });
  try {
    const c = h.client;
    await c.waitFor((x) => idle(x) && x.state.limits?.windows.length === 2, 10_000);
    assert.deepEqual(c.state.limits.windows.map((w: any) => [w.id, w.kind, w.label, w.usedPercent]), [["primary", "session", "Session", 61], ["secondary", "weekly", "Weekly", 23]]);
    assert.ok(!c.state.statuses.some((s: any) => s.key === "codex-limits"), "no status chip any more");
    await c.req("send", { text: "hit the limit" });
    await c.waitFor((x) => idle(x) && x.state.limitStop !== null, 5000);
    assert.equal(c.state.limitStop.resetAt, resetsAt * 1000);
    assert.equal(c.state.limits.windows.find((w: any) => w.id === "primary").usedPercent, 100);
    assert.equal(c.state.limits.windows.find((w: any) => w.id === "secondary").usedPercent, 23, "a window the update leaves out stays");
  } finally {
    await h.stop();
  }
});

test("claude: the proposed plan is a card that stays (live and resumed); save to workspace, download as markdown", async () => {
  const PLAN = "# Plan: find in chat\n\n1. Host: a find op\n2. Mod: a bar";
  const scenario = { turns: [{ match: "plan", steps: [{ plan: PLAN }, { text: "Planned." }] }] };
  const downloads = mkdtempSync(join(tmpdir(), "t3-downloads-"));
  const h = await startClaude({ name: "t3-claude-plan", speed: 4, scenario, env: { HERDR_CHAT_DOWNLOADS: downloads } });
  let liveCard: any;
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    await c.req("send", { text: "Make a plan" });
    await c.waitFor((x) => x.state.dialog?.method === "permission", 5000);
    await c.req("dialog_answer", { dialog: c.state.dialog.id, choice: "keep", message: "Not yet" });
    await c.waitFor((x) => idle(x) && x.items.some((i) => i.text === "Planned."), 5000);
    liveCard = c.items.find((i) => i.kind === "proposed_plan");
    assert.equal(liveCard.text, PLAN);
    assert.equal(liveCard.streaming, false);
    const kinds = c.items.map((i) => i.kind);
    assert.ok(kinds.indexOf("proposed_plan") > kinds.indexOf("tool"), "after the ExitPlanMode row");

    const saved = await c.req("save_plan", { item: liveCard.id, path: "docs/plan.md" });
    assert.equal(saved.path, join(h.cwd, "docs/plan.md"));
    assert.equal(readFileSync(saved.path, "utf8"), PLAN + "\n");
    await assert.rejects(c.req("save_plan", { item: liveCard.id, path: "../out.md" }), /outside/);
    await assert.rejects(c.req("save_plan", { item: liveCard.id, path: "  " }), /Enter a workspace path/);
    const d1 = await c.req("save_plan", { item: liveCard.id, to: "downloads" });
    const d2 = await c.req("save_plan", { item: liveCard.id, to: "downloads" });
    assert.deepEqual([d1.path, d2.path], [join(downloads, "plan-find-in-chat.md"), join(downloads, "plan-find-in-chat (1).md")]);
    assert.ok(existsSync(d2.path));
    await h.waitTranscript(/· Proposed plan\r?\n# Plan: find in chat/);
  } finally {
    await h.stop();
  }
  const again = await startClaude({ name: "t3-claude-plan-resumed", speed: 4, scenario, dir: h.dir });
  try {
    const c = again.client;
    await c.waitFor((x) => idle(x) && x.items.some((i) => i.kind === "proposed_plan"), 10_000, "history loaded");
    assert.equal(c.items.find((i) => i.kind === "proposed_plan").text, liveCard.text);
  } finally {
    await again.stop();
  }
});

test("claude: sending while an approval waits declines it and the message redirects the agent", async () => {
  const h = await startClaude({ name: "t3-claude-redirect", speed: 4, scenario: { turns: [{ match: "push", steps: [bash("git push --force"), { sleep: 400 }, { text: "Redirected: {steers}" }] }] } });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    await c.req("send", { text: "push it" });
    await c.waitFor((x) => x.state.dialog?.method === "permission", 5000);
    await c.req("send", { text: "Open a PR instead", decline: true });
    await c.waitFor((x) => idle(x) && x.items.some((i) => /^Redirected:/.test(i.text ?? "")), 5000);
    assert.equal(c.state.dialog, null);
    assert.equal(c.items.find((i) => i.kind === "tool").status, "declined");
    assert.match(c.items.find((i) => /^Redirected:/.test(i.text ?? "")).text, /Open a PR instead/, "the text went as a steer");
    const answer = h.inputs().filter((r) => r.type === "control_response").at(-1).response.response;
    assert.equal(answer.behavior, "deny");
  } finally {
    await h.stop();
  }
});

test("claude: a divider marks a model or effort switch between turns, not the first message", async () => {
  const h = await startClaude({ name: "t3-claude-switch", speed: 4 });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    await c.req("set_thinking", { level: "high" });
    await c.req("send", { text: "one" });
    await c.waitFor((x) => idle(x) && x.items.some((i) => i.text === "ok: one"), 5000);
    await c.req("send", { text: "two" });
    await c.waitFor((x) => idle(x) && x.items.some((i) => i.text === "ok: two"), 5000);
    await c.req("set_model", { provider: "anthropic", modelId: "sonnet" });
    await c.req("send", { text: "three" });
    await c.waitFor((x) => idle(x) && x.items.some((i) => i.text === "ok: three"), 5000);
    await c.req("set_thinking", { level: "low" });
    await c.req("send", { text: "four" });
    await c.waitFor((x) => idle(x) && x.items.some((i) => i.text === "ok: four"), 5000);
    const sw = user(c).map((u: any) => u.modelSwitch ?? null);
    assert.deepEqual(sw.slice(0, 2), [null, null]);
    assert.deepEqual([sw[2].from.name, sw[2].to.name, sw[2].from.thinking, sw[2].to.thinking], ["Default", "Sonnet 5.5", "high", "high"]);
    assert.deepEqual([sw[3].from.model, sw[3].to.model, sw[3].from.thinking, sw[3].to.thinking], ["anthropic/sonnet", "anthropic/sonnet", "high", "low"]);
  } finally {
    await h.stop();
  }
});
