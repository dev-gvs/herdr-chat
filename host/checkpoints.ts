// Checkpoints (T3 Code's CheckpointStore and checkpointCaptureIndex.ts): before each run the host
// snapshots the chat's folder as a commit under a private ref, and a rewind puts the files back as one
// was. Git plumbing only, so the person's branch, index, stash and working state are never touched:
// the snapshot goes through an index of the chat's own in the repository's git dir, `git add -A`
// stages what `git status` would see (untracked files too, ignored ones not), and the commit hangs
// off `refs/herdr-chat/<chat>/…`, which no branch, log or push sees.
//
// Provider-neutral: it knows the folder and the chat, never an agent.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, rmdirSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { atomicWrite } from "./registry.ts";

/** ChatState.checkpoints: whether a rewind can put files back here, and why not. */
export type CheckpointsState = { available: boolean; reason: string | null };

/**
 * One snapshot, in the order they were taken. `turn`: before a run a message started (`n`: that
 * message's place among the timeline's top-level user messages, `text`: what it said, to find it again
 * when the timeline is rebuilt). `run`: before a run the agent started on its own. `end`: after a run.
 * `commit` is null where nothing could be captured (no repository): the message can still be rewound,
 * the files can't.
 */
export type Snap = { seq: number; kind: "turn" | "run" | "end"; commit: string | null; n?: number; text?: string; ts: number };

type Store = { v: 1; next: number; snaps: Snap[] };

export type FileChange = { path: string; status: "added" | "modified" | "deleted"; added: number | null; removed: number | null };

/** What a rewind to a snapshot would do to the files now (the confirmation's diff stat). */
export type RestorePlan = {
  /** The snapshot of the files now: a rewind refuses to run if they changed after the confirmation. */
  token: string;
  now: string;
  target: string;
  changes: FileChange[];
  /** Of `changes`, the paths edited outside the chat: after a run ended and before the next began. */
  outside: string[];
};

const GIT_TIMEOUT_MS = 120_000;
const MAX_OUTPUT = 64 * 1024 * 1024;
const IDENTITY = { GIT_AUTHOR_NAME: "herdr-chat", GIT_AUTHOR_EMAIL: "herdr-chat@localhost", GIT_COMMITTER_NAME: "herdr-chat", GIT_COMMITTER_EMAIL: "herdr-chat@localhost" };
/** Safety snapshots taken before each rewind, kept so a rewind can be undone with git. */
const KEEP_REWOUND = 5;

type Run = { code: number; stdout: string; stderr: string };

function git(cwd: string, args: string[], o: { env?: Record<string, string>; input?: string; ok?: number[] } = {}): Promise<Run> {
  return new Promise((done, fail) => {
    // GIT_OPTIONAL_LOCKS: a capture must not take the person's index lock to refresh it.
    const child = spawn("git", args, { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C", ...o.env }, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let size = 0;
    const timer = setTimeout(() => child.kill("SIGKILL"), GIT_TIMEOUT_MS);
    child.stdout.on("data", (b: Buffer) => {
      size += b.length;
      if (size > MAX_OUTPUT) child.kill("SIGKILL");
      else out.push(b);
    });
    child.stderr.on("data", (b: Buffer) => err.push(b));
    child.on("error", (e) => {
      clearTimeout(timer);
      fail(e);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      const r = { code: code ?? -1, stdout: Buffer.concat(out).toString("utf8"), stderr: Buffer.concat(err).toString("utf8").trim() };
      if ((o.ok ?? [0]).includes(r.code)) done(r);
      else fail(new Error(`git ${args.filter((a) => !a.startsWith("-c")).slice(0, 2).join(" ")}: ${r.stderr || `exit ${r.code}`}`));
    });
    child.stdin.on("error", () => {});
    child.stdin.end(o.input ?? "");
  });
}

/** A chat id as one refname component. */
function refSafe(s: string): string {
  return s.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+|\.lock$/g, "_") || "_";
}

type Repo = { top: string; common: string; prefix: string };

export class Checkpoints {
  readonly cwd: string;
  readonly chat: string;
  private file: string | null;
  private log: (msg: string) => void;
  private store: Store = { v: 1, next: 1, snaps: [] };
  private repo: Repo | null = null;
  private probed: Promise<CheckpointsState> | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  state: CheckpointsState = { available: false, reason: null };

  /** `stateDir` null: nothing is kept between hosts (tests, a host without a state dir). */
  constructor(o: { cwd: string; chat: string; stateDir: string | null; log: (msg: string) => void }) {
    this.cwd = o.cwd;
    this.chat = o.chat;
    this.log = o.log;
    this.file = o.stateDir ? join(o.stateDir, "checkpoints", `${o.chat}.json`) : null;
    try {
      const d = this.file ? JSON.parse(readFileSync(this.file, "utf8")) : null;
      if (d?.v === 1 && Array.isArray(d.snaps)) this.store = d;
    } catch {}
  }

  get snaps(): readonly Snap[] {
    return this.store.snaps;
  }

  private save(): void {
    if (this.file) atomicWrite(this.file, JSON.stringify(this.store) + "\n");
  }

  private get refBase(): string {
    return `refs/herdr-chat/${refSafe(this.chat)}`;
  }

  /** One git operation at a time: they share the chat's index. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.queue.then(fn, fn);
    this.queue = p.catch(() => {});
    return p;
  }

  /** Whether the folder is in a git work tree; asked once per host (a repo made later counts at the next start). */
  probe(): Promise<CheckpointsState> {
    this.probed ??= (async () => {
      try {
        const r = await git(this.cwd, ["rev-parse", "--is-inside-work-tree", "--show-toplevel", "--git-common-dir", "--show-prefix"]);
        const [inside, top, common, prefix = ""] = r.stdout.split("\n");
        if (inside !== "true" || !top || !common) throw new Error("not a work tree");
        this.repo = { top, common: resolve(this.cwd, common), prefix };
        this.state = { available: true, reason: null };
      } catch (e) {
        const why = String((e as Error)?.message ?? e);
        this.state = { available: false, reason: /ENOENT/.test(why) ? "git isn't installed" : "not a git repository" };
        this.log(`checkpoints: off (${why})`);
      }
      return this.state;
    })();
    return this.probed;
  }

  private indexFile(): string {
    return join(this.repo!.common, "herdr-chat", `index-${refSafe(this.chat)}`);
  }

  /**
   * The folder as it is now, as a commit. The chat's index outlives each capture, so `git add -A`
   * trusts the stat data of files it already hashed and reads only what changed (T3's capture index):
   * on a big repository the cost is a `git status`, not a hash of every file.
   */
  private async snapshot(): Promise<string> {
    const repo = this.repo!;
    const index = this.indexFile();
    const env = { GIT_INDEX_FILE: index, ...IDENTITY };
    const head = (await git(this.cwd, ["rev-parse", "-q", "--verify", "HEAD^{commit}"], { ok: [0, 1] })).stdout.trim() || null;
    if (!existsSync(index)) {
      mkdirSync(dirname(index), { recursive: true });
      // Outside the chat's folder the snapshot holds HEAD's files: only the folder is staged.
      await git(this.cwd, head ? ["read-tree", head] : ["read-tree", "--empty"], { env });
    }
    await git(this.cwd, ["-c", "core.untrackedCache=true", "add", "-A", "--ignore-errors", "--", "."], { env, ok: [0, 1] });
    // A file staged by an earlier capture and ignored since stays in the index; `git add -A` leaves it.
    // A rebuilt index wouldn't hold it, unless HEAD tracks it.
    const ignored = (await git(this.cwd, ["ls-files", "-z", "--full-name", "-ci", "--exclude-standard", "--", "."], { env })).stdout.split("\0").filter(Boolean);
    if (ignored.length) {
      const spec = (paths: string[]) => paths.map((p) => `:(top,literal)${p}\0`).join("");
      let drop = ignored;
      if (head) {
        const found = (await git(this.cwd, ["cat-file", "--batch-check=%(objecttype)"], { input: ignored.map((p) => `${head}:${p}\n`).join("") })).stdout.split("\n");
        drop = ignored.filter((p, i) => /missing$/.test(found[i] ?? "missing") || p.includes("\n"));
      }
      if (drop.length) await git(this.cwd, ["rm", "-r", "-q", "--cached", "--ignore-unmatch", "--pathspec-from-file=-", "--pathspec-file-nul"], { env, input: spec(drop) });
    }
    const tree = (await git(this.cwd, ["write-tree"], { env })).stdout.trim();
    const commit = (await git(this.cwd, ["commit-tree", tree, ...(head ? ["-p", head] : []), "-m", `herdr-chat checkpoint (${repo.prefix || "."})`], { env })).stdout.trim();
    return commit;
  }

  private async pin(name: string, commit: string): Promise<void> {
    await git(this.cwd, ["update-ref", `${this.refBase}/${name}`, commit]);
  }

  private async unpin(names: string[]): Promise<void> {
    if (!names.length || !this.repo) return;
    await git(this.cwd, ["update-ref", "--stdin"], { input: names.map((n) => `delete ${this.refBase}/${n}\n`).join("") }).catch((e) => this.log(`checkpoints: ${e.message}`));
  }

  /**
   * Takes a snapshot and records it. Never throws: a folder that can't be captured gives a snapshot
   * without a commit (the message can still be rewound; its files can't).
   */
  capture(kind: Snap["kind"], extra: { n?: number; text?: string } = {}): Promise<Snap> {
    return this.serial(async () => {
      await this.probe();
      let commit: string | null = null;
      const seq = this.store.next++;
      if (this.repo) {
        const t0 = Date.now();
        try {
          commit = await this.snapshot();
          await this.pin(String(seq), commit);
          this.log(`checkpoint ${seq} (${kind}): ${commit.slice(0, 12)} in ${Date.now() - t0} ms`);
        } catch (e) {
          commit = null;
          this.log(`checkpoint ${seq} (${kind}) failed: ${(e as Error).message}`);
        }
      }
      const snap: Snap = { seq, kind, commit, ts: Date.now(), ...extra };
      this.store.snaps.push(snap);
      this.save();
      return snap;
    });
  }

  /** A message that never started a run (an extension command that answered at once): its snapshot goes. */
  forget(seq: number): void {
    const i = this.store.snaps.findIndex((s) => s.seq === seq);
    if (i < 0) return;
    this.store.snaps.splice(i, 1);
    this.save();
    void this.serial(() => this.unpin([String(seq)]));
  }

  get(seq: number): Snap | undefined {
    return this.store.snaps.find((s) => s.seq === seq);
  }

  private async changes(from: string, to: string): Promise<FileChange[]> {
    // Relative to the folder and limited to it: a file outside the chat's folder is never touched.
    const raw = (await git(this.cwd, ["diff-tree", "-r", "-z", "--no-renames", "--raw", "--relative", from, to, "--", "."])).stdout.split("\0");
    const out = new Map<string, FileChange>();
    for (let i = 0; i + 1 < raw.length; i += 2) {
      const [srcMode = "", dstMode = "", , , status = ""] = raw[i]!.slice(1).split(" ");
      const path = raw[i + 1]!;
      // A nested repository (a gitlink) records only its commit: its files are its own.
      if (srcMode === "160000" || dstMode === "160000") continue;
      out.set(path, { path, status: status === "A" ? "added" : status === "D" ? "deleted" : "modified", added: null, removed: null });
    }
    const num = (await git(this.cwd, ["diff-tree", "-r", "-z", "--no-renames", "--numstat", "--relative", from, to, "--", "."])).stdout.split("\0");
    for (const rec of num) {
      const m = /^(\d+|-)\t(\d+|-)\t(.*)$/s.exec(rec);
      const c = m && out.get(m[3]!);
      if (!c) continue;
      c.added = m[1] === "-" ? null : Number(m[1]);
      c.removed = m[2] === "-" ? null : Number(m[2]);
    }
    return [...out.values()];
  }

  private async changedPaths(from: string, to: string): Promise<string[]> {
    return (await git(this.cwd, ["diff-tree", "-r", "-z", "--no-renames", "--name-only", "--relative", from, to, "--", "."])).stdout.split("\0").filter(Boolean);
  }

  /**
   * What putting the files back as they were at `seq` changes now, and which of those changes were the
   * person's own (made between a run's end and the next start, or since the last run).
   */
  plan(seq: number): Promise<RestorePlan> {
    return this.serial(async () => {
      await this.probe();
      if (!this.repo) throw new Error(`No checkpoints here: ${this.state.reason}`);
      const i = this.store.snaps.findIndex((s) => s.seq === seq);
      const target = this.store.snaps[i];
      if (!target?.commit) throw new Error("This message has no checkpoint of the files");
      const now = await this.snapshot();
      await this.pin("now", now);
      const changes = await this.changes(now, target.commit);
      const touched = new Set(changes.map((c) => c.path));
      const outside = new Set<string>();
      const chain = [...this.store.snaps.slice(i), { kind: "now", commit: now }];
      for (let k = 0; k + 1 < chain.length; k++) {
        const a = chain[k]!;
        const b = chain[k + 1]!;
        if (a.kind !== "end" || !a.commit || !b.commit) continue;
        for (const p of await this.changedPaths(a.commit, b.commit)) if (touched.has(p)) outside.add(p);
      }
      const token = (await git(this.cwd, ["rev-parse", `${now}^{tree}`])).stdout.trim();
      return { token, now, target: target.commit, changes, outside: [...outside].sort() };
    });
  }

  /**
   * Puts the folder's files back as they were in the snapshot `target`. `token`: the plan's; a folder that changed
   * since refuses, so nothing the confirmation didn't show is lost. The files before the rewind stay
   * under `refs/herdr-chat/<chat>/rewound-<time>` (the last few).
   */
  restore(target: string, token: string): Promise<{ changed: number; backup: string }> {
    return this.serial(async () => {
      await this.probe();
      if (!this.repo) throw new Error(`No checkpoints here: ${this.state.reason}`);
      const now = await this.snapshot();
      const tree = (await git(this.cwd, ["rev-parse", `${now}^{tree}`])).stdout.trim();
      if (tree !== token) throw new Error("The files changed since the rewind was confirmed: look at it again");
      const backup = `rewound-${Date.now()}`;
      await this.pin(backup, now);
      await this.pruneRewound();
      const changes = await this.changes(now, target);
      for (const c of changes.filter((x) => x.status === "deleted")) this.remove(c.path);
      const write = changes.filter((x) => x.status !== "deleted").map((c) => c.path);
      if (write.length) {
        const tmp = join(this.repo.common, "herdr-chat", `restore-${refSafe(this.chat)}-${process.pid}`);
        try {
          await git(this.cwd, ["read-tree", target], { env: { GIT_INDEX_FILE: tmp } });
          await git(this.cwd, ["checkout-index", "-f", "-z", "--stdin"], { env: { GIT_INDEX_FILE: tmp }, input: write.map((p) => `${p}\0`).join("") });
        } finally {
          rmSync(tmp, { force: true });
        }
      }
      this.log(`checkpoint ${target.slice(0, 12)}: restored ${changes.length} file(s); before: ${this.refBase}/${backup}`);
      return { changed: changes.length, backup: `${this.refBase}/${backup}` };
    });
  }

  /** A file the snapshot doesn't have, and then each folder it leaves empty, up to the chat's folder. */
  private remove(rel: string): void {
    const root = resolve(this.cwd);
    const abs = resolve(root, rel);
    if (!abs.startsWith(root + sep)) return;
    rmSync(abs, { force: true });
    for (let d = dirname(abs); d.startsWith(root + sep); d = dirname(d)) {
      try {
        if (readdirSync(d).length) break;
        rmdirSync(d);
      } catch {
        break;
      }
    }
  }

  private async pruneRewound(): Promise<void> {
    const refs = (await git(this.cwd, ["for-each-ref", "--format=%(refname)", `${this.refBase}/`])).stdout.split("\n").filter(Boolean);
    const rewound = refs.map((r) => r.slice(this.refBase.length + 1)).filter((r) => r.startsWith("rewound-")).sort((a, b) => Number(a.slice(8)) - Number(b.slice(8)));
    await this.unpin(rewound.slice(0, Math.max(0, rewound.length - KEEP_REWOUND)));
  }

  /** The conversation went back to before the message of `seq`: its snapshot and every later one go. */
  truncate(seq: number): void {
    const i = this.store.snaps.findIndex((s) => s.seq === seq);
    if (i < 0) return;
    const gone = this.store.snaps.splice(i);
    this.save();
    void this.serial(() => this.unpin(gone.filter((s) => s.commit).map((s) => String(s.seq))));
  }

  /** The chat is another session now (/new, /resume, /fork): no message of it has a snapshot here. */
  clear(): void {
    const gone = this.store.snaps.splice(0);
    this.save();
    void this.serial(() => this.unpin(gone.filter((s) => s.commit).map((s) => String(s.seq))));
  }

  /** The chat closed for good: its refs, its index and its record go. */
  dispose(): Promise<void> {
    return this.serial(async () => {
      if (this.file) rmSync(this.file, { force: true });
      await this.probe();
      if (!this.repo) return;
      const refs = (await git(this.cwd, ["for-each-ref", "--format=%(refname)", `${this.refBase}/`]).catch(() => ({ stdout: "" }))).stdout.split("\n").filter(Boolean);
      if (refs.length) await git(this.cwd, ["update-ref", "--stdin"], { input: refs.map((r) => `delete ${r}\n`).join("") }).catch(() => {});
      rmSync(this.indexFile(), { force: true });
    });
  }
}
