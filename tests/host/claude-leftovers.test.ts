// Claude Code: what a CLI's Bash call left running (a job in a session of its own, as the Bash tool
// starts each shell) stops when that CLI exits, on /reload, a crash or the chat closing; a process
// the CLI didn't start keeps running.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { idle } from "./harness.ts";
import { startClaude } from "../fake-claude/host.ts";
import { ClaudeLeftovers, MARKER_ENV } from "../../host/providers/claude/leftovers.ts";

const skip = process.platform === "win32" ? "no process groups on Windows" : false;

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function until(what: string, ok: () => boolean, ms = 8000): Promise<void> {
  const t0 = Date.now();
  while (!ok()) {
    if (Date.now() - t0 > ms) throw new Error(`timed out: ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

const pidIn = async (file: string) => {
  await until(`${file} written`, () => existsSync(file) && readFileSync(file, "utf8").trim() !== "");
  return Number(readFileSync(file, "utf8").trim());
};

/** A `!command` that leaves `sleep 600` in a session of its own, its shell gone at once: only the marker finds it. */
function detachedJob(dir: string, name: string): { command: string; pidFile: string } {
  const script = join(dir, "detach.mjs");
  writeFileSync(script, `import { spawn } from "node:child_process";
spawn("sh", ["-c", 'sleep 600 >/dev/null 2>&1 & echo $! > "$0"', process.argv[2]], { detached: true, stdio: "ignore" }).unref();\n`);
  const pidFile = join(dir, `${name}.pid`);
  return { command: `"${process.execPath}" "${script}" "${pidFile}"`, pidFile };
}

/** A `!command` whose job runs without the marker, under a shell that lives long enough for a poll to see it. */
function treeJob(dir: string, name: string): { command: string; pidFile: string } {
  const pidFile = join(dir, `${name}.pid`);
  return { command: `env -u HERDR_CHAT_CLAUDE_CLI sh -c 'sleep 600 >/dev/null 2>&1 & echo $! > "${pidFile}"; sleep 1'`, pidFile };
}

function unrelated(): number {
  const p = spawn("sleep", ["600"], { detached: true, stdio: "ignore" });
  p.unref();
  return p.pid!;
}

const kill = (...pids: number[]) => {
  for (const pid of pids) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {}
  }
};

test("claude: /reload stops what the CLI's Bash calls left running, detached or in its tree; an unrelated process keeps running", { skip }, async () => {
  const h = await startClaude({ name: "claude-leftovers", env: { HERDR_CHAT_CLAUDE_TREE_POLL_MS: "100" } });
  const other = unrelated();
  const pids: number[] = [];
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    const detached = detachedJob(h.dir, "detached");
    const tree = treeJob(h.dir, "tree");
    await c.req("shell", { command: detached.command });
    await c.req("shell", { command: tree.command });
    pids.push(await pidIn(detached.pidFile), await pidIn(tree.pidFile));
    await c.waitFor((x) => x.items.filter((i) => i.kind === "tool" && i.shell && i.status !== "running").length === 2, 10_000, "both shells done");
    assert.ok(pids.every(alive), "the jobs outlive their shells");
    await c.req("send", { text: "/reload" });
    await c.waitFor((x) => idle(x), 15_000, "restarted");
    await until("the detached job stopped", () => !alive(pids[0]!));
    await until("the job seen in the tree stopped", () => !alive(pids[1]!));
    assert.ok(alive(other), "a process the CLI didn't start keeps running");
  } finally {
    await h.stop();
    kill(other, ...pids);
  }
});

test("claude: a crashed CLI's leftovers stop, and so do they when the chat closes", { skip }, async () => {
  const h = await startClaude({
    name: "claude-leftovers-crash",
    env: { HERDR_CHAT_CLAUDE_TREE_POLL_MS: "100" },
    scenario: { turns: [{ match: "crash", steps: [{ crash: 1 }] }] },
  });
  const other = unrelated();
  const pids: number[] = [];
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    const first = detachedJob(h.dir, "first");
    await c.req("shell", { command: first.command });
    pids.push(await pidIn(first.pidFile));
    await c.req("send", { text: "crash" });
    await c.waitFor((x) => x.state.phase === "exited" || x.state.phase === "error", 10_000, "the CLI died");
    await until("the crashed CLI's job stopped", () => !alive(pids[0]!));

    await c.req("send", { text: "/reload" });
    await c.waitFor((x) => idle(x), 15_000, "restarted");
    const second = detachedJob(h.dir, "second");
    await c.req("shell", { command: second.command });
    pids.push(await pidIn(second.pidFile));
    await h.stop();
    await until("the job stopped with the chat", () => !alive(pids[1]!));
    assert.ok(alive(other), "a process the CLI didn't start keeps running");
  } finally {
    await h.stop();
    kill(other, ...pids);
  }
});

test("claude: at exit only what the CLI left is stopped, never a process that took a job's pid, and a marked newcomer is", async () => {
  const row = (pid: number, ppid: number, start: number) => ({ pid, ppid, pgid: pid, start });
  // Unrelated processes take both finished jobs' pids, one in the second its job started.
  const unrelated = [row(1100, 1, 102), row(1200, 1, 101)];
  const tables = [
    [row(1000, 10, 100), row(1001, 1000, 100), row(1100, 1001, 101), row(1200, 1001, 101), row(1300, 1001, 101)],
    [row(1000, 10, 100), row(1300, 1, 101)],
    [row(1000, 10, 100), ...unrelated, row(1300, 1, 101)],
    // At exit: a job that left the tree unseen (1400, marked) and a newcomer that isn't the CLI's (1500).
    [...unrelated, row(1300, 1, 101), row(1400, 1, 103), row(1500, 1, 103), row(900, 1, 50)],
  ];
  const asked: number[][] = [];
  const killed: number[] = [];
  const t = new ClaudeLeftovers(1000, "m", {
    startedAt: 100_000,
    reader: {
      read: async () => tables.shift() ?? null,
      readSync: () => null,
      marked: (pids, entry) => {
        asked.push(pids);
        return entry === `${MARKER_ENV}=m` ? pids.filter((p) => p === 1400) : [];
      },
    },
    kill: (r) => killed.push(r.pid),
  });
  await t.refresh();
  await t.refresh();
  await t.refresh();
  await t.stop();
  assert.deepEqual(killed, [1300, 1400]);
  assert.ok(!asked.flat().includes(900), "what started before the CLI isn't even checked");
});
