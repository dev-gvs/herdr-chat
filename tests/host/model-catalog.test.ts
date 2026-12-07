// A new chat has no agent until its picker picks a model, so the picker lists every installed agent's models
// from catalogs on disk (<stateDir>/models/<provider>.json, protocol.md v3.13): `herdr-chat-host models`
// probes one agent (start on a new session, list, stop) and writes its catalog; a running host writes its
// own agent's whenever it lists them; `serve --model` starts a new chat on the model picked.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FAKE_PI, HOST_ENTRY, HOST_NODE, Host, ROOT, idle, startHost } from "./harness.ts";
import { FAKE_CLAUDE } from "../fake-claude/host.ts";
import { FAKE_CODEX } from "../fake-codex/host.ts";
import { catalogPath, catalogScope, readCatalog } from "../../host/catalog.ts";

const FAKE_AGY = join(ROOT, "tests", "fake-agy", "fake-agy.mjs");
for (const f of [FAKE_AGY, FAKE_CLAUDE, FAKE_CODEX, FAKE_PI]) chmodSync(f, 0o755);

type Run = { code: number | null; out: any; stderr: string; dir: string; stateDir: string; home: string };

/** `herdr-chat-host models --provider <p>` on the fake agent, HOME and every agent's own dirs in a temp dir. */
function probe(provider: string, agent: string, o: { dir?: string; args?: string[] } = {}): Promise<Run> {
  const dir = o.dir ?? realpathSync(mkdtempSync(join(tmpdir(), `pich-catalog-${provider}-`)));
  const home = join(dir, "home");
  const stateDir = join(dir, "state");
  const cwd = join(dir, "cwd");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(join(home, ".gemini", "antigravity-cli"), { recursive: true });
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith("HC_") && !k.startsWith("HERDR_")) env[k] = v;
  Object.assign(env, {
    HOME: home, HERDR_APP_HOME: join(dir, "app-home"),
    AGY_SETTINGS_PATH: join(home, ".gemini", "antigravity-cli", "settings.json"),
    CLAUDE_CONFIG_DIR: join(dir, "claude-config"), FAKE_CLAUDE_LOG: join(dir, "claude-in.jsonl"), ANTHROPIC_MODEL: "",
    FAKE_CODEX_HOME: join(dir, "codex-home"), CODEX_HOME: join(dir, "codex-home"), FAKE_CODEX_LOG: join(dir, "codex-rpc.jsonl"),
    FAKE_PI_LOG: join(dir, "pi-commands.jsonl"),
  });
  const args = [HOST_ENTRY, "models", "--provider", provider, "--cwd", cwd, "--state-dir", stateDir, `--${provider}`, agent, ...(o.args?.length ? ["--", ...o.args] : [])];
  return new Promise((resolve) => {
    const p = spawn(HOST_NODE, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let stderr = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (stderr += d));
    p.on("exit", (code) => {
      let parsed: any = null;
      try {
        parsed = JSON.parse(out);
      } catch {}
      resolve({ code, out: parsed, stderr, dir, stateDir, home });
    });
  });
}

const files = (d: string): string[] => (existsSync(d) ? readdirSync(d, { recursive: true }).map(String) : []);

test("models: each agent's catalog is probed and written, and the probe leaves no session behind", async () => {
  const runs = await Promise.all([
    probe("agy", FAKE_AGY),
    probe("claude", FAKE_CLAUDE),
    probe("codex", FAKE_CODEX),
    probe("pi", FAKE_PI, { args: ["--session-dir", "SESSIONS"] }),
  ]);
  const [agy, claude, codex, pi] = runs;
  for (const [r, provider, name] of [[agy, "agy", "Antigravity"], [claude, "claude", "Claude Code"], [codex, "codex", "Codex"], [pi, "pi", "Pi"]] as const) {
    assert.equal(r.code, 0, `${provider}: ${r.stderr}`);
    assert.equal(r.out.provider, provider);
    assert.equal(r.out.name, name);
    assert.equal(r.out.error, null);
    assert.ok(r.out.models.length > 0, `${provider} listed models`);
    assert.deepEqual(readCatalog(r.stateDir, provider), r.out, `${provider}: the file is what it printed`);
  }
  assert.ok(agy.out.models.some((m: any) => m.provider === "antigravity" && m.id === "gemini-3.8-flash" && Array.isArray(m.efforts) && m.efforts.length > 0), "agy's catalog includes model effort levels");
  assert.ok(claude.out.models.some((m: any) => Array.isArray(m.efforts) && m.efforts.length > 0), "claude's catalog includes model effort levels");
  assert.ok(codex.out.models.some((m: any) => Array.isArray(m.efforts) && m.efforts.length > 0), "codex's catalog includes model effort levels");
  assert.ok(pi.out.models.some((m: any) => m.reasoning && Array.isArray(m.efforts) && m.efforts.length > 0), "pi's catalog includes model effort levels");
  assert.deepEqual(files(join(agy.home, ".gemini", "antigravity-cli", "conversations")), [], "agy wrote no conversation");
  assert.deepEqual(files(join(claude.dir, "claude-config", "projects")).filter((f) => f.endsWith(".jsonl")), [], "claude wrote no transcript");
  assert.deepEqual(files(join(codex.dir, "codex-home", "sessions")), [], "codex wrote no rollout");
  assert.deepEqual(files(join(pi.dir, "cwd", "SESSIONS")), [], "pi wrote no session");
});

test("models: an agent that can't list them: exit 2, the error, and the last list that worked kept", async () => {
  const ok = await probe("agy", FAKE_AGY);
  assert.equal(ok.code, 0);
  const missing = join(ok.dir, "no-such-agy");
  const bad = await probe("agy", missing, { dir: ok.dir });
  assert.equal(bad.code, 2);
  assert.match(bad.out.error, /Antigravity exited|ENOENT|no-such-agy/);
  assert.deepEqual(bad.out.models, ok.out.models);
  assert.ok(bad.out.at >= ok.out.at);
  assert.ok(existsSync(join(ok.stateDir, "logs", "models-agy.log")), "why it failed is logged");
});

test("serve --model: a new chat starts on the model picked, and its models op refreshes the catalog", async () => {
  const h = new Host({ name: "catalog-serve", provider: "agy", agent: FAKE_AGY, hostArgs: ["--model", "antigravity/gemini-3.8-flash"] });
  const home = join(h.dir, "home");
  mkdirSync(join(home, ".gemini", "antigravity-cli"), { recursive: true });
  h.opts.env = { HOME: home, AGY_SETTINGS_PATH: join(home, ".gemini", "antigravity-cli", "settings.json") };
  try {
    await h.start();
    // Waiting on idle alone verifies --model was applied before phase left "starting" (no flash of the default model).
    await h.client.waitFor(idle, 10_000, "idle on the picked model");
    assert.equal(h.client.state.model?.id, "gemini-3.8-flash");
    assert.equal(existsSync(catalogPath(h.stateDir, "agy")), false);
    const d = await h.client.req("models");
    const c = readCatalog(h.stateDir, "agy")!;
    assert.equal(c.name, "Antigravity");
    assert.equal(c.error, null);
    assert.deepEqual(c.models, d.models);
  } finally {
    await h.stop();
  }
});

test("serve --model: a chat that already has a session keeps its own model", async () => {
  const a = await startHost({ name: "catalog-session", chat: "c-s" });
  let file: string;
  let model: string | undefined;
  try {
    await a.client.waitFor(idle, 10_000);
    await a.client.req("send", { text: "hello" });
    await a.client.waitFor((x) => idle(x) && x.items.some((i: any) => i.kind === "assistant" && i.text === "ok: hello"), 5000);
    file = a.client.state.sessionFile!;
    model = a.client.state.model?.id;
  } finally {
    await a.stop();
  }
  assert.notEqual(model, "gpt-5.6-luna");
  const b = await new Host({ name: "catalog-session-b", dir: a.dir, chat: "c-s", hostArgs: ["--model", "openai-codex/gpt-5.6-luna"] }).start();
  try {
    await b.client.waitFor((x) => idle(x) && x.items.some((i: any) => i.text === "ok: hello"), 10_000, "the session's history");
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(b.client.state.sessionFile, file);
    assert.equal(b.client.state.model?.id, model);
  } finally {
    await b.stop();
  }
});

test("models: envCommand scopes catalogs separately per environment output", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "pich-catalog-scope-")));
  const home = join(dir, "home");
  const appHome = join(dir, "app-home");
  const stateDir = join(dir, "state");
  const personalCwd = join(dir, "personal");
  const workCwd = join(dir, "work");
  mkdirSync(personalCwd, { recursive: true });
  mkdirSync(workCwd, { recursive: true });
  mkdirSync(join(appHome, "data", "herdr-chat"), { recursive: true });

  // Fake envCommand that prints different CLAUDE_CONFIG_DIR per folder and sets a different fake scenario per folder.
  const personalScenario = join(dir, "personal.json");
  const workScenario = join(dir, "work.json");
  writeFileSync(personalScenario, JSON.stringify({
    models: [
      { value: "default", resolvedModel: "claude-opus-5-5", displayName: "Default (recommended)", supportsEffort: true },
      { value: "opus", resolvedModel: "claude-opus-5-5", displayName: "Opus 5.5", supportsEffort: true },
      { value: "sonnet", resolvedModel: "claude-sonnet-5-5", displayName: "Sonnet 5.5", supportsEffort: true },
    ],
  }));
  writeFileSync(workScenario, JSON.stringify({
    models: [
      { value: "default", resolvedModel: "claude-opus-5-5", displayName: "Default (recommended)", supportsEffort: true },
      { value: "opus", resolvedModel: "claude-opus-5-5", displayName: "Opus", supportsEffort: true },
      { value: "claude-fable-5-2[1m]", resolvedModel: "claude-fable-5-2", displayName: "Fable", supportsEffort: true },
    ],
  }));
  const envScript = join(dir, "env.sh");
  writeFileSync(envScript, `#!/bin/sh
if [ "$PWD" = "${workCwd}" ]; then
  echo "CLAUDE_CONFIG_DIR=${join(dir, "claude-work")}"
  echo "FAKE_CLAUDE_SCENARIO=${workScenario}"
else
  echo "CLAUDE_CONFIG_DIR=${join(dir, "claude-personal")}"
  echo "FAKE_CLAUDE_SCENARIO=${personalScenario}"
fi
`, { mode: 0o755 });
  writeFileSync(join(appHome, "data", "herdr-chat", "settings.json"), JSON.stringify({ claude: { envCommand: [envScript] } }));

  const runProbe = (cwd: string) => new Promise<{ code: number | null; out: any; stderr: string }>((resolve) => {
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith("HC_") && !k.startsWith("HERDR_")) env[k] = v;
    Object.assign(env, { HOME: home, HERDR_APP_HOME: appHome, ANTHROPIC_MODEL: "" });
    const args = [HOST_ENTRY, "models", "--provider", "claude", "--cwd", cwd, "--state-dir", stateDir, "--app-home", appHome, "--claude", FAKE_CLAUDE];
    const p = spawn(HOST_NODE, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let stderr = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (stderr += d));
    p.on("exit", (code) => resolve({ code, out: JSON.parse(out), stderr }));
  });

  const personal = await runProbe(personalCwd);
  const work = await runProbe(workCwd);
  assert.equal(personal.code, 0, personal.stderr);
  assert.equal(work.code, 0, work.stderr);

  const personalScope = catalogScope(`CLAUDE_CONFIG_DIR=${join(dir, "claude-personal")}\nFAKE_CLAUDE_SCENARIO=${personalScenario}\n`);
  const workScope = catalogScope(`CLAUDE_CONFIG_DIR=${join(dir, "claude-work")}\nFAKE_CLAUDE_SCENARIO=${workScenario}\n`);
  assert.notEqual(personalScope, workScope);
  assert.equal(existsSync(catalogPath(stateDir, "claude")), false, "unscoped catalog was not written");
  assert.deepEqual(readCatalog(stateDir, "claude", personalScope)!.models.map((m) => m.id), ["opus", "sonnet"]);
  assert.deepEqual(readCatalog(stateDir, "claude", workScope)!.models.map((m) => m.id), ["opus", "claude-fable-5-2[1m]"]);
});
