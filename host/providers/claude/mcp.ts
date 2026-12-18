// Claude Code's MCP servers: the ones that failed (one notice), the ones that need a sign-in (a card each), and
// the sign-in itself, run by the CLI over its control protocol (protocol.md v3.16, T3 Code's ClaudeAdapterV2).
import { mcpFailureNotice, pastedUrl } from "../mcp.ts";
import type { McpSignIn, NormalizedEvent } from "../types.ts";

type Rec = Record<string, any>;
type Control = (request: Rec & { subtype: string }, timeoutMs: number) => Promise<any>;

/** How long a sign-in opened in a browser is watched for the CLI to finish it on its own page. */
const WATCH_MS = 10 * 60_000;
const POLL_MS = Number(process.env.HERDR_CHAT_MCP_POLL_MS) || 2000;

export class ClaudeMcp implements McpSignIn {
  private control: () => Control | null;
  private emit: (ev: NormalizedEvent) => void;
  private log: (msg: string) => void;
  /** Failed servers already told, once per adapter: init comes with every turn. */
  private issues = new Map<string, string>();
  private failedTold = new Set<string>();
  /** Servers whose card is up and not yet signed in. */
  private needed = new Set<string>();
  private watches = new Map<string, { timer: NodeJS.Timeout; until: number }>();
  private settleTimer: NodeJS.Timeout | null = null;

  constructor(deps: { control: () => Control | null; emit: (ev: NormalizedEvent) => void; log: (msg: string) => void }) {
    this.control = deps.control;
    this.emit = deps.emit;
    this.log = deps.log;
  }

  /** The process is up: its servers' status, asked again while any is still connecting. */
  started(): void {
    this.stop();
    this.needed.clear();
    this.issues.clear();
    void this.check(0);
  }

  stop(): void {
    for (const w of this.watches.values()) clearTimeout(w.timer);
    this.watches.clear();
    if (this.settleTimer) clearTimeout(this.settleTimer);
    this.settleTimer = null;
  }

  private async check(tries: number): Promise<void> {
    const list = await this.status();
    if (!list) return;
    this.onServers(list, tries >= 15);
    if (tries < 15 && list.some((s) => s?.status === "pending")) this.settleTimer = setTimeout(() => void this.check(tries + 1), POLL_MS);
  }

  private async status(): Promise<Rec[] | null> {
    const control = this.control();
    if (!control) return null;
    try {
      const r: Rec = await control({ subtype: "mcp_status" }, 10_000);
      return Array.isArray(r?.mcpServers) ? r.mcpServers : [];
    } catch {
      // Its error can echo a server's headers: only that it failed.
      this.log("mcp_status failed");
      return null;
    }
  }

  /** init's `mcp_servers` (`source`) or mcp_status's `mcpServers` (`scope`). */
  async disable(server: string): Promise<void> {
    if (!this.issues.has(server)) throw new Error("Server status changed");
    try {
      await this.live()({ subtype: "mcp_toggle", serverName: server, enabled: false }, 10_000);
    } catch {
      throw new Error("Claude could not disable this MCP server. Check its configuration.");
    }
    this.issues.delete(server);
    this.emit({ type: "mcp_issue", server, status: "" });
  }

  onServers(list: Rec[], timedOut = false): void {
    const failed: Rec[] = [];
    for (const m of list) {
      if (typeof m?.name !== "string") continue;
      // Every claude.ai connector the person never connected reports needs-auth: those are claude.ai's to sign in.
      if (m.source === "claudeai" || m.scope === "claudeai") continue;
      const status = m.status === "failed" ? "Failed to connect" : timedOut && m.status === "pending" ? "Still connecting after 30s" : "";
      if ((this.issues.get(m.name) ?? "") !== status) {
        if (status) this.issues.set(m.name, status);
        else this.issues.delete(m.name);
        this.emit({ type: "mcp_issue", server: m.name, status });
      }
      if (m.status === "needs-auth") {
        if (this.needed.has(m.name)) continue;
        this.needed.add(m.name);
        this.emit({ type: "mcp_sign_in", server: m.name, state: "needed" });
      } else if (m.status === "connected") {
        if (this.needed.has(m.name) || this.watches.has(m.name)) this.signedIn(m.name);
      } else if (m.status === "failed" && !this.failedTold.has(m.name)) {
        this.failedTold.add(m.name);
        failed.push(m);
      }
    }
    if (failed.length) this.emit({ type: "notice", level: "warning", source: "notify", text: mcpFailureNotice(failed.map((m) => ({ name: m.name, detail: "failed to connect" }))) });
  }

  private signedIn(server: string): void {
    const w = this.watches.get(server);
    if (w) clearTimeout(w.timer);
    this.watches.delete(server);
    this.needed.delete(server);
    this.emit({ type: "mcp_sign_in", server, state: "done" });
  }

  /** The CLI finishes a browser on this machine on its own callback page and reconnects: its status says when. */
  private watch(server: string): void {
    const old = this.watches.get(server);
    if (old) clearTimeout(old.timer);
    const until = Date.now() + WATCH_MS;
    const tick = async () => {
      const list = await this.status();
      const w = this.watches.get(server);
      if (!w || w.until !== until) return;
      if (list?.find((s) => s?.name === server)?.status === "connected") return this.signedIn(server);
      if (Date.now() < until) w.timer = setTimeout(tick, POLL_MS);
      else this.watches.delete(server);
    };
    this.watches.set(server, { timer: setTimeout(tick, POLL_MS), until });
  }

  private live(): Control {
    const control = this.control();
    if (!control) throw new Error("Claude Code isn't running. Send a message or use /reload, then sign in again.");
    return control;
  }

  async start(server: string): Promise<{ url: string | null }> {
    const control = this.live();
    let r: Rec;
    try {
      r = await control({ subtype: "mcp_authenticate", serverName: server }, 30_000);
    } catch {
      this.log(`mcp_authenticate failed for ${server}`);
      throw new Error(`Claude Code couldn't start the sign-in to ${server}.`);
    }
    if (r?.requiresUserAction !== true || typeof r.authUrl !== "string") {
      this.signedIn(server);
      return { url: null };
    }
    this.watch(server);
    return { url: r.authUrl };
  }

  async complete(server: string, callbackUrl: string | null): Promise<boolean> {
    const control = this.live();
    // A browser on this machine may have finished it already, on the CLI's own page.
    if ((await this.status())?.find((s) => s?.name === server)?.status === "connected") {
      this.signedIn(server);
      return true;
    }
    if (!callbackUrl) return false;
    let pasted: string;
    try {
      pasted = pastedUrl(callbackUrl).toString();
    } catch {
      throw new Error("That isn't an address. Paste the whole address from your browser.");
    }
    try {
      await control({ subtype: "mcp_oauth_callback_url", serverName: server, callbackUrl: pasted }, 60_000);
    } catch {
      this.log(`mcp_oauth_callback_url failed for ${server}`);
      throw new Error("Claude Code didn't accept that address. Paste the address your browser went to after you approved, or start again.");
    }
    // The CLI reconnects after its own callback page, but not after a pasted address.
    try {
      await control({ subtype: "mcp_reconnect", serverName: server }, 30_000);
    } catch {
      this.log(`mcp_reconnect failed for ${server}`);
      throw new Error(`Signed in, but ${server} didn't reconnect. Use /reload to restart Claude Code.`);
    }
    this.signedIn(server);
    return true;
  }
}
