import { readFileSync, rmSync, writeFileSync } from "node:fs";

export class RestartTurn {
  private file?: string;
  private pending: string | null = null;
  private suppress = false;

  constructor(file?: string) {
    this.file = file;
  }

  remember(thread: string | null, turn: string | null): void {
    if (!this.file || this.suppress || !thread || !turn) return;
    try {
      writeFileSync(this.file, JSON.stringify({ thread, turn, time: Date.now() }), { mode: 0o600 });
    } catch {}
  }

  clear(): void {
    this.suppress = false;
    this.pending = null;
    if (this.file) try { rmSync(this.file, { force: true }); } catch {}
  }

  recover(thread: string, last?: { id?: string; status?: string }): void {
    if (!this.file) return;
    try {
      const saved = JSON.parse(readFileSync(this.file, "utf8"));
      // Consume before sending so a second crash cannot replay the continuation.
      rmSync(this.file);
      const age = Date.now() - saved.time;
      if (saved.thread !== thread || !saved.turn || saved.turn !== last?.id || last?.status !== "interrupted" ||
          !(age >= 0 && age < 15 * 60_000)) return;
      this.pending = "The chat host restarted during the previous turn. Check prior tool results and the current state before continuing the unfinished request. Do not repeat completed actions. Ask before retrying any action whose outcome is uncertain.";
    } catch {}
  }

  take(): string | null {
    const text = this.pending;
    this.pending = null;
    if (text) this.suppress = true;
    return text;
  }
}
