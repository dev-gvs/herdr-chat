// Fixes ported from T3 Code on 2026-12-03: a Stop hook's continuation keeps
// the answer before it, settled runs keep the replies a person needs, a stopped
// run folds once a newer one ran, and thinking cut off by Esc says so.
import { test } from "node:test";
import assert from "node:assert/strict";
import { idle } from "./harness.ts";
import { startClaude } from "../fake-claude/host.ts";
import { buildRows } from "../../herdr-app/mods/chat/rows.js";

const shown = (items: any[]) => buildRows(items, { cwd: "/" }).flatMap((r: any) => (r.kind === "item" ? [r.item.kind === "assistant" ? `A: ${r.item.text}` : r.item.kind === "notice" ? `N: ${r.item.text}` : r.item.kind] : r.kind === "fold" ? ["fold"] : []));

test("claude: a Stop hook's feedback is a notice, and the answer before it stays on screen, live and after a restart", async () => {
  const scenario = { turns: [{ match: "Check", steps: [{ text: "Here is the answer." }, { stopHook: "Run the formatter before finishing." }, { text: "The formatter has run." }] }] };
  const live = await startClaude({ name: "t3-stop-hook", speed: 4, scenario });
  let before: string[];
  try {
    const c = live.client;
    await c.waitFor(idle, 10_000);
    await c.req("send", { text: "Check the changes" });
    await c.waitFor((x) => idle(x) && x.items.some((i) => i.kind === "assistant" && i.text === "The formatter has run."), 15_000, "the reply after the hook");
    before = shown(c.items);
    assert.deepEqual(before, ["user", "A: Here is the answer.", "N: Stop hook asked Claude to continue: Run the formatter before finishing.", "A: The formatter has run."]);
    assert.ok(!c.items.some((i) => i.kind === "notice" && /stop hook problem/.test(i.text)), "no 'stop hook problem' warning");
  } finally {
    await live.stop();
  }
  const again = await startClaude({ name: "t3-stop-hook-again", speed: 4, scenario, dir: live.dir });
  try {
    const c = again.client;
    await c.waitFor((x) => idle(x) && x.items.some((i) => i.kind === "assistant"), 10_000, "history loaded");
    assert.deepEqual(shown(c.items), before, "the same after a restart");
  } finally {
    await again.stop();
  }
});
