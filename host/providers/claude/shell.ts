// The person's `!command`s in Claude Code: the CLI's `bash_command` input runs
// one beside the conversation, with no turn, and replays a `<bash-input>` row
// then one `<bash-stdout>…<bash-stderr>…` row (or `<bash-stderr>Not run: …`).
// The model never sees those rows, so the next prompt carries them as its
// first blocks: what the TUI's `!` adds to the conversation, in its format.
// A transcript holds them that way (or, from the TUI, as rows of their own),
// so history turns both back into shell cards.
import type { NormalizedEvent } from "../types.ts";
import { isLostWorkNote } from "./background.ts";

/**
 * One `!command` and what it printed. `code`: null when it didn't run
 * (`notRun`) or has no exit status. `open`: its output row hasn't come (yet).
 */
export type ShellRun = { command: string; stdout: string; stderr: string; code: number | null; notRun?: string; open?: true };

/** What the model reads of one command's output, as the TUI's bashOutputMaxChars (default 30 000) cuts it. */
const CONTEXT_CHARS = 30_000;

const unescape = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const INPUT = /^\s*<bash-input>([\s\S]*?)<\/bash-input>\s*$/;
const OUTPUT = /^\s*(?:<bash-stdout>([\s\S]*?)<\/bash-stdout>)?\s*(?:<bash-stderr>([\s\S]*?)<\/bash-stderr>)?\s*(?:<bash-exit-code>(-?\d+)<\/bash-exit-code>)?\s*$/;

export function shellInput(text: string): string | null {
  const m = INPUT.exec(text);
  return m ? unescape(m[1]!) : null;
}

/** A `<bash-stdout>…` row, or null when `text` isn't one. */
export function shellOutput(text: string): Omit<ShellRun, "command"> | null {
  if (!/^\s*<bash-(stdout|stderr)>/.test(text)) return null;
  const m = OUTPUT.exec(text);
  if (!m) return null;
  const stdout = unescape(m[1] ?? "");
  const stderr = unescape(m[2] ?? "");
  const notRun = /^Not run: /.test(stderr) && !stdout ? stderr : undefined;
  const code = m[3] !== undefined ? Number(m[3]) : notRun || /^Command failed: /.test(stderr) ? null : 0;
  return { stdout, stderr, code, ...(notRun ? { notRun } : {}) };
}

/** A user message's text blocks → the shell runs it starts with (input, output pairs), and the rest. */
export function splitShellBlocks(texts: string[]): { runs: ShellRun[]; rest: string[] } {
  const runs: ShellRun[] = [];
  let i = 0;
  while (i < texts.length) {
    if (isLostWorkNote(texts[i]!)) {
      i++;
      continue;
    }
    const command = shellInput(texts[i]!);
    if (command === null) break;
    const out = i + 1 < texts.length ? shellOutput(texts[i + 1]!) : null;
    runs.push({ command, ...(out ?? { stdout: "", stderr: "", code: null, open: true as const }) });
    i += out ? 2 : 1;
  }
  return { runs, rest: texts.slice(i) };
}

/** The card's events: the command, then what it printed (stdout, then stderr). */
export function shellEvents(id: string, run: ShellRun, ts?: number): NormalizedEvent[] {
  const args = { command: run.command };
  const output = run.notRun ?? [run.stdout.replace(/\n$/, ""), run.stderr.replace(/\n$/, "")].filter(Boolean).join("\n");
  const t = ts ? { ts } : {};
  return [
    { type: "tool_started", callId: id, name: "Bash", args, shell: true, ...t },
    { type: "tool_ended", callId: id, name: "Bash", args, shell: true, isError: run.code !== 0, output, result: run.code === null ? {} : { exitCode: run.code }, ...t },
  ];
}

function contextBlocks(run: ShellRun): string[] {
  const cut = (s: string) => (s.length > CONTEXT_CHARS ? `${s.slice(0, CONTEXT_CHARS)}\n[output truncated: ${s.length - CONTEXT_CHARS} more characters not shown]` : s);
  return [
    `<bash-input>${escape(run.command)}</bash-input>`,
    `<bash-stdout>${escape(cut(run.stdout))}</bash-stdout><bash-stderr>${escape(cut(run.notRun ?? run.stderr))}</bash-stderr>${run.code ? `<bash-exit-code>${run.code}</bash-exit-code>` : ""}`,
  ];
}

export class ClaudeShell {
  /** Sent, oldest first; `echoed` once its `<bash-input>` row came back. */
  private pending: { id: string; command: string; echoed: boolean }[] = [];
  private unsent: ShellRun[] = [];

  /** The `bash_command` record for `command`, and its card's start. */
  start(id: string, command: string): { record: Record<string, unknown>; event: NormalizedEvent } {
    this.pending.push({ id, command, echoed: false });
    return {
      record: { type: "bash_command", command, uuid: id },
      event: { type: "tool_started", callId: id, name: "Bash", args: { command }, shell: true },
    };
  }

  /**
   * A replayed user row: the events for it when it is one of our commands'
   * rows ([] for the echo), null when it isn't.
   */
  onReplay(text: string): NormalizedEvent[] | null {
    if (!this.pending.length) return null;
    if (shellInput(text) !== null) {
      const p = this.pending.find((x) => !x.echoed);
      if (!p) return null;
      p.echoed = true;
      return [];
    }
    const out = shellOutput(text);
    if (!out) return null;
    // A blank or too long command gets only its "Not run" row, with no echo first.
    const i = this.pending.findIndex((x) => x.echoed || out.notRun);
    if (i < 0) return null;
    const [p] = this.pending.splice(i, 1);
    const run = { command: p!.command, ...out };
    if (!out.notRun && out.code !== 130) this.unsent.push(run);
    return shellEvents(p!.id, run).slice(1);
  }

  /** The runs the model hasn't seen yet, as the next prompt's first text blocks. */
  take(): string[] {
    return this.unsent.splice(0).flatMap(contextBlocks);
  }

  /** The CLI went away: what still runs ended with it. */
  reset(): NormalizedEvent[] {
    const ended = this.pending.splice(0).flatMap((p) => shellEvents(p.id, { command: p.command, stdout: "", stderr: "", code: null, notRun: "Claude Code stopped before this command finished." }).slice(1));
    this.unsent = [];
    return ended;
  }
}
