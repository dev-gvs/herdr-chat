// The branch under the composer (ChatState.git): a real repo, changed the way
// an agent's bash or another terminal changes it, with and without a run.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, renameSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { startClaude } from "../fake-claude/host.ts";
import { startHost, idle, sleep } from "./harness.ts";
import type { ChatClient } from "../../host/client.ts";

const ID = ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "-c", "init.defaultBranch=main"];
const git = (cwd: string, ...args: string[]) => execFileSync("git", [...ID, ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), "pich-git-")));

function repo(dir: string): string {
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q");
  writeFileSync(join(dir, "README.md"), "hello\n");
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "first");
  return dir;
}

const branchIs = (b: string) => (c: ChatClient) => c.state.git?.name === b && !c.state.git.detached;

async function turn(c: ChatClient, text: string): Promise<void> {
  const answers = c.items.filter((i: any) => i.kind === "assistant").length;
  await c.req("send", { text });
  await c.waitFor((x) => idle(x) && x.items.filter((i: any) => i.kind === "assistant").length > answers, 5000, `answer to ${text}`);
}

test("the branch follows switches made outside the chat: new, renamed, detached", async () => {
  const dir = tmp();
  const cwd = repo(join(dir, "cwd"));
  const h = await startHost({ name: "git-follow", cwd, dir });
  try {
    const c = h.client;
    await c.waitFor((x) => idle(x) && branchIs("main")(x), 10_000, "main at start");
    assert.deepEqual(c.state.git, { name: "main", detached: false });
    // No run: the watcher sees HEAD change.
    git(cwd, "checkout", "-qb", "feature/login");
    await c.waitFor(branchIs("feature/login"), 3000, "a new branch");
    git(cwd, "branch", "-m", "feature/sign-in");
    await c.waitFor(branchIs("feature/sign-in"), 3000, "a renamed branch");
    git(cwd, "checkout", "-q", "--detach");
    await c.waitFor((x) => x.state.git?.detached === true, 3000, "detached");
    assert.deepEqual(c.state.git, { name: git(cwd, "rev-parse", "--short", "HEAD"), detached: true });
    git(cwd, "checkout", "-q", "main");
    await c.waitFor(branchIs("main"), 3000, "back on main");
    assert.ok(!c.items.some((i: any) => i.kind === "notice" && i.level === "error"), "no error notices");
    h.artifact("git-follow");
  } finally {
    await h.stop();
  }
});

test("not a repo, then one; a linked worktree from a subfolder", async () => {
  const dir = tmp();
  const cwd = join(dir, "cwd");
  mkdirSync(cwd, { recursive: true });
  const h = await startHost({ name: "git-norepo", cwd, dir });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    await turn(c, "hello");
    assert.equal(c.state.git, null);
    // The agent runs `git init`: the next settle finds the repo, its branch unborn.
    git(cwd, "init", "-q");
    await turn(c, "init the repo");
    await c.waitFor(branchIs("main"), 3000, "a repo made during the chat");
    // From then on it's watched: a switch with no run.
    git(cwd, "checkout", "-qb", "next");
    await c.waitFor(branchIs("next"), 3000, "watched after git init");
    assert.ok(!c.items.some((i: any) => i.kind === "notice" && i.level === "error"), "no error notices");
    h.artifact("git-norepo");
  } finally {
    await h.stop();
  }

  // A linked worktree has its own HEAD under .git/worktrees/<name>; the chat runs in a subfolder.
  const main = repo(join(dir, "main"));
  const wt = join(dir, "wt");
  git(main, "worktree", "add", "-qb", "wt-branch", wt);
  mkdirSync(join(wt, "src"));
  const w = await startHost({ name: "git-worktree", cwd: join(wt, "src"), dir: tmp() });
  try {
    const c = w.client;
    await c.waitFor(branchIs("wt-branch"), 10_000, "the worktree's branch");
    git(wt, "checkout", "-qb", "wt-next");
    await c.waitFor(branchIs("wt-next"), 3000, "a switch inside the worktree");
    git(main, "checkout", "-qb", "main-next");
    await sleep(500);
    assert.equal(c.state.git.name, "wt-next", "the main checkout's switch isn't the worktree's");
    w.artifact("git-worktree");
  } finally {
    await w.stop();
  }
});

test("Claude follows the worktree through resume, branch changes and exit", async () => {
  const dir = tmp(), cwd = repo(join(dir, "project")), wt = join(dir, "linked checkout");
  git(cwd, "worktree", "add", "-qb", "topic", wt);
  const scenario = { turns: [
    { match: "enter", steps: [
      { tool: "EnterWorktree", input: {}, ask: false, result: { content: "Entered", tool_use_result: { worktreePath: wt } } },
      { text: "Entered." },
    ] },
    { match: "failed", steps: [
      { tool: "ExitWorktree", input: {}, ask: false, result: { content: "Failed", is_error: true, tool_use_result: { originalCwd: cwd } } },
      { text: "Stayed." },
    ] },
    { match: "leave", steps: [
      { tool: "ExitWorktree", input: { action: "keep" }, ask: false, result: { content: "Exited", tool_use_result: { originalCwd: cwd, worktreePath: wt } } },
      { text: "Back." },
    ] },
  ] };
  const h = await startClaude({ name: "claude-worktree", cwd, dir, scenario });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    await turn(c, "enter");
    await c.waitFor(branchIs("topic"), 3000);
    assert.equal(c.state.activeCwd, wt);
    assert.equal(c.state.cwd, cwd);
    await turn(c, "failed");
    assert.equal(c.state.activeCwd, wt);
    await c.req("handoff");
    const source = c.state.sessionFile;
    const sessionId = basename(source, ".jsonl");
    const project = join(h.configDir, "projects", wt.replace(/[^A-Za-z0-9]/g, "-"));
    mkdirSync(project, { recursive: true });
    const moved = join(project, sessionId + ".jsonl");
    renameSync(source, moved);
    appendFileSync(moved, [
      { type: "relocated", sessionId, relocatedCwd: wt },
      { type: "worktree-state", sessionId, worktreeSession: { originalCwd: cwd, worktreePath: wt } },
    ].map(r => JSON.stringify(r) + "\n").join(""));
    await c.req("resume");
    await c.waitFor(x => idle(x) && branchIs("topic")(x), 5000, "resumed in topic");
    assert.equal(c.state.sessionFile, moved);
    assert.ok(c.items.some(i => i.text === "Entered."));
    const launch = h.inputs().filter(r => r.type === "_start").at(-1);
    assert.equal(launch.cwd, wt);
    assert.ok(launch.argv.includes("--resume"));
    git(wt, "checkout", "-qb", "renamed");
    await c.waitFor(branchIs("renamed"), 3000);
    await turn(c, "leave");
    await c.waitFor(branchIs("main"), 3000);
    assert.equal(c.state.activeCwd, cwd);
  } finally {
    await h.stop();
  }
});
