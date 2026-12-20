// Secret broker for one chat host: listens on a per-chat Unix socket for `request_secret` CLI
// calls, resolves Bitwarden/Vaultwarden items in Node RAM (never leaking BW_SESSION or plaintext
// values to the mod or disk), tracks 15-minute scoped leases, remembers non-secret item mappings,
// and stages pasted secrets from the composer into RAM-only 0600 files.
import { createServer, type Server, type Socket } from "node:net";
import { execFile } from "node:child_process";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";

export type VaultId = "personal" | "work";

export type BwFieldSummary = { key: string; label: string };
export type BwItemSummary = {
  id: string;
  name: string;
  username: string;
  uris: string[];
  fields: BwFieldSummary[];
};

export type SecretVarInput = { name: string; file?: boolean };
export type RememberedMapping = { itemId: string; field: string; itemName: string };
export type SecretVarSpec = SecretVarInput & { remembered?: RememberedMapping };

export type IncomingSecretRequest = {
  id: string;
  vault: VaultId;
  vaultLabel: string;
  vaultServer: string;
  cwd: string;
  label: string;
  reason: string;
  url?: string;
  vars: SecretVarInput[];
  command: string[];
};

export type SecretEntryAnswer =
  | { mode: "bw"; itemId: string; field: string; itemName?: string }
  | { mode: "manual"; value: string };

export type BwStatusResult = {
  status: "unlocked" | "locked" | "unauthenticated" | "error";
  serverUrl: string;
  userEmail: string | null;
  items?: BwItemSummary[];
  error?: string;
};

type PendingSocketRequest = {
  req: IncomingSecretRequest;
  itemId: string;
  respond: (payload: Record<string, unknown>) => void;
};

const LEASE_TTL_MS = 15 * 60 * 1000;
const SESSION_IDLE_MS = 15 * 60 * 1000;

export const VAULT_CONFIGS: Record<VaultId, { server: string; appdata: string; label: string }> = {
  personal: {
    server: "https://vault.gvsx.ru",
    appdata: join(homedir(), ".config", "Bitwarden CLI"),
    label: "Personal Vaultwarden",
  },
  work: {
    server: "https://warden.np-internal.ru",
    appdata: join(homedir(), ".local", "share", "request-secret", "bw-work"),
    label: "Work Bitwarden",
  },
};

function runtimeTmpDir(): string {
  const xdg = process.env.XDG_RUNTIME_DIR;
  const base = xdg && existsSync(xdg) ? join(xdg, "request-secret") : existsSync("/dev/shm") ? join("/dev/shm", `request-secret-${process.getuid?.() ?? 0}`) : join(tmpdir(), `request-secret-${process.getuid?.() ?? 0}`);
  mkdirSync(base, { recursive: true, mode: 0o700 });
  try { chmodSync(base, 0o700); } catch {}
  return base;
}

function tokensEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

function summarizeBwItems(raw: unknown): BwItemSummary[] {
  if (!Array.isArray(raw)) return [];
  const out: BwItemSummary[] = [];
  for (const it of raw) {
    if (!it || typeof it !== "object") continue;
    const r = it as Record<string, any>;
    if (typeof r.id !== "string" || typeof r.name !== "string") continue;
    const fields: BwFieldSummary[] = [];
    const login = (r.login && typeof r.login === "object") ? r.login : {};
    if (login.password) fields.push({ key: "login.password", label: "password" });
    if (login.username) fields.push({ key: "login.username", label: "username" });
    if (login.totp) fields.push({ key: "login.totp", label: "totp" });
    if (r.notes) fields.push({ key: "notes", label: "notes" });
    if (Array.isArray(r.fields)) {
      for (const f of r.fields) {
        if (typeof f?.name === "string" && f.name) fields.push({ key: `field:${f.name}`, label: f.name });
      }
    }
    const uris = Array.isArray(login.uris)
      ? login.uris.map((u: any) => u?.uri).filter((u: unknown): u is string => typeof u === "string").slice(0, 3)
      : [];
    out.push({ id: r.id, name: r.name, username: typeof login.username === "string" ? login.username : "", uris, fields });
  }
  return out;
}

function extractBwField(item: Record<string, any>, fieldKey: string): string | null {
  const login = (item.login && typeof item.login === "object") ? item.login : {};
  if (fieldKey === "login.password") return typeof login.password === "string" ? login.password : null;
  if (fieldKey === "login.username") return typeof login.username === "string" ? login.username : null;
  if (fieldKey === "notes") return typeof item.notes === "string" ? item.notes : null;
  if (fieldKey.startsWith("field:")) {
    const target = fieldKey.slice(6);
    if (Array.isArray(item.fields)) {
      for (const f of item.fields) {
        if (f?.name === target && typeof f?.value === "string") return f.value;
      }
    }
  }
  return null;
}

function scopeKey(vault: VaultId, cwd: string, varName: string): string {
  return `${vault}\0${cwd}\0${varName}`;
}

export class SecretBroker {
  readonly chat: string;
  readonly sockPath: string;
  readonly token: string;
  private mappingsPath: string | null;
  private pastedDir: string;
  private server: Server | null = null;
  private pending = new Map<string, PendingSocketRequest>(); // itemId -> pending
  private sessions = new Map<VaultId, { session: string; lastUsed: number; items: BwItemSummary[] }>();
  private leases = new Map<string, { value: string; expiresAt: number }>();
  private mappings: Record<string, RememberedMapping> = {};
  private sweepTimer: NodeJS.Timeout | null = null;
  private log: (msg: string) => void;
  private onIncoming: (req: IncomingSecretRequest, vars: SecretVarSpec[], leased: boolean) => string;

  constructor(opts: {
    chat: string;
    stateDir?: string | null;
    log: (msg: string) => void;
    onIncoming: (req: IncomingSecretRequest, vars: SecretVarSpec[], leased: boolean) => string;
  }) {
    this.chat = opts.chat;
    this.log = opts.log;
    this.onIncoming = opts.onIncoming;
    this.token = randomBytes(32).toString("hex");
    // Unix socket paths have a 108-byte sun_path cap, so keep them short under runtimeTmpDir().
    const sockDir = join(runtimeTmpDir(), "sock");
    mkdirSync(sockDir, { recursive: true, mode: 0o700 });
    this.sockPath = join(sockDir, `${opts.chat.slice(0, 32)}-${process.pid}.sock`);
    this.pastedDir = join(runtimeTmpDir(), "pasted", `${opts.chat.slice(0, 32)}-${process.pid}`);
    this.mappingsPath = opts.stateDir ? join(opts.stateDir, "secret-mappings.json") : null;
    this.loadMappings();
  }

  start(): void {
    try { unlinkSync(this.sockPath); } catch {}
    const srv = createServer((sock) => this.handleConnection(sock));
    srv.on("error", (err) => this.log(`secret broker socket error: ${err.message}`));
    srv.listen(this.sockPath, () => {
      try { chmodSync(this.sockPath, 0o600); } catch {}
    });
    this.server = srv;
    this.sweepTimer = setInterval(() => this.sweepExpired(), 60_000);
    this.sweepTimer.unref();
  }

  close(): void {
    if (this.sweepTimer) { clearInterval(this.sweepTimer); this.sweepTimer = null; }
    for (const [, p] of this.pending) {
      p.respond({ ok: false, declined: true, error: "Chat host closed" });
    }
    this.pending.clear();
    this.sessions.clear();
    this.leases.clear();
    if (this.server) {
      try { this.server.close(); } catch {}
      this.server = null;
    }
    try { unlinkSync(this.sockPath); } catch {}
    try { rmSync(this.pastedDir, { recursive: true, force: true }); } catch {}
  }

  hasPending(): boolean {
    return this.pending.size > 0;
  }

  firstPendingLabel(): string | null {
    const first = this.pending.values().next().value;
    return first ? first.req.label : null;
  }

  private sweepExpired(): void {
    const now = Date.now();
    for (const [k, v] of this.leases) {
      if (v.expiresAt <= now) this.leases.delete(k);
    }
    for (const [vault, s] of this.sessions) {
      if (now - s.lastUsed > SESSION_IDLE_MS) this.sessions.delete(vault);
    }
  }

  private loadMappings(): void {
    if (!this.mappingsPath || !existsSync(this.mappingsPath)) return;
    try {
      const parsed = JSON.parse(readFileSync(this.mappingsPath, "utf8"));
      if (parsed && typeof parsed === "object") this.mappings = parsed;
    } catch {}
  }

  private saveMappings(): void {
    if (!this.mappingsPath) return;
    try {
      mkdirSync(dirname(this.mappingsPath), { recursive: true });
      writeFileSync(this.mappingsPath, JSON.stringify(this.mappings, null, 2), { mode: 0o600 });
    } catch {}
  }

  private handleConnection(sock: Socket): void {
    let buf = "";
    let handled = false;
    const respond = (payload: Record<string, unknown>) => {
      if (handled) return;
      handled = true;
      try { sock.end(JSON.stringify(payload) + "\n"); } catch {}
    };

    sock.setEncoding("utf8");
    sock.on("data", (chunk: string) => {
      if (handled) return;
      buf += chunk;
      if (buf.length > 256 * 1024) return respond({ ok: false, error: "Request too large" });
      const nl = buf.indexOf("\n");
      if (nl < 0) return;
      const line = buf.slice(0, nl);
      let msg: Record<string, any>;
      try {
        msg = JSON.parse(line);
      } catch {
        return respond({ ok: false, error: "Invalid JSON" });
      }
      if (typeof msg.token !== "string" || !tokensEqual(msg.token, this.token)) {
        return respond({ ok: false, error: "Unauthorized" });
      }
      const vault: VaultId = msg.vault === "work" ? "work" : "personal";
      const cfg = VAULT_CONFIGS[vault];
      const vars: SecretVarInput[] = Array.isArray(msg.vars)
        ? msg.vars
          .filter((v: any) => typeof v?.name === "string" && /^[A-Za-z_][A-Za-z0-9_]*$/.test(v.name))
          .map((v: any) => ({ name: v.name, ...(v.file ? { file: true } : {}) }))
        : [];
      if (!vars.length) return respond({ ok: false, error: "No variables requested" });

      const req: IncomingSecretRequest = {
        id: typeof msg.id === "string" && msg.id ? msg.id : randomUUID(),
        vault,
        vaultLabel: typeof msg.vaultLabel === "string" ? msg.vaultLabel : cfg.label,
        vaultServer: typeof msg.vaultServer === "string" ? msg.vaultServer : cfg.server,
        cwd: typeof msg.cwd === "string" ? msg.cwd : process.cwd(),
        label: typeof msg.label === "string" && msg.label ? msg.label : vars.map((v) => v.name).join(", "),
        reason: typeof msg.reason === "string" ? msg.reason : "",
        ...(typeof msg.url === "string" && /^https?:\/\//i.test(msg.url) ? { url: msg.url } : {}),
        vars,
        command: Array.isArray(msg.command) ? msg.command.map(String) : [],
      };

      // Check active 15-minute scoped leases first.
      this.sweepExpired();
      const leasedValues: Record<string, string> = {};
      const now = Date.now();
      let allLeased = true;
      for (const v of vars) {
        const hit = this.leases.get(scopeKey(vault, req.cwd, v.name));
        if (hit && hit.expiresAt > now) leasedValues[v.name] = hit.value;
        else { allLeased = false; break; }
      }
      const decorated: SecretVarSpec[] = vars.map((v) => {
        const rem = this.mappings[scopeKey(vault, req.cwd, v.name)];
        return rem ? { ...v, remembered: rem } : v;
      });

      if (allLeased) {
        this.onIncoming(req, decorated, true);
        return respond({ ok: true, values: leasedValues });
      }

      const itemId = this.onIncoming(req, decorated, false);
      const entry: PendingSocketRequest = { req, itemId, respond };
      this.pending.set(itemId, entry);
      sock.once("close", () => {
        if (this.pending.get(itemId) === entry) {
          this.pending.delete(itemId);
        }
      });
    });
    sock.on("error", () => {});
  }

  // ------------------------------------------------------------------ Bitwarden CLI

  private bwBin(): string {
    return process.env.HERDR_CHAT_BW_BIN || "bw";
  }

  private runBw(vault: VaultId, args: string[], opts: { session?: string; extraEnv?: Record<string, string>; timeoutMs?: number } = {}): Promise<{ code: number; stdout: string; stderr: string }> {
    const cfg = VAULT_CONFIGS[vault];
    try { mkdirSync(cfg.appdata, { recursive: true, mode: 0o700 }); } catch {}
    const env: NodeJS.ProcessEnv = { ...process.env, BITWARDENCLI_APPDATA_DIR: cfg.appdata, ...opts.extraEnv };
    delete env.BW_SESSION;
    if (opts.session) env.BW_SESSION = opts.session;
    return new Promise((resolve) => {
      execFile(this.bwBin(), args, { env, timeout: opts.timeoutMs ?? 30_000, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
        const code = err && typeof (err as any).code === "number" ? (err as any).code : err ? 1 : 0;
        resolve({ code, stdout: String(stdout ?? ""), stderr: String(stderr ?? (err?.message ?? "")) });
      });
    });
  }

  async bwStatus(vault: VaultId): Promise<BwStatusResult> {
    this.sweepExpired();
    const cfg = VAULT_CONFIGS[vault];
    const cached = this.sessions.get(vault);
    if (cached) {
      cached.lastUsed = Date.now();
      return { status: "unlocked", serverUrl: cfg.server, userEmail: null, items: cached.items };
    }
    const r = await this.runBw(vault, ["status"]);
    if (r.code !== 0) {
      return { status: "error", serverUrl: cfg.server, userEmail: null, error: (r.stderr || r.stdout).trim() || "Bitwarden CLI unavailable" };
    }
    try {
      const st = JSON.parse(r.stdout);
      const status = st.status === "unlocked" || st.status === "locked" || st.status === "unauthenticated" ? st.status : "unauthenticated";
      return { status, serverUrl: st.serverUrl || cfg.server, userEmail: typeof st.userEmail === "string" ? st.userEmail : null };
    } catch {
      return { status: "error", serverUrl: cfg.server, userEmail: null, error: "Invalid bw status output" };
    }
  }

  async bwUnlock(vault: VaultId, password: string): Promise<{ items: BwItemSummary[] }> {
    if (!password) throw new Error("Master password is required");
    const r = await this.runBw(vault, ["unlock", "--passwordenv", "BW_HOST_PW", "--raw"], { extraEnv: { BW_HOST_PW: password } });
    const tok = r.stdout.trim();
    if (r.code !== 0 || !tok) throw new Error((r.stderr || r.stdout).trim() || "Failed to unlock vault");
    // Refresh the local cache on every unlock; ignore sync failures so an offline vault still unlocks.
    await this.runBw(vault, ["sync"], { session: tok, timeoutMs: 20_000 }).catch(() => {});
    const list = await this.runBw(vault, ["list", "items"], { session: tok, timeoutMs: 30_000 });
    if (list.code !== 0) throw new Error((list.stderr || list.stdout).trim() || "Failed to list vault items");
    const items = summarizeBwItems(JSON.parse(list.stdout));
    this.sessions.set(vault, { session: tok, lastUsed: Date.now(), items });
    return { items };
  }

  async bwSync(vault: VaultId): Promise<{ items: BwItemSummary[] }> {
    const s = this.sessions.get(vault);
    if (!s) throw new Error("Vault is locked");
    const sr = await this.runBw(vault, ["sync"], { session: s.session, timeoutMs: 45_000 });
    if (sr.code !== 0) throw new Error((sr.stderr || sr.stdout).trim() || "Failed to sync vault");
    const list = await this.runBw(vault, ["list", "items"], { session: s.session, timeoutMs: 30_000 });
    if (list.code !== 0) throw new Error((list.stderr || list.stdout).trim() || "Failed to list vault items");
    const items = summarizeBwItems(JSON.parse(list.stdout));
    s.items = items;
    s.lastUsed = Date.now();
    return { items };
  }

  bwLock(vault: VaultId): void {
    this.sessions.delete(vault);
    for (const k of [...this.leases.keys()]) {
      if (k.startsWith(`${vault}\0`)) this.leases.delete(k);
    }
  }

  private async bwGetValue(vault: VaultId, itemId: string, fieldKey: string): Promise<string> {
    const s = this.sessions.get(vault);
    if (!s) throw new Error("Vault is locked — unlock it first");
    s.lastUsed = Date.now();
    if (fieldKey === "login.totp") {
      const r = await this.runBw(vault, ["get", "totp", itemId], { session: s.session });
      if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || "Failed to read TOTP");
      return r.stdout.trim();
    }
    const r = await this.runBw(vault, ["get", "item", itemId], { session: s.session });
    if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || "Failed to read vault item");
    const val = extractBwField(JSON.parse(r.stdout), fieldKey);
    if (val === null) throw new Error(`Field ${fieldKey} not found in item`);
    return val;
  }

  // ------------------------------------------------------------------ submit / decline / pasted staging

  async submit(itemId: string, entries: Record<string, SecretEntryAnswer>, lease = false): Promise<{ source: "bitwarden" | "manual"; leased: boolean }> {
    const pending = this.pending.get(itemId);
    if (!pending) throw new Error("Secret request is no longer active");
    const { req } = pending;
    const values: Record<string, string> = {};
    let usedBw = false;
    let mappingsChanged = false;

    for (const v of req.vars) {
      const entry = entries[v.name];
      if (!entry) throw new Error(`Missing value for ${v.name}`);
      if (entry.mode === "bw") {
        values[v.name] = await this.bwGetValue(req.vault, entry.itemId, entry.field || "login.password");
        usedBw = true;
        this.mappings[scopeKey(req.vault, req.cwd, v.name)] = {
          itemId: entry.itemId,
          field: entry.field || "login.password",
          itemName: entry.itemName || entry.itemId,
        };
        mappingsChanged = true;
      } else {
        if (!entry.value) throw new Error(`Enter a value for ${v.name}`);
        values[v.name] = entry.value;
      }
    }

    if (mappingsChanged) this.saveMappings();
    if (lease) {
      const expiresAt = Date.now() + LEASE_TTL_MS;
      for (const [k, val] of Object.entries(values)) {
        this.leases.set(scopeKey(req.vault, req.cwd, k), { value: val, expiresAt });
      }
    }

    this.pending.delete(itemId);
    pending.respond({ ok: true, values });
    return { source: usedBw ? "bitwarden" : "manual", leased: lease };
  }

  decline(itemId: string): boolean {
    const pending = this.pending.get(itemId);
    if (!pending) return false;
    this.pending.delete(itemId);
    pending.respond({ ok: false, declined: true, error: "Declined by user" });
    return true;
  }

  /** Stage pasted secrets from composer into RAM-only 0600 files so plaintext never enters chat history. */
  stagePasted(secrets: { name: string; value: string }[]): { refs: { name: string; path: string }[] } {
    mkdirSync(this.pastedDir, { recursive: true, mode: 0o700 });
    try { chmodSync(this.pastedDir, 0o700); } catch {}
    const refs: { name: string; path: string }[] = [];
    for (const s of secrets) {
      const cleanName = String(s.name || "SECRET").replace(/[^A-Za-z0-9_]/g, "_").slice(0, 48) || "SECRET";
      const file = join(this.pastedDir, `${randomBytes(6).toString("hex")}-${cleanName}`);
      writeFileSync(file, String(s.value ?? ""), { mode: 0o600 });
      refs.push({ name: cleanName, path: file });
    }
    return { refs };
  }
}
