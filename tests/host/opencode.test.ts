import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { Host, idle, ROOT } from "./harness.ts";

test("OpenCode keeps the provider when a model ID contains a slash", async () => {
  const h = new Host({
    name: "opencode-model",
    provider: "opencode",
    agent: join(ROOT, "tests", "fake-agy", "fake-agy.mjs"),
  });
  const home = join(h.dir, "home");
  mkdirSync(home, { recursive: true });
  h.opts.env = {
    HOME: home,
    FAKE_ACP_MODELS: JSON.stringify([
      { value: "opencode/model", name: "OpenCode / Model" },
      { value: "openrouter/vendor/model", name: "OpenRouter / Model" },
    ]),
  };
  try {
    await h.start();
    const c = h.client;
    await c.waitFor(idle, 10_000);
    const { models } = await c.req("models");
    assert.deepEqual(models.map((m: any) => [m.name, m.subProviderLabel]), [["Model", null], ["Model", "OpenRouter"]]);
    await c.req("set_model", { provider: "openrouter", modelId: "vendor/model" });
    assert.equal(c.state.model?.provider, "openrouter");
    assert.equal(c.state.model?.id, "vendor/model");
    await c.req("send", { text: "check the repo" });
    await c.waitFor((x) => idle(x) && x.items.some((i: any) => i.kind === "assistant" && /Hello world!/.test(i.text)), 10_000);
  } finally {
    await h.stop();
  }
});
