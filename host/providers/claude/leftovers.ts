// What a Claude Code CLI leaves running after it exits (T3 Code's descendant tracker). Its Bash tool
// starts each shell in a session and group of its own, so the group kill misses what a Bash call
// started: a dev server, a `nohup … &` job. While the CLI works, its process tree is recorded; once it
// exits, what is still the same process (pid and start time) is stopped, and so is what started since
// the CLI and carries its marker, the job that left the tree before a read saw it.
import { killGroup, processIdentities, processIdentitiesSync, withEnvEntry } from "../../process.ts";
import type { ProcIdentity } from "../../process.ts";

/** Names one CLI in the environment of every process it starts. */
export const MARKER_ENV = "HERDR_CHAT_CLAUDE_CLI";
const POLL_MS = () => Number(process.env.HERDR_CHAT_CLAUDE_TREE_POLL_MS) || 1_000;

type Table = { byPid: Map<number, ProcIdentity>; children: Map<number, ProcIdentity[]> };

function index(rows: ProcIdentity[]): Table {
  const children = new Map<number, ProcIdentity[]>();
  for (const r of rows) children.set(r.ppid, [...(children.get(r.ppid) ?? []), r]);
  return { byPid: new Map(rows.map((r) => [r.pid, r])), children };
}

function descendants({ children }: Table, roots: number[]): ProcIdentity[] {
  const found: ProcIdentity[] = [];
  const seen = new Set(roots);
  const pending = [...roots];
  for (let parent = pending.pop(); parent !== undefined; parent = pending.pop()) {
    for (const child of children.get(parent) ?? []) {
      if (seen.has(child.pid)) continue;
      seen.add(child.pid);
      found.push(child);
      pending.push(child.pid);
    }
  }
  return found;
}

// A job leading its own group takes what it started since with it.
function kill(row: ProcIdentity): void {
  if (row.pgid === row.pid) killGroup(row.pid, "SIGKILL");
  else {
    try {
      process.kill(row.pid, "SIGKILL");
    } catch {}
  }
}

export type Reader = { read(): Promise<ProcIdentity[] | null>; readSync(): ProcIdentity[] | null; marked(pids: number[], entry: string): number[] };
const system: Reader = { read: processIdentities, readSync: processIdentitiesSync, marked: withEnvEntry };

/** One CLI's tree. Polls only while the CLI works: jobs start only then, so an idle CLI costs nothing. */
export class ClaudeLeftovers {
  private tracked = new Map<number, ProcIdentity>();
  private exited = false;
  private timer: NodeJS.Timeout | null = null;
  // One read at a time, so each table is newer than every one recorded.
  private reading: Promise<unknown> = Promise.resolve();
  private readonly cliStart: number;
  /** The CLI's own start as the table first listed it: its pid is a root only while that still matches. */
  private cliSeen: number | null = null;
  private readonly cliPid: number;
  private readonly marker: string;
  private readonly reader: Reader;
  private readonly killRow: (row: ProcIdentity) => void;

  constructor(cliPid: number, markerValue: string, opts: { reader?: Reader; kill?: (row: ProcIdentity) => void; startedAt?: number } = {}) {
    this.cliPid = cliPid;
    this.marker = `${MARKER_ENV}=${markerValue}`;
    this.reader = opts.reader ?? system;
    this.killRow = opts.kill ?? kill;
    // A second early, as `lstart` truncates: the marker, not the time, decides what is the CLI's.
    this.cliStart = Math.floor((opts.startedAt ?? Date.now()) / 1000) - 1;
  }

  /** The pids it would stop now, as last read. */
  get pids(): number[] {
    return [...this.tracked.keys()];
  }

  private record(rows: ProcIdentity[] | null, cliRunning: boolean): Table | null {
    // A failed read keeps what earlier reads saw.
    if (!rows?.length) return null;
    const table = index(rows);
    const cli = table.byPid.get(this.cliPid);
    if (cliRunning && cli && this.cliSeen === null && cli.start >= this.cliStart) this.cliSeen = cli.start;
    const roots = cliRunning && cli && cli.start === this.cliSeen ? [this.cliPid] : [];
    for (const [pid, row] of this.tracked) {
      const now = table.byPid.get(pid);
      if (now?.start === row.start) {
        roots.push(pid);
        this.tracked.set(pid, now);
      } else this.tracked.delete(pid);
    }
    for (const row of descendants(table, roots)) this.tracked.set(row.pid, row);
    return table;
  }

  private read(cliRunning: () => boolean): Promise<Table | null> {
    const next = this.reading.then(() => this.reader.read()).then((rows) => this.record(rows, cliRunning()));
    this.reading = next.catch(() => {});
    return next;
  }

  /** The CLI took work (a prompt, a shell command, an answer streaming): poll until it settles. */
  work(): void {
    if (this.exited || this.timer) return;
    this.timer = setInterval(() => void this.read(() => !this.exited), POLL_MS());
    this.timer.unref();
  }

  /** The CLI's turn ended: one last read, then no polls until it works again. */
  settle(): Promise<void> {
    if (!this.timer) return Promise.resolve();
    clearInterval(this.timer);
    this.timer = null;
    return this.read(() => !this.exited).then(() => {});
  }

  /** One read now (before the CLI is told to exit, so a job started since the last poll counts). */
  refresh(): Promise<void> {
    if (this.exited) return Promise.resolve();
    return this.read(() => !this.exited).then(() => {});
  }

  private leave(): void {
    this.exited = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private sweep(table: Table | null): void {
    if (!table) return;
    for (const row of this.tracked.values()) this.killRow(row);
    const candidates = [...table.byPid.values()].filter((r) => r.pid !== this.cliPid && !this.tracked.has(r.pid) && r.start >= this.cliStart);
    const marked = new Set(this.reader.marked(candidates.map((r) => r.pid), this.marker));
    for (const row of candidates) if (marked.has(row.pid)) this.killRow(row);
    this.tracked.clear();
  }

  /** After the CLI exited: stops what it left. */
  async stop(): Promise<void> {
    this.leave();
    this.sweep(await this.read(() => false));
  }

  /** stop, synchronously: the host's exit handler, where nothing async runs. */
  stopSync(): void {
    // The CLI may not have exited yet (it was just killed): its children are still its own.
    const running = !this.exited;
    this.leave();
    this.sweep(this.record(this.reader.readSync(), running));
  }
}
