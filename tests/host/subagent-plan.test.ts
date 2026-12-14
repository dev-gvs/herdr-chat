import { test } from "node:test";
import assert from "node:assert/strict";
import { parseArgs } from "../../host/args.ts";
import { ownsTerminal, planSubagent } from "../../host/subagent.ts";
import type { ChatConfig } from "../../host/settings.ts";

const config = { agent: () => ({ command: null, args: [], env: {} }), node: null, hc: null } as unknown as ChatConfig;
const plan = (argv: string[]) =>
  planSubagent({ args: parseArgs(["run", ...argv]), env: {}, cwd: "/work", home: "/home/me", config, chat: "c-00000000" });

test("run passes --model and --thinking on to serve", () => {
  const p = plan(["--provider", "agy", "--model", "antigravity/gemini-4-neon", "--thinking", "high"]);
  assert.deepEqual(p.serve.flags.get("model"), ["antigravity/gemini-4-neon"]);
  assert.deepEqual(p.serve.flags.get("thinking"), ["high"]);
  assert.deepEqual(p.serve.flags.get("provider"), ["agy"]);
});

test("run without --model or --thinking leaves them to serve's defaults", () => {
  const p = plan(["--provider", "claude"]);
  assert.equal(p.serve.flags.has("model"), false);
  assert.equal(p.serve.flags.has("thinking"), false);
});

test("run refuses --model without a value", () => {
  assert.throws(() => plan(["--provider", "agy", "--model"]), /--model needs a value/);
});

test("a sub-agent labels only its own terminal, never a chat host's", () => {
  assert.equal(ownsTerminal({ pid: 42, argv: ["node"], labels: {} }, 42), true);
  assert.equal(ownsTerminal({ pid: 7, argv: ["/x/bin/herdr-chat-subagent.mjs", "--provider", "agy"], labels: {} }, 42), true);
  assert.equal(ownsTerminal({ pid: 7, argv: ["/x/bin/herdr-chat-host", "serve"], labels: {} }, 42), false);
  assert.equal(ownsTerminal({ pid: 42, argv: [], labels: { "herdr-chat.role": "host" } }, 42), false);
});
