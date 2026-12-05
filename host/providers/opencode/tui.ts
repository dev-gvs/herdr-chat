// OpenCode TUI handoff helper: OpenCode stores sessions in a shared DB, so Continue as chat
// uses /resume inside a new OpenCode chat unless a session id is passed on the command line.
import { commandLine } from "../../process.ts";
import type { TuiQuery, TuiSession } from "../tui.ts";
import { opencodeSessionPath } from "./adapter.ts";

export function opencodeTuiSession(q: TuiQuery): TuiSession {
  const argv = commandLine(q.pid) ?? [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if ((a === "-s" || a === "--session") && argv[i + 1]) {
      return { session: opencodeSessionPath(argv[i + 1]!) };
    }
    if (a.startsWith("--session=")) {
      const id = a.slice("--session=".length);
      if (id) return { session: opencodeSessionPath(id) };
    }
  }
  throw new Error("OpenCode stores sessions in one database: use /resume in a new OpenCode chat");
}
