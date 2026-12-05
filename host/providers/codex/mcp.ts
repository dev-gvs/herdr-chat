// Codex's MCP servers: the ones that failed at startup (one notice), the ones that need a sign-in (a card each),
// and the sign-in itself, run by the app-server (protocol.md v3.16, T3 Code's CodexAdapterV2).
import { LOOPBACK_HOSTS, mcpFailureNotice, oauthCallbackUrl, type McpFailure } from "../mcp.ts";
import type { McpSignIn, NormalizedEvent } from "../types.ts";

type Rec = Record<string, any>;
type Request = (method: string, params: Rec, timeoutMs: number) => Promise<any>;
type Pending = { redirectUri: string; state: string; result: Promise<boolean>; settle: (ok: boolean) => void; settled: boolean };

const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

/** Codex names an expired sign-in, but a missing one only in text that says to run `codex mcp login`. */
export function needsSignIn(p: Rec): boolean {
  const error = str(p.error) ?? "";
  return p.failureReason === "reauthenticationRequired" || error.includes("mcp login") || /\b(OAuth|reauthenticat)/i.test(error);
}

export class CodexMcp implements McpSignIn {
  private request: () => Request | null;
  private thread: () => string | null;
  private emit: (ev: NormalizedEvent) => void;
  private log: (msg: string) => void;
  /** This app-server's startup: each server's state, the failures not yet told. */
  private states = new Map<string, string>();
  private failed: McpFailure[] = [];
  private timer: NodeJS.Timeout | null = null;
  private told = new Set<string>();
  /** Servers whose card is up and not yet signed in. */
  private needed = new Set<string>();
  private pending = new Map<string, Pending>();

  constructor(deps: { request: () => Request | null; thread: () => string | null; emit: (ev: NormalizedEvent) => void; log: (msg: string) => void }) {
    this.request = deps.request;
    this.thread = deps.thread;
    this.emit = deps.emit;
    this.log = deps.log;
  }

  /** A new app-server: its servers start again. */
  reset(): void {
    this.flush();
    this.states.clear();
    for (const p of this.pending.values()) p.settle(false);
    this.pending.clear();
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** Failures of one start become one notice: told once no server is still starting (or 5 s after the last failure). */
  onStatus(p: Rec): void {
    const name = str(p.name);
    if (!name) return;
    this.states.set(name, String(p.status));
    if (p.status === "ready" && (this.needed.has(name) || this.pending.has(name))) this.signedIn(name);
    if (p.status === "failed" && needsSignIn(p)) {
      this.needed.add(name);
      this.emit({ type: "mcp_sign_in", server: name, state: "needed" });
    } else if (p.status === "failed" && !this.told.has(name)) {
      this.told.add(name);
      this.failed.push({ name, detail: str(p.error) });
    }
    if (!this.failed.length) return;
    if (![...this.states.values()].includes("starting")) return this.flush();
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 5000);
  }

  /** `mcpServer/oauthLogin/completed`: a browser reached Codex's callback, from this machine or by us. */
  onLoginCompleted(p: Rec): void {
    const name = str(p.name);
    if (!name) return;
    const pending = this.pending.get(name);
    pending?.settle(p.success === true);
    if (p.success === true) this.signedIn(name);
    else if (pending) this.emit({ type: "mcp_sign_in", server: name, state: "failed", error: `${name} didn't accept the sign-in. Start again.` });
  }

  private flush(): void {
    this.stop();
    const failed = this.failed.splice(0);
    if (failed.length) this.emit({ type: "notice", level: "warning", source: "notify", text: mcpFailureNotice(failed) });
  }

  private signedIn(server: string): void {
    this.needed.delete(server);
    this.emit({ type: "mcp_sign_in", server, state: "done" });
  }

  private live(): Request {
    const request = this.request();
    if (!request) throw new Error("Codex isn't running. Send a message or use /reload, then sign in again.");
    return request;
  }

  private async connected(server: string): Promise<boolean> {
    const request = this.request();
    if (!request) return false;
    try {
      const thread = this.thread();
      const r: Rec = await request("mcpServerStatus/list", { serverName: server, ...(thread ? { threadId: thread } : {}), detail: "toolsAndAuthOnly" }, 10_000);
      return Array.isArray(r?.data) && r.data.some((e: Rec) => e?.name === server && e.runtimeStatus === "connected");
    } catch {
      return false;
    }
  }

  async start(server: string): Promise<{ url: string | null }> {
    const request = this.live();
    // A card can outlive its problem: the server signed in elsewhere since.
    if (await this.connected(server)) {
      this.signedIn(server);
      return { url: null };
    }
    let url: string;
    try {
      const thread = this.thread();
      // With the thread, Codex reconnects the server there once the sign-in succeeds.
      const r: Rec = await request("mcpServer/oauth/login", { name: server, ...(thread ? { threadId: thread } : {}) }, 30_000);
      url = String(r?.authorizationUrl ?? "");
      new URL(url);
    } catch {
      this.log(`mcpServer/oauth/login failed for ${server}`);
      throw new Error(`Codex couldn't start the sign-in to ${server}.`);
    }
    const params = new URL(url).searchParams;
    const redirectUri = params.get("redirect_uri");
    const state = params.get("state");
    this.pending.get(server)?.settle(false);
    let settle!: (ok: boolean) => void;
    const result = new Promise<boolean>((r) => (settle = r));
    const entry: Pending = { redirectUri: redirectUri ?? "", state: state ?? "", result, settled: false, settle: (ok) => {
      if (entry.settled) return;
      entry.settled = true;
      settle(ok);
    } };
    this.pending.set(server, entry);
    return { url };
  }

  async complete(server: string, callbackUrl: string | null): Promise<boolean> {
    const request = this.live();
    const pending = this.pending.get(server);
    if (!callbackUrl) {
      if (pending?.settled) return pending.result;
      if (await this.connected(server)) {
        this.signedIn(server);
        return true;
      }
      return false;
    }
    if (!pending) throw new Error(`Start the sign-in to ${server} again.`);
    // A browser on this machine may have reached Codex's callback page already.
    let delivered = true;
    if (!pending.settled) {
      let callback: URL;
      try {
        if (!pending.redirectUri || !pending.state) throw new Error("no redirect");
        callback = oauthCallbackUrl(callbackUrl, pending.redirectUri, pending.state);
      } catch {
        throw new Error("That address isn't from this sign-in. Paste the address your browser went to after you approved.");
      }
      if (!LOOPBACK_HOSTS.has(callback.hostname)) throw new Error(`Codex takes this sign-in at ${callback.host}. Finish it in a browser that can reach that address.`);
      // Codex listens on the machine it runs on, which may not be the browser's: the host is on Codex's. Its
      // listener closes once a browser reached it, so a refused request can still have won.
      try {
        await fetch(callback, { redirect: "manual", signal: AbortSignal.timeout(10_000) });
      } catch {
        delivered = false;
      }
    }
    const ok = await Promise.race([pending.result, new Promise<null>((r) => setTimeout(() => r(null), delivered ? 30_000 : 2000))]);
    if (ok === null) throw new Error(delivered ? `Codex didn't finish the sign-in to ${server}. Start again.` : `Codex didn't take the sign-in to ${server}. Start again.`);
    if (this.pending.get(server) === pending) this.pending.delete(server);
    if (!ok) throw new Error(`${server} didn't accept the sign-in. Start again.`);
    // Without a thread to reconnect in, Codex reloads every server from its config.
    if (!this.thread()) await request("config/mcpServer/reload", {}, 15_000).catch(() => this.log("config/mcpServer/reload failed"));
    this.signedIn(server);
    return true;
  }
}
