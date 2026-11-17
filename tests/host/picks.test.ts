import { test } from "node:test";
import assert from "node:assert/strict";
import { idle } from "./harness.ts";
import { startClaude } from "../fake-claude/host.ts";

const SCENARIO = { default: [{ text: "ok: {prompt}" }] };

test("claude: a reopened chat comes back with the model and effort it was left on", async () => {
  const live = await startClaude({ name: "picks-live", speed: 4, scenario: SCENARIO });
  try {
    const c = live.client;
    await c.waitFor(idle, 10_000);
    await c.req("set_model", { provider: "anthropic", modelId: "sonnet" });
    await c.req("set_thinking", { level: "high" });
    await c.req("send", { text: "hello" });
    await c.waitFor((x) => idle(x) && x.items.some((i) => i.text === "ok: hello"), 5000);
    // A pick made after the last answer survives /reload of the same session.
    await c.req("set_model", { provider: "anthropic", modelId: "haiku" });
    await c.req("send", { text: "/reload" });
    await c.waitFor((x) => idle(x) && x.state?.model?.id === "haiku", 10_000, "haiku kept over /reload");
    const reload = live.inputs().filter((r) => r.type === "_start").at(-1);
    assert.equal(reload.argv[reload.argv.indexOf("--model") + 1], "haiku");
  } finally {
    await live.stop();
  }

  const again = await startClaude({ name: "picks-again", speed: 4, scenario: SCENARIO, dir: live.dir });
  try {
    const c = again.client;
    await c.waitFor((x) => idle(x) && x.items.some((i) => i.text === "ok: hello"), 10_000, "history loaded");
    const start = again.inputs().filter((r) => r.type === "_start").at(-1);
    assert.equal(start.argv[start.argv.indexOf("--model") + 1], "claude-sonnet-5-5");
    assert.equal(start.argv[start.argv.indexOf("--effort") + 1], "high");
    assert.equal(c.state.model.id, "sonnet", "the picker shows the alias, not the full id");
    assert.equal(c.state.thinking, "high");
  } finally {
    await again.stop();
  }
});
