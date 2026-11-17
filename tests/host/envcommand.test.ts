import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { applyEnvCommand, parseEnvOperands } from "../../host/envcommand.ts";
import { chatConfig } from "../../host/settings.ts";
import { configDir } from "../../host/providers/claude/sessions.ts";

test("env(1) operands: sets, the three unset spellings, values with = and spaces", () => {
  assert.deepEqual(parseEnvOperands("A=1\n-uB\n-u C\n--unset=D\n\nH=x-key: Bearer a=b\r\n"), [
    { set: { A: "1" } }, { unset: "B" }, { unset: "C" }, { unset: "D" }, { set: { H: "x-key: Bearer a=b" } },
  ]);
  assert.deepEqual(parseEnvOperands("E=\n"), [{ set: { E: "" } }]);
});

test("a line that isn't an operand is an error, not skipped", () => {
  assert.throws(() => parseEnvOperands("hello\n"), /not NAME=value/);
  assert.throws(() => parseEnvOperands("=x\n"), /not NAME=value/);
  assert.throws(() => parseEnvOperands("-u 1A\n"), /bad name/);
});

test("runs in the chat's folder and changes the given environment in order", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "herdr-chat-envcmd-")));
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, GONE: "1", KEEP: "k" };
  const script = 'printf "WHERE=%s\\n-uGONE\\nCLAUDE_CONFIG_DIR=%s/cfg\\n" "$PWD" "$PWD"';
  applyEnvCommand(["sh", "-c", script], dir, env);
  assert.equal(env.WHERE, dir);
  assert.equal(env.CLAUDE_CONFIG_DIR, join(dir, "cfg"));
  assert.equal(env.GONE, undefined);
  assert.equal(env.KEEP, "k");
});

test("a failing command throws with its stderr", () => {
  assert.throws(() => applyEnvCommand(["sh", "-c", "echo nope >&2; exit 3"], tmpdir(), {}), /failed in .*: nope/);
});

test("the host's own Claude Code home follows the applied CLAUDE_CONFIG_DIR", () => {
  const before = process.env.CLAUDE_CONFIG_DIR;
  try {
    applyEnvCommand(["sh", "-c", "echo CLAUDE_CONFIG_DIR=/tmp/work-claude"], tmpdir());
    assert.equal(configDir(), "/tmp/work-claude");
  } finally {
    if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = before;
  }
});

test("settings: envCommand per agent, as an argv or one string", () => {
  const c = chatConfig({}, { claude: { envCommand: ["fish", "-c", "__claude_env"] }, pi: { envCommand: "/bin/pienv" } });
  assert.deepEqual(c.agent("claude").envCommand, ["fish", "-c", "__claude_env"]);
  assert.deepEqual(c.agent("pi").envCommand, ["/bin/pienv"]);
  assert.equal(c.agent("codex").envCommand, null);
});
