import { appHome, hc, readTextFile, terminals } from "herdr";
import { openLink } from "./transport.js";
import { DEFAULT_PROVIDER, MOD, message } from "./util.js";

export const stateDir = () => `${appHome()}/data/herdr-chat`;
export const registryPath = (chat) => `${stateDir()}/chats/${chat}.json`;

async function readJson(path) {
  try {
    return JSON.parse((await readTextFile(path)) ?? "{}") ?? {};
  } catch {
    return {};
  }
}

/** Where the person's settings live (README "Configuration"); install never writes it. */
export const settingsPath = () => `${stateDir()}/settings.json`;

/**
 * What install wrote (mods/chat/config.json: the host, node, hc and each agent
 * it found) with the person's settings over it. One agent's:
 * {command, args, env, tui}, `tui` an argv or null.
 */
export async function readConfig() {
  const cfg = await readJson(`${appHome()}/mods/${MOD}/config.json`);
  const mine = await readJson(settingsPath());
  const list = (v) => (Array.isArray(v) ? v.map(String) : typeof v === "string" && v ? [v] : null);
  const agent = (id) => {
    const a = mine[id] && typeof mine[id] === "object" ? mine[id] : {};
    return {
      command: typeof a.command === "string" && a.command ? a.command : typeof cfg[id] === "string" ? cfg[id] : null,
      args: list(a.args) ?? [],
      env: { ...(mine.env ?? {}), ...(a.env ?? {}) },
      tui: list(a.tui),
      envCommand: list(a.envCommand),
    };
  };
  const localModels = Array.isArray(mine.local?.models)
    ? mine.local.models
        .filter((m) => m && typeof m === "object" && typeof m.id === "string" && m.id && typeof m.harness === "string" && m.harness)
        .map((m) => ({
          id: String(m.id),
          name: typeof m.name === "string" && m.name ? m.name : String(m.id),
          harness: String(m.harness),
          reasoning: m.reasoning !== false,
          ...(typeof m.icon === "string" && m.icon ? { icon: m.icon } : {}),
          ...(Array.isArray(m.efforts) && m.efforts.length ? { efforts: m.efforts.map(String) } : {}),
          ...(typeof m.defaultEffort === "string" && m.defaultEffort ? { defaultEffort: m.defaultEffort } : {}),
        }))
    : [];
  const str = (v) => (typeof v === "string" && v ? v : null);
  const folders = Array.isArray(mine.folders)
    ? mine.folders
        .filter((f) => f && typeof f === "object" && str(f.path) && str(f.agent))
        .map((f) => ({ path: f.path, agent: f.agent, model: str(f.model), effort: str(f.effort) }))
    : [];
  const sweepMs = Number.isFinite(Number(cfg.sweepMs)) && Number(cfg.sweepMs) > 0 ? Number(cfg.sweepMs) : null;
  return { host: cfg.host ?? null, node: cfg.node ?? null, hc: cfg.hc ?? null, version: cfg.version ?? null, build: cfg.build ?? null, installedAt: cfg.installedAt ?? null, sweepMs, agent, local: { models: localModels }, folders };
}

/** The first `folders` entry whose path holds `cwd`; `*` in a path stands for any characters within one name. */
export function folderDefault(folders, cwd) {
  if (!cwd) return null;
  return folders.find((f) => {
    const glob = f.path.replace(/\/+$/, "").replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*");
    return new RegExp(`^${glob}(/|$)`).test(cwd);
  }) ?? null;
}

export async function readRegistry(chat) {
  try {
    const text = await readTextFile(registryPath(chat));
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

// Whether a terminal runs a host (herdr-chat-host, or herdr-chat-subagent for a
// sub-agent; a template runs it as `sh -c '…/herdr-chat-subagent …'`). After
// herdr-core restarts, it brings a kept terminal back as a login shell with
// the same labels: that shell is no host.
const HOST_BIN = /herdr-chat-(host|subagent)\b/;

// The host's argv with NAME=value env first: /usr/bin/env and the sh shim on macOS and Linux;
// on Windows (no sh) the install names bin/herdr-chat-host.mjs, which node runs and which
// takes the NAME=value arguments itself.
export function hostArgv(cfg, host, env = []) {
  return /\.mjs$/.test(host) ? [cfg.node || "node", host, ...env] : ["/usr/bin/env", ...env, host];
}
export function runsHost(t) {
  return !Array.isArray(t.argv) || t.argv.some((a) => HOST_BIN.test(a));
}

// The chat's host: the live terminal its registry names (`terminal`), still
// labelled with the chat (a core restart reuses addresses). A chat has one host
// (host/claim.ts), and only that host writes the registry, so a terminal that
// only carries the chat's label (a second host from before that, one that is
// starting or refusing) is not it. new-chat/update.js pairs them the same way.
export function registeredHost(entry) {
  const a = entry?.terminal;
  return (a && terminals().find((t) => t.address === a && t.state === "live" && runsHost(t) && t.labels?.["herdr-chat.chat"] === entry.chat)) || null;
}

// hc run's error, for the person. The host starts as /usr/bin/env, which is
// always there: "No such file" from the spawn is the folder (a space whose
// worktree was deleted).
export function startError(text, cwd) {
  if (/spawn_failed/.test(text) && /No such file or directory/.test(text)) {
    return `The chat's folder ${cwd} doesn't exist (a deleted worktree?). Open the chat in a space whose folder exists.`;
  }
  return `couldn't start the host: ${text}`;
}

const BACKOFF = [250, 500, 1000, 2000, 2000];
// A host this chat started is pending (none other is started) for START_GRACE after the
// start whatever happened (terminals() lists a new terminal a moment after hc run returns;
// a host that dies at once isn't restarted in a loop), then while its terminal runs a host,
// up to START_MAX: one that never registers (hung) is given up on.
const START_GRACE = 8000;
const START_MAX = 60000;

// A request the host never took: it answered with an error, or it was never sent. (A timeout or a
// dropped link leaves it unknown: the host may have acted on it.)
export class NotTaken extends Error {}

export class Connection {
  // opts: {chat, cwd, provider (null: the registry's; none there either: undecided), attachOnly (never start a host), place: () => ({space, tab}) | null (a host starts only once the chat's tab is known), session, hostEnv, handOver ({pid, model, thinking} | null), onRecord(rec, cx), onChange(cx), log}
  constructor(opts) {
    this.o = opts;
    // undecided: a new chat with no agent yet; its host starts once the person picks a model (choose).
    this.status = "connecting"; // connecting | undecided | starting | connected | reconnecting | stopped | failed
    this.error = null;
    this.link = null;
    this.pending = new Map();
    this.nextId = 1;
    this.closed = false;
    this.attempt = 0;
    this.entry = null; // the chat's registry entry as of the last connection attempt (hostTerminal)
    this.entryRead = false;
    this.started = null; // {address, at}: the host this connection started last (address null while hc run is out)
    this.welcome = null;
    this.connects = 0;
    // Start a host when none runs: on open, and after Restart. Once a host
    // answered, its going away shows "host stopped" instead (main.js).
    this.autoStart = true;
  }

  // Start a host when none runs (after Restart, or the old host of a replacement ended).
  // A start already under way is not reset: it stays pending (startPending).
  restart() {
    this.startFailed = false;
    this.autoStart = true;
    this.attempt = 0;
  }

  /**
   * The chat's agent and the model it starts on ("provider/id", null: the agent's own default). The next
   * host this connection starts runs it; a host already running is the caller's to end (main.js switchAgent).
   */
  choose(provider, model, { handoff = false, thinking = null } = {}) {
    this.o.provider = provider;
    this.o.model = model;
    this.o.thinking = thinking;
    this.o.chosen = true;
    // A handoff's next host resumes that agent's own session in this chat (the registry's), if it has one.
    if (handoff) {
      this.o.session = null;
      this.o.handOver = null;
      this.o.handoff = true;
    }
    this.provider = provider;
    this.restart();
    if (this.status === "undecided") this.status = "starting";
    this.wake = true;
  }

  /** The chat's host terminal (the registry's, as of the last connection attempt), while it runs; null otherwise. */
  hostTerminal() {
    return registeredHost(this.entry);
  }

  /** Whether a host this connection started may still become the chat's (not in the registry or terminals() yet). */
  startPending() {
    const s = this.started;
    if (!s) return false;
    const age = Date.now() - s.at;
    if (age < START_GRACE) return true;
    const runs = !s.address || terminals().some((t) => t.address === s.address && t.state === "live" && runsHost(t));
    return runs && age < START_MAX;
  }

  set(status, error, cx) {
    if (this.status === status && this.error === error) return;
    this.status = status;
    this.error = error ?? null;
    this.o.onChange?.(cx);
  }

  start(cx) {
    cx.spawn(async (cx) => {
      while (!this.closed) {
        try {
          await this.once(cx);
        } catch (e) {
          this.o.log?.(`connection: ${message(e)}`);
          if (!this.closed) this.set(this.connects ? "reconnecting" : "connecting", message(e), cx);
        }
        this.failPending("disconnected");
        if (this.closed) return;
        // An undecided chat waits on the person: a pick (choose) ends the wait at once.
        const ms = this.startingUp() ? 100 : BACKOFF[Math.min(this.attempt++, BACKOFF.length - 1)];
        for (let t = 0; t < ms && !this.wake && !this.closed; t += 100) await cx.sleep(Math.min(100, ms - t));
        this.wake = false;
      }
    });
    // Requests nobody answered within their time: fail them, keep the loop.
    this.timer = cx.timer.every(1000, () => {
      const now = Date.now();
      for (const [id, p] of this.pending) {
        if (now > p.deadline) {
          this.pending.delete(id);
          p.reject(new Error(`${p.op}: no reply from the host`));
        }
      }
    });
  }

  // First open of this chat, waiting for its tab or for the host just started to register: poll
  // fast, the wait is short and the backoff is for a host that is really down.
  startingUp() {
    if (this.connects || this.closed || this.status === "undecided") return false;
    if (this.started) return Date.now() - this.started.at < 4000;
    return !this.o.attachOnly && this.autoStart && !this.startFailed && !this.o.place?.();
  }

  // One connection attempt and, when it works, its whole read loop.
  async once(cx) {
    const entry = await readRegistry(this.o.chat);
    this.entry = entry;
    this.entryRead = true;
    if (!entry?.port || !entry?.pid) {
      await this.ensureHost(cx, entry);
      return;
    }
    let link;
    try {
      link = await openLink(entry);
    } catch (e) {
      await this.ensureHost(cx, entry);
      return;
    }
    this.link = link;
    try {
      await link.send({ t: "hello", v: 1, token: entry.token, client: "mod" });
      let welcomed = false;
      for (let texts; (texts = await link.next()) !== null; ) {
        const recs = [];
        for (const text of texts) {
          try {
            recs.push(JSON.parse(text));
          } catch {
            this.o.log?.(`bad record: ${text.slice(0, 200)}`);
          }
        }
        for (const rec of recs) {
          if (rec.t === "welcome") {
            welcomed = true;
            this.welcome = rec;
            this.connects++;
            this.attempt = 0;
            this.autoStart = false;
            this.set("connected", null, cx);
          } else if (rec.t === "res") {
            const p = this.pending.get(rec.id);
            if (p) {
              this.pending.delete(rec.id);
              if (rec.ok) p.resolve(rec.data ?? {});
              else p.reject(new NotTaken(rec.error ?? "failed"));
            }
          }
          if (welcomed && rec.t !== "ping") this.o.onRecord(rec, cx); // ping: the host's keepalive
        }
        if (recs.length) this.o.onFlush?.(cx);
      }
      if (!welcomed) {
        // A wrong token (a newer host wrote the registry) closes without a reply.
        this.o.log?.("closed before welcome");
      }
    } finally {
      this.link = null;
      link.close();
      if (!this.closed) this.set("reconnecting", null, cx);
    }
  }

  // No host answered: start one, unless the registry's host still runs (it may
  // be starting, or between clients) or the one we started may not be in yet.
  // Two starts at once can still happen (two windows on one core): the host
  // refuses to be a chat's second (host/claim.ts), so this only saves a process.
  async ensureHost(cx, entry) {
    // A sub-agent's chat only attaches: its host is the parent's to start and end.
    if (this.o.attachOnly) {
      if (this.hostTerminal()) this.set(this.connects ? "reconnecting" : "starting", null, cx);
      else this.set("stopped", "The sub-agent ended", cx);
      return;
    }
    // A start that failed stays failed (its error shown) until Retry (restart).
    if (this.startFailed) return;
    if (this.hostTerminal() || this.startPending()) {
      this.set(this.connects ? "reconnecting" : "starting", null, cx);
      return;
    }
    this.started = null;
    if (!this.autoStart) {
      this.set("stopped", "The chat's host stopped", cx);
      return;
    }
    // The chat's agent: its props, else what the registry recorded (a reopened chat keeps it). An entry from
    // before v3, or a session named without its agent, is Pi's. None of these: a new chat whose agent the
    // person hasn't picked yet.
    // A chat that moved between agents (registry `sessions`, protocol.md v3.14) is on the registry's agent, whatever
    // its props say, until the person picks again (choose).
    const moved = Boolean(entry?.sessions) && !this.o.chosen;
    // A brand-new chat in a folder with a default (settings.json "folders") starts on it instead of asking, unless
    // it was opened for another agent.
    if (!entry && !this.o.session && !this.o.chosen && !this.o.handOver) {
      const d = folderDefault((await readConfig()).folders, this.o.cwd);
      if (d && (!this.o.provider || this.o.provider === d.agent)) {
        this.o.provider = d.agent;
        this.o.model ??= d.model;
        this.o.thinking ??= d.effort;
        this.o.chosen = true;
      }
    }
    const provider = (moved ? entry.provider : null) || this.o.provider || entry?.provider || (entry || this.o.session ? DEFAULT_PROVIDER : null);
    if (!provider) {
      this.set("undecided", null, cx);
      return;
    }
    const place = this.o.place?.();
    if (!place) {
      this.set("connecting", "waiting for the chat's tab", cx);
      return;
    }
    const started = (this.started = { address: null, at: Date.now() });
    this.set("starting", null, cx);
    const cfg = await readConfig();
    this.provider = provider;
    const host = cfg.host;
    const agent = cfg.agent(provider);
    if (!host) {
      this.started = null;
      this.startFailed = true;
      this.set("failed", `mods/${MOD}/config.json has no "host"`, cx);
      return;
    }
    const env = { ...agent.env, ...(this.o.hostEnv ?? {}) };
    if (cfg.node) env.HERDR_CHAT_NODE = cfg.node;
    // The registry's session is its agent's: another agent (picked before the first message) starts anew.
    const session = (moved ? null : this.o.session) ?? ((entry?.provider ?? DEFAULT_PROVIDER) === provider ? entry?.sessionFile ?? null : entry?.sessions?.[provider] ?? null);
    const args = [
      // No --name: the registry and the herdr-chat.chat label identify it, and
      // Herdr's toasts then show the title the host sets (OSC 0). No herdr.*
      // labels yet: the app would adopt it as a visible pane. The chat adds
      // its pane, hidden, to the layout document, then labels it (main.js
      // keepHostHidden). --keep: the core keeps it, as adoption would.
      "run", "--bg", "--json", "--keep", "--no-parent", "--cwd", this.o.cwd,
      "--label", `herdr-chat.chat=${this.o.chat}`, "--label", "herdr-chat.role=host",
      "--", ...hostArgv(cfg, host, Object.entries(env).map(([k, v]) => `${k}=${v}`)), "serve", "--chat", this.o.chat, "--cwd", this.o.cwd, "--state-dir", stateDir(), "--app-home", appHome(), "--provider", provider,
      ...(session ? ["--session", session] : []),
      // The model picked in the empty chat (choose): the host applies it to a chat with no session yet.
      // A handoff's pick too: the host applies it only while the handoff is pending.
      ...(this.o.model && (!session || this.o.handoff) ? ["--model", this.o.model] : []),
      ...(this.o.thinking && (!session || this.o.handoff) ? ["--thinking", this.o.thinking] : []),
      // A Pi TUI this chat takes over: the host waits for its pid, then uses its model and
      // thinking (only while that pid lives: a later restart of the chat ignores them).
      ...(session && this.o.handOver?.pid && !this.o.handoff ? ["--after-pid", String(this.o.handOver.pid),
        ...(this.o.handOver.model ? ["--model", this.o.handOver.model] : []),
        ...(this.o.handOver.thinking ? ["--thinking", this.o.handOver.thinking] : [])] : []),
      // The agent's command and arguments (readConfig).
      ...(agent.command ? [`--${provider}`, agent.command] : []),
      ...(agent.args.length ? ["--", ...agent.args] : []),
    ];
    const r = await hc(args);
    this.o.log?.(`hc run host: code ${r.code} ${r.stdout.trim()} ${r.stderr.trim()}`);
    if (r.code !== 0) {
      if (this.started === started) this.started = null;
      this.startFailed = true;
      this.set("failed", startError((r.stderr || r.stdout).trim(), this.o.cwd), cx);
      return;
    }
    try {
      started.address = JSON.parse(r.stdout).address ?? null;
    } catch {}
    if (!started.address) started.at = Date.now(); // no address to watch: the grace from now
  }

  req(op, args = {}, { timeout = 30000 } = {}) {
    const link = this.link;
    if (!link || this.status !== "connected") return Promise.reject(new NotTaken("not connected to the host"));
    const id = `m${this.nextId++}`;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, op, deadline: Date.now() + timeout });
      link.send({ t: "req", id, op, ...args }).catch((e) => {
        this.pending.delete(id);
        reject(e);
      });
    });
  }

  failPending(why) {
    for (const [, p] of this.pending) p.reject(new Error(why));
    this.pending.clear();
  }

  resync() {
    this.link?.close();
  }

  close() {
    this.closed = true;
    this.timer?.cancel();
    this.resync();
  }
}
