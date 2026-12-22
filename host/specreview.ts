// The review of an OpenSpec change behind a gate question. The asking skill marks its question with
// `openspec-review:<gate>:<absolute change folder>`; the client then shows the change's own files, and
// its approval counts only for the text it showed. Nothing here writes to the reviewed repository.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { atomicWrite } from "./registry.ts";
import type { DiffLine } from "./timeline.ts";

export type ReviewGate = "spec" | "plan" | "amend";
export type ReviewMarker = { gate: ReviewGate; dir: string } | { error: string };
export type ReviewFile = { path: string; text: string };

type Heading = { level: number; heading: string; path: string[]; line: number };
export type ReviewChange = "same" | "changed" | "new" | "removed";
export type ReviewSection = Heading & {
  key: string;
  body: string;
  change: ReviewChange;
  /** The section's changed lines with a little context; absent when nothing changed or there is no base. */
  diff?: DiffLine[];
  /** On a requirement under "MODIFIED Requirements": what it does to the text it replaces. */
  replaces?: Replaces;
};
export type Replaces = {
  /** Where the replaced text is; null when no spec has this requirement. */
  from: { kind: "spec" } | { kind: "change"; name: string } | null;
  /** Other active changes with this requirement. */
  also: string[];
  /** The requirement and its scenarios against that text, with the scenarios it drops. Empty when `from` is null. */
  sections: ReviewSection[];
};
export type ReviewDoc = { path: string; change: ReviewChange; sections: ReviewSection[] };

/** `QuestionsDialog.review`: what the client draws (protocol.md "OpenSpec review"). */
export type SpecReview =
  | { status: "loading"; gate: ReviewGate; change: string }
  | { status: "error"; error: string }
  | {
      status: "ready"; gate: ReviewGate; change: string; dir: string; worktree: string; branch: string | null;
      /** Identifies the text shown: an approval names it. */
      revision: string;
      files: ReviewDoc[];
      base: { kind: "snapshot" | "revision"; label: string; at?: number } | null;
      warnings: string[];
      /** The files that changed on disk since the client was last shown them. */
      edited?: string[];
    };

export type ReviewComment = { file: string | null; heading?: string; line?: number; text: string };

type Snapshot = { v: 1; dir: string; gate: ReviewGate; at: number; files: ReviewFile[] };
type Read = { files: ReviewFile[]; skipSpecs: boolean; warnings: string[]; revision: string };

const PREFIX = "openspec-review:";
const GATES: ReviewGate[] = ["spec", "plan", "amend"];
const APPROVED_SUBJECT = "(Add change proposal|Amend change spec)";
const CONTEXT = 3;

/** Null: an ordinary question. A malformed marker is an error, so its gate never falls back to a blind approval. */
export function reviewMarker(source: string | undefined): ReviewMarker | null {
  if (!source?.startsWith(PREFIX)) return null;
  const rest = source.slice(PREFIX.length);
  const at = rest.indexOf(":");
  const gate = rest.slice(0, at) as ReviewGate;
  const dir = rest.slice(at + 1);
  if (at < 0 || !GATES.includes(gate)) return { error: `Unknown review gate in "${source}": use ${GATES.join(", ")}` };
  if (!isAbsolute(dir)) return { error: `The review needs the change folder's absolute path, not "${dir}"` };
  return { gate, dir };
}

function git(cwd: string, args: string[], ok: number[] = [0]): Promise<string | null> {
  return new Promise((done) => {
    execFile("git", args, { cwd, timeout: 20_000, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C" } }, (err, stdout) => {
      const code = !err ? 0 : typeof err.code === "number" ? err.code : -1;
      done(ok.includes(code) ? stdout : null);
    });
  });
}

function specFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    let entries;
    try {
      entries = readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.isDirectory()) walk(join(d, e.name));
      else if (e.isFile() && e.name === "spec.md") out.push(relative(dir, join(d, e.name)).split(sep).join("/"));
    }
  };
  walk(join(dir, "specs"));
  return out.sort();
}

const wanted = (gate: ReviewGate, path: string) => gate === "plan" ? path === "design.md" || path === "tasks.md"
  : path === "proposal.md" || /^specs\/(.*\/)?spec\.md$/.test(path);

export function readChange(gate: ReviewGate, dir: string): Read {
  const changes = dirname(dir);
  if (basename(changes) !== "changes" || basename(dirname(changes)) !== "openspec") throw new Error(`Not an openspec/changes/<name> folder: ${dir}`);
  let isDir = false;
  try {
    isDir = statSync(dir).isDirectory();
  } catch {}
  if (!isDir) throw new Error(`No such change folder: ${dir}`);
  const read = (path: string): string | null => {
    try {
      return readFileSync(join(dir, path), "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw e;
    }
  };
  const warnings: string[] = [];
  const skipSpecs = /^skip_specs:\s*true\s*(#.*)?$/m.test(read(".openspec.yaml") ?? "");
  let paths = ["design.md", "tasks.md"];
  if (gate !== "plan") {
    const specs = specFiles(dir);
    paths = ["proposal.md", ...(skipSpecs ? [] : specs)];
    if (skipSpecs) warnings.push(specs.length ? `skip_specs is true, but specs/ has ${specs.length} spec.md: not shown` : "skip_specs is true: this change has no spec");
    else if (!specs.length) warnings.push("No specs/**/spec.md, and skip_specs is not set");
  }
  const files: ReviewFile[] = [];
  for (const path of paths) {
    const text = read(path);
    if (text === null) warnings.push(`${path} is missing`);
    else files.push({ path, text: text.replace(/\r\n/g, "\n") });
  }
  if (!files.length) throw new Error(`Nothing to review in ${dir}: ${paths.join(" and ")} missing`);
  const revision = createHash("sha256").update(JSON.stringify([gate, skipSpecs, files])).digest("hex");
  return { files, skipSpecs, warnings, revision };
}

/** Markdown headings outside fenced code; `path` is the heading with those above it. */
export function headings(text: string): Heading[] {
  const out: Heading[] = [];
  const stack: Heading[] = [];
  let fence: string | null = null;
  text.split("\n").forEach((l, i) => {
    const f = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(l);
    if (f) {
      if (!fence) fence = f[1]!;
      else if (f[1]![0] === fence[0] && f[1]!.length >= fence.length && !f[2]!.trim()) fence = null;
      return;
    }
    const h = fence ? null : /^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(l);
    if (!h) return;
    const level = h[1]!.length;
    while (stack.length && stack[stack.length - 1]!.level >= level) stack.pop();
    const one: Heading = { level, heading: h[2]!, path: [...stack.map((s) => s.heading), h[2]!], line: i + 1 };
    stack.push(one);
    out.push(one);
  });
  return out;
}

export function sections(text: string): Omit<ReviewSection, "change">[] {
  const lines = text.split("\n");
  const hs = headings(text);
  const seen = new Map<string, number>();
  const list = (hs[0]?.line === 1 ? hs : [{ level: 0, heading: "", path: [], line: 1 }, ...hs]).map((h, i, all) => {
    const body = lines.slice(h.level ? h.line : 0, (all[i + 1]?.line ?? lines.length + 1) - 1).join("\n").replace(/^\n+|\s+$/g, "");
    const id = h.path.join(" > ");
    const n = (seen.get(id) ?? 0) + 1;
    seen.set(id, n);
    return { ...h, key: n > 1 ? `${id} #${n}` : id, body };
  });
  return list.filter((s) => s.level || s.body);
}

type Line = { kind: "ctx" | "add" | "del"; old?: number; new?: number; text: string };

async function lineDiff(before: string, after: string): Promise<Line[]> {
  const tmp = mkdtempSync(join(tmpdir(), "herdr-spec-review-"));
  try {
    writeFileSync(join(tmp, "a"), before, { mode: 0o600 });
    writeFileSync(join(tmp, "b"), after, { mode: 0o600 });
    const out = await git(tmp, ["diff", "--no-index", "--no-color", "--no-ext-diff", "--no-textconv", "--text", "--histogram", "-U1000000", "a", "b"], [0, 1]);
    if (out === null) throw new Error("git diff failed");
    const lines: Line[] = [];
    let o = 1, n = 1, on = false;
    for (const l of out.split("\n")) {
      if (l.startsWith("@@")) on = true;
      else if (!on || !l || l[0] === "\\") continue;
      else if (l[0] === "+") lines.push({ kind: "add", new: n++, text: l.slice(1) });
      else if (l[0] === "-") lines.push({ kind: "del", old: o++, text: l.slice(1) });
      else lines.push({ kind: "ctx", old: o++, new: n++, text: l.slice(1) });
    }
    return lines;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

function shown(all: Line[]): DiffLine[] {
  const text = all.map((l) => Boolean(l.text.trim()));
  const lines = all.slice(text.indexOf(true), text.lastIndexOf(true) + 1);
  const keep = lines.map((_, i) => lines.slice(Math.max(0, i - CONTEXT), i + CONTEXT + 1).some((x) => x.kind !== "ctx"));
  const out: DiffLine[] = [];
  lines.forEach((l, i) => {
    if (!keep[i]) return;
    if (i && !keep[i - 1]) out.push({ kind: "hunk", spans: [{ text: "⋯" }] });
    out.push({ kind: l.kind, ...(l.old ? { old: l.old } : {}), ...(l.new ? { new: l.new } : {}), spans: l.text ? [{ text: l.text }] : [] });
  });
  return out;
}

/** One file as sections, each with its own part of the diff against `before` (null: no base; "": a new file). */
export async function compare(path: string, before: string | null, after: string | null): Promise<ReviewDoc> {
  // Git takes a last line without a line break as a changed one.
  const ended = (s: string | null) => s && !s.endsWith("\n") ? `${s}\n` : s;
  before = ended(before);
  after = ended(after);
  const now = sections(after ?? "");
  if (before === null || before === after) return { path, change: "same", sections: now.map((s) => ({ ...s, change: "same" })) };
  const newAt = new Map(now.map((s) => [s.line, s]));
  const oldAt = new Map(sections(before).map((s) => [s.line, s]));
  type Group = { section: Omit<ReviewSection, "change">; lines: Line[]; gone: boolean };
  const groups: Group[] = [];
  let live: Group | null = null;
  let gone: Group | null = null;
  const early: Line[] = [];
  for (const l of await lineDiff(before, after ?? "")) {
    if (l.kind === "del") {
      const s = oldAt.get(l.old!);
      if (s) groups.push(gone = { section: s, lines: [], gone: true });
      const to: Group | null = gone ?? live;
      (to?.lines ?? early).push(l);
      continue;
    }
    const s = newAt.get(l.new!);
    // A blank line kept between two removed sections doesn't end the removal.
    if (!s && gone && !l.text.trim()) continue;
    gone = null;
    if (s) groups.push(live = { section: s, lines: [], gone: false });
    (live?.lines ?? early).push(l);
  }
  const out: ReviewSection[] = [];
  groups.forEach((g, i) => {
    const next = groups[i + 1];
    // A renamed heading is one changed section, not a removed one beside a new one.
    if (g.gone && next && !next.gone && next.section.level === g.section.level && next.lines[0]?.kind === "add" && !g.lines.slice(1).some((l) => l.text.trim())) {
      next.lines.unshift(...g.lines);
      return;
    }
    if (!out.length) g.lines.unshift(...early);
    // The blank line before an added or removed neighbour is not this section's change.
    const kinds = new Set(g.lines.filter((l) => l.text.trim()).map((l) => l.kind));
    const change: ReviewChange = g.gone ? "removed" : kinds.size === 1 && kinds.has("add") ? "new" : kinds.has("add") || kinds.has("del") ? "changed" : "same";
    out.push({ ...g.section, ...(g.gone ? { key: `removed: ${g.section.key}` } : {}), change, ...(change === "same" ? {} : { diff: shown(g.lines) }) });
  });
  return { path, change: after === null ? "removed" : before === "" ? "new" : "changed", sections: out };
}

type Requirement = { delta: string; name: string; text: string };

function requirements(text: string): Requirement[] {
  const lines = text.split("\n");
  const hs = headings(text);
  return hs.flatMap((h, i) => {
    const name = /^Requirement:\s*(.+)$/i.exec(h.heading)?.[1];
    if (!name) return [];
    const end = hs.slice(i + 1).find((x) => x.level <= h.level)?.line ?? lines.length + 1;
    return [{ delta: (h.path[h.path.length - 2] ?? "").replace(/ Requirements$/i, "").toUpperCase(), name, text: lines.slice(h.line - 1, end - 1).join("\n").trimEnd() }];
  });
}

/** The name a renamed requirement had, by its new one. */
function oldNames(text: string): Map<string, string> {
  const out = new Map<string, string>();
  let from: string | null = null;
  for (const l of text.split("\n")) {
    const m = /^\s*[-*]\s+(FROM|TO):\s*`?#{3}\s+Requirement:\s*(.+?)`?\s*$/i.exec(l);
    if (!m) continue;
    if (m[1]!.toUpperCase() === "FROM") from = m[2]!;
    else if (from) { out.set(m[2]!, from); from = null; }
  }
  return out;
}

const textAt = (path: string): string | null => {
  try {
    return readFileSync(path, "utf8").replace(/\r\n/g, "\n");
  } catch {
    return null;
  }
};

/** The active changes that `dir` can be written on top of, the latest first: a change can modify what an unarchived one adds. */
function earlierChanges(dir: string): string[] {
  const created = (d: string) => /^created:\s*["']?(\d{4}-\d\d-\d\d)/m.exec(textAt(join(d, ".openspec.yaml")) ?? "")?.[1] ?? "";
  const mine = created(dir);
  return readdirSync(dirname(dir), { withFileTypes: true })
    .filter((e) => e.isDirectory() && e.name !== "archive" && e.name !== basename(dir))
    .map((e) => ({ name: e.name, at: created(join(dirname(dir), e.name)) }))
    .filter((x) => !mine || x.at <= mine)
    .sort((a, b) => b.at.localeCompare(a.at) || b.name.localeCompare(a.name))
    .map((x) => x.name);
}

/** Adds `replaces` to the modified requirements of a delta spec. A delta repeats the whole requirement, so alone it doesn't show what is new. */
async function addReplaced(dir: string, file: ReviewFile, doc: ReviewDoc): Promise<void> {
  const modified = requirements(file.text).filter((r) => r.delta === "MODIFIED");
  if (!modified.length) return;
  const spec = requirements(textAt(join(dirname(dirname(dir)), file.path)) ?? "");
  const others = earlierChanges(dir).map((name) => ({ name, all: requirements(textAt(join(dirname(dir), name, file.path)) ?? "").filter((r) => r.delta === "ADDED" || r.delta === "MODIFIED") }));
  const old = oldNames(file.text);
  for (const r of modified) {
    const names = [r.name, old.get(r.name)];
    const by = <T extends { name: string }>(all: T[]) => all.find((x) => x.name === names[0]) ?? all.find((x) => x.name === names[1]);
    const changes = others.flatMap((o) => { const found = by(o.all); return found ? [{ ...found, name: o.name }] : []; })
      .sort((a, b) => Number(a.delta === "ADDED") - Number(b.delta === "ADDED"));
    const current = by(spec);
    const base = current?.text ?? changes[0]?.text;
    const live = doc.sections.filter((s) => s.change !== "removed");
    const at = live.findIndex((s) => s.path.length === 2 && /^MODIFIED Requirements$/i.test(s.path[0]!) && s.heading.replace(/^Requirement:\s*/i, "") === r.name);
    const head = live[at];
    if (!head) continue;
    const from: Replaces["from"] = current ? { kind: "spec" } : changes[0] ? { kind: "change", name: changes[0].name } : null;
    let k = at;
    const parts = base === undefined ? [] : (await compare(file.path, base, r.text)).sections.map((s): ReviewSection => {
      const { change, diff } = s;
      if (change !== "removed") return { ...live[k++]!, change, diff };
      const path = [...head.path, ...s.path.slice(1)];
      return { ...s, path, key: `removed: ${path.join(" > ")}` };
    });
    head.replaces = { from, also: changes.map((c) => c.name).filter((n) => from?.kind !== "change" || n !== from.name), sections: parts };
  }
}

/** The change request as the gate question's answer. */
export function changeRequest(r: { change: string; gate: ReviewGate } | null, comments: ReviewComment[], stale: string[]): string {
  const where = (c: ReviewComment) => c.file ? `${c.file}${c.line ? `:${c.line}` : ""}${c.heading ? ` — ${c.heading}` : ""}` : "The whole change";
  return [
    `Request changes. Not approved.${r ? ` Comments on ${r.change} (${r.gate}):` : ""}`,
    ...comments.map((c, i) => `${i + 1}. ${where(c)}\n${c.text.trim().split("\n").map((l) => `   ${l}`).join("\n")}`),
    ...(stale.length ? [`These files changed on disk during the review, so the comments are about the earlier text: ${stale.join(", ")}`] : []),
  ].join("\n\n");
}

export class SpecReviews {
  private store: string | null;
  private log: (msg: string) => void;
  private open = new Map<string, { gate: ReviewGate; dir: string; read: Read }>();

  constructor(o: { stateDir: string | null; log: (msg: string) => void }) {
    this.store = o.stateDir ? join(o.stateDir, "spec-reviews") : null;
    this.log = o.log;
  }

  /** Reads the change for the dialog `id` as it is on disk now. */
  async load(id: string, m: ReviewMarker, activeCwd: string): Promise<SpecReview> {
    if ("error" in m) return { status: "error", error: m.error };
    try {
      const dir = existsSync(m.dir) ? realpathSync(m.dir) : m.dir;
      const read = readChange(m.gate, dir);
      const [top, branch, active] = await Promise.all([
        git(dir, ["rev-parse", "--show-toplevel"]), git(dir, ["symbolic-ref", "--short", "-q", "HEAD"]), git(activeCwd, ["rev-parse", "--show-toplevel"]),
      ]);
      const worktree = top?.trim() || dirname(dirname(dirname(dir)));
      const warnings = [...read.warnings];
      if (active && active.trim() !== worktree) warnings.push(`These files are in ${worktree}, but the chat works in ${active.trim()}`);
      const base = m.gate === "amend" ? await this.approved(dir, worktree) : this.last(m.gate, dir);
      if (m.gate === "amend" && !base) warnings.push("This change was never committed: there is no approved text to compare with");
      else if (base && "sure" in base && !base.sure) warnings.push("No “Add change proposal” or “Amend change spec” commit in this branch: compared with the last commit of the proposal and specs");
      const before = new Map(base?.files.map((f) => [f.path, f.text]));
      const after = new Map(read.files.map((f) => [f.path, f.text]));
      const files = await Promise.all([...new Set([...after.keys(), ...before.keys()])]
        .map((p) => compare(p, base ? before.get(p) ?? "" : null, after.get(p) ?? null)));
      for (const f of read.files) if (f.path.startsWith("specs/")) await addReplaced(dir, f, files.find((x) => x.path === f.path)!);
      const prev = this.open.get(id)?.read;
      const edited = prev ? editedFiles(prev, read) : [];
      this.open.set(id, { gate: m.gate, dir, read });
      return {
        status: "ready", gate: m.gate, change: basename(dir), dir, worktree, branch: branch?.trim() || null, revision: read.revision, files,
        base: base?.about ?? null, warnings, ...(edited.length ? { edited } : {}),
      };
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      this.log(`spec review: ${error}`);
      return { status: "error", error };
    }
  }

  /** What changed on disk since the dialog `id` was shown its text; a change that can't be read counts as edited. */
  stale(id: string): string[] {
    const o = this.open.get(id);
    if (!o) return [];
    try {
      const now = readChange(o.gate, o.dir);
      return now.revision === o.read.revision ? [] : editedFiles(o.read, now);
    } catch (e) {
      return [e instanceof Error ? e.message : String(e)];
    }
  }

  /** Keeps the text the dialog `id` showed: the next review of this gate compares with it. */
  reviewed(id: string): void {
    const o = this.open.get(id);
    if (!o || !this.store) return;
    const snap: Snapshot = { v: 1, dir: o.dir, gate: o.gate, at: Date.now(), files: o.read.files };
    try {
      atomicWrite(this.path(o.gate, o.dir), JSON.stringify(snap) + "\n");
    } catch (e) {
      this.log(`spec review: snapshot not kept: ${e}`);
    }
  }

  close(id: string): void {
    this.open.delete(id);
  }

  private path(gate: ReviewGate, dir: string): string {
    return join(this.store!, `${createHash("sha256").update(`${gate}\0${dir}`).digest("hex").slice(0, 32)}.json`);
  }

  private last(gate: ReviewGate, dir: string) {
    if (!this.store) return null;
    try {
      const s = JSON.parse(readFileSync(this.path(gate, dir), "utf8")) as Snapshot;
      if (s.v !== 1 || s.dir !== dir || s.gate !== gate || !Array.isArray(s.files)) return null;
      return { files: s.files, about: { kind: "snapshot" as const, label: "your last review", at: s.at } };
    } catch {
      return null;
    }
  }

  private async approved(dir: string, top: string) {
    const rel = relative(top, dir).split(sep).join("/");
    const find = (args: string[], paths: string[]) => git(top, ["log", "-1", "--format=%H%x00%h%x00%s", ...args, "--", ...paths]);
    const approval = (await find(["-E", `--grep=${APPROVED_SUBJECT}`], [rel]))?.trim();
    // A squash merge drops the approval commits; the text it merged was approved before it.
    const [rev, short, subject] = (approval || (await find([], [`${rel}/proposal.md`, `${rel}/specs`]))?.trim())?.split("\0") ?? [];
    if (!rev) return null;
    const names = await git(top, ["ls-tree", "-r", "-z", "--name-only", rev, "--", `${rel}/`]);
    if (names === null) throw new Error(`Can't read the approved revision ${short}`);
    const files: ReviewFile[] = [];
    for (const name of names.split("\0").filter(Boolean)) {
      const path = name.slice(rel.length + 1);
      if (!wanted("amend", path)) continue;
      const text = await git(top, ["show", `${rev}:${name}`]);
      if (text === null) throw new Error(`Can't read ${path} at the approved revision ${short}`);
      files.push({ path, text: text.replace(/\r\n/g, "\n") });
    }
    return { files, about: { kind: "revision" as const, label: `${approval ? "approved" : "last committed"} ${short} ${subject}` }, sure: Boolean(approval) };
  }
}

function editedFiles(a: Read, b: Read): string[] {
  if (a.revision === b.revision) return [];
  const before = new Map(a.files.map((f) => [f.path, f.text]));
  const after = new Map(b.files.map((f) => [f.path, f.text]));
  const out = [...new Set([...before.keys(), ...after.keys()])].filter((p) => before.get(p) !== after.get(p));
  return out.length ? out : [".openspec.yaml"];
}
