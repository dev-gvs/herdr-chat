// One chat: supervises the agent through its provider adapter, turns normalized
// events into ChatState + Items, runs ops. Provider-neutral: it sees the agent
// only through host/providers/types.ts.
import { editableSkill } from "./skill.ts";
import { mkdirSync, writeFileSync, rmSync, readFileSync, existsSync } from "node:fs";
import { basename, join } from "node:path";
import { desktopIcons } from "./desktop-icons.ts";
import { commandLines, execFileResolved, unwrapEnv } from "./process.ts";
import { programName } from "./providers/tui.ts";
import { createHash, randomUUID } from "node:crypto";
import { Timeline, toWire } from "./timeline.ts";
import type { Item, WireItem, UserSource, ImageBlock, ToolDetail, NoticeItem, Plan } from "./timeline.ts";
import { toSpans, toSpanLines, stripAnsi } from "./ansi.ts";
import type { Span } from "./ansi.ts";
import { mergeCommands, parseBuiltin, builtins, isSlashCommand } from "./commands.ts";
import { splitSkills, typedText } from "./skill.ts";
import type { SkillLead, SkillRef } from "./skill.ts";
import type { Command } from "./commands.ts";
import { takeLock, releaseLock, readLock, pidAlive, processRuns, processStamp, readRegistry, servesChat } from "./registry.ts";
import { ChatClient } from "./client.ts";
import { FileIndex } from "./files.ts";
import { GitWatch } from "./git.ts";
import type { GitState } from "./git.ts";
import { SessionCatalog } from "./sessions.ts";
import type { SessionList } from "./sessions.ts";
import { loadImages } from "./clipboard.ts";
import { withDocuments } from "./documents.ts";
import type { Attachments, PdfFile } from "./attachments.ts";
import type { ImageFile } from "./imagesize.ts";
import { Renderer, diffLines, warmRender } from "./render.ts";
import { MediaCache } from "./media.ts";
import { htmlPreview } from "./htmlpreview.ts";
import { nextCatalog, writeCatalog } from "./catalog.ts";
import { presentTool, prettyArgs } from "./tools.ts";
import { findInItems } from "./find.ts";
import type { FindResult } from "./find.ts";
import { AgentError } from "./providers/types.ts";
import { LimitKeeper, RESUME_TEXT, type UsageLimits, type LimitStop } from "./limits.ts";
import { selectionOf, switchBetween, historySwitches, type Selection } from "./modelswitch.ts";
import { MIN_ROOM, budget, coverage, envelope, hasHandoff, historical, room, selectHistory, stripHandoff, tokenCap, type Segment, type Segments } from "./portable.ts";
import { savePlanToWorkspace, downloadPlan } from "./proposedplan.ts";
import { Checkpoints, type CheckpointsState, type FileChange, type Snap } from "./checkpoints.ts";
import { SecretBroker, type SecretEntryAnswer, type VaultId } from "./secrets.ts";
import { setSecretBrokerEnv } from "./providers/env.ts";
import { SpecReviews, changeRequest, reviewMarker, type ReviewComment, type ReviewMarker, type SpecReview } from "./specreview.ts";
import type {
  ProviderAdapter, AdapterHost, NormalizedEvent, EventOf, Capabilities, Ask, AskAnswer, ModelInfo, PermissionChoice, Question, AgentModel, ForkPoint,
  BackgroundTask,
} from "./providers/types.ts";

export type { ModelInfo, Capabilities };

export const MAX_SNAPSHOT_ITEMS = 200;
const MAX_SNAPSHOT_BYTES = 6 * 1024 * 1024;
const SEND_REPLY_WAIT_MS = 1500;
const STARTUP_DIALOG_HINT_MS = Number(process.env.HERDR_CHAT_STARTUP_HINT_MS ?? "10000") || 10_000;
const STARTUP_TIMEOUT_MS = 45_000;
const COMMAND_HINT_MS = Number(process.env.HERDR_CHAT_COMMAND_HINT_MS ?? "10000") || 10_000;
// A chat host's own command line (bin/herdr-chat-host or its .mjs, or host/main.ts/.js run by node): not a TUI.
const CHAT_HOST = /herdr-chat-(host|subagent)(\.mjs)?$|host[\\/]main\.[jt]s$/;

export type Phase = "starting" | "idle" | "working" | "compacting" | "handoff" | "conflict" | "exited" | "error";
/** The session is in the agent's TUI: `argv` runs it, `terminal` is the TUI's terminal once the client reports it. */
export type Handoff = { argv: string[]; terminal: string | null; since: number };
/** Another live writer has the session: a chat's host (`chat`, `terminal`), or an agent process outside any chat (`chat: null`). */
export type Conflict = { chat: string | null; terminal: string | null; pid: number | null };
export type ExtensionDialog = {
  id: string; method: "select" | "confirm" | "input" | "editor"; title: string;
  message?: string; options?: string[]; placeholder?: string; prefill?: string; timeoutAt?: number;
};
export type PermissionDialog = {
  id: string; method: "permission"; title: string; message?: string;
  tool?: { name: string; title: string; detail?: ToolDetail; args?: string };
  choices: PermissionChoice[]; timeoutAt?: number;
};
export type QuestionsDialog = { id: string; method: "questions"; title: string; questions: Question[]; review?: SpecReview; timeoutAt?: number };
export type Dialog = ExtensionDialog | PermissionDialog | QuestionsDialog;

const REVIEW_TITLE = { spec: "Spec review", plan: "Plan review", amend: "Spec amendment review" };

const diffLinesOf = (diff: string, path: string) => {
  const r = diffLines(diff, path);
  return { diffLines: r.lines, added: r.added, removed: r.removed };
};
// QuickJS has no Intl. Capture the host locale once, but format each date in the viewer's time zone.
function calendarFormat() {
  const pattern = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(undefined, options)
    .formatToParts(new Date(2026, 1, 3)).map(p => p.type === "literal" ? p.value : "{" + p.type + "}").join("");
  const months = new Intl.DateTimeFormat(undefined, { month: "long", day: "numeric" });
  return {
    decimal: new Intl.NumberFormat().formatToParts(1.2).find(part => part.type === "decimal")?.value ?? ".",
    hour12: !!new Intl.DateTimeFormat(undefined, { hour: "numeric" }).resolvedOptions().hour12,
    short: pattern({ month: "numeric", day: "numeric" }),
    full: pattern({ month: "numeric", day: "numeric", year: "numeric" }),
    long: pattern({ month: "long", day: "numeric", year: "numeric" }),
    months: Array.from({ length: 12 }, (_, m) => months.formatToParts(new Date(2026, m, 1)).find(p => p.type === "month")?.value),
  };
}

export type ChatState = {
  calendar?: ReturnType<typeof calendarFormat>;
  startingPhase?: import("./providers/types.ts").StartingPhase | null;
  phase: Phase;
  error: string | null;
  cwd: string;
  activeCwd: string;
  sessionFile: string | null;
  sessionName: string | null;
  agentVersion: string | null;
  model: ModelInfo | null;
  tier?: string | null;
  suggestion?: string;
  thinking: string | null;
  /** The agent's current plan (Timeline.plan), shown above the composer; null: none. */
  plan: Plan | null;
  usage: { contextTokens: number | null; compactAt?: number; autoCompactThreshold?: number; inputTokens?: number; cachedInputTokens?: number; outputTokens?: number; contextWindow: number | null; percent: number | null; cost: number | null } | null;
  queue: Queue;
  dialog: Dialog | null;
  dialogsPending: number;
  statuses: { key: string; spans: Span[] }[];
  widgets: { key: string; placement: "aboveEditor" | "belowEditor"; lines: Span[][] }[];
  title: string | null;
  editorText: string | null;
  commands: Command[];
  provider: string;
  providerName: string;
  capabilities: Capabilities;
  permissionMode: string | null;
  handoff: Handoff | null;
  conflict: Conflict | null;
  /** The branch of the folder (git.ts); null outside a repo. */
  git: GitState | null;
  /** What the agent has running in the background (protocol v3.8); [] none. */
  background: WireBackgroundTask[];
  foreground?: Record<string, string>;
  fallback?: { from: string; to: string; reason?: string } | null;
  mcpIssues?: { server: string; status: string }[];
  /** The account's usage-limit windows (limits.ts); null: the agent reports none. */
  limits: UsageLimits | null;
  /** The last run stopped on a usage limit, and what happens at the reset. */
  limitStop: LimitStop | null;
  /**
   * The agent is starting on a session whose history isn't in the timeline yet. A client
   * that already shows the conversation (a restarted host) keeps it until this clears.
   */
  historyPending: boolean;
  /** Whether a rewind can put the files back (checkpoints.ts); `reason` says why not. */
  checkpoints: CheckpointsState;
};

/** A background task as the wire carries it: `item` is the tool card that started it. */
export type WireBackgroundTask = Omit<BackgroundTask, "callId"> & { item?: string };

const URGENT = new Set<keyof ChatState>(["phase", "dialog", "dialogsPending", "queue", "error", "editorText", "handoff", "conflict", "limitStop"]);

/**
 * The two lanes above the composer. Steering is the agent's queue; the
 * follow-ups are the agent's (rare) then the ones the host holds until the run
 * settles. The arrays are aligned with the texts and present when a lane has
 * something: `…Ids` the host's message id (null = not the host's: it can't be
 * removed, moved or edited), `…Removable` whether the host can take it back
 * now, `…From` who sent it (an `hc send` report's `from`, null = the user;
 * present only when some entry has a sender).
 */
export type Queue = {
  steering: string[]; followUp: string[];
  steeringIds?: (string | null)[]; followUpIds?: (string | null)[];
  steeringRemovable?: boolean[]; followUpRemovable?: boolean[];
  freshIds?: string[];
  heldIds?: string[]; editing?: string;
  attachments?: Record<string, string[]>;
  steeringFrom?: (string | null)[]; followUpFrom?: (string | null)[];
};

export type Patch = { state: Partial<ChatState>; upsert: WireItem[]; remove: string[] };
export type Sink = {
  patch(p: Patch): void;
  snapshot(): void;
  toast(level: "info" | "warning" | "error", text: string): void;
  bye(reason: string): void;
};

export type ChatOptions = {
  chat: string;
  cwd: string;
  session: string | null;
  adapter: ProviderAdapter;
  terminal: string | null;
  /** Where images from tool results and user messages are saved (<stateDir>/images/<chat>). */
  imageDir?: string | null;
  /** The composer's pasted and dropped images (<stateDir>/attachments/<chat>). The folder outlives this host: main.ts removes it once the chat's pane is gone. */
  attachments: Attachments;
  /** The state dir: other chats' registries (take_over) and the hand-off file (<stateDir>/handoff/<chat>.json). */
  stateDir?: string | null;
  /** The `hc` binary that watches the hand-off's terminal. */
  hcCommand?: string;
  /** Hand-off watch: poll interval, and how long to wait for the TUI's terminal before watching processes. */
  handoffPollMs?: number;
  handoffGraceMs?: number;
  /**
   * A process that still writes `session` (the Pi TUI a chat took over:
   * --after-pid). While it lives, the session is in conflict; main.ts waits
   * for it to exit before the first start.
   */
  afterPid?: number | null;
  log: (msg: string) => void;
  /** The earlier agents' parts of this chat (portable.ts); null: the chat can't switch agents. */
  segments?: Segments | null;
  /** The initial model ("provider/id") and thinking level picked before start; applied once before phase leaves "starting". */
  startModel?: string | null;
  startThinking?: string | null;
  /** Model catalog scope from the agent's `envCommand`, or null for the unscoped catalog file. */
  catalogScope?: string | null;
  onFreshSession?: () => void;
  onSwitchAgent?: (provider: string) => void;
  onSessionFile?: (file: string | null) => void;
  onVersion?: (v: string | null) => void;
  onShutdown?: () => void;
};

/**
 * A message the host sent that its echo hasn't confirmed yet. `item`: its user
 * item, shown at send time (a queued one shows in the queue until delivered).
 * `text` and `images` (paths) are what was sent, for taking a queued one back.
 */
type Sent = { promoted?: boolean; steer?: boolean; source: UserSource; from?: string; item?: string; text: string; images: string[] };
/** A follow-up the host holds until the run settles. */
type Held = { freshSession?: boolean; editing?: boolean; id: string; text: string; images: string[]; from?: string };
const NO_QUEUE: EventOf<"queue_changed"> = { type: "queue_changed", steering: [], followUp: [] };
/** Unconfirmed messages kept: one whose echo never comes (aborted before its turn started) is dropped after this many newer ones. */
const MAX_UNCONFIRMED = 100;
/** Files and outside edits a rewind's confirmation lists by name, at most. */
const REWIND_LIST = 30;

type Rec = Record<string, any>;

function segmentSelection(s: Segment): Selection {
  return { ...(s.model ?? { model: "", name: s.name, thinking: null }), agent: s.provider, agentName: s.name };
}

function oneLine(text: string): string {
  const s = text.replace(/\s+/g, " ").trim();
  return s.length > 60 ? `${s.slice(0, 59)}…` : s;
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export class Chat {
  opts: ChatOptions;
  adapter: ProviderAdapter;
  state: ChatState;
  timeline: Timeline;
  render: Renderer;
  private warm: Promise<unknown> = Promise.resolve();
  sinks: Sink[] = [];

  private dirtyState = new Set<keyof ChatState>();
  private flushTimer: NodeJS.Timeout | null = null;
  private urgentQueued = false;

  private dialogs: Dialog[] = [];
  private dialogRun = new Map<string, number>(); // dialog id -> the run it opened in
  private dialogTimers = new Map<string, NodeJS.Timeout>();
  private statusMap = new Map<string, Span[]>();
  private widgetMap = new Map<string, { placement: "aboveEditor" | "belowEditor"; lines: Span[][] }>();

  private runActive = false;
  private watched = false;
  private unread = false;
  private runAborted = false;
  private abortSeq = 0;
  private expectRun = 0;
  private autonomousNotice: string | null = null;
  private autonomousCause: string | null = null;
  private activity = 0;
  /** By the host's message id (the adapters put it on the echo as `clientId`). */
  private unconfirmed = new Map<string, Sent>();
  /** The agent's last queue (`queue_changed`). */
  private agentQueue: EventOf<"queue_changed"> = NO_QUEUE;
  /** Follow-ups the host holds: the next goes as a prompt when the run settles, one per run. */
  private held: Held[] = [];
  private heldSending = false;
  private retryNotice: string | null = null;
  private compactionNotice: string | null = null;
  private onceRun = new Map<string, number>(); // notice key -> the run it was shown in
  private runSeq = 0;
  private lastRunError: string | null = null;
  private stopping = false;
  private ready: Promise<void> = Promise.resolve();
  private readyResolve: (() => void) | null = null;
  private startupTimers: NodeJS.Timeout[] = [];
  private commandHint: NodeJS.Timeout | null = null;
  private statsBusy = false;
  private statsAgain = false;
  private lockedFile: string | null = null;
  private sessionId: string | null = null;
  private files: FileIndex;
  private git: GitWatch;
  private catalog: SessionCatalog;
  private generation = 0;
  private limitKeeper: LimitKeeper;
  /** What the last run started with: the next user message's divider measures from it (modelswitch.ts). */
  private lastSelection: Selection | null = null;
  /** The items that came from earlier agents' segments: not this agent's part of the chat. */
  private frozenIds = new Set<string>();
  /** The folder's snapshot before each run (checkpoints.ts), for rewinds. */
  checkpoints: Checkpoints;
  secrets: SecretBroker;
  private specReviews: SpecReviews;
  private reviewMarkers = new Map<string, ReviewMarker>(); // dialog id -> what it reviews
  private initialModel: string | null;
  private initialThinking: string | null;

  constructor(opts: ChatOptions) {
    this.opts = opts;
    this.adapter = opts.adapter;
    this.initialModel = opts.startModel ?? null;
    this.initialThinking = opts.startThinking ?? null;
    this.timeline = this.newTimeline();
    const media = opts.stateDir ? new MediaCache(join(opts.stateDir, "media"), opts.cwd, opts.log) : null;
    this.render = new Renderer(opts.imageDir ?? null, (id) => this.timeline.rawOutput.get(id), opts.log, media);
    this.render.onMedia = (id) => {
      this.timeline.touch(id);
      this.schedule();
    };
    this.files = new FileIndex(opts.cwd);
    this.catalog = new SessionCatalog(opts.adapter.sessions, opts.cwd, () => this.state.sessionFile);
    this.state = {
      calendar: calendarFormat(), phase: "starting", error: null, cwd: opts.cwd, activeCwd: opts.cwd, sessionFile: opts.session, sessionName: null, agentVersion: null,
      model: null, thinking: null, plan: null, usage: null, queue: { steering: [], followUp: [] }, dialog: null, dialogsPending: 0,
      statuses: [], widgets: [], title: null, editorText: null, commands: [],
      provider: this.adapter.id, providerName: this.adapter.name, capabilities: structuredClone(this.adapter.capabilities), permissionMode: null,
      // Until start() knows the session: a client may connect before it runs (main.ts listens first).
      handoff: null, conflict: null, git: null, background: [], limits: null, limitStop: null, historyPending: true,
      checkpoints: { available: false, reason: null },
    };
    this.checkpoints = new Checkpoints({ cwd: opts.cwd, chat: opts.chat, stateDir: opts.stateDir ?? null, log: opts.log });
    this.limitKeeper = new LimitKeeper({
      set: (patch) => this.set(patch),
      resume: () => void this.send({ text: RESUME_TEXT }).catch((e) => this.notice("error", `Could not resume: ${errText(e)}`)),
      attention: (state, msg) => this.terminalState(state, msg),
      log: opts.log,
    });
    this.state.commands = this.menu();
    this.git = new GitWatch(opts.cwd, (git) => this.set({ git }), opts.log);
    this.secrets = new SecretBroker({
      chat: opts.chat,
      stateDir: opts.stateDir ?? null,
      log: opts.log,
      onIncoming: (req, vars, leased) => {
        const added = this.timeline.addSecretRequest({
          requestId: req.id,
          vault: req.vault,
          vaultLabel: req.vaultLabel,
          vaultServer: req.vaultServer,
          label: req.label,
          reason: req.reason,
          ...(req.url ? { url: req.url } : {}),
          vars,
          command: req.command,
          state: leased ? "saved" : "pending",
          ...(leased ? { source: "lease", leased: true } : {}),
        });
        this.flush();
        if (!leased) this.terminalState("blocked", `Secret requested: ${req.label}`);
        return added.id;
      },
    });
    this.secrets.start();
    this.specReviews = new SpecReviews({ stateDir: opts.stateDir ?? null, log: opts.log });
    setSecretBrokerEnv(this.secrets.sockPath, this.secrets.token);
  }

  /** The agent's own commands, from the last `commands()`. */
  private agentCommands: unknown = [];

  /** The slash menu: the built-ins this provider supports, then the agent's commands. */
  private menu(): Command[] {
    const a = this.adapter;
    const builtin = builtins({
      name: a.name, capabilities: this.state.capabilities, tuiCommands: a.tuiCommands?.() ?? [],
      utility: (n) => a.utilityCommand?.(n) ?? null,
      tuiInput: (n) => a.tuiInput?.(n) ?? null,
    });
    return mergeCommands(builtin, this.agentCommands);
  }

  /** The agent's display name, for messages ("Pi", "Claude Code"). */
  private get agent(): string {
    return this.adapter.name;
  }

  private newTimeline(): Timeline {
    const dir = this.opts.imageDir;
    if (!dir) return new Timeline(this.opts.cwd, null, this.adapter.tools);
    const EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/jpg": "jpg", "image/gif": "gif", "image/webp": "webp" };
    return new Timeline(this.opts.cwd, ({ itemId, n, bytes, mimeType }) => {
      const ext = EXT[mimeType.toLowerCase()];
      if (!ext) return null;
      try {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        const path = join(dir, `${itemId}-${n}.${ext}`);
        writeFileSync(path, bytes, { mode: 0o600 });
        return path;
      } catch (e) {
        this.opts.log(`could not save an image: ${errText(e)}`);
        return null;
      }
    }, this.adapter.tools);
  }

  // ---------------------------------------------------------------- publishing

  private set(patch: Partial<ChatState>): void {
    if (patch.phase && patch.phase !== "starting" && this.state.startingPhase) patch.startingPhase = null;
    for (const k of Object.keys(patch) as (keyof ChatState)[]) {
      const v = patch[k];
      if (JSON.stringify(this.state[k]) === JSON.stringify(v)) continue;
      (this.state as Record<string, unknown>)[k] = v;
      this.dirtyState.add(k);
      if (URGENT.has(k)) this.urgent();
    }
    this.schedule();
  }

  /** Something in the timeline changed: flush within 50 ms. */
  schedule(): void {
    if (this.flushTimer || this.urgentQueued) return;
    this.flushTimer = setTimeout(() => this.flush(), 50);
  }

  private urgent(): void {
    if (this.urgentQueued) return;
    this.urgentQueued = true;
    setImmediate(() => this.flush());
  }

  flush(): void {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    this.urgentQueued = false;
    if (this.timeline.planChanged) {
      this.timeline.planChanged = false;
      this.state.plan = this.timeline.plan;
      this.dirtyState.add("plan");
    }
    if (!this.dirtyState.size && !this.timeline.dirty.size && !this.timeline.removed.size) return;
    const state: Partial<ChatState> = {};
    for (const k of this.dirtyState) (state as Record<string, unknown>)[k] = this.state[k];
    this.dirtyState.clear();
    const upsert: Item[] = [];
    for (const it of this.timeline.items) if (this.timeline.dirty.has(it.id)) upsert.push(it);
    for (const it of upsert) this.render.prepare(it);
    const remove = [...this.timeline.removed];
    this.timeline.dirty.clear();
    this.timeline.removed.clear();
    const p = { state, upsert: upsert.map(toWire), remove };
    for (const s of this.sinks) s.patch(p);
  }

  snapshotData(): { state: ChatState; items: WireItem[]; hasOlder: boolean } {
    const all = this.timeline.items;
    let items = all.slice(-MAX_SNAPSHOT_ITEMS);
    for (const it of items) this.render.prepare(it);
    let bytes = 0;
    let start = items.length;
    while (start > 0) {
      const b = JSON.stringify(items[start - 1]).length;
      if (bytes + b > MAX_SNAPSHOT_BYTES && start < items.length) break;
      bytes += b;
      start--;
    }
    items = items.slice(start);
    // The timeline's plan: `state.plan` catches up at the next flush.
    return { state: structuredClone({ ...this.state, plan: this.timeline.plan }), items: items.map(toWire), hasOlder: items.length < all.length };
  }

  /**
   * Replace the whole timeline (new session, switch, resume). `state`: changes that go out in
   * the same snapshot (the end of historyPending must not arrive before the history).
   */
  private replaceTimeline(t: Timeline, state: Partial<ChatState> = {}): void {
    this.flush();
    const old = this.timeline;
    historySwitches(t.items);
    this.lastSelection = selectionOf(this.state);
    this.markCheckpoints(t);
    this.timeline = t;
    Object.assign(this.state, state);
    t.dirty.clear();
    t.planChanged = false;
    this.state.plan = t.plan;
    this.dirtyState.clear();
    for (const s of this.sinks) s.snapshot();
    // The old items' image files are no longer referenced.
    const files = (it: Item) => (it.kind === "tool" || it.kind === "user" ? it.imageFiles ?? [] : []).map((f) => f.path);
    const keep = new Set(t.items.flatMap(files));
    for (const p of old.items.flatMap(files)) if (!keep.has(p)) rmSync(p, { force: true });
  }

  private toast(level: "info" | "warning" | "error", text: string): void {
    for (const s of this.sinks) s.toast(level, text);
  }

  notice(level: NoticeItem["level"], text: string, source: NoticeItem["source"] = "host"): string {
    const n = this.timeline.addNotice(level, source, text);
    if (level === "error") this.urgent();
    this.schedule();
    return n.id;
  }

  // ---------------------------------------------------------------- agent lifecycle

  /** The adapter's view of this chat, bound to one start: events from an older process are dropped. */
  private hostFor(gen: number): AdapterHost {
    const chat = this;
    return {
      starting: (startingPhase) => {
        if (gen === chat.generation && chat.state.phase === "starting") chat.set({ startingPhase });
      },
      emit: (ev) => {
        if (gen === chat.generation) chat.onEvent(ev);
      },
      log: (msg) => chat.opts.log(msg),
      get canCompactCopy() {
        return gen === chat.generation && chat.state.phase === "idle" && !chat.busy && !chat.expectRun && !chat.held.length &&
          !chat.dialogs.length && !chat.state.background.length && !chat.state.queue.steering.length && !chat.state.queue.followUp.length;
      },
      get running() {
        return chat.runActive;
      },
      get working() {
        return chat.state.phase === "working";
      },
    };
  }

  /**
   * Starts the agent on `sessionFile`, unless another live writer has it
   * (phase "conflict"). `agentGuard: false` skips the agent's own guard: after
   * a hand-off the holder is the chat's own TUI on its way out.
   */
  start(sessionFile: string | null = this.state.sessionFile, opts: { agentGuard?: boolean } = {}): void {
    const gen = ++this.generation;
    if (sessionFile !== this.state.sessionFile || !sessionFile) this.followFolder(this.opts.cwd);
    this.git.refresh();
    this.stopping = false;
    this.runActive = false;
    this.expectRun = 0;
    this.set({ background: [], foreground: {}, fallback: null, mcpIssues: [] });
    this.ready = new Promise((r) => (this.readyResolve = r));
    if (sessionFile) sessionFile = this.adapter.resolveSession?.(sessionFile) ?? sessionFile;
    const conflict = sessionFile ? this.findConflict(sessionFile, opts.agentGuard !== false) : null;
    if (conflict) {
      this.enterConflict(sessionFile!, conflict);
      return;
    }
    this.set({ phase: "starting", startingPhase: sessionFile ? "resume" : null, error: null, sessionFile, conflict: null, historyPending: sessionFile !== null });
    this.warm = warmRender().catch((e) => this.opts.log(`render warm-up failed: ${errText(e)}`)); // while the agent starts
    void this.boot(gen, sessionFile);
  }

  // ---------------------------------------------------------------- one writer per session

  /**
   * Another live host holding the session lock: its pid runs, with the start time the lock
   * recorded (a host that died leaves its lock; its pid may go to another process). One of this
   * same chat counts too: a chat has one host (claim.ts), so a live one that isn't this process is
   * a second writer, a host from before the claim (the mod's orphan sweep ends it). Such a host's
   * lock records no start time: its pid must still run this chat's host (its command line).
   */
  private lockHolder(file: string): Conflict | null {
    const l = readLock(file);
    if (!l || !Number.isInteger(l.pid) || l.pid === process.pid || !processRuns(l.pid, l.stamp)) return null;
    if (l.chat === this.opts.chat && !l.stamp && !servesChat(l.pid, this.opts.chat)) return null;
    return { chat: l.chat ?? null, terminal: l.terminal ?? null, pid: l.pid };
  }

  private findConflict(file: string, agentGuard: boolean): Conflict | null {
    const host = this.lockHolder(file);
    if (host) return host;
    if (!agentGuard) return null;
    const tui = this.opts.afterPid;
    if (tui && tui !== process.pid && file === this.opts.session && pidAlive(tui)) return { chat: null, terminal: null, pid: tui };
    const agent = this.adapter.sessionHolder?.(file);
    return agent ? { chat: null, terminal: null, pid: agent.pid } : null;
  }

  private enterConflict(file: string, c: Conflict, why?: string): void {
    for (const t of this.startupTimers) clearTimeout(t);
    this.releaseLock();
    if (file !== this.state.sessionFile && this.timeline.items.length) this.replaceTimeline(this.newTimeline());
    const again = this.state.phase === "conflict" && JSON.stringify(this.state.conflict) === JSON.stringify(c);
    this.set({ phase: "conflict", conflict: c, sessionFile: file, error: null, handoff: null, historyPending: false });
    this.dropQueue();
    if (!again) this.notice("warning", `${why ? why + "\n" : ""}${this.conflictText(c)} ${this.conflictWayOut(c)}`);
    this.terminalState("idle");
    this.opts.onSessionFile?.(file);
    this.readyResolve?.();
  }

  private conflictText(c: Conflict): string {
    if (c.chat === this.opts.chat) return `This session is open in a second host of this chat (pid ${c.pid}), one started before herdr-chat kept one host per chat.`;
    if (c.chat) return `This session is open in another chat${c.terminal ? ` (terminal ${c.terminal})` : ""}.`;
    return `This session is open in ${this.agent} outside a chat${c.pid ? ` (pid ${c.pid})` : ""}.`;
  }

  private conflictWayOut(c: Conflict): string {
    if (c.chat === this.opts.chat) return "The chat ends that host within a minute; then use resume.";
    return c.chat ? "Go to that chat, or use take_over to move it here." : "Quit it there, then use resume.";
  }

  /** take_over: close the other chat's host (through its registry), then open the session here. */
  async takeOver(): Promise<void> {
    const file = this.state.sessionFile;
    if (this.state.phase !== "conflict" || !file) throw new Error("Nothing to take over: no other chat has this session.");
    const c = this.lockHolder(file) ?? this.state.conflict;
    if (c?.pid && pidAlive(c.pid)) {
      if (!c.chat) throw new Error(`${this.conflictText(c)} Quit it there, then use resume.`);
      await this.closeOtherChat(c);
    }
    this.set({ conflict: null });
    this.start(file);
    await this.whenReady(30_000);
    const phase = this.state.phase as Phase; // start() changed it
    if (phase === "conflict" && this.state.conflict) throw new Error(this.conflictText(this.state.conflict));
    if (phase === "error") throw new Error(this.state.error ?? `${this.agent} failed to start`);
  }

  private async closeOtherChat(c: Conflict): Promise<void> {
    const where = c.terminal ? `terminal ${c.terminal}` : c.chat;
    const reg = this.opts.stateDir && c.chat ? readRegistry(this.opts.stateDir, c.chat) : null;
    if (!reg?.port || reg.pid !== c.pid) throw new Error(`Can't reach the other chat (${where}). Close it there, then use resume.`);
    const client = await ChatClient.connect(reg.port, reg.token, "host", 5000);
    try {
      await client.req("shutdown", {}, 5000);
    } finally {
      client.close();
    }
    const t0 = Date.now();
    while (pidAlive(c.pid!)) {
      if (Date.now() - t0 > 15_000) throw new Error(`The other chat (${where}) did not close. Close it there, then use resume.`);
      await new Promise((r) => setTimeout(r, 100));
    }
    this.opts.log(`took the session over from chat ${c.chat} (pid ${c.pid})`);
  }

  private stalledPrefixes(): string[] {
    return ["An extension is waiting", `${this.agent} did not answer`];
  }

  private bootedAt = Date.now();

  private async boot(gen: number, sessionFile: string | null): Promise<void> {
    const startupIndex = this.timeline.items.length;
    for (const t of this.startupTimers) clearTimeout(t);
    this.startupTimers = [
      setTimeout(() => {
        if (gen !== this.generation || this.state.phase !== "starting") return;
        const d = this.dialogs[0];
        if (d) {
          const msg = `An extension is waiting for input during startup, which ${this.agent} RPC can't deliver: "${d.title}". Disable that extension or answer it in the TUI${d.timeoutAt ? ` (${this.agent} will resolve it itself when its timeout runs out)` : ""}.`;
          this.set({ error: msg });
          this.notice("warning", msg);
        } else {
          this.notice("warning", `${this.agent} is taking a long time to start.`);
        }
      }, STARTUP_DIALOG_HINT_MS),
      setTimeout(() => {
        if (gen !== this.generation || this.state.phase !== "starting") return;
        if (this.dialogs.length) return; // the hint already explains it; keep waiting
        const msg = `${this.agent} did not answer within 45 s of starting.`;
        this.set({ error: msg });
        this.notice("error", msg);
      }, STARTUP_TIMEOUT_MS),
    ];
    let info: Awaited<ReturnType<ProviderAdapter["start"]>>;
    try {
      info = await this.adapter.start(sessionFile, this.hostFor(gen));
    } catch (e) {
      if (gen !== this.generation) return;
      if (e instanceof AgentError && e.sessionBusy && sessionFile) {
        // The agent's own guard refused a second writer (Codex "active writer").
        // Taking over a TUI that just quit (Continue as chat): its agent may hold
        // the session a while longer (Codex's daemon: up to a minute), so try again.
        if (this.opts.afterPid && sessionFile === this.opts.session && Date.now() - this.bootedAt < 90_000) {
          await this.stopAgent();
          this.opts.log(`session busy after the TUI quit: trying again in 5 s`);
          setTimeout(() => { if (gen === this.generation) this.start(sessionFile); }, 5000).unref();
          return;
        }
        await this.stopAgent();
        this.enterConflict(sessionFile, this.lockHolder(sessionFile) ?? { chat: null, terminal: null, pid: null }, errText(e));
        return;
      }
      if (this.adapter.alive) this.fatal(`${this.agent} failed to start: ${errText(e)}`);
      return;
    }
    if (gen !== this.generation) return;
    await this.warm; // history and live items are rendered from here on
    if (gen !== this.generation) return;
    for (const it of this.timeline.items) if (this.render.renderedCold(it)) this.timeline.touch(it.id); // re-sent highlighted
    for (const t of this.startupTimers) clearTimeout(t);
    if (this.stalledPrefixes().some((p) => this.state.error?.startsWith(p))) this.set({ error: null });
    // A startup dialog with a timeout: the agent resolved it itself, which is how it got past startup.
    for (const d of this.dialogs.filter((d) => d.timeoutAt !== undefined)) this.removeDialog(d.id);
    this.refreshCommands();
    this.refreshStats();
    // Stay "starting" until the history is in, so a send can't race the timeline swap.
    if (sessionFile !== null || info.hasHistory) {
      try {
        const events = await this.adapter.history();
        if (gen !== this.generation) return;
        this.loadHistory(events, startupIndex);
      } catch (e) {
        if (gen !== this.generation) return;
        // What a client kept from before is no longer this timeline: it takes this one.
        this.replaceTimeline(this.timeline, { historyPending: false });
        this.notice("warning", `Could not load the session history: ${errText(e)}`);
      }
    } else if (this.opts.segments?.active) this.loadHistory([], startupIndex);
    else if (this.state.historyPending) this.set({ historyPending: false });
    if (info.streaming && !this.runActive) {
      this.runActive = true;
      this.adapter.watchRun?.();
    }
    const startModel = this.initialModel;
    const startThinking = this.initialThinking;
    this.initialModel = null;
    this.initialThinking = null;
    if (startModel) {
      const slash = startModel.indexOf("/");
      if (slash > 0) await this.setModel(startModel.slice(0, slash), startModel.slice(slash + 1)).catch((e) => this.opts.log(`--model ${startModel}: ${errText(e)}`));
      if (gen !== this.generation) return;
    }
    if (startThinking) {
      await this.setThinking(startThinking).catch((e) => this.opts.log(`--thinking ${startThinking}: ${errText(e)}`));
      if (gen !== this.generation) return;
    }
    if (this.state.phase === "starting") this.set({ phase: this.runActive || info.streaming ? "working" : "idle" });
    const resume = this.adapter.takeContinuation?.();
    if (resume && this.state.phase === "idle" && !this.busy && !this.dialogs.length && !this.held.length) {
      this.notice("info", "Continuing the interrupted turn after a host restart.");
      void this.send({ text: resume, source: "external" }).catch(e => this.notice("error", errText(e)));
    }
    this.readyResolve?.();
    void this.checkpoints.probe().then((c) => {
      if (gen !== this.generation) return;
      this.set({ checkpoints: c });
      // What the files are when the chat opens: edits from here to the next run are the person's.
      if (c.available && !this.runActive) void this.checkpoints.capture("end");
    });
  }

  /** History's user messages with their skills split off, as live ones are, and without a handoff's envelope. */
  private historyWithSkills(events: NormalizedEvent[]): NormalizedEvent[] {
    return events.map((ev) => (ev.type === "user_message" ? { ...ev, ...this.withSkills(stripHandoff(ev.text), ev.skills) } : ev));
  }

  /**
   * A chat that moved between agents: the earlier agents' segments, then this agent's own part of its
   * history (what its session held before it joined, or before it left last time, is in the segments).
   */
  private withSegments(t: Timeline): void {
    this.frozenIds.clear();
    const seg = this.opts.segments;
    const d = seg?.data;
    if (!seg || !d?.segments.length) return;
    const users = t.items.filter((i) => i.kind === "user" && !i.parent);
    if (d.current.skip === null) {
      d.current.skip = users.length;
      seg.save();
    }
    const skip = d.current.skip;
    const cut = skip === 0 ? 0 : users[skip] ? t.items.indexOf(users[skip]!) : t.items.length;
    const own = t.items.slice(cut);
    const head = d.segments.flatMap((s) => structuredClone(s.items));
    const first = own.find((i): i is Item & { kind: "user" } => i.kind === "user" && !i.parent);
    if (first && !d.segments.at(-1)?.boundary) first.modelSwitch = { from: segmentSelection(d.segments.at(-1)!), to: this.agentSelection() };
    t.items = [...head, ...own];
    t.byId = new Map(t.items.map((i) => [i.id, i]));
    for (const it of head) this.frozenIds.add(it.id);
  }

  private agentSelection(): Selection {
    return selectionOf(this.state) ?? { model: "", name: this.agent, thinking: null, agent: this.adapter.id, agentName: this.agent };
  }

  private followFolder(activeCwd: string): void {
    if (activeCwd === this.state.activeCwd) return;
    this.set({ activeCwd, git: null });
    this.git.follow(activeCwd);
  }

  private restoreFolder(events: NormalizedEvent[]): void {
    for (let i = events.length - 1; i >= 0; i--) {
      const event = events[i];
      if (event?.type === "tool_ended" && event.activeCwd) return this.followFolder(event.activeCwd);
    }
    this.followFolder(this.adapter.sessionCwd ?? this.opts.cwd);
  }

  private loadHistory(events: NormalizedEvent[], startupIndex: number): void {
    this.restoreFolder(events);
    const t = this.newTimeline();
    t.load(this.historyWithSkills(events));
    this.withSegments(t);
    // On resume the previous timeline is still visible until replay finishes.
    const keep = this.timeline.items.filter((i, index) => i.kind === "notice" && (index >= startupIndex || i.source === "host"));
    for (const it of keep) {
      t.items.push(it);
      t.byId.set(it.id, it);
    }
    this.replaceTimeline(t, { historyPending: false });
  }

  private setLock(file: string | null): void {
    if (file === this.lockedFile) return;
    if (this.lockedFile) releaseLock(this.lockedFile);
    this.lockedFile = file;
    if (file) {
      const stamp = processStamp(process.pid);
      const other = takeLock(file, { pid: process.pid, chat: this.opts.chat, terminal: this.opts.terminal, startedAt: Date.now(), stamp: stamp === "gone" ? null : stamp });
      if (other) this.notice("warning", `This session is also open in another chat (pid ${other.pid}${other.terminal ? `, terminal ${other.terminal}` : ""}). Two writers can corrupt it.`);
    }
    this.opts.onSessionFile?.(file);
  }

  releaseLock(): void {
    if (this.lockedFile) releaseLock(this.lockedFile);
    this.lockedFile = null;
  }

  private fatal(msg: string): void {
    this.set({ phase: "error", error: msg, historyPending: false });
    this.notice("error", msg);
  }

  private onExit(ev: EventOf<"exited">): void {
    for (const t of this.startupTimers) clearTimeout(t);
    this.clearDialogs(false);
    const wasStarting = this.state.phase === "starting";
    this.runActive = false;
    this.expectRun = 0;
    this.timeline.autonomous = false;
    this.timeline.closeOpen("exited", this.agent);
    this.releaseLock();
    this.readyResolve?.();
    if (this.stopping) {
      this.schedule();
      return;
    }
    const why = ev.spawnError
      ? `Could not start ${this.agent} (${ev.command ?? this.adapter.id}): ${ev.spawnError}`
      : `${this.agent} ${wasStarting ? "failed to start" : "exited"} (${ev.signal ? `signal ${ev.signal}` : `code ${ev.code}`})`;
    const tail = stripAnsi(ev.stderrTail).trim().split("\n").filter(Boolean).slice(-3).join("\n");
    const msg = tail ? `${why}: ${tail}` : why;
    this.opts.log(msg);
    this.set({ phase: wasStarting || ev.spawnError ? "error" : "exited", error: msg, historyPending: false });
    this.dropQueue();
    this.onTerminalState("error", why);
    this.notice("error", `${msg}\nSend a message or use /reload to restart ${this.agent} on this session.`);
  }

  async stopAgent(force = false): Promise<void> {
    if (!this.adapter.alive) return;
    this.stopping = true;
    this.generation++;
    if (force) this.killAgent();
    await this.adapter.dispose();
    if (this.runActive) this.timeline.markStopped(Date.now());
    this.runActive = false;
    this.expectRun = 0;
    this.clearDialogs(false);
    this.timeline.closeOpen("aborted", this.agent);
    this.releaseLock();
    this.dropQueue();
  }

  /** Synchronous last resort (process exit handlers). */
  killAgent(): void {
    this.adapter.kill();
  }

  /** Waits until the agent answered (or exited). */
  whenReady(timeoutMs = 60_000): Promise<void> {
    return Promise.race([this.ready, new Promise<void>((r) => setTimeout(r, timeoutMs))]);
  }

  // ---------------------------------------------------------------- events

  private onEvent(ev: NormalizedEvent): void {
    if (ev.type === "user_message" && hasHandoff(ev.text)) ev = { ...ev, text: stripHandoff(ev.text) };
    switch (ev.type) {
      case "heartbeat":
        this.activity++;
        return;
      case "tier":
        this.set({ tier: ev.tier });
        return;
      case "suggestion":
        this.set({ suggestion: ev.text.trim().slice(0, 4000) });
        return;
      case "run_started":
        if (this.state.suggestion) this.set({ suggestion: "" });
        this.onRunStart();
        return;
      case "run_settled":
        this.settle(ev.aborted);
        this.refreshMedia();
        return;
      case "run_cause":
        this.setCause(ev.text);
        return;
      case "turn_end":
        this.refreshStats();
        this.refreshMedia();
        return;
      case "queue_changed":
        this.agentQueue = ev;
        this.publishQueue();
        return;
      case "user_message":
        if (ev.source || ev.parent) {
          this.timeline.apply({ ...ev, ...this.withSkills(ev.text, ev.skills), source: ev.source ?? "extension" });
          this.schedule();
        } else this.onUserEcho(ev);
        return;
      case "compaction":
        this.onCompaction(ev);
        return;
      case "retry":
        this.onRetry(ev);
        return;
      case "notice": {
        if (ev.once === "run") {
          const key = `${ev.source}:${ev.level}`;
          if (this.onceRun.get(key) === this.runSeq) return;
          this.onceRun.set(key, this.runSeq);
        }
        this.notice(ev.level, ev.text, ev.source);
        return;
      }
      case "ask":
        this.onAsk(ev.ask);
        return;
      case "ask_closed":
        this.removeDialog(ev.id);
        return;
      case "status":
        if (ev.text !== null) this.statusMap.set(ev.key, toSpans(ev.text.replace(/\n/g, " ")));
        else this.statusMap.delete(ev.key);
        this.set({ statuses: [...this.statusMap].map(([k, spans]) => ({ key: k, spans })) });
        return;
      case "widget":
        if (ev.lines) this.widgetMap.set(ev.key, { placement: ev.placement, lines: toSpanLines(ev.lines.slice(0, 200)) });
        else this.widgetMap.delete(ev.key);
        this.set({ widgets: [...this.widgetMap].map(([k, w]) => ({ key: k, ...w })) });
        return;
      case "title":
        this.set({ title: ev.text ? stripAnsi(ev.text) : null });
        return;
      case "editor_text":
        this.set({ editorText: ev.text });
        return;
      case "session": {
        const patch: Partial<ChatState> = {};
        if (ev.id !== undefined) this.sessionId = ev.id;
        if (ev.name !== undefined) patch.sessionName = ev.name;
        if (ev.file !== undefined) patch.sessionFile = ev.file;
        this.set(patch);
        if (ev.file !== undefined) this.setLock(ev.file);
        return;
      }
      case "model":
        this.set({ model: ev.model });
        return;
      case "thinking":
        this.set({ thinking: ev.level });
        return;
      case "permission_mode":
        this.set({ permissionMode: ev.mode });
        return;
      case "capabilities":
        this.set({ capabilities: { ...this.state.capabilities, ...ev.capabilities } });
        this.set({ commands: this.menu() });
        return;
      case "version":
        this.set({ agentVersion: ev.version });
        this.opts.onVersion?.(ev.version);
        return;
      case "exited":
        this.set({ background: [], foreground: {}, mcpIssues: [] });
        this.onExit(ev);
        return;
      case "foreground": {
        const foreground = { ...this.state.foreground };
        if (ev.task) foreground[ev.callId] = ev.task;
        else delete foreground[ev.callId];
        this.set({ foreground });
        return;
      }
      case "fallback":
        this.set({ fallback: { from: ev.from, to: ev.to, reason: ev.reason } });
        return;
      case "mcp_issue": {
        const issues = (this.state.mcpIssues ?? []).filter(x => x.server !== ev.server);
        if (ev.status) issues.push({ server: ev.server, status: ev.status });
        this.set({ mcpIssues: issues });
        return;
      }
      case "task_finished": {
        if (ev.callId && this.state.foreground?.[ev.callId] === ev.task) {
          const foreground = { ...this.state.foreground };
          delete foreground[ev.callId];
          this.set({ foreground });
        }
        this.timeline.apply(ev);
        this.schedule();
        return;
      }
      case "background":
        this.set({ background: ev.tasks.map(({ callId, ...t }) => {
          const item = callId ? this.timeline.toolsByCall.get(callId) : undefined;
          const it = item ? this.timeline.get(item) : undefined;
          const command = t.command ?? (it?.kind === "tool" && it.detail.type === "bash" ? it.detail.command : undefined);
          return { ...t, ...(item ? { item } : {}), ...(command ? { command } : {}) };
        }) });
        return;
      case "usage_limits":
        this.limitKeeper.update(ev.windows);
        return;
      case "limit_reached":
        this.limitKeeper.limitReached(ev.resetAt);
        return;
    }
    if (ev.type === "tool_ended" && ev.activeCwd) this.followFolder(ev.activeCwd);
    if (this.timeline.apply(ev)) {
      if (ev.type === "assistant_end" && ev.stopReason === "error") this.lastRunError = ev.error ?? "error";
      // Any tool may have written an image an answer shows (an edit, a script's plot).
      if (ev.type === "tool_ended") this.refreshMedia();
      this.schedule();
    }
  }

  /** An answer's images that are local files rewritten under the same path (or there now): read again (T3 Code's workspace mutation id). */
  private refreshMedia(): void {
    for (const id of this.render.refreshMedia()) this.timeline.touch(id);
    this.schedule();
  }

  /** The failed images of answer `ids` (every answer when omitted) fetched again, past their wait: the answers retried. */
  retryMedia(ids?: string[]): string[] {
    const out = this.render.retryMedia(ids);
    for (const id of out) this.timeline.touch(id);
    if (out.length) this.schedule();
    return out;
  }

  /** The lanes: the agent's queue, then the follow-ups the host holds, with each one's id, sender and whether it can be taken back. */
  private publishQueue(): void {
    const ev = this.agentQueue;
    const steering = ev.steering;
    const followUp = [...ev.followUp, ...this.held.map((h) => h.text)];
    if (!steering.length && !followUp.length) {
      this.set({ queue: { steering: [], followUp: [] } });
      return;
    }
    const steeringIds = steering.map((_, i) => ev.steeringIds?.[i] ?? null);
    const followUpIds = [...ev.followUp.map((_, i) => ev.followUpIds?.[i] ?? null), ...this.held.map((h) => h.id)];
    const fromOf = (id: string | null): string | null => (id && (this.unconfirmed.get(id)?.from ?? this.held.find((h) => h.id === id)?.from)) || null;
    const q: Queue = {
      steering, followUp, steeringIds, followUpIds,
      steeringRemovable: steeringIds.map((id) => this.removable(id)), followUpRemovable: followUpIds.map((id) => this.removable(id)),
    };
    for (const id of [...steeringIds, ...followUpIds]) {
      if (!id) continue;
      const paths = this.unconfirmed.get(id)?.images ?? this.held.find(h => h.id === id)?.images;
      if (paths?.length) (q.attachments ??= {})[id] = paths;
    }
    if (this.held.length) q.heldIds = this.held.map(h => h.id);
    const fresh = this.held.filter(h => h.freshSession).map(h => h.id);
    if (fresh.length) q.freshIds = fresh;
    const editing = this.held.find(h => h.editing);
    if (editing) q.editing = editing.id;
    const steeringFrom = steeringIds.map(fromOf);
    const followUpFrom = followUpIds.map(fromOf);
    if ([...steeringFrom, ...followUpFrom].some(Boolean)) Object.assign(q, { steeringFrom, followUpFrom });
    this.set({ queue: q });
  }

  /** The host can take this queued message back now: one it holds, or the agent's where the agent allows it. */
  private removable(id: string | null): boolean {
    if (!id) return false;
    if (this.held.some((h) => h.id === id)) return true;
    return this.unconfirmed.has(id) && this.adapter.alive && (this.adapter.canRemoveQueued?.(id) ?? false);
  }

  /** The agent's queue is gone (it exited, or another writer has the session); held follow-ups go back to the composer. */
  private dropQueue(): void {
    this.agentQueue = NO_QUEUE;
    this.returnHeld();
    this.publishQueue();
  }

  /** The held follow-ups go back to the composer, unsent: the run was stopped or failed, or the agent went away. */
  private returnHeld(): void {
    if (!this.held.length) return;
    const texts = this.held.map((h) => h.text);
    this.held = [];
    this.returnToComposer(texts);
    this.publishQueue();
  }

  /** Unsent text goes back to the person's composer (`editorText`), after any not yet acknowledged. */
  private returnToComposer(texts: string[]): void {
    this.set({ editorText: [this.state.editorText, ...texts].filter(Boolean).join("\n\n") });
  }

  /** Idle with follow-ups held: send the next one as a prompt. One per run; the next waits for this one's run to settle. */
  private drainHeld(): void {
    if (this.busy || this.heldSending || this.held[0]?.editing || !this.held.length || !this.adapter.alive) return;
    // Until `send` answers (it may wait for images before the phase says working), no second one goes.
    this.heldSending = true;
    const h = this.held.shift()!;
    this.publishQueue();
    let returned = false;
    const giveBack = () => {
      if (returned) return;
      returned = true;
      this.returnToComposer([h.text]);
    };
    const ready = h.freshSession ? this.freshSession() : Promise.resolve();
    ready.then(() => this.send({ text: h.text, images: h.images, mode: "auto", source: "queued", from: h.from }, { onRejected: giveBack }))
      .catch((e) => {
        if (!returned) this.notice("error", `Could not send the follow-up: ${errText(e)}`);
        giveBack();
      })
      .finally(() => {
        this.heldSending = false;
        this.drainHeld(); // its run may have settled already
      });
  }

  private onCompaction(ev: EventOf<"compaction">): void {
    if (ev.phase === "start") {
      this.compactionNotice = this.timeline.addNotice("info", "compaction", ev.reason === "overflow" ? "Context overflow: compacting the conversation…" : "Compacting the conversation…").id;
      this.set({ phase: "compacting" });
      this.schedule();
      return;
    }
    const text = ev.outcome === "done"
      ? ev.tokensBefore === undefined
        ? "Compacted the conversation."
        : ev.tokensAfter === undefined
          ? `Compacted the conversation (${Math.round(ev.tokensBefore / 1000)}k tokens before).`
          : `Compacted the conversation: ${Math.round(ev.tokensBefore / 1000)}k → ${Math.round(ev.tokensAfter / 1000)}k tokens.`
      : ev.outcome === "aborted"
        ? "Compaction cancelled."
        : `Compaction failed: ${ev.error ?? "unknown error"}`;
    const level = ev.outcome === "failed" ? "error" : "info";
    const id = this.compactionNotice ?? this.timeline.addNotice(level, "compaction", text).id;
    this.timeline.updateNotice(id, { text, level, compaction: {
      outcome: ev.outcome, before: ev.tokensBefore, after: ev.tokensAfter, error: ev.error,
    } });
    this.compactionNotice = null;
    this.set({ phase: this.runActive ? "working" : "idle" });
    this.refreshStats();
    if (!this.runActive && this.held.length) this.drainHeld();
    else if (!this.runActive) this.terminalState("idle");
  }

  private onRetry(ev: EventOf<"retry">): void {
    if (ev.phase === "start") {
      const text = `Retrying (attempt ${ev.attempt}/${ev.maxAttempts ?? "?"}) in ${Math.round(ev.delayMs / 100) / 10} s: ${ev.error}`;
      if (this.retryNotice) this.timeline.updateNotice(this.retryNotice, { text, level: "warning" });
      else this.retryNotice = this.timeline.addNotice("warning", "retry", text).id;
      this.schedule();
      return;
    }
    const text = ev.success ? `Retry succeeded (attempt ${ev.attempt ?? "?"}).` : `Retry failed: ${ev.error ?? "error"}`;
    if (this.retryNotice) this.timeline.updateNotice(this.retryNotice, { text, level: ev.success ? "info" : "error" });
    else this.timeline.addNotice(ev.success ? "info" : "error", "retry", text);
    this.retryNotice = null;
    this.schedule();
  }

  private onRunStart(): void {
    if (this.runActive) return; // a nested low-level run (retry, follow-up) in the same session-level run
    this.runActive = true;
    this.runAborted = false;
    this.runSeq++;
    this.lastRunError = null;
    this.limitKeeper.runStarted();
    this.clearCommandHint();
    if (this.expectRun > 0) {
      this.expectRun--;
      this.timeline.autonomous = false;
      this.autonomousNotice = null;
    } else {
      this.timeline.autonomous = true;
      this.autonomousCause = null;
      const start = this.timeline.addNotice("info", "host", `${this.agent} started a run on its own.`);
      start.runStart = true;
      this.autonomousNotice = start.id;
      // Already under way: a boundary, so its edits aren't counted as the person's.
      if (this.state.checkpoints.available) void this.checkpoints.capture("run");
    }
    this.set({ phase: "working" });
    this.terminalState("working");
  }

  private setCause(text: string): void {
    if (!this.autonomousNotice || this.autonomousCause) return;
    this.autonomousCause = text;
    this.timeline.updateNotice(this.autonomousNotice, { text });
  }

  /** A user message's skills: the adapter's, else the ones its text starts with (by the chat's skill commands). */
  private withSkills(text: string, skills?: SkillRef[]): { text: string; skills?: SkillRef[] } {
    if (skills?.length) return { text, skills };
    const lead = this.skillLead(text);
    return lead ? { text: lead.rest, skills: lead.skills } : { text };
  }

  /** The skills `text` starts with, by the chat's skill commands. */
  private skillLead(text: string): SkillLead | null {
    return splitSkills(text, this.state.commands.filter((c) => c.source === "skill").map((c) => c.name));
  }

  /** The echo of a message: confirms (and enriches) the item `send` showed, adds a queued one's, or adds one from elsewhere. */
  private onUserEcho(ev: EventOf<"user_message">): void {
    const p = ev.clientId ? this.unconfirmed.get(ev.clientId) : undefined;
    if (p) this.unconfirmed.delete(ev.clientId!);
    const shown = p?.item ? this.timeline.get(p.item) : undefined;
    const { text, skills } = this.withSkills(ev.text, ev.skills);
    if (shown?.kind === "user") this.timeline.confirmUser(shown, text, ev.imageBlocks ?? [], ev.ts, skills);
    else {
      const user = this.timeline.addUser(text, ev.images, p ? p.source : "extension", p?.from, ev.ts ?? Date.now(), ev.imageBlocks ?? [], skills);
      if (p?.steer) user.steer = true;
      if (p?.steer && p.promoted) user.promoted = true;
    }
    if (p?.from) this.setCause(`Started by a message from ${p.from}.`);
    else if (!p && this.adapter.unsentMessageCause) this.setCause(this.adapter.unsentMessageCause);
    this.schedule();
  }

  private settle(aborted: boolean): void {
    const wasRun = this.runActive || this.state.phase === "working";
    // A dialog opened inside this run can't outlive it (an aborted hook); cancel it.
    for (const [id, run] of [...this.dialogRun]) {
      if (run === this.runSeq) {
        this.adapter.answer(id, { cancelled: true });
        this.removeDialog(id);
      }
    }
    this.runActive = false;
    this.expectRun = 0;
    this.timeline.autonomous = false;
    this.autonomousNotice = null;
    const stopped = aborted || this.runAborted;
    if (stopped && wasRun) this.timeline.markStopped(Date.now());
    this.timeline.closeOpen(stopped ? "aborted" : "settled", this.agent);
    if (this.state.phase === "working" || this.state.phase === "starting") this.set({ phase: "idle" });
    this.clearCommandHint();
    this.refreshStats();
    this.git.refresh(); // a repo the run made, or a switch the watcher missed
    if (wasRun && this.state.checkpoints.available) void this.checkpoints.capture("end");
    this.schedule();
    this.limitKeeper.runSettled(stopped);
    // Stopped (from elsewhere: our own abort took them already) or failed: the follow-ups wait in the composer.
    if (stopped || this.lastRunError) this.returnHeld();
    // The next follow-up continues the work: no "done" in between.
    if (this.held.length && this.adapter.alive) return this.drainHeld();
    // A run the person watched end in the chat is already seen: "done" would make Herdr toast it.
    if (wasRun) this.terminalState(stopped || (this.watched && !this.lastRunError) ? "idle" : this.lastRunError ? "error" : "done", this.lastRunError ?? undefined);
  }

  // ---------------------------------------------------------------- dialogs (asks)

  private onAsk(ask: Ask): void {
    const id = ask.id;
    const title = stripAnsi(ask.title) || `${this.agent} asks`;
    let d: Dialog;
    switch (ask.kind) {
      case "permission": {
        let tool: PermissionDialog["tool"];
        if (ask.tool) {
          const p = presentTool(this.adapter.tools, ask.tool.name, ask.tool.args, this.opts.cwd);
          // An edit to approve shows its change, highlighted like an edit card's.
          const detail = p.detail.type === "edit" && p.detail.diff ? { ...p.detail, ...diffLinesOf(p.detail.diff, p.detail.path) } : p.detail;
          tool = { name: ask.tool.name, title: p.title, detail, ...(ask.tool.args !== undefined ? { args: prettyArgs(ask.tool.args) } : {}) };
        }
        d = {
          id, method: "permission", title, ...(ask.message !== undefined ? { message: stripAnsi(ask.message) } : {}),
          ...(tool ? { tool } : {}), choices: ask.choices.map((c) => ({
            ...c, label: stripAnsi(c.label),
            ...(c.kind === "allow_always" && !c.warning ? {
              warning: "Allows matching requests without asking again." + (c.description ? " " + stripAnsi(c.description) : ""),
            } : {}),
          })),
        };
        break;
      }
      case "questions": {
        const marker = reviewMarker(ask.source);
        d = { id, method: "questions", title, questions: ask.questions };
        if (marker) {
          this.reviewMarkers.set(id, marker);
          if ("error" in marker) d.review = { status: "error", error: marker.error };
          else {
            const change = basename(marker.dir);
            d.title = `${REVIEW_TITLE[marker.gate]}: ${change}`;
            d.review = { status: "loading", gate: marker.gate, change };
          }
        }
        break;
      }
      default: {
        const x: ExtensionDialog = { id, method: ask.kind, title };
        if (typeof ask.message === "string") x.message = stripAnsi(ask.message);
        if (Array.isArray(ask.options)) x.options = ask.options.map((o) => stripAnsi(o));
        if (typeof ask.placeholder === "string") x.placeholder = ask.placeholder;
        if (typeof ask.prefill === "string") x.prefill = ask.prefill;
        d = x;
      }
    }
    if (ask.timeoutAt !== undefined) {
      d.timeoutAt = ask.timeoutAt;
      // The agent resolves it itself at the timeout; drop it then.
      this.dialogTimers.set(id, setTimeout(() => this.removeDialog(id), Math.max(0, ask.timeoutAt - Date.now())));
    }
    this.dialogs.push(d);
    if (this.runActive) this.dialogRun.set(id, this.runSeq);
    this.clearCommandHint();
    this.syncDialogs();
    if (d.method === "questions" && d.review?.status === "loading") void this.loadReview(id);
  }

  private async loadReview(id: string): Promise<void> {
    const marker = this.reviewMarkers.get(id);
    if (!marker) return;
    const review = await this.specReviews.load(id, marker, this.state.activeCwd);
    const i = this.dialogs.findIndex((d) => d.id === id);
    if (i < 0) return this.specReviews.close(id);
    this.dialogs[i] = { ...(this.dialogs[i] as QuestionsDialog), review };
    if (i === 0) this.set({ dialog: this.dialogs[0]! });
  }

  /** The gate is the first question; a client decides it here, never through its options. */
  private reviewAnswer(d: QuestionsDialog, raw: unknown, answers: Record<string, string | string[]>): Record<string, string | string[]> {
    const a = (raw && typeof raw === "object" ? raw : {}) as Rec;
    const [gate, ...others] = d.questions;
    if (!gate) throw new Error("The review has no gate question");
    const review = d.review!;
    if (a.action === "approve") {
      if (review.status !== "ready" || a.revision !== review.revision) throw new Error("Approve the text the review shows now");
      const stale = this.specReviews.stale(d.id);
      if (stale.length) {
        void this.loadReview(d.id);
        throw new Error(`Not approved: ${stale.join(", ")} changed during the review`);
      }
      if (others.some((q) => !answers[q.id]?.length)) throw new Error("Answer the decision questions before approving");
      this.specReviews.reviewed(d.id);
      return { ...answers, [gate.id]: gate.options[0]?.label ?? "Approve" };
    }
    if (a.action === "changes") {
      const comments: ReviewComment[] = (Array.isArray(a.comments) ? a.comments : []).filter((c: any) => typeof c?.text === "string" && c.text.trim())
        .map((c: any) => ({
          file: typeof c.file === "string" ? c.file : null, text: c.text,
          ...(typeof c.heading === "string" && c.heading ? { heading: c.heading } : {}), ...(Number.isInteger(c.line) ? { line: c.line } : {}),
        }));
      if (!comments.length) throw new Error("Add a comment that says what to change");
      this.specReviews.reviewed(d.id);
      const open = Object.fromEntries(others.filter((q) => !answers[q.id]?.length).map((q) => [q.id, "Not decided yet: changes requested"]));
      return { ...open, ...answers, [gate.id]: changeRequest(review.status === "ready" ? review : null, comments, this.specReviews.stale(d.id)) };
    }
    throw new Error("This question opens a review: approve or request changes there (an older chat view needs a reload)");
  }

  private syncDialogs(): void {
    this.set({ dialog: this.dialogs[0] ?? null, dialogsPending: this.dialogs.length });
    const d = this.dialogs[0];
    if (d) this.terminalState("blocked", d.title);
    else this.terminalState(this.runActive || this.state.phase === "working" || this.state.phase === "compacting" ? "working" : "idle");
  }

  private removeDialog(id: string): boolean {
    const i = this.dialogs.findIndex((d) => d.id === id);
    const t = this.dialogTimers.get(id);
    if (t) clearTimeout(t);
    this.dialogTimers.delete(id);
    this.dialogRun.delete(id);
    this.reviewMarkers.delete(id);
    this.specReviews.close(id);
    if (i < 0) return false;
    this.dialogs.splice(i, 1);
    this.syncDialogs();
    return true;
  }

  private clearDialogs(answer: boolean): void {
    for (const d of [...this.dialogs]) {
      if (answer) this.adapter.answer(d.id, { cancelled: true });
      this.removeDialog(d.id);
    }
  }

  /** The terminal title: session name, else the extension title, else the first prompt, else the agent's name. */
  chatTitle(): string {
    const pick = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
    const name = pick(this.state.sessionName) || pick(this.state.title);
    if (name) return name;
    const first = this.timeline.items.find((i) => i.kind === "user");
    const text = first && first.kind === "user" ? pick(first.text) || pick(typedText("", first.skills)) : "";
    if (text) return text.length > 60 ? text.slice(0, 59) + "…" : text;
    return this.agent;
  }

  // ---------------------------------------------------------------- terminal status hook

  onTerminalState: (state: "working" | "blocked" | "done" | "error" | "idle", msg?: string) => void = () => {};
  private terminalState(state: "working" | "blocked" | "done" | "error" | "idle", msg?: string): void {
    this.unread = state === "done" || state === "error";
    if (this.dialogs.length && state !== "blocked") {
      this.onTerminalState("blocked", this.dialogs[0]!.title);
      return;
    }
    if (this.secrets?.hasPending() && state !== "blocked") {
      this.onTerminalState("blocked", `Secret requested: ${this.secrets.firstPendingLabel() ?? "secret"}`);
      return;
    }
    // A turn's end: its last items reach the terminal first, so `hc wait` then `hc read` has the answer.
    if (state !== "working") this.flush();
    this.onTerminalState(state, msg ?? (state === "working" || state === "done" ? this.state.sessionName ?? undefined : undefined));
  }

  // ---------------------------------------------------------------- stats & commands

  private refreshStats(): void {
    if (!this.adapter.alive) return;
    if (this.statsBusy) {
      this.statsAgain = true;
      return;
    }
    this.statsBusy = true;
    this.adapter
      .usage()
      .then((u) => {
        this.set({
          usage: {
            ...u,
            contextWindow: u.contextWindow ?? this.state.model?.contextWindow ?? null,
          },
        });
      })
      .catch(() => {})
      .finally(() => {
        this.statsBusy = false;
        if (this.statsAgain) {
          this.statsAgain = false;
          this.refreshStats();
        }
      });
  }

  private refreshCommands(): void {
    if (!this.adapter.alive) return;
    this.adapter
      .commands()
      .then((list) => {
        this.agentCommands = list;
        this.set({ commands: this.menu() });
      })
      .catch(() => {});
  }

  private clearCommandHint(): void {
    if (this.commandHint) clearTimeout(this.commandHint);
    this.commandHint = null;
  }

  // ---------------------------------------------------------------- ops

  private requireAgent(): ProviderAdapter {
    if (!this.adapter.alive) {
      if (this.state.phase === "handoff") {
        const t = this.state.handoff?.terminal;
        throw new Error(`${this.agent} is open in the terminal UI${t ? ` (terminal ${t})` : ""}. Quit it there, or use resume (Return to chat) to come back.`);
      }
      if (this.state.phase === "conflict" && this.state.conflict) throw new Error(`${this.conflictText(this.state.conflict)} ${this.conflictWayOut(this.state.conflict)}`);
      throw new Error(`${this.agent} is not running. Use /reload to restart it.`);
    }
    return this.adapter;
  }

  private get busy(): boolean {
    return this.runActive || this.state.phase === "working" || this.state.phase === "compacting";
  }

  /**
   * `onRejected`: the agent refused the message after it was sent, or exited before it replied (the
   * timeline item is gone again). `unheard`: `send` has answered without an error (`pending`), so its
   * caller won't learn of it: the caller gives the text back if it is anyone's to keep.
   */
  async send(args: { text?: string; images?: string[]; mode?: string; source?: UserSource; from?: string; decline?: boolean; front?: boolean }, opts: { onRejected?: (unheard: boolean) => void } = {}): Promise<{ disposition: string }> {
    const text = String(args.text ?? "");
    const imagePaths = Array.isArray(args.images) ? args.images.map(String) : [];
    if (!text.trim() && !imagePaths.length) throw new Error("Nothing to send");
    // As T3 Code: a message sent while approvals wait declines them and redirects the agent, so it steers.
    if (args.decline && this.declineApprovals()) args = { ...args, mode: "steer" };
    // A follow-up while working: the host holds it (a command too: it runs after the run) and sends it when the run settles.
    // An agent that takes no steers (capabilities.steer false) gets every message sent mid-run that way.
    const holds = args.mode === "followUp" || !this.state.capabilities.steer || (this.state.phase === "compacting" && !this.runActive);
    if (holds && this.busy && this.adapter.alive) {
      this.held.push({ id: randomUUID(), text, images: imagePaths, ...(args.from ? { from: args.from } : {}) });
      this.publishQueue();
      return { disposition: "queued" };
    }
    const builtin = imagePaths.length ? null : parseBuiltin(text, this.state.commands.filter((c) => c.source === "builtin"));
    // As T3 Code: the agent runs a command steered into a run in place of the run's task, so it
    // waits for the run's end. The host's own commands still run at once, except /compact.
    if (this.busy && this.adapter.alive && isSlashCommand(text, imagePaths) && (!builtin || builtin.name === "compact")) {
      const h = { id: randomUUID(), text, images: imagePaths, ...(args.from ? { from: args.from } : {}) };
      if (args.front) this.held.unshift(h);
      else this.held.push(h);
      this.publishQueue();
      return { disposition: "queued" };
    }
    if (builtin) {
      await this.runBuiltin(builtin.name, builtin.rest);
      // No run, so no settle sends the next follow-up (a compaction's end does).
      if (builtin.name !== "compact") this.drainHeld();
      return { disposition: "handled" };
    }
    if (this.state.phase === "exited" || (this.state.phase === "error" && !this.adapter.alive)) {
      this.start(this.state.sessionFile);
      await this.whenReady(30_000);
    }
    if (this.state.phase === "starting") await this.whenReady(30_000);
    const agent = this.requireAgent();
    const raster = (path: string) => /\.(png|jpe?g|jfif|gif|webp)$/i.test(path);
    const filePaths = imagePaths.filter(p => !raster(p));
    const rasterPaths = imagePaths.filter(raster);
    let message = text;
    let images: ImageBlock[] = rasterPaths.length ? (await loadImages(rasterPaths)).map((i) => ({ data: i.data, mimeType: i.mimeType })) : [];
    if (images.length && !this.state.capabilities.images) {
      message += (message ? "\n\n" : "") + rasterPaths.map((p) => `[Image available at: ${p}]`).join("\n");
      images = [];
    }
    const pdfs = withDocuments(message, filePaths, Boolean(this.state.capabilities.documents));
    message = pdfs.text;
    const mode = args.mode === "steer" || args.mode === "followUp" ? args.mode : "auto";
    const working = this.busy;
    const source: UserSource = working ? "queued" : args.source ?? "composer";
    // The message is on the timeline at once (the agent may echo it seconds later, when its turn starts); the echo confirms it.
    const id = randomUUID();
    const sent: Sent = { promoted: mode === "steer" && args.front, steer: working && mode !== "followUp" && !args.from, source, text, images: imagePaths, ...(args.from ? { from: args.from } : {}) };
    // One split: the pills shown and the skills the agent gets.
    const lead = this.skillLead(message);
    if (!working) {
      const item = this.timeline.addUser(lead ? lead.rest : message, images.length, source, args.from, Date.now(), images, lead?.skills);
      sent.item = item.id;
      this.markSwitch(item);
      this.urgent();
    }
    this.unconfirmed.set(id, sent);
    if (this.unconfirmed.size > MAX_UNCONFIRMED) this.unconfirmed.delete(this.unconfirmed.keys().next().value!);
    const counted = !working;
    if (counted) {
      this.expectRun++;
      this.set({ phase: "working" });
      this.terminalState("working");
    }
    const isCommand = /^\/\S/.test(message);
    if (isCommand) {
      this.clearCommandHint();
      const rev = this.activity;
      this.commandHint = setTimeout(() => {
        if (rev === this.activity && !this.dialogs.length) {
          this.notice("warning", `${message.split(/\s/)[0]} hasn't answered. It may need ${this.agent}'s terminal UI: use /tui to open the session there, or press Esc to stop.`);
        }
      }, COMMAND_HINT_MS);
    }
    let snap: Snap | null = null;
    const undo = () => {
      this.unconfirmed.delete(id);
      if (snap) this.checkpoints.forget(snap.seq);
      if (sent.item && this.timeline.remove(sent.item)) this.schedule();
      if (counted && this.expectRun > 0 && !this.runActive) {
        this.expectRun--;
        if (this.expectRun === 0 && this.state.phase === "working") {
          this.set({ phase: "idle" });
          this.terminalState("idle");
        }
      }
    };
    // Before the agent can touch a file: the folder as this message found it, for a rewind to here.
    const shown = sent.item ? this.timeline.get(sent.item) : undefined;
    if (shown?.kind === "user") {
      snap = await this.checkpoints.capture("turn", { n: this.timeline.items.filter((i) => i.kind === "user" && !i.parent).indexOf(shown), text: shown.text });
      shown.checkpoint = snap.seq;
      this.timeline.touch(shown.id);
      this.schedule();
    }
    // A portable handoff rides on the first message after the switch; the item shows only what was typed.
    let wire = message;
    let wireLead = lead;
    const carried = !working && (!isCommand || lead) ? await this.handoffContext(message, images.length, pdfs.blocks.length).catch((e) => {
      this.opts.log(`handoff context: ${errText(e)}`);
      return null;
    }) : null;
    if (carried) {
      if (lead) {
        wireLead = { ...lead, rest: carried + lead.rest };
        wire = typedText(wireLead.rest, lead.skills);
      } else wire = carried + message;
    }
    const reply = agent.prompt({ id, text: wire, ...(wireLead ? { lead: wireLead } : {}), images, ...(pdfs.blocks.length ? { documents: pdfs.blocks } : {}), mode, busy: working }).then((d) => {
      if (carried && d.disposition !== "handled") this.handoffDelivered();
      if (isCommand) this.clearCommandHint();
      if (d.disposition === "handled") {
        undo();
        // An extension command answered without a run: no settle will send the next follow-up.
        this.drainHeld();
      }
      return { disposition: String(d.disposition) };
    });
    const exited = (e: unknown) => e instanceof AgentError && e.agentExited;
    // `send` answers `pending` if the agent hasn't replied in SEND_REPLY_WAIT_MS.
    let answeredPending = false;
    let pendingTimer: ReturnType<typeof setTimeout> | undefined;
    const pending = new Promise<{ disposition: string }>((r) => {
      pendingTimer = setTimeout(() => {
        answeredPending = true;
        r({ disposition: "pending" });
      }, SEND_REPLY_WAIT_MS);
    });
    reply.catch((e) => {
      if (isCommand) this.clearCommandHint();
      undo();
      opts.onRejected?.(answeredPending || exited(e));
      if (!exited(e)) {
        this.toast("error", errText(e));
        const failure = this.timeline.addNotice("error", "host", `${this.agent} rejected the message: ${errText(e)}`);
        if (answeredPending || sent.promoted) failure.delivery = { text: text.slice(0, 4096), steer: !!sent.steer };
        this.urgent();
        this.schedule();
      }
    });
    // The agent exiting before it replies is reported by the exit notice, not as a failed send.
    const settled = reply
      .catch((e) => {
        if (exited(e)) return { disposition: "pending" };
        throw e;
      })
      .finally(() => clearTimeout(pendingTimer));
    return Promise.race([settled, pending]);
  }

  private async runBuiltin(name: string, rest: string): Promise<void> {
    switch (name) {
      case "compact":
        return this.compact(rest || undefined);
      case "new":
        return this.newSession();
      case "name":
        if (!rest) throw new Error("Usage: /name <name>");
        return this.setName(rest);
      case "reload":
        return this.resume();
      case "model": {
        const m = /^([^/\s]+)\/(\S+)$/.exec(rest);
        if (m) return this.setModel(m[1]!, m[2]!);
        break;
      }
      case "thinking":
        if (rest) return this.setThinking(rest);
        break;
    }
    this.toast("info", `/${name} is available in the chat window.`);
  }

  async abort(): Promise<{ restored: string[] }> {
    this.abortSeq++;
    if (!this.adapter.alive) return { restored: [] };
    // The held follow-ups first: none of them may start a run when this one settles.
    const held = this.held.map((h) => h.text);
    this.held = [];
    const restored = [...(await this.adapter.clearQueue()), ...held];
    // The queue is gone (its texts go back to the composer): none of it will be echoed.
    for (const [id, p] of this.unconfirmed) if (p.source === "queued") this.unconfirmed.delete(id);
    this.agentQueue = NO_QUEUE;
    this.publishQueue();
    this.clearDialogs(true);
    if (this.busy || this.expectRun > 0) {
      this.runAborted = true;
      this.adapter.abort();
    }
    return { restored };
  }

  // ---------------------------------------------------------------- the queue's rows

  private reviseQueue(id: string, op: string, args: Rec) {
    const i = this.held.findIndex(h => h.id === id);
    const row = this.held[i];
    if (!row) throw new Error("That follow-up is no longer queued");
    if (op === "begin") {
      if (this.held.some(h => h.editing)) throw new Error("Finish editing the queued message first");
      row.editing = true;
    } else if (op === "stash") {
      if (!row.editing) throw new Error("That edit is no longer active");
      // Cancelling first could dispatch the original before the removal request arrives.
      this.held.splice(i, 1);
    } else if (op === "cancel" || op === "save") {
      if (!row.editing) throw new Error("That edit is no longer active");
      if (op === "save") {
        const text = String(args.text ?? "");
        const images = Array.isArray(args.images) ? args.images.map(String) : [];
        if (!text.trim() && !images.length) throw new Error("Nothing to send");
        Object.assign(row, { text, images });
      }
      delete row.editing;
    } else if (op === "up" || op === "down") {
      const to = i + (op === "up" ? -1 : 1);
      if (!this.held[to]) throw new Error("Already at the end of the queue");
      this.held.splice(i, 1);
      this.held.splice(to, 0, row);
    } else throw new Error("Unknown queue action");
    this.publishQueue();
    this.drainHeld();
    return { text: row.text, images: row.images };
  }

  /** Takes a queued message out of its lane: a held follow-up, or one the agent lets go of. Its text and images are returned. */
  private async takeQueued(id: string): Promise<{ lane: "steer" | "followUp"; text: string; images: string[]; from?: string }> {
    if (!id) throw new Error("Which message? Pass `message`: its id from state.queue");
    const i = this.held.findIndex((h) => h.id === id);
    if (i >= 0) {
      if (this.held[i]?.editing) throw new Error("Cancel editing first");
      const [h] = this.held.splice(i, 1);
      this.publishQueue();
      return { lane: "followUp", text: h!.text, images: h!.images, ...(h!.from ? { from: h!.from } : {}) };
    }
    const q = this.agentQueue;
    const lane = q.steeringIds?.includes(id) ? "steer" : q.followUpIds?.includes(id) ? "followUp" : null;
    const sent = this.unconfirmed.get(id);
    if (!lane || !sent) throw new Error("That message is no longer queued");
    if (!this.adapter.alive || !this.adapter.removeQueued || !(this.adapter.canRemoveQueued?.(id) ?? false)) {
      throw new Error(`${this.agent} can't take back a message it already has: it gets it at its next step.`);
    }
    if (!(await this.adapter.removeQueued(id))) throw new Error(`Too late: ${this.agent} already took that message.`);
    this.unconfirmed.delete(id);
    this.publishQueue();
    return { lane, text: sent.text, images: sent.images, ...(sent.from ? { from: sent.from } : {}) };
  }

  /** queue_remove: the row's ×. */
  async queueRemove(id: string): Promise<Record<string, never>> {
    await this.takeQueued(id);
    return {};
  }

  /** queue_edit: a click on the row. It leaves the queue; its text and images go back to the composer, and sending again re-queues it. */
  async queueEdit(id: string): Promise<{ text: string; images: string[] }> {
    const m = await this.takeQueued(id);
    return { text: m.text, images: m.images };
  }

  /**
   * queue_move: the row's ⇄. A follow-up becomes a steer now; a steer the agent gives back waits for the run's end.
   * `held`: the message went first among the follow-ups instead, as a command or a skill can't join a running turn.
   */
  async queueMove(id: string, to: string): Promise<{ held?: true }> {
    if (to !== "steer" && to !== "followUp") throw new Error("queue_move needs `to`: \"steer\" or \"followUp\"");
    const inLane = to === "steer" ? this.agentQueue.steeringIds?.includes(id) : this.held.some((h) => h.id === id) || this.agentQueue.followUpIds?.includes(id);
    if (inLane) return {};
    if (this.held.some(h => h.id === id && h.freshSession)) throw new Error("A fresh session starts after the current run");
    if (to === "steer" && !this.state.capabilities.steer) throw new Error(`${this.agent} takes no steers: it gets this after the run.`);
    const m = await this.takeQueued(id);
    const args = { text: m.text, images: m.images, ...(m.from ? { from: m.from } : {}) };
    // It has left its lane: rejected, it goes back to the composer, as a held follow-up does (drainHeld).
    const onRejected = () => this.returnToComposer([m.text]);
    if (to === "followUp") {
      await this.send({ ...args, mode: "followUp" }, { onRejected }); // held while working; sent now if the run just ended
      return {};
    }
    const heldBefore = this.held.length;
    await this.send({ ...args, mode: "steer", front: true }, { onRejected });
    return this.held.length > heldBefore ? { held: true } : {};
  }

  /** Declines every open approval (`send` with `decline`); false when none was open. */
  private declineApprovals(): boolean {
    const open = this.dialogs.filter((d): d is PermissionDialog => d.method === "permission");
    for (const d of open) {
      const deny = d.choices.find((c) => c.kind === "deny");
      this.requireAgent().answer(d.id, deny ? { choice: deny.id } : { cancelled: true });
      this.removeDialog(d.id);
    }
    return open.length > 0;
  }

  /** A top-level message that starts a run: a divider when the model or effort changed since the last one (T3 Code's modelSwitch). */
  private markSwitch(item: Item & { kind: "user" }): void {
    const sel = selectionOf(this.state);
    const isEarlier = (i: Item) => i.kind === "user" && !i.parent && i.id !== item.id;
    const earlier = this.timeline.items.some(isEarlier);
    const own = this.timeline.items.some((i) => isEarlier(i) && !this.frozenIds.has(i.id));
    const last = this.opts.segments?.data?.segments.at(-1);
    // The first message to this agent after a handoff: the divider names both agents.
    const sw = !own && last
      ? last.boundary ? null : { from: segmentSelection(last), to: this.agentSelection() }
      : earlier ? switchBetween(this.lastSelection, sel) : null;
    if (sw) item.modelSwitch = sw;
    this.lastSelection = sel;
  }

  /**
   * The envelope for the first message after a switch (portable.ts): what happened since this agent last
   * took part (all of it for an agent new to the chat), within the budget. A resumed session too full for
   * it starts fresh and takes the whole selection. Null: nothing to carry.
   */
  private async handoffContext(message: string, images: number, documents: number): Promise<string | null> {
    const seg = this.opts.segments;
    const d = seg?.data;
    if (!seg || !d?.pending || !d.segments.length) return null;
    const me = this.adapter.id;
    const current = d.segments.slice(d.segments.findLastIndex(s => s.boundary) + 1);
    const lastOwn = current.findLastIndex((s) => s.provider === me);
    let full = d.pending.full || lastOwn < 0;
    const cap = tokenCap();
    const window = this.state.model?.contextWindow ?? this.state.usage?.contextWindow ?? null;
    let space = room({ userText: message, images, documents, window, native: full ? null : this.state.usage?.contextTokens ?? null });
    if (!full && this.state.sessionFile && space < MIN_ROOM) {
      await this.requireAgent().newSession();
      d.pending = { full: true };
      d.current.skip = 0;
      seg.save();
      full = true;
      space = room({ userText: message, images, documents, window, native: null });
      this.notice("info", `${this.agent}'s session had no room for what happened since its last turn: it starts a fresh session with the conversation so far.`);
    }
    const from = full ? current : current.slice(lastOwn + 1);
    const messages = from.flatMap((s) => historical(s.items, s.name));
    if (!messages.length) {
      this.handoffDelivered();
      return null;
    }
    const picked = selectHistory(messages, coverage({ target: this.agent, cwd: this.opts.cwd, agents: from.map((s) => s.name), full }), budget(cap, space));
    this.opts.log(`handoff: ${picked.messages.length} of ${messages.length} items from ${from.map((s) => s.provider).join(", ")}${full ? " (full)" : ""}`);
    return envelope(picked.context, picked.messages);
  }

  private handoffDelivered(): void {
    const seg = this.opts.segments;
    if (!seg?.data?.pending) return;
    seg.data.pending = null;
    seg.save();
  }

  /**
   * switch_agent: the chat moves to another agent, whose host the client starts next (protocol.md v3.14).
   * This agent's part of the timeline becomes a segment, unless nothing was said in it; going back to the
   * agent of the last segment with nothing said since resumes it as it was. `handoff`: false when the chat
   * had no conversation yet (a plain replacement, as before the first message).
   */
  switchAgent(provider: string): { handoff: boolean } {
    if (!provider) throw new Error("switch_agent needs `provider`");
    const seg = this.opts.segments;
    if (!seg) throw new Error("This chat can't switch agents.");
    if (provider === this.adapter.id && provider !== "local") throw new Error(`The chat already runs ${this.agent}.`);
    if (this.busy) throw new Error(`Wait until ${this.agent} is done, or press Esc, before switching agents.`);
    const d = seg.data;
    const segments: Segment[] = [...(d?.segments ?? [])];
    const own = this.timeline.items.filter((i) => !this.frozenIds.has(i.id));
    let skip: number | null = null;
    if (own.some((i) => i.kind === "user" && !i.parent)) {
      segments.push({ provider: this.adapter.id, name: this.agent, model: this.agentSelection(), skip: d?.current.skip ?? 0, items: seg.freeze(own, segments.length) });
    } else if (!segments.at(-1)?.boundary && segments.at(-1)?.provider === provider) skip = segments.pop()!.skip;
    if (!segments.length) {
      seg.reset();
      this.opts.onSwitchAgent?.(provider);
      return { handoff: false };
    }
    seg.data = { v: 1, segments, current: { provider, skip }, pending: skip === null ? { full: false } : null };
    seg.save();
    this.opts.log(`switch_agent → ${provider}: ${segments.length} segment(s)${seg.data.pending ? ", handoff pending" : ""}`);
    this.opts.onSwitchAgent?.(provider);
    return { handoff: true };
  }

  dialogAnswer(args: { dialog?: string; value?: unknown; confirmed?: unknown; cancelled?: unknown; choice?: unknown; message?: unknown; answers?: unknown; review?: unknown }): Record<string, never> {
    const id = String(args.dialog ?? "");
    const d = this.dialogs.find((x) => x.id === id);
    if (!d) throw new Error("That dialog is no longer open");
    const agent = this.requireAgent();
    let resp: AskAnswer;
    if (args.cancelled === true) resp = { cancelled: true };
    else if (d.method === "confirm") {
      if (typeof args.confirmed !== "boolean") throw new Error("confirm needs `confirmed: true|false`");
      resp = { confirmed: args.confirmed };
    } else if (d.method === "permission") {
      if (typeof args.choice !== "string" || !d.choices.some((c) => c.id === args.choice)) throw new Error("permission needs `choice`: one of the choice ids");
      resp = { choice: args.choice, ...(typeof args.message === "string" && args.message ? { message: args.message } : {}) };
    } else if (d.method === "questions") {
      const a = args.answers ?? (d.review ? {} : undefined);
      if (!a || typeof a !== "object" || Array.isArray(a)) throw new Error("questions needs `answers: {questionId: string | string[]}`");
      const answers: Record<string, string | string[]> = {};
      for (const [k, v] of Object.entries(a as Rec)) {
        if (typeof v === "string" || (Array.isArray(v) && v.every((x) => typeof x === "string"))) answers[k] = v;
        else throw new Error(`Answer for ${k} must be a string or a list of strings`);
      }
      resp = { answers: d.review ? this.reviewAnswer(d, args.review, answers) : answers };
    } else {
      if (typeof args.value !== "string") throw new Error(`${d.method} needs a string \`value\``);
      if (d.method === "select" && d.options && !d.options.includes(args.value)) throw new Error("Not one of the options");
      resp = { value: args.value };
    }
    agent.answer(id, resp);
    this.removeDialog(id);
    return {};
  }

  private mcpCard(itemId: string) {
    const item = this.timeline.mcpSignIn(itemId);
    if (!item) throw new Error("That sign-in is no longer on the timeline");
    const signIn = this.adapter.mcpSignIn;
    if (!signIn || !this.state.capabilities.mcpSignIn) throw new Error(`${this.adapter.name} can't sign MCP servers in from the chat`);
    return { server: item.server, signIn };
  }

  /** The address goes only to the client that asked: never into the timeline, the transcript or the log. */
  private async mcpSignInStart(itemId: string): Promise<{ url: string | null }> {
    const { server, signIn } = this.mcpCard(itemId);
    const { url } = await signIn.start(server);
    if (url !== null && !/^https?:\/\//i.test(url)) throw new Error(`The sign-in page for ${server} isn't a web address the chat can open`);
    return { url };
  }

  private async mcpSignInComplete(itemId: string, callbackUrl: string | null): Promise<{ done: boolean }> {
    const { server, signIn } = this.mcpCard(itemId);
    return { done: await signIn.complete(server, callbackUrl) };
  }

  /** A proposed plan's card: Save to workspace (`path`, relative to the chat's folder) or Download as markdown (null). */
  private savePlan(itemId: string, path: string | null): { path: string } {
    const it = this.timeline.get(itemId);
    if (!it || it.kind !== "proposed_plan") throw new Error("That plan is no longer on the timeline");
    if (path === null) return { path: downloadPlan(it.text, process.env.HERDR_CHAT_DOWNLOADS || undefined) };
    return { path: savePlanToWorkspace(it.text, this.opts.cwd, path) };
  }

  ackEditorText(): Record<string, never> {
    this.set({ editorText: null });
    return {};
  }

  async models(): Promise<{ models: AgentModel[] }> {
    const agent = this.requireAgent();
    const models = await agent.listModels();
    // Fresher than the last probe: a new chat's picker reads it (catalog.ts).
    if (this.opts.stateDir) {
      try {
        writeCatalog(this.opts.stateDir, nextCatalog(null, agent.id, agent.name, { models }), this.opts.catalogScope ?? null);
      } catch (e) {
        this.opts.log(`model catalog write failed: ${e}`);
      }
    }
    return { models };
  }

  async setModel(provider: string, id: string): Promise<void> {
    await this.requireAgent().setModel(provider, id);
    if (this.state.fallback) this.set({ fallback: null });
    this.refreshStats();
  }

  async setThinking(level: string): Promise<void> {
    await this.requireAgent().setThinking(level);
  }

  async setPermissionMode(mode: string): Promise<void> {
    if (!mode) throw new Error("set_permission_mode needs `mode`");
    const known = this.state.capabilities.permissionModes;
    if (!known.some((m) => m.id === mode)) throw new Error(known.length ? `Not one of the permission modes: ${known.map((m) => m.id).join(", ")}` : `${this.agent} has no permission modes`);
    await this.requireAgent().setPermissionMode(mode);
  }

  async compact(instructions?: string): Promise<void> {
    const agent = this.requireAgent();
    if (this.runActive) throw new Error(`Wait until ${this.agent} is done, or press Esc, before compacting.`);
    if (instructions && !this.state.capabilities.compactInstructions) throw new Error(`${this.agent} compacts without instructions: send /compact alone.`);
    agent.compact(instructions).catch((e) => {
      if (this.state.phase === "compacting") this.set({ phase: "idle" });
      this.drainHeld();
      this.toast("error", `Compaction failed: ${errText(e)}`);
      if (!this.compactionNotice) this.notice("error", `Compaction failed: ${errText(e)}`);
    });
  }

  /** `shown`: the timeline already holds this session, so it isn't sent again (history() still primes the adapter). */
  private async afterSessionChange(shown = false, keepSegments = false): Promise<void> {
    let events: NormalizedEvent[] = [];
    try {
      events = await this.requireAgent().history();
    } catch {}
    this.restoreFolder(events);
    if (!shown) {
      const t = this.newTimeline();
      t.load(this.historyWithSkills(events));
      if (keepSegments) this.withSegments(t);
      // Extension statuses and widgets are UI state; they survive a session change like in the TUI.
      this.replaceTimeline(t);
    }
    this.limitKeeper.reset();
    this.set({ usage: null, editorText: null, phase: "idle" });
    this.refreshCommands();
    this.refreshStats();
  }

  private async freshSession(): Promise<void> {
    const seg = this.opts.segments;
    if (!seg || this.busy) throw new Error("Wait for the current run before starting a fresh session.");
    const segments = [...(seg.data?.segments ?? [])];
    const own = this.timeline.items.filter(i => !this.frozenIds.has(i.id));
    const provider = this.adapter.id;
    const items = seg.freeze(own, segments.length);
    items.push({ kind: "notice", source: "session", id: randomUUID(), ts: Date.now(), level: "info", text: "New session" });
    segments.push({ provider, items, name: this.agent, model: this.agentSelection(), skip: seg.data?.current.skip ?? 0, boundary: true });
    await this.requireAgent().newSession();
    this.opts.onFreshSession?.();
    seg.data = { v: 1, segments, current: { provider, skip: 0 }, pending: null };
    seg.save();
    await this.afterSessionChange(false, true);
  }

  async newSession(): Promise<void> {
    if (this.state.phase === "conflict") {
      this.replaceTimeline(this.newTimeline());
      this.start(null);
      await this.whenReady(30_000);
      return;
    }
    const agent = this.requireAgent();
    if (this.runActive) await this.abort();
    this.leaveSegments();
    // Claude Code takes up to a second to start; the empty session shows while it does.
    this.replaceTimeline(this.newTimeline());
    await agent.newSession();
    await this.afterSessionChange(true);
  }

  async switchSession(path: string): Promise<void> {
    if (!path) throw new Error("switch_session needs `path`");
    // Before anything stops (a run, the agent for a conflict, or a start in conflict): a refusal leaves the chat as it was.
    const cant = this.adapter.cantResume?.(path);
    if (cant) throw new Error(cant);
    if (this.state.phase === "conflict") {
      if (path !== this.state.sessionFile) this.replaceTimeline(this.newTimeline());
      this.start(path);
      await this.whenReady(30_000);
      return;
    }
    const agent = this.requireAgent();
    const conflict = path === this.state.sessionFile ? null : this.findConflict(path, true);
    if (conflict) {
      if (this.runActive) await this.abort();
      await this.stopAgent();
      this.enterConflict(path, conflict);
      return;
    }
    if (this.runActive) await this.abort();
    if (path !== this.state.sessionFile) this.leaveSegments();
    let shown = false;
    if (agent.historyOf && path !== this.state.sessionFile) {
      try {
        const t = this.newTimeline();
        t.load(this.historyWithSkills(await agent.historyOf(path)));
        this.replaceTimeline(t);
        shown = true;
      } catch {}
    }
    try {
      await agent.switchSession(path);
    } catch (e) {
      if (!(e instanceof AgentError && e.sessionBusy)) throw e;
      await this.stopAgent();
      this.enterConflict(path, this.lockHolder(path) ?? { chat: null, terminal: null, pid: null }, errText(e));
      return;
    }
    await this.afterSessionChange(shown);
  }

  async setName(name: string): Promise<void> {
    await this.requireAgent().setName(name);
  }

  /** /fork's list: the person's messages in this session, newest first. */
  async forkPoints(): Promise<{ points: ForkPoint[] }> {
    const agent = this.requireAgent();
    if (!agent.forkPoints || !agent.fork) throw new Error(`${this.agent} can't fork from the chat`);
    return { points: (await agent.forkPoints()).reverse().map((p) => ({ id: p.id, text: this.asTyped(p.text) })) };
  }

  /** A message as the person would type it again: a skill as its `/command`. */
  /** Another session of this agent (/new, /resume, /fork): the chat is that session alone again. */
  private leaveSegments(): void {
    this.checkpoints.clear();
    if (!this.opts.segments?.data) return;
    this.opts.segments.reset();
    this.frozenIds.clear();
  }

  private asTyped(text: string): string {
    const s = this.withSkills(stripHandoff(text));
    return typedText(s.text, s.skills);
  }

  /** A new session holding what came before that message; its text goes back to the client's composer. */
  async fork(point: string): Promise<{ text: string }> {
    if (!point) throw new Error("fork needs `point`: an id from fork_points");
    const agent = this.requireAgent();
    if (!agent.fork) throw new Error(`${this.agent} can't fork from the chat`);
    if (this.runActive) await this.abort();
    const { text } = await agent.fork(point);
    this.leaveSegments();
    await this.afterSessionChange();
    this.notice("info", "Forked: a new session up to that message. The original is unchanged (/resume).");
    return { text: this.asTyped(text) };
  }

  /** Ask in side chat (protocol.md v3.17): the session copied for another chat, and what that chat starts on. */
  async sideChat(after?: string): Promise<{ base: number; session: string; provider: string; cwd: string; model: string | null; thinking: string | null }> {
    const agent = this.requireAgent();
    if (!agent.sideFork) throw new Error(`${this.agent} can't open a side chat`);
    let before: string | undefined;
    if (after) {
      const items = this.timeline.items.filter(it => !it.parent);
      const index = items.findIndex(it => it.id === after && it.kind === "assistant");
      if (index < 0 || this.frozenIds.has(after)) throw new Error("That answer is outside the current session");
      const following = items.slice(index + 1).find(it => it.kind === "user" || it.kind === "assistant");
      if (following?.kind === "assistant") throw new Error("Choose the final response of this turn");
      if (following?.kind === "user") {
        before = await this.rewindPoint(following) ?? undefined;
        if (!before) throw new Error("Cannot locate that turn in the session");
      } else if (this.busy) throw new Error("Wait for the response to finish");
    }
    const boundary = after ? this.timeline.items.findIndex(it => it.id === after) + 1 : this.timeline.items.length;
    const base = this.timeline.items.slice(0, boundary).filter(it => it.kind === "user" && !it.parent && !this.frozenIds.has(it.id)).length;
    const { session } = await agent.sideFork(before);
    const m = this.state.model;
    return { base, session, provider: this.adapter.id, cwd: this.opts.cwd, model: m ? `${m.provider}/${m.id}` : null, thinking: this.state.thinking };
  }

  // ---------------------------------------------------------------- rewind (protocol.md v3.15)

  /**
   * Each snapshot a message started back on its user item (`checkpoint`), in a rebuilt timeline too: by
   * its text, nearest the place it had among the top-level user messages, in order.
   */
  private markCheckpoints(t: Timeline): void {
    const users = t.items.filter((i): i is Item & { kind: "user" } => i.kind === "user" && !i.parent);
    for (const u of users) delete u.checkpoint;
    const norm = (x: string | undefined) => (x ?? "").replace(/\s+/g, " ").trim();
    let from = 0;
    for (const snap of this.checkpoints.snaps) {
      if (snap.kind !== "turn" || snap.n === undefined) continue;
      const want = norm(snap.text);
      let best = -1;
      for (let j = from; j < users.length; j++) {
        if (norm(users[j]!.text) !== want) continue;
        if (best < 0 || Math.abs(j - snap.n) < Math.abs(best - snap.n)) best = j;
        if (j >= snap.n) break;
      }
      if (best < 0) continue;
      users[best]!.checkpoint = snap.seq;
      from = best + 1;
    }
  }

  /** A user item that can be rewound to, and its snapshot. */
  private rewindTarget(itemId: string): { item: Item & { kind: "user" }; snap: Snap } {
    const item = this.timeline.get(itemId);
    if (item?.kind !== "user" || item.parent) throw new Error("rewind needs `item`: a message of yours in this chat");
    const snap = item.checkpoint !== undefined ? this.checkpoints.get(item.checkpoint) : undefined;
    if (!snap) throw new Error("That message has no checkpoint: only messages sent from this chat since checkpoints began can be rewound to");
    if (this.busy || this.state.phase !== "idle") throw new Error(`Wait until ${this.agent} is done, or press Esc, before rewinding.`);
    return { item, snap };
  }

  /**
   * How the agent's session follows a rewind to `item`: its own (`rewind`, else `fork`) at the matching
   * message, else a new session that carries what is kept as a portable handoff. A message from an
   * earlier agent's part of the chat (a segment) is always a handoff: this agent's session never held it.
   */
  private async rewindPoint(item: Item & { kind: "user" }): Promise<string | null> {
    const agent = this.requireAgent();
    if (this.frozenIds.has(item.id) || !agent.fork || !agent.forkPoints) return null;
    const norm = (x: string) => x.replace(/\s+/g, " ").trim();
    const typed = (i: Item & { kind: "user" }) => norm(typedText(i.text, i.skills));
    const want = typed(item);
    const own = this.timeline.items.filter((i): i is Item & { kind: "user" } => i.kind === "user" && !i.parent && !this.frozenIds.has(i.id));
    // Counted from the end: the session may hold older messages a segment shows instead.
    const after = own.slice(own.indexOf(item) + 1).filter((i) => typed(i) === want).length;
    const points = (await agent.forkPoints()).filter((p) => norm(this.asTyped(p.text)) === want);
    return points[points.length - 1 - after]?.id ?? null;
  }

  /** What a rewind to `item` would do (the confirmation): the files it changes, and how the conversation goes back. */
  async rewindPreview(itemId: string): Promise<Rec> {
    const { item, snap } = this.rewindTarget(itemId);
    const point = await this.rewindPoint(item);
    if (point === null && !this.opts.segments) throw new Error(`${this.agent} can't rewind its session in this chat`);
    let files: Rec;
    if (!snap.commit) {
      files = { restorable: false, reason: this.state.checkpoints.reason ?? "the files weren't captured before this message" };
    } else {
      try {
        const p = await this.checkpoints.plan(snap.seq);
        const sum = (k: "added" | "removed") => p.changes.reduce((a, c) => a + (c[k] ?? 0), 0);
        files = {
          restorable: true, token: p.token, count: p.changes.length, added: sum("added"), removed: sum("removed"),
          changes: p.changes.slice(0, REWIND_LIST).map((c: FileChange) => ({ path: c.path, status: c.status, added: c.added, removed: c.removed })),
          outside: p.outside.slice(0, REWIND_LIST), outsideCount: p.outside.length,
        };
      } catch (e) {
        files = { restorable: false, reason: errText(e) };
      }
    }
    return { text: this.asTyped(typedText(item.text, item.skills)), conversation: point === null ? "handoff" : "native", agent: this.agent, files };
  }

  /**
   * Rewinds the chat to before `item`: the agent's session goes back (rewindPoint), the timeline with it,
   * and with `files` the folder is put back as the snapshot before that message found it. `token`: the
   * preview's, so files changed since the confirmation are never lost unseen. Resolves with the
   * message as typed, for the composer.
   */
  async rewind(itemId: string, o: { files: boolean; token: string | null }): Promise<{ text: string; restored: number | null }> {
    const { item, snap } = this.rewindTarget(itemId);
    if (o.files && (!snap.commit || !o.token)) throw new Error("rewind with `files` needs the `token` of rewind_preview");
    const agent = this.requireAgent();
    const point = await this.rewindPoint(item);
    if (point === null && !this.opts.segments) throw new Error(`${this.agent} can't rewind its session in this chat`);
    // Refused before the conversation moves: the files changed since the confirmation showed them.
    if (o.files) {
      const fresh = await this.checkpoints.plan(snap.seq);
      if (fresh.token !== o.token) throw new Error("The files changed since this rewind was shown: look at it again");
    }
    const text = this.asTyped(typedText(item.text, item.skills));
    // The message's snapshot and later ones go before the timeline is rebuilt, so none lands on another message.
    if (point !== null) {
      await (agent.rewind ? agent.rewind(point) : agent.fork!(point));
      this.checkpoints.truncate(snap.seq);
      await this.afterSessionChange(false, true);
    } else {
      this.checkpoints.truncate(snap.seq);
      await this.rewindByHandoff(item);
    }
    let restored: number | null = null;
    if (o.files) {
      try {
        restored = (await this.checkpoints.restore(snap.commit!, o.token!)).changed;
      } catch (e) {
        this.notice("error", `The conversation was rewound, but the files weren't: ${errText(e)}`);
      }
    }
    if (this.state.checkpoints.available) void this.checkpoints.capture("end");
    const how = point === null ? ` ${this.agent} starts a new session with the conversation before it.` : "";
    const filesText = restored === null ? "" : restored ? ` ${restored === 1 ? "1 file is" : `${restored} files are`} as they were then.` : " The files were already as they were then.";
    this.notice("info", `Rewound to before “${oneLine(text)}”.${filesText}${how}`);
    return { text, restored };
  }

  /**
   * A rewind the agent can't make in its own session: what came before `item` becomes the chat's
   * segments (an earlier agent's part cut at `item`, or this agent's own part as one more), the agent
   * starts a new session, and its next prompt carries all of them (portable.ts).
   */
  private async rewindByHandoff(item: Item & { kind: "user" }): Promise<void> {
    const seg = this.opts.segments!;
    const me = this.adapter.id;
    const old = seg.data?.segments ?? [];
    const isUser = (i: Item) => i.kind === "user" && !i.parent;
    const segments: Segment[] = [];
    if (this.frozenIds.has(item.id)) {
      for (const s of old) {
        const k = s.items.findIndex((i) => i.id === item.id);
        if (k < 0) {
          segments.push(s);
          continue;
        }
        const kept = s.items.slice(0, k);
        if (kept.some(isUser)) segments.push({ ...s, items: kept });
        break;
      }
    } else {
      segments.push(...old);
      const own = this.timeline.items.slice(0, this.timeline.items.indexOf(item)).filter((i) => !this.frozenIds.has(i.id) && i.kind !== "notice");
      if (own.some(isUser)) segments.push({ provider: me, name: this.agent, model: this.agentSelection(), skip: seg.data?.current.skip ?? 0, items: seg.freeze(own, old.length) });
    }
    if (segments.length) {
      seg.data = { v: 1, segments, current: { provider: me, skip: 0 }, pending: { full: true } };
      seg.save();
    } else seg.reset();
    await this.requireAgent().newSession();
    const t = this.newTimeline();
    this.withSegments(t);
    this.replaceTimeline(t);
    await this.afterSessionChange(true);
  }

  /** /resume's list (host/sessions.ts): `here` sessions switch this chat; another folder's opens a chat there (the client's). */
  async sessions(a: Rec): Promise<SessionList> {
    return this.catalog.list(a.scope === "all" ? "all" : "cwd", {
      query: typeof a.query === "string" ? a.query : "", refresh: a.refresh === true,
    });
  }

  async filesOp(query: string, limit?: number): Promise<{ files: string[] }> {
    return { files: await this.files.search(String(query ?? ""), typeof limit === "number" ? limit : 50) };
  }

  async clipboardImage(): Promise<ImageFile | PdfFile | { path: null }> {
    return (await this.opts.attachments.fromClipboardAny()) ?? { path: null };
  }

  /** detach_image: the chip's ✕. A held or queued message that lists the image keeps it (a guard for other clients: protocol.md "Attachments"). */
  detachImage(path: string): Record<string, never> {
    if (![...this.held, ...this.unconfirmed.values()].some((m) => m.images.includes(path))) this.opts.attachments.remove(path);
    return {};
  }

  /** sweep_attachments: `open`, the chats with a pane in the app's layout (the mod's orphan sweep). */
  sweepAttachments(open: unknown): { removed: string[] } {
    if (!Array.isArray(open)) throw new Error("sweep_attachments needs open: the chats with a pane");
    const stateDir = this.opts.stateDir;
    const live = (chat: string) => {
      const r = stateDir ? readRegistry(stateDir, chat) : null;
      return Boolean(r?.pid && pidAlive(r.pid));
    };
    const removed = this.opts.attachments.sweepClosed(new Set(open.map(String)), live);
    if (removed.length) this.opts.log(`removed the attachments of closed chats: ${removed.join(", ")}`);
    return { removed };
  }

  history(before: string, limit?: number): { items: WireItem[]; hasOlder: boolean } {
    const r = this.timeline.older(String(before ?? ""), typeof limit === "number" && limit > 0 ? Math.min(limit, 500) : 100);
    for (const it of r.items) this.render.prepare(it);
    return { items: r.items.map(toWire), hasOlder: r.hasOlder };
  }

  historyWindow(target: string, gaps: { before: string; after?: string }[]) {
    const items = this.timeline.items;
    const index = new Map(items.map((item, i) => [item.id, i]));
    const at = index.get(target);
    for (const { before, after } of gaps) {
      const right = index.get(before);
      const left = after ? index.get(after) : -1;
      if (right == null || left == null || at == null || at <= left || at > right) continue;
      const start = Math.max(left + 1, at - (at === right ? 100 : 50));
      const end = Math.min(right, start + 100);
      const page = items.slice(start, end);
      for (const it of page) this.render.prepare(it);
      return { before, after, items: page.map(toWire), earlier: start > left + 1, later: end < right };
    }
    throw new Error("History changed. Search again.");
  }

  find(query: unknown): FindResult {
    return findInItems(this.timeline.items, typeof query === "string" ? query : "");
  }

  /** `shell`: a `!command`, run by the agent as the person's own (protocol v3.8). */
  async shell(command: string): Promise<Record<string, never>> {
    const cmd = command.trim();
    if (!cmd) throw new Error("Nothing to run");
    if (!this.adapter.shell || !this.state.capabilities.shell) throw new Error(`${this.agent} can't run shell commands from the chat.`);
    const agent = this.requireAgent();
    const run = agent.shellRun === true && !this.busy;
    if (run) {
      this.expectRun++;
      this.set({ phase: "working" });
      this.terminalState("working");
    }
    try {
      await agent.shell!({ id: randomUUID(), command: cmd });
    } catch (e) {
      if (run && this.expectRun > 0 && !this.runActive) {
        this.expectRun--;
        if (this.expectRun === 0 && this.state.phase === "working") {
          this.set({ phase: "idle" });
          this.terminalState("idle");
        }
      }
      throw e;
    }
    return {};
  }

  /** `background_stop`: one task, or (no `task`) every one listed. */
  async backgroundStop(task: unknown): Promise<Record<string, never>> {
    const a = this.requireAgent();
    if (!a.stopTask) throw new Error(`${this.agent} can't stop background work from the chat.`);
    if (typeof task === "string" && task && !this.state.background.some(t => t.id === task)
        && !Object.values(this.state.foreground ?? {}).includes(task)) throw new Error("Task already ended");
    const ids = typeof task === "string" && task ? [task] : this.state.background.map((t) => t.id);
    await Promise.all(ids.map((id) => a.stopTask!(id)));
    return {};
  }

  async backgroundOutput(task: unknown) {
    const a = this.requireAgent();
    if (!a.taskOutput || typeof task !== "string" || !this.state.background.some((t) => t.id === task && t.output)) throw new Error("That task has no output to show");
    const result = await a.taskOutput(task);
    const lines = result.text ? toSpanLines(result.text.replace(/\n$/, "").split("\n")) : [];
    return { ...result, lines };
  }

  toolOutput(itemId: string): { text: string } {
    const it = this.timeline.get(String(itemId ?? ""));
    if (!it || it.kind !== "tool") throw new Error("No such tool item");
    return { text: this.timeline.fullOutput.get(it.id) ?? it.output };
  }

  // ---------------------------------------------------------------- hand-off to the agent's TUI

  /** Where the TUI reports the session it is on (Pi's lock extension, HERDR_CHAT_HANDOFF). */
  private handoffPath(): string | null {
    return this.opts.stateDir ? join(this.opts.stateDir, "handoff", `${this.opts.chat}.json`) : null;
  }

  private readHandoffFile(): { sessionFile?: string; pid?: number } | null {
    const p = this.handoffPath();
    if (!p) return null;
    try {
      const r = JSON.parse(readFileSync(p, "utf8"));
      return r && typeof r === "object" ? r : null;
    } catch {
      return null;
    }
  }

  private handoffTimer: NodeJS.Timeout | null = null;
  private handoffBusy = false;
  private hcFailures = 0;

  private watchHandoff(): void {
    this.stopHandoffWatch();
    this.hcFailures = 0;
    this.handoffTimer = setInterval(() => void this.handoffTick(), this.opts.handoffPollMs ?? 2000);
    this.handoffTimer.unref();
  }

  private stopHandoffWatch(): void {
    if (this.handoffTimer) clearInterval(this.handoffTimer);
    this.handoffTimer = null;
  }

  /** One look at the hand-off: resume once the TUI's terminal is finished or gone and no TUI process is left. */
  private async handoffTick(): Promise<void> {
    const h = this.state.handoff;
    if (this.state.phase !== "handoff" || !h) return this.stopHandoffWatch();
    if (this.handoffBusy) return;
    this.handoffBusy = true;
    try {
      if (h.terminal && this.hcFailures < 5) {
        const t = await this.tuiTerminal(h.terminal);
        if (t === "live") return;
        if (t === "unknown") {
          this.hcFailures++;
          return;
        }
        // Finished or gone: resume once the TUI process is gone too (it may still be writing).
      } else if (Date.now() - h.since < (this.opts.handoffGraceMs ?? 60_000)) return;
      if (await this.tuiHolder()) return;
      if (this.state.phase !== "handoff" || this.state.handoff?.since !== h.since) return;
      this.opts.log(`hand-off over (${h.terminal ? `terminal ${h.terminal} ended` : "no TUI process left"}): resuming`);
      await this.resume({ auto: true }).catch((e) => this.opts.log(`resume after the hand-off failed: ${errText(e)}`));
    } finally {
      this.handoffBusy = false;
    }
  }

  /** `hc get <terminal>`: "live", "gone" (finished or no such terminal), or "unknown" (hc failed). */
  private tuiTerminal(address: string): Promise<"live" | "gone" | "unknown"> {
    return new Promise((resolve) => {
      execFileResolved(this.opts.hcCommand ?? "hc", ["get", address, "--json"], { timeout: 5000 }, (err, stdout, stderr) => {
        for (const text of [stdout, stderr]) {
          let r: Rec;
          try {
            r = JSON.parse(String(text));
          } catch {
            continue;
          }
          if (r?.error?.kind === "not_found") return resolve("gone");
          if (r?.state === "finished") return resolve("gone");
          if (r?.state === "live") return resolve("live");
        }
        this.opts.log(`hc get ${address} failed: ${err ? errText(err) : "unexpected output"}`);
        resolve("unknown");
      });
    });
  }

  /** A live TUI process on the session: the pid the lock extension reported, the agent's own guard, else a process scan. */
  private async tuiHolder(): Promise<number | null> {
    const f = this.readHandoffFile();
    if (typeof f?.pid === "number" && f.pid !== process.pid && pidAlive(f.pid)) return f.pid;
    const file = this.state.sessionFile;
    const agent = file ? this.adapter.sessionHolder?.(file) : null;
    if (agent) return agent.pid;
    return this.processHolder(this.state.handoff?.argv ?? []);
  }

  /** A process whose argv names the TUI's session (its last argument) and the agent's program. */
  private processHolder(argv: string[]): Promise<number | null> {
    const token = argv.at(-1);
    // The TUI's own program: past its env (process.ts withEnv), and past node before a script (Windows).
    const run = unwrapEnv(argv).argv;
    const program = programName(run[0] ?? "") === "node" && run[1] ? run[1] : run[0];
    if (!token || !program) return Promise.resolve(null);
    const names = new Set(["pi", "claude", "codex", programName(program)]);
    return commandLines().then((procs) => {
      for (const { pid, args } of procs) {
        if (pid === process.pid || !args.includes(token)) continue;
        if (args.some((a) => CHAT_HOST.test(a))) continue; // a chat host, not a TUI
        if (args.slice(0, 3).some((a) => names.has(programName(a)))) return pid;
      }
      return null;
    }, () => null);
  }

  /** handoff_started: the client reports the TUI's terminal; the host watches it from now on. */
  handoffStarted(terminal: string): Record<string, never> {
    if (!terminal) throw new Error("handoff_started needs `terminal`");
    const h = this.state.handoff;
    if (this.state.phase !== "handoff" || !h) throw new Error(`${this.agent} is not open in its terminal UI.`);
    this.hcFailures = 0;
    if (h.terminal !== terminal) this.set({ handoff: { ...h, terminal } });
    return {};
  }

  /** Stops the agent so its TUI can take the session. `argv` is the TUI's command, run in the chat's cwd. */
  async handoff(): Promise<{ sessionFile: string; argv: string[] }> {
    const file = this.state.sessionFile;
    if (!file) throw new Error("This chat has no session file to hand off");
    if (this.state.phase === "handoff" && this.state.handoff) return { sessionFile: file, argv: this.state.handoff.argv };
    if (this.state.phase === "conflict" && this.state.conflict) throw new Error(`${this.conflictText(this.state.conflict)} ${this.conflictWayOut(this.state.conflict)}`);
    const hf = this.handoffPath();
    if (hf) rmSync(hf, { force: true });
    const argv = this.adapter.tuiCommand(this.sessionId ?? file, { handoffFile: hf });
    if (this.adapter.alive && this.busy) {
      const { restored } = await this.abort();
      if (restored.length) this.set({ editorText: restored.join("\n\n") });
      const t0 = Date.now();
      while (this.runActive && Date.now() - t0 < 5000) await new Promise((r) => setTimeout(r, 50));
    }
    await this.stopAgent();
    this.set({ phase: "handoff", error: null, handoff: { argv, terminal: null, since: Date.now() } });
    this.watchHandoff();
    this.terminalState("idle");
    this.opts.onSessionFile?.(file);
    return { sessionFile: file, argv };
  }

  /**
   * Restarts the agent on the session. After a hand-off: on the session the
   * TUI ended on (a fork or /resume there), when it reported one. `auto`: the
   * hand-off watch saw the TUI end.
   */
  async resume(opts: { auto?: boolean } = {}): Promise<void> {
    this.stopHandoffWatch();
    const fromHandoff = this.state.phase === "handoff";
    let file = this.state.sessionFile;
    if (fromHandoff) {
      const holder = opts.auto ? null : await this.tuiHolder();
      const r = this.readHandoffFile();
      const hf = this.handoffPath();
      if (hf) rmSync(hf, { force: true });
      if (typeof r?.sessionFile === "string" && r.sessionFile !== file && existsSync(r.sessionFile)) {
        file = r.sessionFile;
        this.set({ sessionFile: file });
        this.opts.onSessionFile?.(file);
        this.notice("info", "Continuing on the session the terminal UI ended on.");
      }
      if (holder) this.notice("warning", `${this.agent}'s terminal UI is still running (pid ${holder}). Quit it there: two ${this.agent} processes writing one session corrupt it.`);
      this.set({ handoff: null });
    }
    if (this.adapter.alive) await this.stopAgent();
    this.start(file, { agentGuard: !fromHandoff });
    await this.whenReady(30_000);
    if (this.state.phase === "error") throw new Error(this.state.error ?? `${this.agent} failed to start`);
  }

  async shutdown(): Promise<void> {
    this.stopHandoffWatch();
    this.limitKeeper.dispose();
    this.secrets.close();
    setSecretBrokerEnv(null, null);
    for (const s of this.sinks) s.bye("shutdown");
    await this.stopAgent();
    this.opts.onShutdown?.();
  }

  /** Colors for host-rendered SVGs; the closed mermaid blocks are re-rendered and re-sent. */
  setTheme(colors: unknown, dark: unknown): void {
    if (!colors || typeof colors !== "object") throw new Error("set_theme needs `colors`");
    if (!this.render.setTheme(colors as Rec, dark !== false)) return;
    for (const it of this.timeline.items) if (this.render.hasMermaid(it) || (it.kind === "tool" && (it.art?.dark || it.art?.page || it.detail.type === "web" || (it.detail.type === "generic" && it.detail.server === "github")))) this.timeline.touch(it.id);
    this.schedule();
  }

  /** The `op` dispatcher used by the server. */
  async op(name: string, a: Rec): Promise<unknown> {
    switch (name) {
      case "send": {
        const from = typeof a.from === "string" ? a.from : undefined;
        const own = a.source !== "external" && !from; // the person's draft, not another sender's message
        const text = String(a.text ?? "");
        // A draft the client won't hear was rejected (the failed `send` gives it back otherwise) goes back to the composer.
        const onRejected = own ? (unheard: boolean) => { if (unheard) this.returnToComposer([text]); } : undefined;
        if (own && a.freshSession === true) {
          if (!text.trim() && !a.images?.length) throw new Error("Nothing to send");
          if (this.busy || this.held.length || this.heldSending) {
            const images = Array.isArray(a.images) ? a.images.map(String) : [];
            this.held.push({ id: randomUUID(), text, images, freshSession: true });
            this.publishQueue();
            this.drainHeld();
            return { disposition: "queued" };
          }
          await this.freshSession();
        } else if (own && a.compactFirst === true) {
          const agent = this.requireAgent();
          if (!this.state.usage?.compactAt || this.state.usage.compactAt > Date.now() || this.busy || this.held.length) {
            throw new Error("Context changed. Review the message and send again.");
          }
          if (!text.trim() && !a.images?.length) throw new Error("Nothing to send");
          const abort = this.abortSeq;
          const session = this.state.sessionFile;
          const deadline = Date.now() + 85_000;
          this.set({ phase: "compacting" });
          try {
            await agent.compact();
          } finally {
            if (this.state.phase === "compacting") this.set({ phase: "idle" });
          }
          // Stop or a client timeout can return the draft while the agent still finishes compaction.
          if (abort !== this.abortSeq || Date.now() > deadline) throw new Error("Send cancelled during compaction");
          if (session !== this.state.sessionFile || this.state.phase !== "idle" || this.busy) throw new Error("Session changed during compaction");
        }
        return this.send({ text: a.text, images: a.images, mode: a.mode, source: own ? "composer" : "external", from, decline: a.decline === true }, { onRejected });
      }
      case "limit_recovery":
        return this.limitKeeper.change({
          ...(typeof a.autoResume === "boolean" ? { autoResume: a.autoResume } : {}),
          ...(typeof a.snooze === "boolean" ? { snooze: a.snooze } : {}),
        });
      case "refresh_limits":
        await this.adapter.refreshLimits?.();
        return { limits: this.state.limits };
      case "mcp_disable": {
        const mcp = this.requireAgent().mcpSignIn;
        if (!mcp?.disable || !this.state.mcpIssues?.some(x => x.server === a.server)) throw new Error("Server unavailable");
        await mcp.disable(a.server);
        return {};
      }
      case "mcp_sign_in_start":
        return this.mcpSignInStart(String(a.item ?? ""));
      case "mcp_sign_in_complete":
        return this.mcpSignInComplete(String(a.item ?? ""), typeof a.callbackUrl === "string" && a.callbackUrl.trim() ? a.callbackUrl : null);
      case "secret_bw_status":
        return this.secrets.bwStatus(a.vault === "work" ? "work" : "personal");
      case "secret_bw_unlock":
        return this.secrets.bwUnlock(a.vault === "work" ? "work" : "personal", String(a.password ?? ""));
      case "secret_bw_sync":
        return this.secrets.bwSync(a.vault === "work" ? "work" : "personal");
      case "secret_bw_lock":
        this.secrets.bwLock(a.vault === "work" ? "work" : "personal");
        return {};
      case "secret_submit": {
        const itemId = String(a.item ?? "");
        const entries = (a.entries && typeof a.entries === "object" ? a.entries : {}) as Record<string, SecretEntryAnswer>;
        const lease = a.lease === true;
        const res = await this.secrets.submit(itemId, entries, lease);
        this.timeline.updateSecretRequest(itemId, { state: "saved", source: res.source, leased: res.leased });
        this.flush();
        if (!this.secrets.hasPending() && !this.dialogs.length) {
          this.terminalState(this.busy ? "working" : "idle");
        }
        return res;
      }
      case "secret_decline": {
        const itemId = String(a.item ?? "");
        this.secrets.decline(itemId);
        this.timeline.updateSecretRequest(itemId, { state: "declined" });
        this.flush();
        if (!this.secrets.hasPending() && !this.dialogs.length) {
          this.terminalState(this.busy ? "working" : "idle");
        }
        return {};
      }
      case "secret_stage_pasted": {
        const list = Array.isArray(a.secrets) ? a.secrets.map((x: any) => ({ name: String(x?.name ?? "SECRET"), value: String(x?.value ?? "") })) : [];
        return this.secrets.stagePasted(list);
      }
      case "save_plan":
        return this.savePlan(String(a.item ?? ""), a.to === "downloads" ? null : String(a.path ?? ""));
      case "abort":
        return this.abort();
      case "force_stop":
        if ((!this.busy && this.expectRun === 0) || !this.runAborted) throw new Error("The interrupted run has already ended");
        await this.stopAgent(true);
        this.runAborted = false;
        this.set({ phase: "exited", error: null, background: [] });
        this.terminalState("idle");
        this.notice("info", "Agent stopped. Send a message to restart it.");
        return {};
      // `message`, not `id`: `id` is the request's own.
      case "queue_remove":
        return this.queueRemove(String(a.message ?? ""));
      case "queue_revise":
        return this.reviseQueue(String(a.message ?? ""), String(a.action ?? ""), a);
      case "queue_edit":
        return this.queueEdit(String(a.message ?? ""));
      case "queue_move":
        return this.queueMove(String(a.message ?? ""), String(a.to ?? ""));
      case "dialog_answer":
        return this.dialogAnswer(a);
      case "ack_editor_text":
        return this.ackEditorText();
      case "models":
        return this.models();
      case "switch_agent":
        return this.switchAgent(String(a.provider ?? ""));
      case "set_model": {
        // `id` is the request's own id, so the model id is `modelId` (or `model: "provider/id"`).
        let provider = String(a.provider ?? "");
        let modelId = String(a.modelId ?? "");
        const m = typeof a.model === "string" ? /^([^/]+)\/(.+)$/.exec(a.model) : null;
        if (m) [provider, modelId] = [m[1]!, m[2]!];
        if (!provider || !modelId) throw new Error("set_model needs `provider` and `modelId`");
        await this.setModel(provider, modelId);
        return {};
      }
      case "set_tier": {
        const agent = this.requireAgent();
        if (!agent.setTier) throw new Error("Service tiers unavailable");
        await agent.setTier(String(a.model ?? ""), a.tier === null ? null : String(a.tier));
        return {};
      }
      case "set_thinking":
        await this.setThinking(String(a.level ?? ""));
        return {};
      case "set_permission_mode":
        await this.setPermissionMode(String(a.mode ?? ""));
        return {};
      case "compact":
        await this.compact(typeof a.instructions === "string" && a.instructions ? a.instructions : undefined);
        return {};
      case "new_session":
        await this.newSession();
        return {};
      case "toggle_read":
        if (this.busy || this.dialogs.length || this.state.phase !== "idle") throw new Error("Finish the current turn first");
        this.terminalState(this.unread ? "idle" : "done");
        return { unread: this.unread };
      case "set_watched":
        this.watched = a.on === true;
        return {};
      case "set_name":
        await this.setName(String(a.name ?? ""));
        return {};
      case "fork_points":
        return this.forkPoints();
      case "fork":
        return this.fork(String(a.point ?? ""));
      case "html_preview": {
        const html = typeof a.html === "string" ? a.html : "";
        if (!html.trim()) throw new Error("html_preview: no HTML");
        if (!this.opts.imageDir) throw new Error("html_preview: this host has no image folder");
        return htmlPreview(html, join(this.opts.imageDir, "pages"), this.opts.cwd);
      }
      case "expand_skill": {
        const command = String(a.command ?? "");
        if (!this.menu().some(c => c.source === "skill" && c.name === command)) throw new Error("Unknown skill");
        const path = await this.requireAgent().skillPath?.(command);
        if (!path) throw new Error("This agent did not provide a local skill file");
        return { text: await editableSkill(path) };
      }
      case "side_chat":
        return this.sideChat(a.after ? String(a.after) : undefined);
      case "rewind_preview":
        return this.rewindPreview(String(a.item ?? ""));
      case "rewind":
        return this.rewind(String(a.item ?? ""), { files: a.files === true, token: typeof a.token === "string" ? a.token : null });
      case "sessions":
        return this.sessions(a);
      case "switch_session":
        await this.switchSession(String(a.path ?? ""));
        return {};
      case "files":
        return this.filesOp(a.query, a.limit);
      case "clipboard_image":
        return this.clipboardImage();
      case "attach_image":
        return this.opts.attachments.fromFile(String(a.path ?? ""));
      case "desktop_icons":
        return { paths: this.opts.imageDir && Array.isArray(a.names) ? await desktopIcons(this.opts.imageDir, a.names) : {} };
      case "stage_file":
        return this.opts.attachments.stage(String(a.path ?? ""));
      case "stash_files":
        return this.opts.attachments.stash(String(a.entry), String(a.action), Array.isArray(a.paths) ? a.paths.map(String) : []);
      case "attach_file":
        return this.opts.attachments.fromPdf(String(a.path ?? ""));
      case "detach_image":
        return this.detachImage(String(a.path ?? ""));
      case "sweep_attachments":
        return this.sweepAttachments(a.open);
      case "prompt_link": {
        // Item ids are local to a host process. The ordinal disambiguates repeated prompts.
        const prompts = this.timeline.items.filter(it => it.kind === "user" && !it.parent);
        const index = a.key ? Number(String(a.key).split("-")[0]) : prompts.findIndex(it => it.id === a.item);
        const item = prompts[index];
        if (!item || item.kind !== "user") throw new Error("Prompt not found in this chat");
        const digest = createHash("sha256").update(JSON.stringify([this.state.sessionFile, item.text])).digest("hex").slice(0, 20);
        const key = index + "-" + digest;
        if (a.key && a.key !== key) throw new Error("The prompt or session has changed");
        return { key, item: item.id };
      }
      case "branch_context": {
        if (a.session !== this.state.sessionFile) throw new Error("This is a different session");
        if (this.busy || this.state.historyPending) throw new Error("Wait for the response to finish");
        const turns = this.timeline.items.filter(it => !it.parent && (it.kind === "user" || it.kind === "assistant"));
        let count = 0;
        const start = turns.findIndex(it => it.kind === "user" && count++ === a.base);
        if (start < 0) throw new Error("Send a message here first");
        const messages = turns.slice(start).flatMap(it => (it.kind === "assistant" || it.kind === "user") && it.text?.trim() ? [{ role: it.kind, text: it.text }] : []);
        if (!messages.some(m => m.role === "assistant")) throw new Error("Finish a turn here first");
        return { messages };
      }
      case "history_window":
        return this.historyWindow(a.target, a.gaps);
      case "history":
        return this.history(a.before, a.limit);
      case "find":
        if (a.incremental) {
          const items = this.timeline.items;
          const offset = a.after ? items.findIndex(it => it.id === a.after) + 1 : 0;
          if (a.after && !offset) return this.find(a.query);
          const end = Math.min(items.length, offset + (offset ? 1000 : 100));
          const result = findInItems(items.slice(offset, end), String(a.query ?? ""));
          return { ...result, next: end < items.length ? items[end - 1]?.id : null };
        }
        return this.find(a.query);
      case "media_retry":
        return { retried: this.retryMedia(typeof a.item === "string" ? [a.item] : undefined) };
      case "tool_output":
        return this.toolOutput(a.item);
      case "shell":
        return this.shell(String(a.command ?? ""));
      case "background_stop":
        return this.backgroundStop(a.task);
      case "background_output":
        return this.backgroundOutput(a.task);
      case "handoff":
        return this.handoff();
      case "handoff_started":
        return this.handoffStarted(String(a.terminal ?? ""));
      case "take_over":
        await this.takeOver();
        return {};
      case "utility": {
        // A terminal utility built-in (/login, /settings…): the argv to run, cwd = the chat's.
        const c = this.state.commands.find((x) => x.source === "builtin" && x.name === String(a.name ?? "") && x.argv);
        if (!c) throw new Error(`${this.agent} has no /${String(a.name ?? "")}`);
        return { argv: c.argv };
      }
      case "resume":
        await this.resume();
        return {};
      case "shutdown":
        setImmediate(() => void this.shutdown());
        return {};
      case "set_theme":
        this.setTheme(a.colors, a.dark);
        return {};
    }
    throw new Error(`Unknown op: ${name}`);
  }
}
