// An agent's `envCommand` (settings.json): a program run in the chat's folder
// that prints env(1) operands, one per line, for that folder. They go into the
// host's own environment, not only the agent's: the host reads the agent's
// files itself (Claude Code's sessions under $CLAUDE_CONFIG_DIR), so a wrapper
// that only changed the agent's environment would leave the host looking in
// the wrong place.
import { execFileSync } from "node:child_process";

export type EnvChange = { set: Record<string, string> } | { unset: string };

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** `NAME=value`, `-uNAME`, `-u NAME`, `--unset=NAME`; blank lines skipped. */
export function parseEnvOperands(out: string): EnvChange[] {
  const changes: EnvChange[] = [];
  for (const raw of out.split("\n")) {
    const line = raw.replace(/\r$/, "");
    if (!line.trim()) continue;
    const unset = /^(?:-u\s*|--unset=)(.+)$/.exec(line);
    if (unset) {
      const name = (unset[1] ?? "").trim();
      if (!NAME.test(name)) throw new Error(`envCommand: bad name to unset: ${JSON.stringify(line)}`);
      changes.push({ unset: name });
      continue;
    }
    const eq = line.indexOf("=");
    const name = eq > 0 ? line.slice(0, eq) : "";
    if (!NAME.test(name)) throw new Error(`envCommand: not NAME=value or -uNAME: ${JSON.stringify(line)}`);
    changes.push({ set: { [name]: line.slice(eq + 1) } });
  }
  return changes;
}

export function applyEnvChanges(env: NodeJS.ProcessEnv, changes: EnvChange[]): void {
  for (const c of changes) {
    if ("unset" in c) delete env[c.unset];
    else Object.assign(env, c.set);
  }
}

/**
 * Runs `command` in `cwd`, applies what it prints to `env`, and returns the parsed changes and raw output.
 * Throws when it fails: an agent started with the default environment instead could use the wrong account or config dir.
 */
export function runEnvCommand(command: string[], cwd: string, env: NodeJS.ProcessEnv = process.env): { changes: EnvChange[]; stdout: string } {
  const [program, ...args] = command;
  if (!program) throw new Error("envCommand is empty");
  let out: string;
  try {
    out = execFileSync(program, args, { cwd, env, encoding: "utf8", timeout: 15_000, stdio: ["ignore", "pipe", "pipe"] });
  } catch (e: any) {
    const why = (e?.stderr ? String(e.stderr).trim() : "") || e?.message || String(e);
    throw new Error(`envCommand ${JSON.stringify(command)} failed in ${cwd}: ${why}`);
  }
  const changes = parseEnvOperands(out);
  applyEnvChanges(env, changes);
  return { changes, stdout: out };
}

/**
 * Runs `command` in `cwd` and applies what it prints to `env`. Throws when it
 * fails: an agent started with the default environment instead could use the
 * wrong account or config dir.
 */
export function applyEnvCommand(command: string[], cwd: string, env: NodeJS.ProcessEnv = process.env): EnvChange[] {
  return runEnvCommand(command, cwd, env).changes;
}
