// PID-leased local backend lifecycle (autostart on demand, graceful stop after a grace timer
// once the last chat using the backend closes). Generic: configured in settings.json per local model.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { atomicWrite, processRuns, processStamp } from "./registry.ts";

export type BackendSpec = {
  /** Logical id (defaults to the local model's id). */
  id: string;
  /** Human-readable name for status messages. */
  label?: string;
  /** Command + args to start the backend (e.g. ["/data/Ninfer/qwen4-35b.sh"]). */
  start: string[];
  /** Optional command + args to stop it cleanly (default: ["docker", "stop", container]). */
  stop?: string[];
  /** Docker container name (passed via NINFER_CONTAINER_NAME env var; also used as default group). */
  container?: string;
  /** Shared resource group (e.g. single GPU / port 8080). Defaults to `container` or healthUrl origin. */
  group?: string;
  /** OpenAI-compatible /v1/models or health URL polled until ready. */
  healthUrl: string;
  /** Expected model id in /v1/models or /models `data[].id` (defaults to `id`). */
  modelId?: string;
  /** True for a multi-model router (e.g. NInfer `--models-preset`): healthUrl is `/models`, and POST `/models/load` warms/switches the target model on demand. */
  router?: boolean;
  /** Seconds to wait after the last chat closes before stopping (default 30). */
  graceSec?: number;
  /** Startup timeout in milliseconds (default 120_000). */
  startTimeoutMs?: number;
};

type LeaseRecord = {
  v: 1;
  chat: string;
  pid: number;
  stamp: string | null;
  backendId: string;
  group: string;
  managed: boolean;
  acquiredAt: number;
};

type ReaperRecord = {
  pid: number;
  stamp: string | null;
  token: string;
  scheduledAt: number;
};

type MutexRecord = { pid: number; stamp: string | null; at: number };

const DEFAULT_GRACE_SEC = 30;
const DEFAULT_START_TIMEOUT_MS = 120_000;

function safeKey(s: string): string {
  return s.replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 80) || "default";
}

export function backendGroup(spec: BackendSpec): string {
  if (spec.group) return safeKey(spec.group);
  if (spec.container) return safeKey(spec.container);
  try {
    const u = new URL(spec.healthUrl);
    return safeKey(`${u.hostname}_${u.port || (u.protocol === "https:" ? "443" : "80")}`);
  } catch {
    return safeKey(spec.id);
  }
}

function backendsDir(stateDir: string): string {
  return join(stateDir, "backends");
}

function leasesDir(stateDir: string): string {
  return join(backendsDir(stateDir), "leases");
}

function leasePath(stateDir: string, chat: string): string {
  return join(leasesDir(stateDir), `${safeKey(chat)}.json`);
}

function reaperPath(stateDir: string, group: string): string {
  return join(backendsDir(stateDir), `reaper-${safeKey(group)}.json`);
}

function lockDir(stateDir: string, group: string): string {
  return join(backendsDir(stateDir), `lock-${safeKey(group)}`);
}

function readJson<T>(path: string): T | null {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    return null;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function withMutex<T>(stateDir: string, group: string, fn: () => Promise<T>, timeoutMs = 15_000): Promise<T> {
  mkdirSync(backendsDir(stateDir), { recursive: true, mode: 0o700 });
  const dir = lockDir(stateDir, group);
  const ownerFile = join(dir, "owner.json");
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      mkdirSync(dir, { mode: 0o700 });
      const rec: MutexRecord = { pid: process.pid, stamp: processStamp(process.pid) === "gone" ? null : (processStamp(process.pid) as string | null), at: Date.now() };
      atomicWrite(ownerFile, JSON.stringify(rec) + "\n");
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      const owner = readJson<MutexRecord>(ownerFile);
      const stale = owner ? !processRuns(owner.pid, owner.stamp) : Date.now() - deadline > -timeoutMs + 5_000;
      if (stale) {
        rmSync(dir, { recursive: true, force: true });
        continue;
      }
      if (Date.now() > deadline) {
        rmSync(dir, { recursive: true, force: true });
        continue;
      }
      await sleep(50);
    }
  }
  try {
    return await fn();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function listLiveLeases(stateDir: string, group: string): LeaseRecord[] {
  const dir = leasesDir(stateDir);
  if (!existsSync(dir)) return [];
  const live: LeaseRecord[] = [];
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".json")) continue;
    const p = join(dir, name);
    const rec = readJson<LeaseRecord>(p);
    if (!rec || !processRuns(rec.pid, rec.stamp)) {
      try { unlinkSync(p); } catch {}
      continue;
    }
    if (rec.group === group) live.push(rec);
  }
  return live;
}

function cancelReaper(stateDir: string, group: string): void {
  const p = reaperPath(stateDir, group);
  const rec = readJson<ReaperRecord>(p);
  try { unlinkSync(p); } catch {}
  if (rec && rec.pid !== process.pid && processRuns(rec.pid, rec.stamp)) {
    try { process.kill(rec.pid, "SIGTERM"); } catch {}
  }
}

/** Probe an HTTP health/models endpoint; returns model ids and optional router per-model states, or { ok: false } if unreachable. */
export async function probeBackendHealth(
  url: string,
  timeoutMs = 2000,
): Promise<{ ok: true; models: string[]; modelStates: Record<string, string> } | { ok: false }> {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ac.signal });
    if (!res.ok) return { ok: false };
    try {
      const data = (await res.json()) as { data?: Array<{ id?: unknown; status?: { value?: unknown } }> };
      const models: string[] = [];
      const modelStates: Record<string, string> = {};
      if (Array.isArray(data?.data)) {
        for (const m of data.data) {
          if (typeof m?.id !== "string" || !m.id) continue;
          models.push(m.id);
          if (typeof m.status?.value === "string") modelStates[m.id] = m.status.value;
        }
      }
      return { ok: true, models, modelStates };
    } catch {
      return { ok: true, models: [], modelStates: {} };
    }
  } catch {
    return { ok: false };
  } finally {
    clearTimeout(t);
  }
}

async function ensureRouterModelLoaded(opts: {
  healthUrl: string;
  modelId: string;
  label: string;
  state?: string;
  timeoutMs: number;
  onStatus?: (text: string | null) => void;
  log?: (msg: string) => void;
}): Promise<void> {
  if (opts.state === "loaded") return;
  const loadUrl = new URL("/models/load", opts.healthUrl).toString();
  const verb = opts.state === "sleeping" ? "Waking" : "Loading";
  opts.onStatus?.(`${verb} ${opts.label}…`);
  opts.log?.(`router ${verb.toLowerCase()} ${opts.modelId} via ${loadUrl}`);
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), opts.timeoutMs);
  try {
    const res = await fetch(loadUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: opts.modelId }),
      signal: ac.signal,
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`Failed to load ${opts.label} (HTTP ${res.status})${body ? `: ${body.slice(0, 240)}` : ""}`);
    }
    opts.log?.(`router loaded ${opts.modelId}`);
  } finally {
    clearTimeout(timer);
    opts.onStatus?.(null);
  }
}

function containerRunning(container: string | undefined): boolean {
  if (!container) return false;
  try {
    const r = spawnSync("docker", ["inspect", "-f", "{{.State.Running}}", container], { encoding: "utf8", timeout: 3000 });
    return r.status === 0 && r.stdout.trim() === "true";
  } catch {
    return false;
  }
}

export function stopBackendNow(opts: { container?: string; stop?: string[]; log?: (msg: string) => void }): void {
  const cmd = opts.stop?.length ? opts.stop : opts.container ? ["docker", "stop", opts.container] : null;
  if (!cmd) return;
  opts.log?.(`backend stop: ${cmd.join(" ")}`);
  spawnSync(cmd[0]!, cmd.slice(1), { encoding: "utf8", timeout: 45_000 });
}

export type BackendLease = {
  group: string;
  backendId: string;
  managed: boolean;
  alreadyRunning: boolean;
  /** Release the lease and schedule the grace-period stop if no live chats remain. */
  release: () => Promise<void>;
  /** Synchronous best-effort release for process `exit` handlers. */
  releaseSync: () => void;
};

/**
 * Ensures the backend described by `spec` is running and holds a PID-scoped lease for `chat`.
 * If the exact model is already up, reuses it immediately; if our managed container is running
 * a different model with no live leases, stops it cleanly first and starts `spec.start`.
 */
export async function acquireBackend(opts: {
  stateDir: string;
  chat: string;
  spec: BackendSpec;
  log?: (msg: string) => void;
  onStatus?: (text: string | null) => void;
}): Promise<BackendLease> {
  const { stateDir, chat, spec, log, onStatus } = opts;
  const group = backendGroup(spec);
  const wantModel = spec.modelId ?? spec.id;
  const label = spec.label ?? wantModel;
  const stampRaw = processStamp(process.pid);
  const stamp = stampRaw === "gone" ? null : stampRaw;

  const { alreadyRunning, managed } = await withMutex(stateDir, group, async () => {
    cancelReaper(stateDir, group);
    const live = listLiveLeases(stateDir, group).filter((l) => l.chat !== chat);
    const probe = await probeBackendHealth(spec.healthUrl);
    const isManagedUp = containerRunning(spec.container);

    const timeoutMs = spec.startTimeoutMs ?? DEFAULT_START_TIMEOUT_MS;

    if (probe.ok && (!wantModel || probe.models.length === 0 || probe.models.includes(wantModel))) {
      const m = isManagedUp || live.some((l) => l.managed);
      if (spec.router && wantModel) {
        await ensureRouterModelLoaded({
          healthUrl: spec.healthUrl,
          modelId: wantModel,
          label,
          state: probe.modelStates[wantModel],
          timeoutMs,
          onStatus,
          log,
        });
      }
      const rec: LeaseRecord = { v: 1, chat, pid: process.pid, stamp, backendId: spec.id, group, managed: m, acquiredAt: Date.now() };
      atomicWrite(leasePath(stateDir, chat), JSON.stringify(rec) + "\n");
      log?.(`backend ${spec.id} already running (managed=${m})`);
      return { alreadyRunning: true, managed: m };
    }

    // Another model is running in this group (or container is running a different model).
    const conflict = live.find((l) => l.backendId !== spec.id);
    if (conflict) {
      throw new Error(`Local model "${conflict.backendId}" is in use by another open chat (${conflict.chat}). Close it first to start "${label}".`);
    }

    if (isManagedUp) {
      onStatus?.(`Switching local model to ${label}…`);
      stopBackendNow({ container: spec.container, stop: spec.stop, log });
      // Wait briefly for port release after docker stop.
      const stopDeadline = Date.now() + 15_000;
      while (Date.now() < stopDeadline && (await probeBackendHealth(spec.healthUrl, 500)).ok) {
        await sleep(250);
      }
    } else if (probe.ok) {
      const found = probe.models.join(", ") || "another server";
      throw new Error(`${found} is already listening on ${spec.healthUrl}. Stop it first to start "${label}".`);
    }

    if (!spec.start.length) {
      throw new Error(`Backend "${spec.id}" is not running and has no start command configured.`);
    }

    onStatus?.(spec.router ? `Starting NInfer router for ${label}…` : `Starting ${label}…`);
    const logPath = join(backendsDir(stateDir), `start-${safeKey(spec.id)}.log`);
    mkdirSync(backendsDir(stateDir), { recursive: true, mode: 0o700 });
    const logFd = openSync(logPath, "w", 0o600);
    const env: NodeJS.ProcessEnv = { ...process.env };
    if (spec.container) env.NINFER_CONTAINER_NAME = spec.container;

    log?.(`backend start: ${spec.start.join(" ")} (log=${logPath})`);
    const early: { info: { code: number | null; signal: NodeJS.Signals | null; err?: string } | null } = { info: null };
    const child = spawn(spec.start[0]!, spec.start.slice(1), {
      detached: true,
      stdio: ["ignore", logFd, logFd],
      env,
    });
    child.on("error", (err) => {
      early.info = { code: null, signal: null, err: err.message };
    });
    child.on("exit", (code, signal) => {
      early.info = { code, signal };
    });
    child.unref();
    closeSync(logFd);

    const deadline = Date.now() + timeoutMs;
    try {
      while (Date.now() < deadline) {
        const p = await probeBackendHealth(spec.healthUrl, 1000);
        if (p.ok && (!wantModel || p.models.length === 0 || p.models.includes(wantModel))) {
          if (spec.router && wantModel) {
            await ensureRouterModelLoaded({
              healthUrl: spec.healthUrl,
              modelId: wantModel,
              label,
              state: p.modelStates[wantModel],
              timeoutMs: Math.max(15_000, deadline - Date.now()),
              onStatus,
              log,
            });
          }
          const rec: LeaseRecord = { v: 1, chat, pid: process.pid, stamp, backendId: spec.id, group, managed: true, acquiredAt: Date.now() };
          atomicWrite(leasePath(stateDir, chat), JSON.stringify(rec) + "\n");
          log?.(`backend ${spec.id} ready`);
          return { alreadyRunning: false, managed: true };
        }
        if (early.info) {
          let tail = "";
          try { tail = readFileSync(logPath, "utf8").trim().split("\n").slice(-5).join(" | "); } catch {}
          const why = early.info.err ?? `exited with code ${early.info.code ?? early.info.signal}`;
          throw new Error(`Failed to start ${label} (${why})${tail ? `: ${tail}` : ""}`);
        }
        await sleep(500);
      }
      throw new Error(`${label} did not become ready at ${spec.healthUrl} within ${Math.round(timeoutMs / 1000)} s`);
    } finally {
      onStatus?.(null);
    }
  });

  let released = false;
  const scheduleReaper = () => {
    const graceSec = spec.graceSec ?? DEFAULT_GRACE_SEC;
    if (graceSec <= 0) {
      stopBackendNow({ container: spec.container, stop: spec.stop, log });
      return;
    }
    const token = randomBytes(8).toString("hex");
    const entry = process.argv[1];
    if (!entry) return;
    const args = [
      entry, "backend-reap",
      "--state-dir", stateDir,
      "--group", group,
      "--token", token,
      "--grace-sec", String(graceSec),
      ...(spec.container ? ["--container", spec.container] : []),
      ...(spec.stop?.length ? ["--", ...spec.stop] : []),
    ];
    const reaper = spawn(process.execPath, args, { detached: true, stdio: "ignore" });
    if (reaper.pid) {
      const rStamp = processStamp(reaper.pid);
      const rec: ReaperRecord = { pid: reaper.pid, stamp: rStamp === "gone" ? null : rStamp, token, scheduledAt: Date.now() };
      atomicWrite(reaperPath(stateDir, group), JSON.stringify(rec) + "\n");
    }
    reaper.unref();
    log?.(`backend ${spec.id} grace stop scheduled in ${graceSec}s (reaper pid=${reaper.pid ?? "?"})`);
  };

  const release = async () => {
    if (released) return;
    released = true;
    await withMutex(stateDir, group, async () => {
      try { unlinkSync(leasePath(stateDir, chat)); } catch {}
      const remaining = listLiveLeases(stateDir, group);
      if (remaining.length > 0 || !managed) return;
      cancelReaper(stateDir, group);
      scheduleReaper();
    });
  };

  const releaseSync = () => {
    if (released) return;
    released = true;
    try { unlinkSync(leasePath(stateDir, chat)); } catch {}
    if (!managed) return;
    const remaining = listLiveLeases(stateDir, group);
    if (remaining.length > 0) return;
    cancelReaper(stateDir, group);
    scheduleReaper();
  };

  return { group, backendId: spec.id, managed, alreadyRunning, release, releaseSync };
}

/** Detached grace-period reaper (`herdr-chat-host backend-reap`): stops the backend if still unused. */
export async function runBackendReaper(opts: {
  stateDir: string;
  group: string;
  token: string;
  graceSec: number;
  container?: string;
  stop?: string[];
}): Promise<void> {
  let cancelled = false;
  const cancel = () => { cancelled = true; process.exit(0); };
  process.on("SIGTERM", cancel);
  process.on("SIGINT", cancel);

  await sleep(Math.max(0, opts.graceSec) * 1000);
  if (cancelled) return;

  await withMutex(opts.stateDir, opts.group, async () => {
    const cur = readJson<ReaperRecord>(reaperPath(opts.stateDir, opts.group));
    if (!cur || cur.token !== opts.token) return;
    const live = listLiveLeases(opts.stateDir, opts.group);
    if (live.length > 0) return;
    try { unlinkSync(reaperPath(opts.stateDir, opts.group)); } catch {}
    stopBackendNow({ container: opts.container, stop: opts.stop });
  });
}
