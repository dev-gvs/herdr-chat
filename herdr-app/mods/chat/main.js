// chat (the herdr-chat mod): an agent (Pi, Claude Code, Codex) as a native chat in a Herdr tab. A `tab.new {mod: "chat",
// props: {chat, cwd}}` pane. It finds (or starts) the chat's herdr-chat-host in
// a herdr-core terminal whose pane sits in this tab, hidden (hostpane.js: the
// tab and the agents list show the agent's status, nothing draws the host),
// connects over TCP and renders the host's timeline. It never talks to Pi directly.
//
// Modules: connection (host life + socket), hostpane (the host's hidden pane), store (state + items), rows
// (items → timeline rows: work groups, footers, activity), timeline (own
// measured scroller), cards (rows), rich (blocks, code, diffs, output),
// composer (text, keys, the card), chrome (footer controls, statuses,
// widgets, queue, the plan strip, empty state), menus (slash/@ menus, pickers), dialogs,
// files (open in an editor), keymap (its key bindings, kept when Herdr rebuilds
// the app's keymap), findbar (find in chat), quote (quote and reply), debug (E2E dump).
//
// Commands (`chat.<c>`, also how E2E drives what a click does):
//   focus · toggle:<id> (an item, a group `g-…`, `code:…`, `plan:<id>`) · click:<control>
//   · scroll:up|down · scroll:by:<dy> (the timeline by dy layout px: a wheel event of dy × the UI zoom pt) · hover:<itemId> · svghover:<itemId>:<k> (a diagram's ⤢ hint) · key:<k> · drop:<paths> · clear · type:<text>
//   · wheel:<dy> (the open menu or picker, as the mouse wheel does) · outside (a press outside it)
//   · shortcut:<action> (keys.default.json's actions, as their keys do) · find:type:<query>|next|prev|close (the find bar)
//   controls: chip:model|thinking|permission, latest, send, stop, restart,
//   dialog:submit|cancel|choice:<id>|reason:<text>|other:<q>:<text>,
//   picker:<n>, picker:scope:<n> (its scope tabs: /resume's folder/all, /model's accounts), copy:<itemId>, edit:<itemId>, open:<itemId>, enlarge:<itemId>:<k> (the viewer: viewer.js, its own viewer:… commands), mdimg:<itemId>:<k> (an answer's k-th drawn image, its gallery: mdimages.js), mdmenu:<itemId>:<k>[:<item>[:<folder to save in>]] (an answer's k-th image's right-click menu, or its item: mediamenu.js), mdretry:<itemId> (its failed images fetched again),
//   reply:<itemId>, reply:cancel, quote:<itemId> (the clipboard's passage), go:<itemId> (a quote card: scroll to the answer),
//   enlarge:chip:<i>, chip-x:<i> (a composer image chip's thumbnail and ✕),
//   turndiff:<changed id>:<i> (a changed-files card's file i: the run's diff at it; turndiff.js has its own turndiff:… commands),
//   widget:<key>, status:hide|show:<key>, queue:edit|move|remove:<message id> (a queued row),
//   status:toggle-hidden, statuses (the +N popover), plan (opens or closes the plan strip's steps),
//   handoff:return|show|close|cancel (the hand-off banner), conflict:go|take

import { appName } from "./workicons.js";
import { View, div } from "gpui-kit";
import { fps_monitor } from "gpui-fps";
import { v_flex, h_flex, Popup, TextView } from "gpui-base";
import { agents, appHome, closeOverlay, focused, hc, home, layout, nextCommand, notify, openOverlay, panes, props, run, settings, setShared, shared, spaces, terminals, theme, updates, window as appWindow } from "herdr";
import { modPanes, readDoc } from "./place.js";
import { getDoc, hideHost, locate } from "./hostpane.js";
import { SHORTCUTS, actionName, chordOf, errors as keyErrors, keyHint, loadShortcuts, shortcuts, withKey } from "./shortcuts.js";
import { keepKeys } from "./keymap.js";
import { Connection, NotTaken, settingsPath, readConfig, readRegistry, registeredHost, runsHost } from "./connection.js";
import { installedAgents, probingNow, readCatalog, refreshCatalog, resolveCatalogScope } from "./catalog.js";
import { ModelPicker } from "./modelpicker.js";
import { Store } from "./store.js";
import { Timeline } from "./timeline.js";
import { readTimelinePosition, rememberTimelinePosition } from "./scrollmem.js";
import { WorkGroupScroller } from "./workscroll.js";
import { ThreadAnnouncer, withA11y } from "./announcer.js";
import { lineOf, planProgress, row, samePlan } from "./cards.js";
import { liveActivity, startingLabel } from "./activity.js";
import { buildRows, cardLive, groupCards } from "./rows.js";
import { isAgentSwitch, switchLabel } from "./switchrow.js";
import { space } from "./space.js";
import { branchChip, emptyState, folderChip, footerControls, planStrip, queueChips, queueLabels, recentSessions, widgetTray } from "./chrome.js";
import { openFile } from "./files.js";
import { openWithSystem, pickFiles } from "./attach.js";
import { TurnDiff } from "./turndiff.js";
import { Composer, promptLengthMessage, rank, stopButton, richText, setRichText } from "./composer.js";
import { Picker, menuView, slashItems, wheel as wheelMenu } from "./menus.js";
import { DialogCard } from "./dialogs.js";
import { rewindCard } from "./rewind.js";
import { ChildApprovals } from "./childapprovals.js";
import { Debug } from "./debug.js";
import { Updater, quiet } from "./update.js";
import { clearWraps } from "./codeactions.js";
import { tableMenuState } from "./tablemenu.js";
import { uiSize, diffTheme, changeAppearance, loadAppearance, appearanceKey, font } from "./appearance.js";
import { syncShine } from "./shine.js";
import { CodeView, owners } from "./codeview.js";
import { Viewer, readSvgSize } from "./viewer.js";
import { blockImages, gallery, mediaSource } from "./mdimages.js";
import { PLATFORM, reducedMotion } from "./platform.js";
import { MediaMenu, saveAttachment } from "./mediamenu.js";
import { FileLinkMenu } from "./linkmenu.js";
import { isExternalUrl, parseFileTarget } from "./mdlinks.js";
import { TermBar } from "./termbar.js";
import { FindBar } from "./findbar.js";
import { ChipPopover, terminalOffer } from "./contextui.js";
import { QUOTE_MAX, Quotes, citationOf, parseSent, partText, sideDraft } from "./quote.js";
import { SELECTION_READY_KEY, SelectionBar, canSelect } from "./selection.js";
import { Minimap } from "./minimap.js";
import { detailsCard, detailsChip, detailsModel, rememberSideChat, sideChatsOf, toggleSection } from "./details.js";
import { relatedChip, relatedModel } from "./related.js";
import { Stash, typedChar } from "./stash.js";
import { BackgroundWork, elapsed, presentBackground } from "./background.js";
import { shellChip, shellCommandOf } from "./shell.js";
import { recoveryBanner, recoveryWords } from "./limits.js";
import { saveDraft, restoreDraft, blocked, edges, navigate, pasteToComposer } from "./composer-nav.js";
import { blocking, solid, topFade, fileDragOverlay } from "./overlay.js";
import { PlanCards } from "./plancard.js";
import { McpCards } from "./mcpcard.js";
import { secretNameError } from "./pastedsecrets.js";
import { SecretCards } from "./secretcard.js";
import { SpecReviewPanel } from "./specreview.js";
import { DraftStore } from "./draftstore.js";
function startsTurnWork(anchor, work) {
  return anchor && !work.shell && !work.parent && (work.kind === "thinking" || work.kind === "tool") &&
    !(work.ts < anchor.ts);
}

import { MOD, PROVIDERS, PROVIDER_NAMES, alpha, glass, alertGlass, chatGrain, baseName, count, hexId, homeRel, icon, message, plural, providerIcon, relTime, spansText, skillsOf, uiScale, spinner, tildePath, typedText, unwrapHc } from "./util.js";

const WIDTHS = { comfortable: 736, wide: 1152, full: Infinity };
// The composer floats over the timeline (T3 Code's composer overlay): OVERLAY_TOP is the
// overlay's own top padding, CLEAR the room the timeline keeps between its last row and the overlay.
const OVERLAY_TOP = 8;
const CLEAR = 12;
const DIALOG_TIMELINE_MIN = 60;
const DIALOG_LIST_MIN = 120;
const FAST_MS = 10_000; // how long a new chat or host is polled fast (100 ms) for its place and its host's hiding
const APP_READ_AFTER_ECHO = 380; // ms from seeing a label echo to just before the app's next read (beforeAppRead)
let VIEWS = 0;

// Draft excerpts must not persist in Herdr's shared settings.
const inbox = () => globalThis[Symbol.for("herdr-chat.inbox")] ??= new Map();

const composerDrafts = new DraftStore("composer"); // by chat

export default class HerdrChat extends View {
  init(_props, cx) {
    const p = props() ?? {};
    if (p.viewer) {
      // An enlarged image or diagram, opened by a chat as an overlay (viewer.js: zoom and pan).
      this.viewer = new Viewer(p.viewer, cx);
      return;
    }
    if (p.turnDiff) {
      // A finished run's diff, opened from its changed-files card (turndiff.js).
      this.turnDiff = new TurnDiff(p.turnDiff, cx);
      return;
    }
    if (p.termbar) {
      // The bar over an agent's terminal a chat opened in a dialog (termbar.js).
      this.termbar = new TermBar(p.termbar, cx);
      return;
    }
    this.chat = p.chat ?? "c-unknown";
    // A sub-agent's chat (docs/dev/research/subagent-chat.md): its host is another agent's child, started
    // with `hc run` (bin/herdr-chat-subagent), and is the parent's to end. This view never starts, kills,
    // restarts, hides or moves it. `peek`: the chat as the agents list's peek dialog (no place, no
    // layout writes); `subagent`: the chat in a tab of its own (Open as tab), the host left paneless.
    this.sub = p.peek || p.subagent || null;
    this.peekMode = Boolean(p.peek);
    this.provider = p.provider || null; // an id of PROVIDERS; null: the registry's, else none yet (the model picker chooses)
    this.cwd = p.cwd || null;
    // Messages another mod opens the chat with: one, or a list sent as one turn after another. Props come
    // back with the tab on every start of Herdr, so that they went out once is kept with the chat's own storage.
    const prompts = (Array.isArray(p.prompt) ? p.prompt : [p.prompt]).filter((x) => typeof x === "string" && x.trim()).map((x) => x.trim());
    this.firstPrompts = !this.sub && prompts.length && !localStorage.getItem(`herdr-chat.prompted.${this.chat}`) ? prompts : null;
    // A side chat's cited passage (askInSideChat), left unsent in its composer once.
    this.firstDraft = !this.sub && typeof p.draft === "string" && p.draft && !localStorage.getItem(`herdr-chat.drafted.${this.chat}`) ? p.draft : null;
    this.store = new Store();
    this.timeline = new Timeline("herdr-chat-timeline", uiScale);
    this.find = new FindBar(this);
    this.quotes = new Quotes();
    this.chipPopover = new ChipPopover({
      quotes: this.quotes, composer: () => this.composer, send: cx => this.send(cx),
      changed: cx => { this.debug.mark(); cx.notify(); },
    });
    this.selection = new SelectionBar(this, cx.focus_handle());
    this.minimap = new Minimap(this, cx.focus_handle());
    this.stash = new Stash(this, cx.focus_handle());
    this.isFork = Boolean(p.fork);
    this.sideOf = !this.sub && typeof p.sideOf === "string" ? p.sideOf : null; // the chat this side chat came from
    this.media = new MediaMenu({ say: (text, cx) => this.flash(text, cx), retry: (id, cx) => this.retryMedia(id, cx) });
    this.fileMenu = new FileLinkMenu({ openFile: (p, l, cx) => this.openFile(p, l, cx), say: (text, cx) => this.flash(text, cx) });
    this.tasks = new Map();
    this.expanded = new Set();
    this.userBodyHeights = new Map();
    this.workScroll = new WorkGroupScroller();
    this.announcer = new ThreadAnnouncer({
      schedule: (ms, fn) => cx.spawn(async (cx) => { await cx.sleep(ms); fn(); this.debug?.mark(); cx.notify(); }),
      onUpdate: () => this.debug?.mark(),
    });
    this.modalFocus = cx.focus_handle();
    this.questionFocus = cx.focus_handle();
    this.messageFocus = new Map();
    this.workFocus = new Map();
    this.workPointer = {};
    this.chevrons = new Map();
    this.queueFocus = new Map();
    this.desktopIcons = new Map();
    this.workOrder = [];
    this.full = new Map();
    this.typingUntil = 0;
    this.seenRequests = new Set();
    this.heldRequest = null;
    this.dialog = new DialogCard((cx) => { this.debug?.mark(); cx?.notify(); }, () => this.composer.focus());
    this.planCards = new PlanCards(this);
    this.mcpCards = new McpCards(this);
    this.secretCards = new SecretCards(this);
    this.specReview = new SpecReviewPanel(this);
    this.picker = null;
    this.catalogs = new Map(); // agent → its model catalog (catalog.js), for the picker while the agent is still open
    this.catalogScopes = new Map(); // agent → envCommand catalog scope (null when unscoped)
    this.modelNames = new Map(); // model id / provider/id / resolvedId → display name (for turn footers)
    this.agents = null; // the installed agents, once read
    this.handoff = null;
    this.transcript = false;
    this.flashText = null;
    this.sending = false;
    this.stopPhase = null;
    this.stopRequestedAt = null;
    this.sendNotice = null;
    this.promptTooLong = null; // the oversized-send warning (composer.js), while it stands
    this.ops = [];
    this.logLines = [];
    this.loadingOlder = false;
    this.editorAcked = null;
    this.hover = null; // the message under the pointer (its action row shows)
    this.copiedAt = new Map();
    this.groups = new Map(); // work group id → open (the person's choice)
    this.groupAnims = new Map(); // work group id → {target, step, h} while it slides
    this.groupH = new Map(); // work group id → its cards' natural height (layout px)
    this.codeViews = new Map();
    this.blockFades = new Map();
    this.tableScrolls = new Map();
    this.codeSel = new Map(); // code block key → its CodeView (codeview.js registers itself): the E2E's chat.codesel // "<item>:<block>" → {entity, props}: finished code blocks (codeview.js)
    this.uid = `v${++VIEWS}`;
    owners.set(this.uid, this);
    this.svgSizes = new Map(); // image path → {w, h} | null (loading)
    this.thumbsSeen = null; // debug only: image path → [[ms, w, h]…], the boxes its thumbnail was drawn at
    this.widthPt = 0; // the chat's width as reported (window pt); `width` is in layout px
    this.heightPt = 0;
    this.homeDir = home();
    this.prefs = loadPrefs();
    this.appearance = loadAppearance(this.chat);
    this.restoreDock = localStorage.getItem("herdr-chat:dock:" + this.chat) === "1" && !this.sub;
    cx.spawn(async cx => {
      await this.refreshMotion(cx);
    });
    cx.timer.every(15000, cx => {
      if (this.myPane()?.tab === focused()?.tab) cx.spawn(cx => this.refreshMotion(cx));
    });
    this.contentWidth = localStorage.getItem("herdr-chat:width") ?? "comfortable";
    this.openAtLastUserMessage = localStorage.getItem("herdr-chat:openAtLastUser") === "true";
    this.visibility = localStorage.getItem("herdr-chat.visibility") ?? "showAll";
    this.place = null; // {pane, tab, space}: this chat's own pane, from the layout document (place.js)
    this.placeFrom = null; // "doc" | "guess" (no document to read)
    this.hide = null; // the host's pane in the layout document: {terminal, pane, hidden, …} (keepHostHidden)
    this.fallback = null; // {terminal, reason, at}: the hidden flag can't be written, the pane is 0 px instead
    this.debug = new Debug(cx, this.peekMode ? `${this.chat}.peek` : this.chat, () => this.dump(), () => {
      this.timeline.trace(this.debug);
      this.thumbsSeen = this.debug.trace();
    });
    if (!this.peekMode) this.lookupPlace(cx);
    // Chat-scoped shortcuts (shortcuts.js): defaults, then the person's keys.json; then the
    // chat's bindings in the app's keymap, kept there when Herdr rebuilds it (keymap.js).
    cx.spawn(async (cx) => {
      await loadShortcuts();
      keepKeys(cx);
      this.keysReady = true;
      this.debug.mark();
      cx.notify();
    });
    this.draftId = p.chat;
    this.composer = new Composer(cx, {
      placeholder: "Ask anything. @ files, $ skills, : expand, / commands",
      onBlur: cx => { saveDraft(this.draftId, this.composer.ta); this.keepDraft(); this.finishTyping(cx); },
      onChange: (cx) => {
        this.cancelHeldSend(cx);
        saveDraft(this.draftId, this.composer.ta);
        this.typingUntil = Date.now() + 1500;
        this.updateMenu(cx);
        this.debug.mark();
        cx.notify();
      },
      onPasteOther: (cx) => this.pasteImage(cx),
      // req logs a failure. An older host has no detach_image: its chips aren't the chat's copies.
      onRemoveChip: (ch) => {
        this.heldSend = null;
        this.req("detach_image", { path: ch.path }).catch(() => {});
      },
      skills: () => this.commandList().filter((c) => c.source === "skill" || c.name === "model").map((c) => ({ command: c.name, name: c.name.replace(/^skill:/, "") })),
    });
    restoreDraft(this.draftId, this.composer, this.firstDraft);
    this.keeping = Boolean(this.firstDraft); // the saved draft was read, so it can be written over
    if (!this.firstDraft) cx.spawn((cx) => this.restoreKeptDraft(this.composer.value, cx));
    this.childApprovals = new ChildApprovals({ onChange: (cx) => { this.debug.mark(); cx.notify(); }, log: (m) => this.log(m) });
    this.conn = new Connection({
      chat: this.chat,
      cwd: this.cwd ?? home(),
      session: p.session ?? null,
      provider: this.provider,
      hostEnv: p.hostEnv ?? null,
      // Continue as chat on a top-level Pi TUI (new-chat's continueInPlace): its pid, model and thinking.
      handOver: p.afterPid ? { pid: p.afterPid, model: p.model ?? null, thinking: p.thinking ?? null } : null,
      attachOnly: Boolean(this.sub),
      place: () => this.findPlace(),
      onRecord: (rec, cx) => this.onRecord(rec, cx),
      onFlush: (cx) => { this.debug.mark(); cx.notify(); },
      onChange: (cx) => { this.debug.mark(); cx.notify(); },
      log: (m) => this.log(m),
    });
    if (!this.cwd) this.cwd = p.cwd ?? null;
    this.updater = new Updater({ sub: Boolean(this.sub), log: (m) => this.log(m) }); // a host older than the install (update.js)
    cx.spawn(async (cx) => {
      const cfg = await readConfig();
      if (cfg.sweepMs) this.sweepMs = cfg.sweepMs;
      await this.updater.load();
      this.debug.mark();
      cx.notify();
    });
    this.conn.start(cx);
    this.commands(cx);
    // Data, not animation: where the host pane is, a TUI that finished, a
    // dialog's countdown. Cheap when nothing changed (no notify).
    cx.timer.every(400, (cx) => this.tick(cx));
    this.bgWork = new BackgroundWork(this);
    cx.timer.every(1000, (cx) => this.bgWork.tick(cx));
    // A new host's pane is hidden, then labeled, in steps (keepHostHidden): until both are done the
    // steps are tried every 100 ms, not at the tick's 400, for FAST_MS after the chat opens or a new host
    // appears (then the tick goes on alone). Its own quiet and app-read waits still hold.
    this.fastUntil = Date.now() + FAST_MS;
    cx.timer.every(100, (cx) => {
      if (this.sub || this.peekMode || Date.now() > this.fastUntil) return;
      const term = this.conn.hostTerminal();
      if (!term || (this.hide?.terminal === term.address && this.hide.hidden === true && term.labels?.["herdr.tab"])) return;
      this.keepHostHidden(this.myPane(), cx);
    });
    this.composer.focus();
    this.refocus(cx);
    // The right-click menu's Open as a chat tab (chat-menu): straight on to the tab.
    if (this.peekMode && p.then === "tab") this.openAsTab(cx);
  }

  log(m) {
    this.logLines.push(`${new Date().toISOString().slice(11, 23)} ${m}`);
    if (this.logLines.length > 60) this.logLines.shift();
    this.debug?.mark();
  }

  // An answer's failed images fetched again (mdimages.js: a click on "Image unavailable").
  retryMedia(id, cx) {
    this.req("media_retry", { item: id }, cx).then((r) => {
      if (!r?.retried?.length) this.flash("Image unavailable · tried a moment ago, try again shortly", cx);
    }).catch((e) => this.flash(`Could not retry: ${e?.message ?? e}`, cx));
  }

  flash(text, cx) {
    this.flashText = text ? { text, at: Date.now() } : null;
    this.debug.mark();
    cx?.notify();
  }

  // ---- where this chat lives ---------------------------------------------------

  // This chat's pane, tab and space, or null until known. Never guessed from
  // focus (feedback row 12): lookupPlace() reads it from the layout document.
  findPlace() {
    if (!this.place) return null;
    const p = panes().find((x) => x.pane === this.place.pane);
    if (!p) {
      this.log(`place lost: pane ${this.place.pane} is gone`);
      this.place = null;
      this.placeFrom = null;
      return null;
    }
    if (p.tab !== this.place.tab) { // the pane moved to another tab: it keeps its id
      this.place.tab = p.tab;
      this.place.space = spaces().find((sp) => sp.tabs.some((x) => x.id === p.tab))?.id ?? this.place.space;
    }
    return this.place;
  }

  // Ask the core's layout document which pane has this chat's props. The
  // document may lag a new tab by a moment: tick() asks again until it knows.
  lookupPlace(cx) {
    if (this.placeLooking || Date.now() - (this.placeTried ?? 0) < (this.place ? 600 : 100)) return;
    if (this.place && this.findPlace()) return;
    this.placeLooking = true;
    this.placeTried = Date.now();
    cx.spawn(async (cx) => {
      try {
        const doc = await readDoc();
        this.docPanes = modPanes(doc, MOD);
        this.docAt = Date.now();
        const live = this.docPanes.filter((x) => x.props?.chat === this.chat).find((x) => panes().some((p) => p.pane === x.pane));
        if (live) {
          this.place = { pane: live.pane, tab: live.tab, space: live.space };
          this.placeFrom = "doc";
          this.log(`place: pane ${live.pane} in tab ${live.tab} (layout document)`);
        } else this.placeMisses = (this.placeMisses ?? 0) + 1;
      } catch (e) {
        this.placeError = message(e);
        this.placeErrors = (this.placeErrors ?? 0) + 1;
        if (this.placeErrors === 1) this.log(`layout document: ${this.placeError}`);
        if (this.placeErrors >= 3 && !this.place) this.guessPlace();
      } finally {
        this.placeLooking = false;
      }
      this.debug.mark();
      cx.notify();
      // A new tab's pane reaches the layout document a moment late: ask again soon, not at the next 400 ms tick.
      if (!this.place && !this.findPlace() && Date.now() < this.fastUntil) cx.timer.after(120, (cx) => this.lookupPlace(cx));
    });
  }

  // No layout document (no hc on PATH?): the host's tab label, else the only chat pane.
  guessPlace() {
    const mine = panes().filter((p) => p.mod === MOD);
    const hostTab = this.conn.hostTerminal()?.labels?.["herdr.tab"];
    const pane = (hostTab && mine.find((p) => p.tab === hostTab)) || (mine.length === 1 ? mine[0] : null);
    if (!pane || String(pane.tab).includes("/")) return;
    const space = spaces().find((sp) => sp.tabs.some((x) => x.id === pane.tab))?.id;
    if (!space) return;
    this.place = { pane: pane.pane, tab: pane.tab, space };
    this.placeFrom = "guess";
    this.log(`place guessed: pane ${pane.pane} (${this.placeError})`);
  }

  // What the chat is called: the session's name, an extension's title, else
  // the first thing the person asked (trimmed), else "New chat".
  displayName() {
    const s = this.store.state;
    if (s.sessionName) return s.sessionName;
    if (s.title) return s.title;
    const first = this.store.items.find((it) => it.kind === "user" && (it.text?.trim() || skillsOf(it).length));
    if (first) {
      const line = (first.text.trim() ? first.text : typedText(first)).replace(/<hc [^>]*>|<\/hc>/g, "").trim().split("\n")[0].replace(/\s+/g, " ");
      return line.length > 48 ? line.slice(0, 47).trimEnd() + "…" : line;
    }
    return "New chat";
  }

  // The Herdr tab follows the chat's name while nobody renamed it: only when
  // it's still the agent's id (the launcher's) or the name we gave it last.
  renameTab() {
    const me = this.myPane();
    const name = this.displayName();
    if (!me || name === "New chat") return;
    const tab = spaces().flatMap((sp) => sp.tabs).find((t) => t.id === me.tab);
    if (!tab || tab.name === name) return;
    // The name we gave is kept per chat: a mod reload (an update, a reinstall)
    // would otherwise forget it, and a later session's name never replaced it.
    const key = `herdr-chat.tabname.${this.chat}`;
    this.tabName ??= localStorage.getItem(key);
    const ours = PROVIDERS.includes(tab.name) || tab.name === this.tabName || !tab.named; // the launcher names it after the agent
    if (!ours) return;
    const short = name.length > 32 ? name.slice(0, 31).trimEnd() + "…" : name;
    if (tab.name === short) return;
    this.tabName = short;
    localStorage.setItem(key, short);
    run("tab.rename", { id: me.tab, name: short });
  }

  myPane() {
    return this.place ? panes().find((p) => p.pane === this.place.pane) ?? null : null;
  }

  hostPane() {
    const term = this.conn.hostTerminal();
    return term ? panes().find((p) => p.terminal === term.address) ?? null : null;
  }

  // Zoom another pane of this tab over the rest (a hand-off's terminal, the
  // editor): one pane fills the tab. The app may not take it while focus is
  // moving, so tick() retries for a few seconds. (pane null: the chat's own.)
  zoomPane(pane, on = true) {
    this.zoomWant = { pane, on, until: Date.now() + 3000, last: 0 };
    this.applyZoom();
  }

  applyZoom() {
    const w = this.zoomWant;
    const me = this.myPane();
    if (!w || !me) return;
    if (focused()?.tab !== me.tab) return; // not while another tab shows
    const target = w.pane ? panes().find((p) => p.pane === w.pane) : me;
    if (!target || Boolean(target.zoomed) === w.on || Date.now() > w.until) {
      this.zoomWant = null;
      return;
    }
    if (Date.now() - w.last < 700) return;
    w.last = Date.now();
    run("pane.zoom", { pane: target.pane });
  }

  // The app hands the keyboard to the pane a moment after pane.focus: take
  // it into the composer (or the open picker / dialog field) then.
  refocus(cx) {
    const attempt = this.focusAttempt = {};
    for (const delay of [0, 80, 200]) cx.timer.after(delay, () => {
      if (this.focusAttempt !== attempt || this.picker || this.find.open || this.modalOpen() ||
          this.chipPopover.open || this.selection.sel || this.composer.focused || this.store.state.dialog) {
        if (attempt === this.focusAttempt) this.focusAttempt = null;
        return;
      }
      this.focusInput();
    });
  }

  async refreshMotion(cx) {
    const reduced = await reducedMotion();
    if (this.systemReduced === reduced) return;
    this.systemReduced = reduced;
    const saved = loadAppearance(this.chat);
    if (saved.motion != null) return;
    this.appearance = reduced ? { ...saved, motion: false } : saved;
    if (reduced) {
      this.timeline.motion = null;
      this.blockFades.clear();
    }
    cx.notify();
  }

  modalOpen() {
    return Boolean(this.mcpCards?.active || this.planCards?.save || this.rewindAsk || this.bgWork?.open);
  }

  focusInput() {
    const me = this.myPane();
    if (me && focused()?.tab !== me.tab) return; // never take the keyboard from another tab
    if (this.planCards?.save) this.planCards.save.field.focus();
    else if (this.modalOpen()) this.modalFocus.focus();
    else if (this.specReview.dialog() && this.specReview.field) this.specReview.field.focus();
    else if (this.chipPopover.field) this.chipPopover.field.focus();
    else if (this.picker) this.picker.focus();
    else if (this.dialog.form && !this.dialog.form.collapsed) {
      const form = this.dialog.form;
      const q = form.questions[form.cur.q];
      if (q?.allowOther && !q.options?.length) form.focusOther(q);
      else this.questionFocus.focus();
    }
    else if (this.store.state.dialog && this.dialog.field && ["input", "editor"].includes(this.store.state.dialog.method)) this.dialog.field.focus();
    else this.composer.focus();
  }

  compactTokens() {
    const s = this.store.state;
    if (this.freshSession || this.pendingHandoff || s.phase !== "idle" || this.editingQueued || s.queue?.heldIds?.length || !s.usage?.compactAt ||
        Date.now() < s.usage.compactAt || /^\s*\/(?:compact|new|reload|name)(?:\s|$)/.test(this.composer.value)) return null;
    return s.usage.contextTokens;
  }

  toggleCompact(cx) {
    this.keepHistory = !this.keepHistory;
    this.debug.mark();
    cx.notify();
  }

  tick(cx) {
    this.keepDraft();
    const signIn = this.mcpCards?.active;
    if (signIn) {
      const current = this.store.get(signIn.id);
      if (current?.state === "done" || !current) {
        this.mcpCards.cancel(signIn, cx);
        if (current) this.flash("Signed in to " + signIn.server, cx);
      }
    }
    const tokens = this.compactTokens();
    if (tokens !== this.offeredTokens) {
      this.offeredTokens = tokens;
      this.debug.mark();
      cx.notify();
    }
    // A retained text view can report the selection after the last mouse-up.
    if (this.selection.dirty) this.selection.pointer(null, cx);
    if (!this.peekMode && !this.findPlace()) this.lookupPlace(cx);
    if (this.undecided() && !this.catalogsAsked) {
      this.catalogsAsked = true;
      this.loadCatalogs(cx);
    }
    if (this.conn.status === "connected" && this.store.loaded && !this.catalogWarmed) {
      const ag = this.providerId();
      if (ag && !this.catalogs.has(ag)) {
        this.catalogWarmed = true;
        this.warmCatalog(ag, cx);
      }
    }
    this.applyZoom();
    if (this.store.loaded && !this.sub) this.renameTab();
    if (!this.sub && this.store.loaded && !this.store.state.historyPending && this.conn.status === "connected") {
      const key = "herdr-chat.inbox." + this.chat;
      const transfer = inbox().get(key);
      if (transfer) {
        inbox().delete(key);
        if (transfer.expires > Date.now()) this.receiveTransfer(transfer, cx);
      }
    }
    // T3 Code's deadline hook: the banner's wording turns at the reset, so a
    // render must happen then even when nothing else changes.
    const resetAt = this.store.state.limitStop?.resetAt;
    if (resetAt != null && resetAt > Date.now() && this.limitArmedAt !== resetAt) {
      this.limitArmedAt = resetAt;
      cx.timer.after(resetAt - Date.now() + 50, (cx) => { this.debug.mark(); cx.notify(); });
    }
    const me = this.myPane();
    let changed = false;
    const zk = `${Boolean(me?.zoomed)}:${panes().find((p) => p.tab === me?.tab && p.zoomed)?.pane ?? ""}`;
    if (zk !== this.lastZoomed) { this.lastZoomed = zk; this.debug.mark(); } // the dump shows it
    // Layout moves only while this tab is the shown one: a chat in a
    // background tab must never pull the person over to it.
    const shown = Boolean(me) && focused()?.tab === me.tab;
    if (!this.sub) {
      this.keepPin();
      if (this.healHost(cx)) changed = true;
      if (this.updateTick(shown, cx)) changed = true;
      this.keepHostHidden(me, cx);
      if (this.redirectFocus(cx)) changed = true;
    }
    if (shown) this.markSeen(me, cx);
    this.syncWatched(shown && Boolean(appWindow()?.active) && !this.sub, cx);
    if (this.sub && this.subKey() !== this.lastSubKey) { this.lastSubKey = this.subKey(); changed = true; } // the header bar
    if (this.childApprovals.sync(this.conn.hostTerminal()?.address, cx)) changed = true;
    // The hand-off's terminal (in its dialog): finished, back to the chat (the
    // host resumes the agent by itself).
    if (this.handoff?.terminal) {
      const t = terminals().find((x) => x.address === this.handoff.terminal);
      // terminals() learns of a new terminal a moment after hc run returns.
      if (t?.state === "live") this.handoff.seen = true;
      const gone = this.handoff.seen ? t?.state !== "live" : Date.now() - this.handoff.at > 15000;
      if (gone) this.finishHandoff(cx);
    }
    // A reopened chat in a hand-off: its TUI gone (closed while the mod was away), resume;
    // still running but never reported (the mod reloaded before it could), report it.
    if (this.store.loaded && !this.handoffChecked && Date.now() - (this.loadedAt ?? 0) > 1500) {
      this.handoffChecked = true;
      const h = this.store.state.handoff;
      const live = (a) => terminals().some((x) => x.address === a && x.state === "live");
      if (this.store.state.phase === "handoff" && h && !this.handoff) {
        const tui = h.terminal ?? terminals().find((x) => x.state === "live" && x.labels?.["herdr-chat.tui"] === this.chat)?.address ?? null;
        if (h.terminal && !live(h.terminal)) {
          this.log(`the hand-off's terminal ${h.terminal} is gone: resume`);
          this.fire("resume", {}, cx);
        } else if (tui) {
          this.log(`hand-off in ${tui}: reported again`);
          this.req("handoff_started", { terminal: tui }, cx).catch(() => {});
        }
      }
    }
    if (this.olderWanted && !this.loadingOlder && this.conn.status === "connected") this.fetchOlder(cx);
    // The editor, zoomed over the tab; closed, its pane goes (and the zoom with it): back to the chat.
    if (this.editorTerm) {
      const t = terminals().find((x) => x.address === this.editorTerm.address);
      if (t?.state === "live") this.editorTerm.seen = true;
      const tp = !this.editorTerm.focused && panes().find((p) => p.terminal === this.editorTerm.address);
      if (tp && shown) { run("pane.focus", { pane: tp.pane }); this.zoomPane(tp.pane, true); this.editorTerm.focused = true; }
      if (this.editorTerm.seen ? t?.state !== "live" : Date.now() - this.editorTerm.at > 15000) {
        this.editorTerm = null;
        changed = true;
        if (shown) {
          if (me) run("pane.focus", { pane: me.pane });
          this.refocus(cx);
        }
      }
    }
    if (this.conn.status === "connected" && this.store.loaded) this.syncTheme(cx);
    this.wantRecent(cx);
    this.syncPills();
    if (this.firstDraft && this.conn.status === "connected" && this.store.loaded) {
      localStorage.setItem(`herdr-chat.drafted.${this.chat}`, "1");
      if (!this.composer.value.trim()) {
        this.quotes.restore(this.composer, this.firstDraft);
        this.composer.focus();
      }
      this.firstDraft = null;
      this.debug.mark();
      cx.notify();
    }
    if (this.firstPrompts && this.conn.status === "connected" && this.store.loaded && this.store.state.phase === "idle") {
      const [first, ...rest] = this.firstPrompts;
      this.firstPrompts = null;
      localStorage.setItem(`herdr-chat.prompted.${this.chat}`, "1");
      // A session that already has messages was resumed, and isn't these prompts' to continue.
      if (!this.store.items.length) {
        this.timeline.toBottom();
        cx.spawn(async (cx) => {
          try {
            await this.req("send", { text: first, mode: "auto" }, cx);
            // The host holds a follow-up until the run before it settles.
            for (const text of rest) await this.req("send", { text, mode: "followUp" }, cx);
          } catch (e) {
            this.flash(`send: ${message(e)}`, cx);
          }
          cx.notify();
        });
      }
    }
    if (this.svgWanted?.size) this.loadSizes(cx);
    if (Date.now() - (this.sweptAt ?? 0) > (this.sweepMs ?? 30000)) this.sweepOrphans(cx);
    // Elapsed seconds (thinking, the activity line) while Pi works: data, once a second.
    const sec = Math.floor(Date.now() / 1000);
    if ((this.store.working() || this.store.state.dialog) && sec !== this.lastSec) { this.lastSec = sec; changed = true; }
    if (this.copiedAt.size) for (const [k, at] of this.copiedAt) if (Date.now() - at >= (k.startsWith("code:") ? 1200 : 1500)) {
      this.copiedAt.delete(k);
      changed = true;
      if (k.startsWith("code:")) this.setCodeProps(k.slice(5), null, cx);
    }
    if (this.sendNotice && Date.now() - this.sendNotice.at > 6000) { this.sendNotice = null; this.debug.mark(); changed = true; }
    if (this.flashText && Date.now() - this.flashText.at > 6000) { this.flashText = null; changed = true; }
    if (this.confirmClose && Date.now() - this.confirmClose > 10000) { this.confirmClose = null; changed = true; }
    if (this.store.state.dialog?.timeoutAt) changed = true;
    if (changed) { this.debug.mark(); cx.notify(); }
  }

  // ---- the host's pane ------------------------------------------------------------

  // Feedback row 12: a host that sits in another tab (labeled for it, or its
  // pane there in the layout document) is restarted in this chat's own tab,
  // on the same session (the registry keeps it). Only once the place is
  // certain (the layout document). The new host gets a new hidden pane.
  healHost(cx) {
    // The old host, shutting down, can still take a reconnect (its welcome clears
    // autoStart): once its terminal has ended, start the new one for certain.
    const hl = this.healing;
    // An old host that said bye but hangs on its way out (hosts before 0.3 waited on their clients): ended for it.
    if (hl && !hl.restarted && !hl.killed && Date.now() - hl.at > 5000 && this.conn.status !== "connected" && terminals().some((t) => t.address === hl.terminal && t.state === "live")) {
      hl.killed = true;
      this.log(`the old host ${hl.terminal} didn't end after its shutdown: killing it`);
      run("terminal.kill", { terminal: hl.terminal });
    }
    if (hl && !hl.restarted && !terminals().some((t) => t.address === hl.terminal && t.state === "live") && this.conn.status !== "connected") {
      hl.restarted = true;
      this.byeAt = null; // (its bye was ours, not another chat's)
      this.conn.restart();
      this.log(`the old host ${hl.terminal} ended: starting its replacement`);
    }
    const term = this.conn.hostTerminal();
    if (term?.parent) return false; // a sub-agent is its parent's: never restarted from here
    const label = term?.labels?.["herdr.tab"];
    const docTab = this.hide?.terminal === term?.address ? this.hide?.tab : null;
    const tab = label || docTab;
    if (!term || !tab || this.placeFrom !== "doc" || !this.place || tab === this.place.tab) return false;
    if (this.healing && Date.now() - this.healing.at < 15000) return false;
    this.healed = (this.healed ?? 0) + 1;
    this.log(`host ${term.address} sits in tab ${tab}, not this chat's ${this.place.tab}: restarting it here on the same session`);
    this.replaceHost(term, tab, cx);
    return true;
  }

  // A new host on the same session (the registry keeps it): the old one shuts
  // down (killed if it doesn't answer), and healHost starts the new one once
  // the old terminal has ended. `from`: why, for the dump (a tab, "update").
  replaceHost(term, from, cx) {
    this.healing = { at: Date.now(), from, terminal: term.address, oldPid: this.conn.welcome?.host?.pid ?? null };
    this.conn.restart();
    const kill = () => run("terminal.kill", { terminal: term.address });
    if (this.conn.status === "connected") this.req("shutdown", {}, cx, { timeout: 5000 }).catch(kill);
    else kill();
  }

  // The chat is in the agents list as its host's terminal, and a pin is the terminal's: it would
  // end with it. So the chat remembers its host's pin and gives it to the next host, however the
  // old one ended (an update, healHost, a crash).
  keepPin() {
    const term = this.conn.hostTerminal();
    const a = term && agents().find((x) => x.address === term.address);
    if (!a) return;
    const p = this.pin;
    if (p && p.terminal !== a.address && p.pinned && !a.pinned) {
      this.log(`host ${a.address} replaced ${p.terminal}: pinned as it was`);
      run("terminal.pin", { terminal: a.address, pinned: true });
      this.pin = { terminal: a.address, pinned: true };
      return;
    }
    if (!p || p.terminal !== a.address || p.pinned !== a.pinned) this.pin = { terminal: a.address, pinned: a.pinned };
  }

  // A replacement host is on its way (replaceHost): the old one's bye and welcome are ours.
  replacing() {
    return Boolean(this.healing && !this.healing.restarted);
  }

  // A host older than the install (update.js): restart it once the person asked and the chat is quiet
  // (asked for every chat: once it's also on screen). `shown`: this chat's tab is the one showing.
  updateTick(shown, cx) {
    if (this.conn.status !== "connected" || !this.store.loaded) return false;
    const host = this.conn.hostTerminal();
    if (!this.updater.due({ welcome: this.conn.welcome, state: this.store.state, host, replacing: this.replacing(), shown })) return false;
    this.replaceHost(host, "update", cx);
    return true;
  }

  // Feedback row 11 (docs/dev/research/split-glitch.md): the host's pane stays in
  // the chat's tab for the chat's whole life, hidden (hostpane.js), so a
  // split is one ordinary reflow and the chat stays in Herdr's agents list.
  // A new host (started without herdr.* labels) gets a hidden node, then its
  // labels; a host that shows (an older chat's, a client that dropped the
  // flag) gets the flag; a parked one (an older chat's) gets a node. The
  // document is checked when the tab's panes change, and every 5 s while
  // the tab shows (30 s when it doesn't), and written only when the tab is quiet. If the flag can't be written or
  // doesn't stick, the pane is resized to 0 px instead (fallbackHide).
  keepHostHidden(me, cx) {
    const term = this.conn.hostTerminal();
    if (!me || !term || this.placeFrom !== "doc" || !this.place) return;
    let h = this.hide;
    if (h?.terminal !== term.address) {
      h = this.hide = { terminal: term.address, at: Date.now(), pane: null, tab: null, hidden: null, checkedAt: 0, writes: [], errors: 0, stale: true };
      this.fastUntil = Date.now() + FAST_MS;
      this.debug.mark();
    }
    const sig = panes().filter((p) => p.tab === me.tab).map((p) => p.pane).sort().join(",");
    if (sig !== this.tabSig) { this.tabSig = sig; this.tabSigAt = Date.now(); h.stale = true; }
    // Quiet: no pane moved in this tab in the last 400 ms, and no pane or tab anywhere in the last second (see beforeAppRead).
    const world = `${spaces().flatMap((s) => s.tabs.map((t) => t.id)).join(",")}|${panes().map((p) => p.pane).join(",")}`;
    if (world !== this.worldSig) { this.worldSig = world; this.worldSigAt = Date.now(); }
    const quiet = Date.now() - (this.tabSigAt ?? 0) > 400 && Date.now() - (this.worldSigAt ?? 0) > 1000;
    // Another client can drop the flag without moving a pane: checked every 5 s while the tab shows.
    const period = focused()?.tab === me.tab ? 5000 : 30000;
    const due = h.stale || h.hidden !== true || Date.now() - h.checkedAt > period;
    if (h.busy || !quiet || !due || Date.now() - h.checkedAt < 300) return;
    h.busy = true;
    h.stale = false;
    cx.spawn(async (cx) => {
      try {
        const { value } = await getDoc();
        const at = locate(value, this.chat, term.address);
        h.checkedAt = Date.now();
        const was = h.hidden;
        h.pane = at.host?.pane ?? null;
        h.tab = at.host?.tab ?? null;
        h.hidden = at.host ? at.host.hidden : null;
        if (was !== h.hidden) this.log(`host ${term.address}: ${at.host ? `pane ${at.host.pane}${at.host.hidden ? ", hidden" : ", shown"}` : "no pane"} in the layout document`);
        // No pane of this chat in the document: closing, or not written yet. Never write then.
        if (!at.chat || at.chat.tab !== this.place.tab) return;
        if (this.fallback?.terminal === term.address) return this.fallbackHide(term, null, cx, at.host?.px);
        if (at.host && at.host.tab !== this.place.tab) return; // another tab's: healHost restarts it here
        if (!h.hidden) {
          const recent = h.writes.filter((t) => Date.now() - t < 20000);
          if (recent.length >= 3) return this.fallbackHide(term, `the hidden flag didn't stick (${recent.length} writes in 20 s)`, cx);
          // The app's own change goes first; after ~20 s of that (a mismatch inStep can't explain), write anyway.
          const r = await hideHost(this.place.tab, term.address, { force: Boolean(h.waitingSince) && Date.now() - h.waitingSince >= 20000, beforeWrite: () => this.beforeAppRead(term.address, cx) });
          if (r.did === "waiting") {
            h.waits = (h.waits ?? 0) + 1;
            h.waitingSince ??= Date.now();
            h.stale = true;
            if (Date.now() - h.waitingSince >= 20000 && !h.forceLogged) {
              h.forceLogged = true;
              this.log(`host ${term.address}: the layout document still differs from the app's tabs: writing anyway`);
            }
            return;
          }
          h.waitingSince = null;
          h.forceLogged = false;
          h.writes.push(Date.now());
          h.stale = true; // read it back
          this.log(`host ${term.address}: ${r.did === "added" ? `hidden pane ${r.pane} added` : r.did === "flagged" ? `pane ${r.pane} hidden` : `pane ${r.pane} already hidden`} (layout document)`);
          return;
        }
        h.errors = 0;
        // In the document, hidden: now its labels, so `hc ls` and every client agree where it is.
        // (A host labeled for another tab is healHost's.)
        if (!term.labels?.["herdr.tab"] && !h.labeling) {
          h.labeling = true;
          const { space, tab } = this.place;
          const r = await hc(["label", term.address, `herdr.space=${space}`, `herdr.tab=${tab}`]);
          h.labeling = false;
          if (r.code !== 0) this.log(`hc label ${term.address}: ${(r.stderr || r.stdout).trim()}`);
          else this.log(`host ${term.address}: labeled for tab ${tab}`);
        }
        // An older chat was zoomed over its host: the host hidden now, the zoom has nothing to hide.
        // (Once, while its tab shows: layout moves never happen in a background tab.)
        const mine = this.myPane();
        if (!this.unzoomed && mine && focused()?.tab === mine.tab && !this.handoff && !this.editorTerm && this.store.state.phase !== "handoff") {
          this.unzoomed = true;
          const others = panes().filter((p) => p.tab === mine.tab && p.pane !== mine.pane && p.pane !== h.pane);
          if (mine.zoomed && !others.length) { this.log("the host is hidden: the chat's zoom goes"); this.zoomPane(null, false); }
        }
      } catch (e) {
        h.errors++;
        h.error = message(e);
        this.log(`hiding the host ${term.address}: ${h.error}`);
        if (h.errors >= 3) this.fallbackHide(term, `the layout document can't be written: ${h.error}`, cx);
      } finally {
        h.busy = false;
        this.debug.mark();
        cx.notify();
      }
    });
  }

  // The app reads the layout document once per loop of its own (500 ms
  // apart). A change it makes between a write of ours and that read is lost:
  // its own write then conflicts, and it takes our document instead ("Layout
  // changed elsewhere": a tab just opened with a mod in it is gone). So the
  // write is rare (once per host), waits for a second with no tab or pane
  // moving, and lands just before the app's next read: a label written now
  // shows in terminals() when the app's loop takes it in, and the next loop
  // runs about 500 ms later. The write's process is started ahead and sends
  // at that time (hostpane.js rpc `at`), so its start-up doesn't push it
  // past the read. A host that can't take the label (it just ended) gets no write.
  async beforeAppRead(address, cx) {
    const n = String(Date.now());
    const r = await hc(["label", address, `herdr-chat.sync=${n}`]);
    if (r.code !== 0) return false;
    const until = Date.now() + 1500;
    while (Date.now() < until) {
      if (terminals().find((t) => t.address === address)?.labels?.["herdr-chat.sync"] === n) {
        this.phased = (this.phased ?? 0) + 1;
        return Date.now() + APP_READ_AFTER_ECHO;
      }
      await cx.sleep(10);
    }
    this.unphased = (this.unphased ?? 0) + 1; // no echo: written anyway
    return null;
  }

  // The fallback (split-glitch.md §4-E): the host's pane at 0 px
  // (layout.resize, a documented command), an 8 px seam instead of a hidden
  // pane. Never parked. A host without a pane is labeled for this tab first,
  // so the app adopts it.
  fallbackHide(term, reason, cx, px = null) {
    if (reason && this.fallback?.terminal !== term.address) {
      this.fallback = { terminal: term.address, reason, at: Date.now(), resized: null, resizedAt: 0 };
      this.log(`fallback for the host ${term.address}: ${reason}`);
      this.noticeFallback(reason);
    }
    const f = this.fallback;
    const pane = panes().find((p) => p.terminal === term.address);
    if (!pane) {
      if (term.labels?.["herdr.tab"] || f.labeled) return;
      f.labeled = true;
      const { space, tab } = this.place;
      cx.spawn(async () => { await hc(["label", term.address, `herdr.space=${space}`, `herdr.tab=${tab}`]); });
      return;
    }
    if (px === 0 || (f.resized === pane.pane && Date.now() - f.resizedAt < 3000)) return; // (px: what the document says)
    f.resized = pane.pane;
    f.resizedAt = Date.now();
    run("layout.resize", { id: pane.pane, px: 0 });
    this.log(`fallback: the host's pane ${pane.pane} resized to 0 px`);
  }

  // The fallback's notice: once per Herdr version (shared, so not once per
  // chat), naming the likely cause: the hidden flag is a Herdr internal.
  noticeFallback(reason) {
    let version = null;
    try { version = updates()?.app?.version ?? null; } catch {}
    const key = "chat.hiddenPaneFallback";
    if (shared(key) === (version ?? "unknown")) return;
    setShared(key, version ?? "unknown");
    notify({
      title: "Chat",
      body: `Herdr${version ? ` ${version}` : ""} changed how panes hide; the chat uses a fallback: the agent's terminal sits in a thin seam at the tab's edge. (${reason})`,
      level: "warning",
    });
  }

  // Any route to the agent (the agents list, agent.next, a notification)
  // lands on the host's hidden pane: give the chat the focus back at once.
  // From render too (focused() changes re-render), not only the 400 ms tick.
  redirectFocus(cx) {
    const me = this.myPane();
    const host = this.hostPane();
    if (!me || !host || host.tab !== me.tab || focused()?.pane !== host.pane || this.handoff) return false;
    if (Date.now() - (this.redirectAt ?? 0) < 250) return false;
    this.redirectAt = Date.now();
    this.redirects = (this.redirects ?? 0) + 1;
    run("pane.focus", { pane: me.pane });
    this.refocus(cx);
    return true;
  }

  // Herdr marks an agent seen only when its terminal is drawn, and the host
  // never is: while the person looks at the chat (the window active, its tab
  // shown), the host's turn is labeled seen (herdr.seen, shared by every
  // client), so "done" becomes "idle" as for any agent you look at.
  markSeen(me, cx) {
    const term = this.conn.hostTerminal();
    if (!term || term.turn == null || !appWindow()?.active || focused()?.tab !== me.tab) return;
    const key = `${term.address}:${term.turn}`;
    if (String(term.labels?.["herdr.seen"] ?? "") === String(term.turn) || this.seenSent === key) return;
    this.seenSent = key;
    cx.spawn(async () => {
      const r = await hc(["label", term.address, `herdr.seen=${term.turn}`]);
      if (r.code !== 0) { this.seenSent = null; this.log(`hc label herdr.seen: ${(r.stderr || r.stdout).trim()}`); }
    });
  }

  // Herdr toasts a "done" it thinks nobody saw, and it never counts the hidden
  // host as seen, so the host ends a run watched from here as "idle" instead.
  // Sent again every 15 s: a restarted host starts unwatched.
  syncWatched(on, cx) {
    if (on === this.watchedSent && Date.now() - (this.watchedAt ?? 0) < 15_000) return;
    if (this.conn?.status !== "connected") return;
    this.watchedSent = on;
    this.watchedAt = Date.now();
    cx.spawn(async (cx) => {
      try { await this.req("set_watched", { on }, cx); } catch { this.watchedSent = null; }
    });
  }

  // A host terminal that shouldn't run, ended once two checks 30 s apart agree:
  // - an orphan: its chat has no pane any more, and it didn't end itself
  //   (host/panewatch.ts): a host from before that, one whose chat's pane closed
  //   before it ever saw it (never armed), one whose watch couldn't reach the core;
  // - a duplicate: a second host of a chat whose registry names another live
  //   host (from before a host refused to be a chat's second, host/claim.ts);
  // - the shell herdr-core restored in a host's place.
  sweepOrphans(cx) {
    this.sweptAt = Date.now();
    cx.spawn(async () => {
      let doc;
      try { doc = await readDoc(); } catch { return; }
      if (!doc?.spaces) return;
      this.docPanes = modPanes(doc, MOD);
      this.docAt = Date.now();
      const chats = new Set(this.docPanes.map((x) => x.props?.chat).filter(Boolean));
      const registries = new Map(); // chat → its registry entry, read once per sweep
      const toEnd = new Map(); // terminal → why it goes
      for (const t of terminals()) {
        const chat = t.labels?.["herdr-chat.chat"];
        if (t.state !== "live" || !chat) continue;
        // A sub-agent (a parent, or the launcher's role=subagent) has no pane by design and is its parent's.
        if (runsHost(t) && (t.parent || t.labels?.["herdr-chat.role"] !== "host")) continue;
        let why = null;
        if (!runsHost(t)) why = `${t.address} is a shell restored in chat ${chat}'s host's place`;
        else if (!chats.has(chat)) why = `orphan host ${t.address} (chat ${chat} has no pane)`;
        else {
          if (!registries.has(chat)) registries.set(chat, await readRegistry(chat));
          const host = registeredHost(registries.get(chat));
          if (host && host.address !== t.address) why = `${t.address} is a second host of chat ${chat} (its registry names ${host.address})`;
        }
        if (!why) continue;
        toEnd.set(t.address, why);
        if (this.orphans?.get(t.address) !== why) continue;
        this.log(`${why}: ending it`);
        run("terminal.kill", { terminal: t.address });
      }
      this.orphans = toEnd;
      // The host removes the attachments of chats closed while their host was down (protocol.md
      // "Attachments"). An older host has no sweep_attachments: req logs it.
      if (this.conn.status === "connected") this.req("sweep_attachments", { open: [...chats] }).catch(() => {});
    });
  }

  // ---- records ------------------------------------------------------------------

  // Finished code blocks become retained views (codeview.js): made here, in
  // the record handler (never in render), updated when their props change.
  syncIcons(items, cx) {
    const names = new Set();
    for (const it of items) {
      const name = appName(it);
      if (name && /^[a-z0-9][a-z0-9_. -]{0,79}$/i.test(name) && !this.desktopIcons.has(name)) names.add(name);
    }
    if (!names.size) return;
    for (const name of names) this.desktopIcons.set(name, null);
    cx.spawn(async cx => {
      try {
        const pending = [...names];
        while (pending.length) {
          const { paths } = await this.req("desktop_icons", { names: pending.splice(0, 48) }, cx);
          for (const [name, path] of Object.entries(paths)) this.desktopIcons.set(name, path);
          if (Object.keys(paths).length) cx.notify();
        }
      } catch { /* Older hosts have semantic icons only. */ }
    });
  }

  syncCode(cx) {
    const seen = new Set();
    const items = this.store.items;
    this.syncIcons(items.slice(-400).reverse(), cx);
    this.siteIcons = new Map();
    for (let i = Math.max(0, items.length - 400); i < items.length; i++) {
      const it = items[i];
      if (it.kind !== "assistant" || !it.blocks?.length) continue;
      const last = it.blocks.length - 1;
      it.blocks.forEach((b, k) => {
        if (b.favicons) for (const [host, path] of Object.entries(b.favicons)) this.siteIcons.set(host, path);
        // Markdown: once the stream moved past it. Code: once its fence closed.
        if (b.type === "markdown" ? it.streaming && k === last : b.type !== "code" || b.open) return;
        const key = `${it.id}:${k}`;
        seen.add(key);
        this.setCodeProps(key, b, cx);
      });
    }
    for (const [k, v] of this.codeViews) if (!seen.has(k)) { v.entity.release(); this.codeViews.delete(k); this.codeSel.delete(k); }
  }

  setCodeProps(key, b, cx) {
    const cur = this.codeViews.get(key);
    const block = b ?? cur?.block;
    if (!block) return;
    const props = block.type === "markdown" ? { owner: this.uid, key, favicons: block.favicons, markdown: block.text ?? "", id: this.selection.idOf(key.slice(0, key.lastIndexOf(":")), `md-${key.replace(":", "-")}`), item: key.slice(0, key.lastIndexOf(":")) }
      : { owner: this.uid, key, title: block.title, streaming: block.unclosed || this.store.get(key.slice(0, key.lastIndexOf(":")))?.streaming, lang: block.lang ?? null, code: block.code ?? "", lines: block.lines ?? null,
        full: this.expanded.has(`code:${key}`), copied: this.copiedAt.has(`code:${key}`) };
    props.appearance = this.appearance;
    if (!cur) {
      if (!cx?.new) return;
      this.codeViews.set(key, { entity: cx.new(CodeView, props), props, block });
      return;
    }
    const p = cur.props;
    if (p.appearance === props.appearance && p.title === props.title && p.streaming === props.streaming && p.favicons === props.favicons && p.markdown === props.markdown && p.id === props.id && p.code === props.code && p.lang === props.lang && p.full === props.full && p.copied === props.copied && (p.lines?.length ?? 0) === (props.lines?.length ?? 0)) return;
    cur.props = props;
    cur.block = block;
    cur.entity.set_props(props);
  }

  // set_theme (protocol v2): the colors the host draws mermaid SVGs with.
  // After each connect, and whenever theme() changes.
  syncTheme(cx) {
    const t = theme();
    const colors = { background: t.background, foreground: t.foreground, muted: t.muted, border: t.border, accent: t.accent };
    for (let i = 0; i < 16; i++) colors[`ansi${i}`] = t[`ansi${i}`];
    const dark = Boolean(settings()?.dark ?? true);
    const key = `${this.conn.connects}:${JSON.stringify(colors)}:${dark}`;
    if (key === this.themeSent) return;
    this.themeSent = key;
    this.req("set_theme", { colors, dark }, cx).then(() => { this.themeOk = true; }, () => { this.themeOk = false; });
  }

  onRecord(rec, cx) {
    if (rec.t === "welcome") {
      const skew = rec.serverTime - Date.now();
      this.clockOffset = Number.isFinite(skew) && Math.abs(skew) > 1000 ? skew : 0;
      cx.spawn(async (cx) => {
        const note = await this.updater.onWelcome(rec, this.healing?.oldPid);
        if (note) this.flash(note, cx);
        this.debug.mark();
        cx.notify();
      });
    } else if (rec.t === "snapshot") {
      if (this.lastSessionKey && this.store.items.length) this.saveReadingPosition();
      this.toolWidths?.clear();
      this.store.snapshot(rec);
      this.loadedAt = Date.now();
      if (!this.cwd) this.cwd = this.store.state.cwd;
      this.full.clear();
      const nextKey = this.sessionKey();
      if (nextKey && nextKey !== this.lastSessionKey) {
        this.lastSessionKey = nextKey;
        const saved = readTimelinePosition(nextKey);
        if (saved) {
          this.expanded = new Set(saved.expanded ?? []);
          this.groups = new Map(saved.groups ?? []);
          this.workScroll.restore(saved.groupScrolls ?? []);
          const latest = this.store.items.findLast(it => !it.parent && (it.kind === "user" || it.runStart));
          const stale = saved.pinned && (latest?.id !== saved.spaceFor ||
            this.store.items.slice(this.store.index.get(saved.spaceFor) + 1).some(it => startsTurnWork(latest, it)));
          this.timeline.restorePosition(stale ? null : saved);
        } else {
          this.workScroll.restore([]);
          this.timeline.toBottom();
          if (this.openAtLastUserMessage) {
            const last = this.store.items.findLast(it => it.kind === "user" && !it.parent);
            if (last) this.timeline.anchorTurn(last.id);
          }
        }
      }
      this.afterState(cx);
      this.syncCode(cx);
      this.announcer.seed(this.sessionKey(), this.store.items, this.store.state);
    } else if (rec.t === "patch") {
      const fresh = [];
      this.syncIcons(rec.upsert ?? [], cx);
      if (this.appearance?.motion !== false) for (const it of rec.upsert ?? []) {
        if (!it.streaming || !it.blocks) continue;
        const prev = this.store.get(it.id);
        it.blocks.forEach((b, i) => {
          if ((b.type === "code" || b.type === "mermaid") && prev?.blocks?.[i]?.type !== b.type) fresh.push(it.id + ":" + i);
        });
      }
      const inserted = (rec.upsert ?? []).filter(it => !it.parent && !this.store.index.has(it.id));
      if (!this.store.patch(rec)) {
        this.log(`seq gap at ${rec.seq} (had ${this.store.seq}): resync`);
        this.conn.resync();
        return;
      }
      if (fresh.length) {
        for (const key of fresh) this.blockFades.set(key, false);
        cx.spawn(async ctx => {
          await ctx.sleep(24);
          for (const key of fresh) this.blockFades.set(key, true);
          ctx.notify();
          await ctx.sleep(650);
          for (const key of fresh) this.blockFades.delete(key);
        });
      }
      if (!this.store.held) {
        for (const it of inserted) {
          if (it.kind === "user" || it.runStart) {
            const follow = this.timeline.sticky || this.timeline.turnAnchor;
            if (it.kind === "user" && !it.steer && (this.pendingAnchor || (follow && it.source === "queued"))) {
              this.timeline.anchorTurn(it.id);
            } else if (follow && this.timeline.turnAnchor) this.timeline.toBottom();
            if (it.kind === "user") this.pendingAnchor = false;
          } else if (this.timeline.turnAnchor && this.store.working() && startsTurnWork(this.store.get(this.timeline.turnAnchor.id), it)) {
            this.timeline.toBottom();
          }
        }
      }
      if (rec.state) this.afterState(cx);
      if (rec.upsert?.some((it) => it.kind === "secret_request") || rec.remove?.length) this.secretCards.sync(this.store.items, cx);
      if (rec.upsert?.some((it) => it.kind === "assistant" && it.blocks)) this.syncCode(cx);
      this.announcer.observe({
        sessionKey: this.sessionKey(),
        items: this.store.items,
        state: this.store.state,
        speaker: this.providerName(),
        activityLabel: this.activity()?.text ?? null,
      });
    } else if (rec.t === "toast") {
      notify({ title: this.providerName(), body: rec.text, level: rec.level === "warning" ? "warning" : rec.level === "error" ? "error" : "info" });
      this.log(`toast ${rec.level}: ${rec.text}`);
    } else if (rec.t === "bye") {
      this.log(`bye: ${rec.reason}`);
      // Closed on purpose: another chat took the session over (not our own replaceHost).
      if (rec.reason === "shutdown" && !this.replacing()) this.byeAt = Date.now();
    }
  }

  visibleDialog() {
    return this.heldRequest ? null : this.store.state.dialog;
  }

  finishTyping(cx) {
    this.typingUntil = 0;
    if (!this.heldRequest) return;
    this.heldRequest = null;
    this.syncRequest(cx);
    this.secretCards.sync(this.store.items, cx);
    this.debug.mark();
    cx.notify();
  }

  syncRequest(cx) {
    const d = this.store.state.dialog;
    if (this.heldRequest !== d?.id) this.heldRequest = null;
    if (d && (d.method === "permission" || d.method === "questions") && !this.seenRequests.has(d.id)) {
      this.seenRequests.add(d.id);
      if (this.composer.focused && Date.now() < this.typingUntil) {
        this.heldRequest = d.id;
        const release = cx => {
          if (this.heldRequest !== d.id) return;
          const remaining = this.typingUntil - Date.now();
          if (remaining > 0) cx.timer.after(remaining, release);
          else this.finishTyping(cx);
        };
        release(cx);
      }
    }
    const shown = this.visibleDialog();
    const changed = this.dialog.sync(shown);
    const review = this.specReview?.sync(shown, cx);
    if ((review || (changed && shown?.method === "questions")) && !this.picker && !this.find.open) this.focusInput();
    this.composer.dialogKeys = shown?.method === "select" || shown?.method === "confirm";
    this.composer.askCard = shown?.method === "permission" || (shown?.method === "questions" && !shown.review) ? shown.method : null;
  }

  afterState(cx) {
    const s = this.store.state;
    if (!this.store.working() && this.stopPhase) {
      this.stopPhase = null;
      this.stopRequestedAt = null;
      this.stopGuardUntil = Date.now() + 500;
      cx.timer.after(500, cx => cx.notify());
    } else if (this.store.working()) this.stopGuardUntil = 0;
    this.syncRequest(cx);
    this.secretCards.sync(this.store.items, cx);
    if (s.editorText != null && s.editorText !== this.editorAcked) {
      // The host piles up text until it is acknowledged: only what this view hasn't added yet goes in.
      const added = this.editorAcked && s.editorText.startsWith(`${this.editorAcked}\n\n`) ? s.editorText.slice(this.editorAcked.length + 2) : s.editorText;
      this.editorAcked = s.editorText;
      if (this.composer.value.trim() || this.composer.chips.length) this.reviewDraft(cx);
      this.toComposer(added);
      this.req("ack_editor_text", {}, cx);
    } else if (s.editorText == null) this.editorAcked = null;
    if (this.composer.menu?.kind === "slash") this.updateMenu(cx);
    if (this.pendingModel && this.conn.status === "connected" && s.provider === this.pendingModel.agent && s.phase !== "starting" && s.model && (!this.pendingModel.switching || s.model.id === this.pendingModel.id)) {
      const sendEffort = this.pendingEffortSend;
      this.pendingModel = null;
      this.pendingEffortSend = null;
      if (sendEffort && sendEffort !== s.thinking) this.fire("set_thinking", { level: sendEffort }, cx);
    }
    // The strip's steps stay open while the same plan is on, not for the next one.
    if (!samePlan(this.planShown, s.plan)) this.planOpen = false;
    this.planShown = s.plan;
  }

  // ---- ops ------------------------------------------------------------------------

  req(op, args = {}, cx, opts) {
    const at = Date.now();
    const entry = { op, at, ok: null };
    this.ops.push(entry);
    if (this.ops.length > 40) this.ops.shift();
    return this.conn.req(op, args, opts).then((data) => {
      entry.ok = true;
      entry.data = data;
      this.debug.mark();
      return data;
    }, (e) => {
      entry.ok = false;
      entry.error = message(e);
      this.log(`${op} failed: ${message(e)}`);
      this.debug.mark();
      throw e;
    });
  }

  // Run an op from an event: errors go to the flash line.
  fire(op, args, cx, then, onErr) {
    cx.spawn(async (cx) => {
      try {
        const d = await this.req(op, args, cx);
        then?.(d, cx);
      } catch (e) {
        onErr?.(e, cx);
        this.flash(`${op}: ${message(e)}`, cx);
      }
      cx.notify();
    });
  }

  // Text (and image chips) handed back to the composer: a queued message taken out to edit, a send
  // the agent rejected, text the host returns (`editorText`). It goes after what is typed there,
  // never over it.
  toComposer(text, images = []) {
    const now = this.composer.value.replace(/\s+$/, "");
    if (text && (this.composer.tokens().length || /<herdr_context\b|<assistant_citations\b/.test(text))) this.quotes.append(this.composer, text);
    else if (text) this.composer.set(now.trim() ? `${now}\n\n${text}` : text);
    for (const im of images) this.composer.addChip(im.path, { size: im.size ?? null });
    this.composer.focus();
  }

  sendWarning(title, detail, cx) {
    this.sendNotice = { title, detail, at: Date.now() };
    this.debug.mark();
    cx.notify();
  }

  reviewDraft(cx) {
    this.sendWarning("Draft changed while preparing this message. Review it and send again.", "", cx);
  }

  // `mode`: "auto" (Enter: steers while the agent works) or "followUp" (Alt+Enter: after this run).
  // A follow-up taken out of its lane for editing goes back to it on Enter (its lane never changes implicitly).
  canResume() {
    const s = this.store.state;
    if (s.phase !== "idle" || this.conn.status !== "connected" || this.sub || this.sending || this.heldSend || this.stopPhase ||
        this.freshSession || this.editingQueued || this.visibleDialog() || this.quotes.reply || s.queue?.followUp?.length || s.queue?.steering?.length) return false;
    const last = this.store.items.findLast(it => it.kind === "user" && !it.parent || it.source === "session");
    return last?.kind === "user" && last.stopped === true;
  }

  securePastedSecrets(cx, after) {
    if (this.sending) return;
    const pending = this.composer.pastedSecrets.items.slice();
    const taken = [];
    for (const item of pending) {
      const problem = secretNameError(item.name, taken);
      if (problem) return this.flash(problem, cx);
      taken.push(item);
    }
    const items = pending.map((x) => ({ name: x.name, value: x.value }));
    if (!items.length) return after?.();
    this.sending = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const { refs } = await this.req("secret_stage_pasted", { secrets: items }, cx);
        const staged = this.composer.pastedSecrets;
        if (pending.some(item => item.id === staged.openId)) staged.closePopover();
        staged.items = staged.items.filter(item => !pending.includes(item));
        const note = (refs ?? []).map((r) => `[Secret ${r.name} saved securely to RAM file: ${r.path}]`).join("\n");
        if (note) {
          const cur = this.composer.value.trimEnd();
          this.composer.set(cur ? `${cur}\n\n${note}` : note);
        }
        this.sending = false;
        this.debug.mark();
        cx.notify();
        after?.(cx);
      } catch (e) {
        this.sending = false;
        this.flash(`Could not secure secrets: ${message(e)}`, cx);
        cx.notify();
      }
    });
  }

  send(cx, mode = "auto") {
    if (this.sending && this.composer.pastedSecrets.count) return;
    if (this.composer.pastedSecrets.editor) return;
    if (/^\/secret\s+\S/.test(this.composer.value.trimStart())) {
      return this.flash("Use /secret on its own. Enter the value in the masked field.", cx);
    }
    if (this.composer.value.trim() === "/secret") {
      this.composer.set("");
      this.composer.menu = null;
      this.debug.mark();
      return this.composer.addSecret(cx);
    }
    if (this.composer.pastedSecrets.count > 0) {
      return this.securePastedSecrets(cx, (c2) => this.send(c2, mode));
    }
    const redirect = this.visibleDialog()?.method === "permission";
    const editing = this.editingQueued;
    if (mode === "auto" && editing?.lane === "followUp") mode = "followUp";
    // The draft as typed (its skill pills as `/skill:…`, its chips), for when the send fails.
    const draft = { text: this.composer.value.replace(/\s+$/, ""), images: this.composer.chips.map((c) => ({ path: c.path, size: c.size })) };
    const text = this.composer.message().replace(/\s+$/, "");
    const images = draft.images.map((c) => c.path);
    if (!text.trim() && !images.length) {
      if (mode === "auto" && this.canResume() && !this.composer.value.trim()) {
        this.composer.set("Continue where you left off.");
        this.timeline.toBottom();
        return this.send(cx, "resume");
      }
      if (mode === "followUp" && !editing && this.store.working()) this.queueShortcut("move", cx);
      return;
    }
    if (mode === "resume") mode = "auto";
    this.finishTyping(cx);
    if (this.sending) return this.sendWarning("Still sending your previous message.", "Send again once it goes through or fails.", cx);
    // As T3 Code: an oversized prompt is caught before the send, and the warning stands until it fits.
    const tooLong = promptLengthMessage(text, this.quotes.wrap(text, this.composer));
    if (tooLong) { this.promptTooLong = tooLong; cx.notify(); return; }
    if (this.composer.chips.some(ch => ch.pending)) {
      this.heldSend = { chips: [...this.composer.chips], wire: this.quotes.wrap(text, this.composer), editing, mode };
      this.debug.mark();
      cx.notify();
      return;
    }
    const failed = this.composer.chips.filter(ch => ch.error);
    if (failed.length) {
      const chips = [...this.composer.chips];
      const wire = this.quotes.wrap(text, this.composer);
      this.sending = true;
      cx.spawn(async cx => {
        await Promise.all(failed.map(ch => this.copyAttachment(ch, cx)));
        this.sending = false;
        this.debug.mark();
        cx.notify();
        if (failed.some(ch => ch.error)) return;
        if (chips.length !== this.composer.chips.length || chips.some((ch, i) => ch !== this.composer.chips[i])
          || wire !== this.quotes.wrap(this.composer.message().trimEnd(), this.composer) || editing !== this.editingQueued) {
          return this.reviewDraft(cx);
        }
        this.send(cx, mode);
      });
      return;
    }
    if (editing?.id) return this.finishRevision(cx, "save", this.quotes.wrap(text, this.composer), images);
    this.editingQueued = null;
    const link = !images.length && /^herdr-chat:\/\/([a-z0-9_-]+)\/prompt\/(\d+-[0-9a-f]{20})$/i.exec(text.trim());
    if (link) {
      if (link[1] === this.chat) this.openPrompt(link[2], cx);
      else this.focusChat(link[1], cx, { key: link[2] });
      this.composer.clear();
      return;
    }
    // No agent yet: the draft stays while the person picks one (/model only opens the picker).
    if (this.undecided()) {
      const pick = /^\/model\s*$/.test(text.trim()) && !images.length;
      if (pick) this.composer.clear();
      this.openModelPicker(cx);
      return pick ? undefined : this.flash("Choose a model to start the chat", cx);
    }
    const command = images.length ? null : shellCommandOf(text, this.store.state);
    if (command !== null) {
      if (!command) return;
      this.composer.clear();
      this.timeline.toBottom();
      return this.fire("shell", { command }, cx);
    }
    const m = /^\/(\S+)\s*([\s\S]*)$/.exec(text.trim());
    // /reload on a host older than the install restarts the host, not just the agent.
    if (m?.[1] === "reload" && !images.length && this.updater.canRestart(this.conn.welcome)) {
      this.composer.clear();
      this.updater.want();
      const quietNow = quiet(this.store.state, this.conn.hostTerminal()?.address);
      return this.flash(quietNow ? `Restarting on ${this.updater.label()}` : `Restarts on ${this.updater.label()} when ${this.providerName()} is done`, cx);
    }
    if (m && ["side", "btw"].includes(m[1])) {
      if (images.length || this.quotes.chips(this.composer).length || this.quotes.reply) return this.flash("Open the side chat first to add attachments or context", cx);
      if (this.sideReason()) return this.flash(this.sideReason(), cx);
      return this.askInSideChat(null, cx, m[2].trim());
    }
    if (m && !images.length) {
      const cmd = this.commandList().find((c) => c.name === m[1]);
      if (cmd?.handler === "client") {
        this.composer.clear();
        this.clientCommand(m[1], m[2].trim(), cx);
        return;
      }
    }
    if (this.visibleDialog()?.review && this.conn.status === "connected") return this.specReview.send(this.quotes.wrap(text, this.composer), images, cx);
    if (this.conn.status !== "connected") {
      this.editingQueued = editing;
      return this.sendWarning("Not connected: message not sent", "Reconnecting to the environment. Try again once it is connected.", cx);
    }
    const freshSession = Boolean(this.freshSession);
    const compactFirst = Boolean(this.compactTokens() && !this.keepHistory);
    this.keepHistory = false;
    this.sendNotice = null;
    this.sending = true;
    this.failedDelivery = null;
    const steering = this.store.working() && mode !== "followUp";
    const recovery = this.quotes.wrap(draft.text, this.composer);
    const sent = this.quotes.wrap(text, this.composer);
    this.quotes.clear();
    this.composer.clear();
    this.pendingAnchor = !this.store.working();
    // As T3 Code: sending while an approval waits declines it, and the message redirects the agent.
    const decline = redirect;
    // A failed send's draft goes back to the composer (a rejection after the host answered `pending`
    // comes back as `editorText` instead). A send that timed out or lost the link may have gone through
    // all the same: the draft comes back, with a warning.
    const sendTimeout = 90_000; // past the host's wait for a starting agent (2 × 30 s) and its 1.5 s for the reply
    cx.spawn(async (cx) => {
      try {
        await this.req("send", { text: sent, ...(freshSession ? { freshSession } : {}), ...(compactFirst ? { compactFirst } : {}), ...(images.length ? { images } : {}), mode, ...(decline ? { decline: true } : {}) }, cx, { timeout: sendTimeout });
        if (freshSession) this.freshSession = false;
      } catch (e) {
        this.pendingAnchor = false;
        const changed = Boolean(this.composer.value.trim() || this.composer.chips.length);
        if (e instanceof NotTaken) this.failedDelivery = {
          id: "failed-" + Date.now(), ts: Date.now(), steer: steering, text: draft.text || draft.images.map(i => baseName(i.path)).join(", "),
          error: message(e), session: this.store.state.sessionFile,
        };
        this.toComposer(recovery, draft.images);
        this.editingQueued ??= editing;
        const error = `send: ${message(e)}${e instanceof NotTaken ? "" : " (it may have been sent)"}`;
        if (changed) this.sendWarning("Draft changed while preparing this message. Review it and send again.", error, cx);
        else this.sendWarning(e instanceof NotTaken ? "Message not sent" : "Delivery unconfirmed", error, cx);
      } finally {
        this.sending = false;
        this.debug.mark();
      }
      cx.notify();
    });
  }

  abort(cx) {
    if (this.stopPhase === "pending" || this.stopPhase === "forcing") return;
    if (this.store.working()) {
      this.stopPhase = "pending";
      this.stopRequestedAt = Date.now();
      const request = this.stopRequest = {};
      cx.timer.after(10000, cx => {
        if (this.stopRequest !== request || this.stopPhase !== "pending") return;
        this.stopPhase = "timedOut";
        this.debug.mark();
        cx.notify();
      });
      this.debug.mark();
    }
    cx.notify();
    this.fire("abort", {}, cx, (d, cx) => {
      const restored = (d?.restored ?? []).filter(Boolean);
      if (restored.length) {
        const now = this.composer.value.trim();
        this.composer.set([...restored, ...(now ? [now] : [])].join("\n\n"));
      }
      this.composer.focus();
      cx.notify();
    });
  }

  clientCommand(name, rest, cx) {
    if (name === "secret") return this.composer.addSecret(cx);
    if (name === "clear") {
      this.freshSession = true;
      this.debug.mark();
      cx.notify();
      return;
    }
    if (name === "font") {
      const value = changeAppearance(loadAppearance(this.chat), rest);
      if (!value) return this.flash("Use /font prose|composer|code 10–22 [family], ui 10–16 [family], contrast on|off, motion on|off, clock 12|24|locale, diff default|blue-orange or reset", cx);
      localStorage.setItem(appearanceKey(this.chat), JSON.stringify(value));
      this.appearance = this.systemReduced && value.motion == null ? { ...value, motion: false } : value;
      this.timeline.reducedMotion = this.appearance.motion === false;
      this.timeline.heights.clear();
      this.syncCode(cx);
      return this.flash("Chat appearance updated", cx);
    }
    if (name === "width") {
      if (!Object.hasOwn(WIDTHS, rest)) return this.flash("Use /width comfortable, wide or full", cx);
      this.contentWidth = rest;
      localStorage.setItem("herdr-chat:width", rest);
      this.timeline.heights.clear();
      return this.flash("Chat width · " + rest, cx);
    }
    if (name === "open-at") {
      if (!["bottom", "last-user"].includes(rest)) return this.flash("Use /open-at bottom or last-user", cx);
      this.openAtLastUserMessage = rest === "last-user";
      localStorage.setItem("herdr-chat:openAtLastUser", String(this.openAtLastUserMessage));
      return this.flash("Open chat at " + rest, cx);
    }
    if (name === "rich-text") {
      setRichText(!richText());
      this.composer.syncRichText();
      return this.flash(richText() ? "Markdown formatting on" : "Markdown formatting off", cx);
    }
    if (name === "activity") {
      const options = [["showAll", "Show all"], ["hideSuccessful", "Hide successful"], ["hideAll", "Hide all"], ["zen", "Zen"]];
      const items = options.map(([value, label]) => ({ value, label, detail: this.visibility === value ? "Selected" : null }));
      return this.openPicker(new Picker("activity", "Tool calls in chat", items, (item, cx) => {
        this.visibility = item.value;
        localStorage.setItem("herdr-chat.visibility", item.value);
        this.closePicker(cx);
      }), cx);
    }
    if (name === "model") {
      if (rest) {
        const [provider, ...id] = rest.split("/");
        return this.fire("set_model", id.length ? { provider, modelId: id.join("/") } : { model: rest }, cx);
      }
      return this.openModelPicker(cx);
    }
    if (name === "thinking") {
      if (rest) return this.fire("set_thinking", { level: rest }, cx);
      return this.openEffort(cx);
    }
    if (name === "resume") return this.openSessionsPicker(cx);
    if (name === "usage-limits") {
      if (!this.hasLimits()) return this.flash("Usage limits are unavailable for this provider", cx);
      return this.setLimitsOpen(true, cx);
    }
    if (name === "fork") return this.openForkPicker(cx);
    if (name === "transcript") return this.showTranscript(cx);
    if (name === "copy") {
      const text = this.store.lastAssistantText();
      if (text) {
        cx.write_to_clipboard(text);
        this.copied = text.length;
        this.flash("Copied the last answer", cx);
      } else this.flash("Nothing to copy yet", cx);
      return;
    }
    // The rest of the client built-ins come from the host, per provider (protocol
    // "Built-in commands per provider"): one with `argv` is a terminal utility
    // (/login, /settings…) run as it is; any other is a hand-off to the agent's
    // own TUI on this session (/tui, and /tree, /export… where the agent lists them).
    const cmd = this.store.state.commands.find((c) => c.name === name && c.handler === "client");
    if (cmd?.argv?.length) return this.startHandoff("utility", name, cx, cmd.argv, cmd.input);
    if (cmd || name === "tui") return this.startHandoff("session", name, cx, null, cmd?.input);
    this.fire("send", { text: `/${name}${rest ? " " + rest : ""}`, mode: "auto" }, cx);
  }

  // A clipboard the host can't read at all (Linux: no wl-paste or xclip, no display) answers an
  // error that says why, shown as it is; an empty one, "no image".
  pasteImage(cx) {
    cx.spawn(async (cx) => {
      try {
        const d = await this.req("clipboard_image", {}, cx);
        if (d?.path) this.composer.addChip(d.path, { size: d.size ?? null, bytes: d.bytes ?? null });
        else this.flash("The clipboard has no image", cx);
      } catch (e) {
        this.flash(message(e), cx);
      }
      this.debug.mark();
      cx.notify();
    });
  }

  setFileDrag(active, cx) {
    if (this.fileDragActive === active) return;
    this.fileDragActive = active;
    cx.notify();
  }

  drop(paths, cx, folder = false) {
    this.fileDragActive = false;
    const form = this.dialog?.form;
    if (form && !form.collapsed && this.visibleDialog()?.method === "questions") {
      const q = form.questions[form.cur.q];
      if (!q?.allowOther) return this.flash("Choose an option for this question", cx);
      return form.addFiles(q, paths, cx);
    }
    let text = this.composer.value;
    for (const p of paths) {
      if (!folder) {
        this.attachImage(this.composer.addChip(p, { pending: true }), cx);
        continue;
      }
      const rel = this.cwd && p.startsWith(this.cwd + "/") ? p.slice(this.cwd.length + 1) : p;
      text += (text && !/\s$/.test(text) ? " " : "") + `@${rel} `;
    }
    if (text !== this.composer.value) this.composer.set(text);
    this.composer.focus();
    this.debug.mark();
    cx.notify();
  }

  attachImage(chip, cx) {
    cx.spawn(cx => this.copyAttachment(chip, cx));
  }

  retryAttachment(chip, cx) {
    if (!chip?.error || chip.pending || this.conn.status !== "connected") return;
    this.attachImage(chip, cx);
  }

  cancelHeldSend(cx) {
    if (!this.heldSend) return;
    this.heldSend = null;
    this.debug.mark();
    cx.notify();
  }

  resumeHeldSend(cx) {
    const held = this.heldSend;
    if (!held) return;
    const c = this.composer;
    if (held.editing !== this.editingQueued || held.chips.length !== c.chips.length ||
        held.chips.some((ch, i) => ch !== c.chips[i] || ch.error) ||
        this.quotes.wrap(c.message().trimEnd(), c) !== held.wire) return this.cancelHeldSend(cx);
    if (c.chips.some(ch => ch.pending)) return;
    this.cancelHeldSend(cx);
    this.send(cx, held.mode);
  }

  async copyAttachment(chip, cx) {
    chip.pending = true;
    chip.error = null;
    this.debug.mark();
    cx.notify();
    try {
      const { path, size, bytes, directory } = await this.req(chip.pdf ? "attach_file" : chip.file ? "stage_file" : "attach_image", { path: chip.path }, cx);
      if (directory) {
        const i = this.composer.chips.indexOf(chip);
        if (i >= 0) {
          this.composer.chips.splice(i, 1);
          this.drop([chip.path], cx, true);
        }
        return;
      }
      if (this.composer.chips.includes(chip)) Object.assign(chip, chip.file ? { path, bytes } : { path, size: size ?? null });
      else this.req("detach_image", { path }).catch(() => {});
    } catch (e) {
      // Older hosts accept the original path at send time.
      if (this.composer.chips.includes(chip) && (chip.file && !chip.pdf || !/^Unknown op/.test(message(e)))) {
        chip.error = message(e);
        this.flash(chip.error, cx);
      }
    } finally {
      chip.pending = false;
      if (this.heldSend) this.resumeHeldSend(cx);
      this.debug.mark();
      cx.notify();
    }
  }

  // The paperclip: the system's file dialog; what it picks goes in as a drop does.
  pickAttachments(cx, pickFolder) {
    cx.spawn(async (cx) => {
      try {
        if (pickFolder) {
          const folder = await pickFolder({ prompt: "Attach folder" });
          if (folder) this.drop([folder], cx, true);
          return;
        }
        const paths = await pickFiles(this.cwd ?? this.store.state.cwd);
        if (paths.length) this.drop(paths, cx);
      } catch (e) {
        this.flash(message(e), cx);
      }
    });
  }

  openAttachment(path, cx) {
    cx.spawn(async (cx) => {
      try {
        await openWithSystem(path);
      } catch (e) {
        this.flash(message(e), cx);
      }
    });
  }

  // ---- menus and pickers --------------------------------------------------------

  updateMenu(cx) {
    const languages = this.composer.codeMenu();
    if (languages) {
      this.composer.menu = languages;
      return;
    }
    const w = this.composer.wanted();
    if (!w) {
      this.composer.menu = null;
      return;
    }
    const prev = this.composer.menu;
    if (w.kind === "slash") {
      const list = w.skillsOnly ? this.commandList().filter((c) => c.source === "skill" || (!w.dollar && c.name === "model")) : this.commandList();
      const items = slashItems(list, w.query, w.dollar);
      const same = prev?.kind === "slash" && prev.query === w.query && prev.start === w.start;
      const sel = same ? Math.min(prev.sel, Math.max(0, items.length - 1)) : 0;
      this.composer.menu = { kind: "slash", query: w.query, items, sel, start: w.start, skillsOnly: Boolean(w.skillsOnly), dollar: w.dollar, expand: w.expand };
      return;
    }
    if (prev?.kind === "files" && prev.query === w.query && prev.start === w.start) return;
    const models = this.mentionModels(w.query);
    const menu = { kind: "files", query: w.query, start: w.start, items: [...models], sel: 0, loading: true };
    this.composer.menu = menu;
    const token = (this.filesToken = (this.filesToken ?? 0) + 1);
    if (!this.liveModels && this.conn.status === "connected" && this.agent) {
      const ag = this.agent;
      this.req("models", {}, cx).then((r) => {
        if (!r?.models?.length) return;
        this.liveModels = { agent: ag, list: r.models };
        this.rememberModels(r.models);
        if (this.composer.menu === menu) {
          const files = menu.items.filter((x) => typeof x === "string" || x?.type !== "model");
          menu.items = [...this.mentionModels(menu.query), ...files];
          menu.sel = Math.min(menu.sel, Math.max(0, menu.items.length - 1));
          this.debug.mark();
          cx.notify();
        }
      }).catch(() => {});
    }
    cx.spawn(async (cx) => {
      try {
        const d = await this.req("files", { query: w.query, limit: 50 }, cx);
        if (token !== this.filesToken || this.composer.menu !== menu) return;
        const freshModels = this.mentionModels(w.query);
        const files = (d?.files ?? []).map((p) => (p.endsWith("/") ? { type: "dir", path: p } : p));
        menu.items = [...freshModels, ...files];
        menu.loading = false;

      } catch {
        if (this.composer.menu === menu) {
          const freshModels = this.mentionModels(w.query);
          if (freshModels.length) { menu.items = freshModels; menu.loading = false; }
          else { menu.items = []; menu.loading = false; menu.error = "Workspace search unavailable"; }
        }
      }
      this.debug.mark();
      cx.notify();
    });
  }

  // Models offered in the mixed `@` mention menu (excludes legacy/unavailable models).
  mentionModels(query) {
    const q = String(query ?? "").trim();
    const seen = new Set();
    const out = [];
    const add = (agent, list) => {
      const agName = PROVIDER_NAMES[agent] ?? agent;
      for (const m of list ?? []) {
        if (!m?.id || m.legacy || m.unavailable || m.isLegacy || m.isUnavailable) continue;
        const key = `${agent}:${m.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const label = m.name || m.id;
        const detail = m.provider && m.provider.toLowerCase() !== agName.toLowerCase() ? `${m.provider} · ${agName}` : agName;
        const score = q ? Math.max(rank(label, q), rank(m.id, q), rank(m.provider ?? "", q) * 0.6, rank(agName, q) * 0.5) : 1;
        if (score <= 0) continue;
        out.push({ type: "model", id: m.id, name: label, label, agent, provider: m.provider ?? agName, detail, score });
      }
    };
    if (this.liveModels?.agent === this.agent) add(this.agent, this.liveModels.list);
    else if (this.store.state.model?.id && this.agent) add(this.agent, [this.store.state.model]);
    for (const [ag, cat] of this.catalogs) add(ag, cat?.models);
    if (q) out.sort((a, b) => b.score - a.score || (a.agent === this.agent ? -1 : b.agent === this.agent ? 1 : 0) || a.label.localeCompare(b.label));
    return out.slice(0, q ? 6 : 4);
  }

  hasLimits() {
    return Boolean(this.store.state.limits?.windows?.length || this.store.state.capabilities?.limits);
  }

  // The slash commands: the host's (built-ins, then the agent's).
  commandList() {
    const aliases = ["side", "btw"].map(name => ({ name, description: this.sideReason() ?? "Open a side chat with an optional draft", source: "builtin", handler: "client" }));
    aliases.push({ name: "secret", description: "Add a secret without putting its value in the prompt", source: "builtin", handler: "client" });
    const list = [...aliases, ...(this.store.state.commands ?? []).filter(c => !aliases.some(a => a.name === c.name)),
      { name: "font", args: "<ui|prose|composer|code> <size> [family]", description: "Chat fonts, clock 12/24/locale, contrast, motion, diff default/blue-orange or reset", source: "builtin", handler: "client" },
      { name: "width", args: "<comfortable|wide|full>", description: "Set chat width", source: "builtin", handler: "client" },
      { name: "open-at", args: "<bottom|last-user>", description: "Set opening position", source: "builtin", handler: "client" },
      { name: "rich-text", description: richText() ? "Turn off Markdown formatting" : "Format Markdown as you type", source: "builtin", handler: "client" },
      { name: "activity", description: "Tool calls in chat · visibility and Zen mode", source: "builtin", handler: "client" }];
    // As T3 Code: offered only while the agent reports or can fetch limits.
    if (!this.hasLimits() || list.some((c) => c.name === "usage-limits")) return list;
    return [...list, { name: "usage-limits", description: "Show this provider's usage limits", source: "builtin", handler: "client" }];
  }

  // The shortcut a slash command shares, for the menu: "⇧⌘M" beside /model.
  slashKey(name) {
    const a = { model: "model", thinking: "effort", resume: "resume", tui: "tui" }[name];
    return a ? keyHint(a) : null;
  }

  pickMenu(i, cx, { complete = false } = {}) {
    const m = this.composer.menu;
    const it = m?.items?.[i ?? m.sel];
    if (!it) return;
    if (m.kind === "code") {
      this.composer.insertLanguage(it);
    } else if (m.kind === "files") {
      this.composer.insertFile(it);
    } else if (it.name === "model" && m.skillsOnly) {
      this.composer.ta.set_selected_range({ start: m.start, end: m.start + 1 + m.query.length });
      this.composer.ta.replace("");
      this.composer.value = this.composer.ta.value();
      this.composer.cursor = m.start;
      this.composer.menu = null;
      this.openModelPicker(cx);
    } else if (it.source === "skill" && m.expand) {
      const c = this.composer, draft = c.value, end = c.cursor;
      c.menu = null;
      this.fire("expand_skill", { command: it.name }, cx, ({ text }, cx) => {
        const caret = c.ta.selected_range();
        if (c !== this.composer || draft !== c.ta.value() || caret.start !== end || caret.end !== end) {
          return this.flash("Draft or cursor changed. Select the skill again.", cx);
        }
        const next = draft.slice(0, m.start) + text + draft.slice(end);
        const error = promptLengthMessage(next, this.quotes.wrap(next, c));
        if (error) return this.flash(error, cx);
        c.ta.set_selected_range({ start: m.start, end });
        c.ta.replace(text);
        c.value = c.ta.value();
        c.cursor = m.start + text.length;
        c.focus();
        cx.notify();
      });
    } else if (it.source === "skill") { // a pill; the person goes on typing
      this.composer.insertSkill({ command: it.name, name: it.name.replace(/^skill:/, "") });
    } else if (complete || /^</.test(it.args ?? "")) { // required args: complete, let the person type them
      this.composer.set(`/${it.name} `);
      this.composer.menu = null;
    } else {
      this.composer.set(`/${it.name}`);
      this.composer.menu = null;
      this.send(cx);
    }
    // A command that opened a picker (/resume, /thinking) leaves the keyboard in it.
    if (this.picker) this.picker.focus();
    else if (!this.composer.pastedSecrets.editor) this.composer.focus();
    this.debug.mark();
    cx.notify();
  }

  openPicker(picker, cx) {
    // A press outside the picker closed it on the way to the chip that opens it: a toggle, not a reopen.
    if (this.pickerClosed?.kind === picker.kind && Date.now() - this.pickerClosed.at < 350) return;
    this.picker = picker;
    this.composer.menu = null;
    picker.focus();
    this.debug.mark();
    cx.notify();
  }

  closePicker(cx) {
    this.picker = null;
    this.composer.focus();
    this.debug.mark();
    cx.notify();
  }

  // A press outside the open menu or picker closes it (the composer keeps its text).
  outside(cx) {
    if (this.picker) {
      this.pickerClosed = { kind: this.picker.kind, at: Date.now() };
      this.closedBy = "outside";
      return this.closePicker(cx);
    }
    if (this.composer.menu) {
      this.composer.menu = null;
      this.closedBy = "outside";
      this.debug.mark();
      cx.notify();
    }
  }

  // The mouse wheel over the open menu or picker: its rows move, the selection stays.
  wheel(dy, cx) {
    const m = this.picker ?? this.composer.menu;
    if (!m) return;
    const moved = this.picker ? this.picker.wheel(dy) : wheelMenu(m, dy, m.items?.length ?? 0);
    this.debug.mark();
    if (moved) cx.notify();
  }

  // The chat-scoped shortcuts (shortcuts.js, KEYS.md). The same actions for
  // every agent; one it can't do says so.
  shortcut(a, cx) {
    if (this.modalOpen()) return;
    this.lastShortcut = { action: a, at: Date.now() };
    this.log(`shortcut ${a}`);
    const caps = this.caps();
    const toggle = (kind, open) => (this.picker?.kind === kind ? this.closePicker(cx) : open());
    switch (a) {
      case "steerQueued": return this.queueShortcut("move", cx);
      case "editQueued": return this.queueShortcut("edit", cx);
      case "steer": return this.send(cx);
      case "followUp": return this.send(cx, "followUp");
      case "model": return toggle("model", () => this.openModelPicker(cx));
      case "stash": return this.stash.key(cx);
      case "effort":
        if (!this.hasThinking()) return this.flash(`${this.providerName()} has no thinking levels for this model`, cx);
        return toggle("model", () => this.openEffort(cx));
      case "copyThread": {
        const ref = this.conn.hostTerminal()?.address ?? this.chat;
        this.copy("thread", ref, cx);
        return this.flash("Copied thread reference · " + ref, cx);
      }
      case "toggleRead": return this.fire("toggle_read", {}, cx, (r, cx) => this.flash(r.unread ? "Marked unread" : "Marked read", cx));
      case "previousEffort":
      case "cycleEffort": {
        const held = this.effortKey;
        this.effortKey = { action: a, at: Date.now() };
        if (held?.action === a && Date.now() - held.at < 1000) return;
        return this.cycleEffort(cx, a === "previousEffort" ? -1 : 1);
      }
      case "mode": return toggle("permission", () => this.openModePicker(cx));
      case "cycleMode": return this.cycleMode(cx);
      case "stop":
        if (!this.store.working()) return this.flash("Nothing to stop", cx);
        return this.abort(cx);
      case "tui":
        if (caps?.tui === false) return this.flash(`${this.providerName()} has no terminal UI to continue in`, cx);
        return this.startHandoff("session", "tui", cx);
      case "resume": return toggle("sessions", () => this.openSessionsPicker(cx));
      case "latest": this.timeline.animateTo(Infinity, cx, true); break;
      case "previousTurn":
      case "nextTurn": {
        if (this.isEmpty()) return;
        this.minimap.measure();
        const target = this.minimap.neighbour(a === "previousTurn" ? -1 : 1);
        if (target != null) this.minimap.go(target, cx);
        return;
      }
      case "focusComposer":
        if (this.picker) this.picker = null;
        this.composer.focus();
        break;
      case "newChat": return this.newChat(cx);
      case "find": return this.isEmpty() ? undefined : this.find.show(cx); // nothing to find, and no timeline to put the bar on
      case "citeSelection": {
        if (!this.selection.shown()) return;
        const cite = this.selection.citation();
        if (!cite) return;
        if (cite.text.length > QUOTE_MAX) return this.flash("Selection is too long to cite", cx);
        return this.citeSelection(cite, cx);
      }
      default: this.log(`unknown shortcut ${a}`);
    }
    this.debug.mark();
    cx.notify();
  }

  hasThinking() {
    return this.thinkingLevels().length > 0;
  }

  // Shift+Tab: the agent's next permission mode (Ask → Accept edits → Plan → …);
  // an agent with none (Pi) cycles the thinking level instead, as its own TUI does.
  cycleMode(cx) {
    const s = this.store.state;
    const modes = this.caps()?.permissionModes ?? [];
    if (!modes.length) return this.cycleEffort(cx);
    const i = modes.findIndex((m) => m.id === s.permissionMode);
    const next = modes[(i + 1) % modes.length];
    this.flash(`Mode: ${next.label}`, cx);
    this.fire("set_permission_mode", { mode: next.id }, cx);
  }

  cycleEffort(cx, direction = 1) {
    if (!this.hasThinking()) return this.flash(`${this.providerName()} has no thinking levels for this model`, cx);
    const levels = this.thinkingLevels();
    if (!levels.length) return this.flash(`${this.providerName()} has no thinking levels for this model`, cx);
    const current = levels.indexOf(this.store.state.thinking);
    const next = levels[((current < 0 && direction < 0 ? 0 : current) + direction + levels.length) % levels.length];
    this.flash(`Thinking: ${next}`, cx);
    this.fire("set_thinking", { level: next }, cx);
  }

  finishRevision(cx, action, text, images, stashId) {
    const editing = this.editingQueued;
    if (!editing?.id || editing.saving) return;
    editing.saving = true;
    const submitted = this.composer.value;
    const attachments = this.composer.chips.map(ch => ch.path).join("\n");
    cx.spawn(async (cx) => {
      try {
        if (action === "stash" && this.conn?.status !== "connected") throw new Error("Reconnect to stash this edit");
        if (this.store.state.queue?.editing === editing.id) {
          await this.req("queue_revise", { message: editing.id, action, text, images }, cx);
        } else if (action !== "cancel" && !(action === "stash" && !this.store.state.queue?.heldIds?.includes(editing.id))) {
          throw new Error("The follow-up is gone. Stash your edit or press Esc to discard it.");
        }
        if (stashId) this.flash("Moved queued message to stash", cx);
        const changed = this.composer.value !== submitted || this.composer.chips.map(ch => ch.path).join("\n") !== attachments;
        this.editingQueued = null;
        if (changed) {
          const current = parseSent(this.quotes.wrap(this.composer.value, this.composer));
          const saved = parseSent(editing.wire);
          this.quotes.restoreParts(this.composer, { parts: [...saved.parts, "\n\n", ...current.parts], reply: current.reply ?? saved.reply });
          this.composer.chips.unshift(...editing.chips);
        } else {
          this.composer.clear();
          this.quotes.clear();
          this.composer.ta.set_value(editing.content);
          this.composer.value = editing.content.text;
          this.composer.cursor = editing.content.text.length;
          this.composer.chips = editing.chips;
          this.quotes.contexts = editing.contexts;
          this.quotes.cited = editing.cited;
          this.quotes.reply = editing.reply;
        }
        this.composer.focus();
      } catch (err) {
        editing.saving = false;
        if (stashId && this.editingQueued === editing) {
          try { this.stash.rollback(stashId); }
          catch { return this.flash("Could not remove duplicate stash entry. Your edit is still here.", cx); }
        }
        this.flash(message(err), cx);
      }
      this.debug.mark();
      cx.notify();
    });
  }

  // The composer is for the queued message `id` now; its own draft waits in `editingQueued`.
  beginRevision(id, lane) {
    this.editingQueued = {
      id, lane, wire: this.quotes.wrap(this.composer.value, this.composer), content: this.composer.ta.content(), chips: this.composer.chips,
      contexts: new Map(this.quotes.contexts), cited: new Map(this.quotes.cited), reply: this.quotes.reply,
    };
    this.composer.clear();
    this.quotes.clear();
  }

  // Saves the composer when it changed. A typed `/secret` never reaches the disk, nor do pasted secrets, which
  // aren't in the text.
  keepDraft() {
    if (!this.keeping) return;
    const c = this.composer, editing = this.editingQueued;
    if (c.history && c.value === c.history.text) return; // a sent prompt recalled with ↑: the draft it covers stays saved
    const now = [c.value, this.quotes.reply, editing, ...this.quotes.cited.values(), ...c.chips.flatMap((x) => [x, x.path, x.pending, x.error])];
    if (now.length === this.kept?.length && now.every((x, i) => x === this.kept[i])) return;
    this.kept = now;
    const files = (chips) => chips.map((x) => ({ path: x.path, size: x.size ?? null, bytes: x.bytes ?? null, ...(x.pending || x.error ? { uncopied: true } : {}) }));
    const typed = { text: /^\s*\/secret\b/.test(c.value) ? "" : this.quotes.wrap(c.value, c), files: files(c.chips) };
    const draft = editing?.id ? { text: editing.wire, files: files(editing.chips), revision: { id: editing.id, lane: editing.lane, ...typed } }
      : { ...typed, ...(editing ? { lane: editing.lane } : {}) };
    composerDrafts.put(this.draftId, draft.text.trim() || draft.files.length || draft.revision ? draft : null);
  }

  // `shown`: what this window still had of the draft, with its undo history (composer-nav.js).
  async restoreKeptDraft(shown, cx) {
    const draft = await composerDrafts.get(this.draftId);
    this.keeping = true;
    if (!draft || this.editingQueued) return;
    const typed = this.composer.value !== shown ? this.composer.value : "";
    const fill = ({ text, files }) => {
      if (/<(?:herdr_context|assistant_citations)\b/.test(text)) this.quotes.restore(this.composer, text);
      else if (text) this.composer.set(text);
      for (const f of files ?? []) {
        const chip = this.composer.addChip(f.path, f);
        if (f.uncopied) chip.error = "Not attached yet";
      }
    };
    fill(draft);
    if (draft.revision) {
      this.beginRevision(draft.revision.id, draft.revision.lane);
      fill(draft.revision);
    } else if (draft.lane) this.editingQueued = { lane: draft.lane };
    if (typed) this.quotes.append(this.composer, typed);
    else restoreDraft(this.draftId, this.composer, null);
    this.pillsLate = this.composer.value;
    this.syncPills();
    this.debug.mark();
    cx.notify();
  }

  // The skills can come after the draft: then its commands turn into pills, unless it was edited or has quotes.
  syncPills() {
    if (!this.pillsLate || !this.store.state.commands?.length) return;
    const text = this.pillsLate, c = this.composer;
    this.pillsLate = null;
    if (c.value === text && !this.quotes.cited.size && !this.quotes.contexts.size && !c.skillPills().length && c.skillSpans(text).length) c.set(text);
  }

  queueShortcut(op, cx) {
    if (this.editingQueued || this.visibleDialog()) return;
    const q = this.store.state.queue;
    const available = lane => (q?.[lane + "Ids"] ?? []).filter((id, i) => id && q[lane + "Removable"]?.[i]);
    const follow = available("followUp");
    const id = op === "move" ? follow.find(id => !q.freshIds?.includes(id)) : [...available("steering"), ...follow].at(-1);
    if (!id) return this.flash("No editable queued message", cx);
    if (op === "move" && !this.caps()?.steer) return this.flash("This agent cannot steer", cx);
    this.queueRow(op, id, cx);
  }

  queueRow(op, id, cx) {
    const q = this.store.state.queue;
    const lane = q?.steeringIds?.includes(id) ? "steer" : "followUp";
    if (op === "cancel" && this.editingQueued?.id === id) return this.finishRevision(cx, "cancel");
    if (["cancel", "up", "down"].includes(op)) return this.fire("queue_revise", { message: id, action: op }, cx);
    if (op === "edit" && this.editingQueued?.id) return this.flash("Finish editing first", cx);
    if (op === "edit" && q?.heldIds?.includes(id)) {
      return this.fire("queue_revise", { message: id, action: "begin" }, cx, (d, cx) => {
        this.beginRevision(id, lane);
        this.quotes.restore(this.composer, d.text);
        for (const path of d.images) this.composer.addChip(path);
        this.composer.focus();
        this.debug.mark();
      });
    }
    if (op === "remove") return this.fire("queue_remove", { message: id }, cx);
    if (op === "move") {
      const to = lane === "steer" ? "followUp" : "steer";
      if (to === "followUp") {
        this.flash("Moved to the follow-ups: it goes after this run", cx);
        return this.fire("queue_move", { message: id, to }, cx);
      }
      return this.fire("queue_move", { message: id, to }, cx, (d, cx) => {
        this.flash(d?.held ? "Commands and skills can't join a running turn: it runs next" : "Steering with it now", cx);
      });
    }
    if (op === "edit") {
      return this.fire("queue_edit", { message: id }, cx, (d, cx) => {
        this.toComposer(d?.text ?? "", (d?.images ?? []).map((path) => ({ path })));
        this.editingQueued = { lane };
        const k = chordOf("steer") === "enter" || !chordOf("steer") ? "Enter" : keyHint("steer");
        this.flash(lane === "followUp" ? `Editing a follow-up: ${k} queues it again` : `Editing a steer: ${k} steers with it`, cx);
        this.debug.mark();
      });
    }
    this.log(`unknown queue control ${op}`);
  }

  // A new chat tab beside this one: same agent (none yet: the new one picks its own too), this folder, or `cwd`
  // on `session` (/resume, another folder's).
  newChat(cx, { cwd = this.cwd, session = null } = {}) {
    const place = this.findPlace();
    const provider = this.providerId();
    const chat = `c-${hexId(8)}`;
    const hostEnv = props()?.hostEnv; // (E2E: the fake agent's scenario)
    this.lastNewChat = chat;
    run("tab.new", { name: provider ?? "chat", ...(place?.space ? { space: place.space } : {}), mod: MOD,
      props: { chat, ...(provider ? { provider } : {}), ...(cwd ? { cwd } : {}), ...(session ? { session } : {}), ...(hostEnv ? { hostEnv } : {}) } });
    this.debug.mark();
  }

  // T3 Code's model picker (modelpicker.js): every installed agent on the rail, any agent's model pickable
  // (agentLocked: not in a sub-agent's chat), from the catalogs on disk, each refreshed in the background
  // (loadCatalogs) and taken by the open picker as it comes; the chat's own agent lists its models live. Another
  // agent's model picked after the first message is a portable handoff (chooseModel). focus "effort": the keys
  // start in the effort column.
  openModelPicker(cx, { focus = "list" } = {}) {
    const open = !this.agentLocked();
    const picker = new ModelPicker(this.pickerSource(), { hint: keyHint("model"), focus });
    if (focus === "effort" && !picker.enterEffort()) picker.area = "list";
    this.openPicker(picker, cx);
    // The popup is mounted on the next frame, so focus the field again once it exists.
    cx.spawn(async (cx) => {
      await cx.sleep(120);
      if (this.picker === picker) picker.focus();
    });
    if (open) this.loadCatalogs(cx);
    else this.loadAgents(cx);
    if (this.conn.status === "connected") {
      const agent = this.providerId();
      cx.spawn(async (cx) => {
        try {
          const d = await this.req("models", {}, cx);
          this.liveModels = { agent, list: d?.models ?? [] };
          this.rememberModels(this.liveModels.list);
        } catch (e) {
          this.liveModels = null;
          this.flash(`models: ${message(e)}`, cx);
        }
        this.catalogsChanged(cx);
      });
    }
  }

  // The effort shortcut and the effort in the trigger: the model picker with the keys in its levels (T3's composer.effort).
  openEffort(cx) {
    if (!this.hasThinking()) return this.flash(`${this.providerName()} has no thinking levels for this model`, cx);
    this.openModelPicker(cx, { focus: "effort" });
  }

  // What the picker reads and does, from this view.
  pickerSource() {
    const v = this;
    return {
      manage: v.agentLocked() ? null : cx => {
        v.closePicker(cx);
        const cmd = v.commandList().find(x => x.name === "settings" && x.argv?.length);
        if (cmd && !v.store.working()) return v.startHandoff("utility", cmd.name, cx, cmd.argv, cmd.input);
        openWithSystem(settingsPath()).catch(e => v.flash(message(e), cx));
      },
      agents: () => (v.agents ? v.agents.map((id) => ({ id, name: PROVIDER_NAMES[id] ?? id })) : null),
      models: (id) => {
        const live = v.liveModels?.agent === id ? v.liveModels.list : null;
        const c = v.catalogs.get(id);
        const list = live?.length ? live : c?.models?.length ? c.models : null;
        const note = list ? null : probingNow(id, v.catalogScopes.get(id) ?? null) ? "Listing its models..." : c?.error ? `Couldn't list its models: ${c.error}` : null;
        return { list, note };
      },
      active: () => {
        if (v.undecided()) {
          const last = v.lastPick();
          return { agent: last?.agent && v.agents?.includes(last.agent) ? last.agent : v.agents?.[0] ?? null, model: last?.model ?? null };
        }
        const m = v.displayModel();
        return { agent: v.providerId(), model: m ? `${m.provider}/${m.id}` : null };
      },
      // A model picked in this empty chat starts its host: the rail stays open meanwhile, not locked to the agent
      // that is still starting.
      locked: () => (v.agentLocked() ? v.providerId() : null),
      effort: (sel) => {
        const activeModel = v.displayModel();
        const isSameActive = !v.undecided() && (!sel || (sel.agent === v.providerId() && sel.m.id === activeModel?.id));
        if (isSameActive) {
          if (v.pendingModel && v.pendingModel.agent === v.providerId() && v.pendingModel.efforts?.length && (v.pendingModel.switching || v.conn.status !== "connected" || v.store.state.phase === "starting")) {
            return { levels: v.pendingModel.efforts, current: v.pendingModel.thinking ?? v.store.state.thinking ?? null, modelLabel: v.pendingModel.name ?? v.pendingModel.id };
          }
          if (v.hasThinking()) return { levels: v.thinkingLevels(), current: v.displayThinking() ?? null, modelLabel: activeModel?.name ?? activeModel?.id ?? "" };
          if (sel?.m?.efforts?.length) return { levels: sel.m.efforts, current: v.displayThinking() ?? sel.m.defaultEffort ?? null, modelLabel: sel.m.name ?? sel.m.id };
          return null;
        }
        if (sel?.m?.efforts?.length) {
          const key = `${sel.agent}:${sel.m.provider}/${sel.m.id}`;
          const cur = v.pendingEfforts?.get(key) ?? sel.m.defaultEffort ?? null;
          return { levels: sel.m.efforts, current: cur, modelLabel: sel.m.name ?? sel.m.id };
        }
        return v.undecided() || !v.hasThinking() ? null : { levels: v.thinkingLevels(), current: v.displayThinking() ?? null, modelLabel: activeModel?.name ?? activeModel?.id ?? "" };
      },
      modes: () => {
        const s = v.store.state;
        const modes = v.undecided() ? [] : s.capabilities?.permissionModes ?? [];
        return modes.length ? { modes, current: s.permissionMode ?? null } : null;
      },
      modesPending: () => v.undecided() || v.conn.status !== "connected" || !v.store.state.capabilities,
      contextWindow: () => v.displayModel()?.contextWindow ?? v.store.state.usage?.contextWindow,
      modelLabel: () => (v.undecided() ? "" : v.displayModel()?.name ?? v.displayModel()?.id ?? ""),
      pick: (agent, m, cx) => v.chooseModel(agent, m, cx),
      tier: () => v.store.state.tier,
      canSetTier: sel => v.conn.status === "connected" && sel.agent === v.providerId() && sel.m.id === v.store.state.model?.id,
      setTier: (model, tier, cx) => v.fire("set_tier", { model, tier }, cx),
      setEffort: (level, cx, sel) => {
        const ready = v.conn.status === "connected" && v.store.state.phase !== "starting";
        const isSameActive = !v.undecided() && ready && !v.pendingModel?.switching && (!sel || (sel.agent === v.providerId() && sel.m.id === v.store.state.model?.id));
        if (isSameActive) return v.fire("set_thinking", { level }, cx);
        if (v.pendingModel && (!sel || (sel.agent === v.pendingModel.agent && sel.m.id === v.pendingModel.id))) {
          if (sel?.m) {
            if (!v.pendingEfforts) v.pendingEfforts = new Map();
            v.pendingEfforts.set(`${sel.agent}:${sel.m.provider}/${sel.m.id}`, level);
          }
          v.pendingModel = { ...v.pendingModel, thinking: level };
          v.pendingEffortSend = level;
          if (!v.conn.started) v.conn.o.thinking = level;
          cx.notify();
          return;
        }
        if (sel?.m) {
          if (!v.pendingEfforts) v.pendingEfforts = new Map();
          v.pendingEfforts.set(`${sel.agent}:${sel.m.provider}/${sel.m.id}`, level);
          if (v.undecided() || sel.agent !== v.providerId() || sel.agent === "local") {
            return v.chooseModel(sel.agent, sel.m, cx);
          } else if (ready) {
            return v.fire("set_model", { provider: sel.m.provider, modelId: sel.m.id }, cx, (_d, cx) => v.fire("set_thinking", { level }, cx));
          }
          cx.notify();
        }
      },
      setMode: (mode, cx) => v.fire("set_permission_mode", { mode }, cx),
      close: (cx) => v.closePicker(cx),
      changed: () => v.debug.mark(),
    };
  }

  // The rail of a picker whose agent is locked: the installed agents, without probing their models.
  loadAgents(cx) {
    if (this.agents) return;
    cx.spawn(async (cx) => {
      const { agents } = await installedAgents();
      this.agents = agents;
      this.catalogsChanged(cx);
    });
  }

  // The catalog files, then a probe of each agent whose file is old (catalog.js).
  loadCatalogs(cx) {
    if (this.catalogsLoading) return;
    this.catalogsLoading = true;
    cx.spawn(async (cx) => {
      try {
        const cwd = this.cwd ?? home();
        const { cfg, agents } = await installedAgents();
        await Promise.all(agents.map(async (id) => {
          const scope = await resolveCatalogScope(cfg, id, cwd, { log: (m) => this.log(m) });
          this.catalogScopes.set(id, scope);
          this.catalogs.set(id, await readCatalog(id, cfg, scope));
        }));
        this.agents = agents;
        this.catalogsChanged(cx);
        await Promise.all(agents.map(async (id) => {
          const scope = this.catalogScopes.get(id) ?? null;
          const c = await refreshCatalog(cfg, id, cwd, { at: this.catalogs.get(id)?.at ?? 0, scope, log: (m) => this.log(m) });
          if (c) this.catalogs.set(id, c);
          this.catalogsChanged(cx);
        }));
      } finally {
        this.catalogsLoading = false;
      }
    });
  }

  // Reads the cached catalog on disk for the active agent (no probe) so turn footers can show display names.
  warmCatalog(ag, cx) {
    cx.spawn(async (cx) => {
      try {
        const cwd = this.cwd ?? home();
        const { cfg } = await installedAgents();
        const scope = await resolveCatalogScope(cfg, ag, cwd, { log: (m) => this.log(m) });
        this.catalogScopes.set(ag, scope);
        const cat = await readCatalog(ag, cfg, scope);
        if (cat?.models?.length) {
          this.catalogs.set(ag, cat);
          this.rememberModels(cat.models);
          this.debug.mark();
          cx.notify();
        }
      } catch {}
    });
  }

  rememberModels(list) {
    if (!Array.isArray(list)) return;
    for (const m of list) {
      if (!m?.name || m.id === "default") continue;
      if (m.id) {
        this.modelNames.set(m.id, m.name);
        if (m.provider) this.modelNames.set(`${m.provider}/${m.id}`, m.name);
        const noCtx = String(m.id).replace(/\[[^\]]+\]$/, "");
        if (noCtx && noCtx !== m.id) this.modelNames.set(noCtx, m.name);
      }
      if (m.resolvedId) {
        this.modelNames.set(m.resolvedId, m.name);
        if (m.provider) this.modelNames.set(`${m.provider}/${m.resolvedId}`, m.name);
        const noCtx = String(m.resolvedId).replace(/\[[^\]]+\]$/, "");
        if (noCtx && noCtx !== m.resolvedId) this.modelNames.set(noCtx, m.name);
      }
    }
  }

  catalogsChanged(cx) {
    for (const cat of this.catalogs.values()) this.rememberModels(cat?.models);
    if (this.liveModels?.list) this.rememberModels(this.liveModels.list);
    if (this.picker instanceof ModelPicker) this.picker.refresh();
    this.debug.mark();
    cx.notify();
  }

  // Nothing said yet in a chat of its own: another agent replaces the running one outright (the empty chat's
  // pick). After that, another agent is a portable handoff (switch_agent, protocol.md v3.14).
  agentOpen() {
    if (this.sub || this.conn.o.session || this.conn.o.handOver) return false;
    return this.undecided() || (this.conn.status === "connected" && this.isEmpty());
  }

  // A sub-agent's chat keeps its agent: its parent drives the session.
  agentLocked() {
    return Boolean(this.sub);
  }

  undecided() {
    return this.conn?.status === "undecided";
  }

  lastPick() {
    try {
      return JSON.parse(localStorage.getItem("herdr-chat.lastPick") ?? "null");
    } catch {
      return null;
    }
  }

  // The model and thinking to show in the composer and picker: the picked one until the host catches up on it.
  displayModel() {
    const s = this.store.state;
    const p = this.pendingModel;
    if (p && p.agent === this.providerId() && (p.switching || this.conn.status !== "connected" || s.phase === "starting" || !s.model)) return p;
    return s.model;
  }

  displayThinking() {
    const s = this.store.state;
    const p = this.pendingModel;
    if (p && p.agent === this.providerId() && (p.switching || this.conn.status !== "connected" || s.phase === "starting" || !s.model)) return p.thinking ?? s.thinking;
    return s.thinking;
  }

  // A model picked while the agent is open: an undecided chat starts that agent's host on it; the running
  // agent's own model is set; another agent's host replaces the running one.
  chooseModel(agent, m, cx) {
    const model = m ? `${m.provider}/${m.id}` : null;
    const thinking = m ? (this.pendingEfforts?.get(`${agent}:${m.provider}/${m.id}`) ?? null) : null;
    const pending = m ? {
      agent, provider: m.provider, id: m.id, name: m.name || m.id,
      ...(m.icon ? { icon: m.icon } : {}),
      ...(m.efforts?.length ? { efforts: m.efforts } : {}),
      thinking: thinking ?? m.defaultEffort ?? null,
    } : null;
    this.pickedAgent = agent;
    try {
      localStorage.setItem("herdr-chat.lastPick", JSON.stringify({ agent, model }));
    } catch {}
    if (this.undecided()) {
      this.log(`picked ${agent} ${model ?? "(its default)"}${thinking ? ` effort=${thinking}` : ""}`);
      this.pendingModel = pending;
      this.pendingEffortSend = null;
      this.conn.choose(agent, model, { thinking });
      return this.flash(null, cx);
    }
    const switchLocalModel = agent === "local" && this.providerId() === "local" && m && m.id !== this.store.state.model?.id;
    if (agent === this.providerId() && !switchLocalModel) {
      if (m && m.id !== this.store.state.model?.id) {
        const switchSeq = (this.modelSwitchSeq = (this.modelSwitchSeq ?? 0) + 1);
        const switching = { ...pending, switching: true, switchSeq };
        this.pendingModel = switching;
        this.pendingEffortSend = null;
        this.fire("set_model", { provider: m.provider, modelId: m.id }, cx, (_d, cx) => {
          if (this.pendingModel?.switchSeq !== switchSeq) return;
          const sendEffort = this.pendingEffortSend;
          this.pendingModel = null;
          this.pendingEffortSend = null;
          if (sendEffort && sendEffort !== this.store.state.thinking) this.fire("set_thinking", { level: sendEffort }, cx);
        }, () => {
          if (this.pendingModel?.switchSeq === switchSeq) {
            this.pendingModel = null;
            this.pendingEffortSend = null;
          }
        });
      } else {
        this.pendingModel = null;
        this.pendingEffortSend = null;
        if (m) this.fire("set_model", { provider: m.provider, modelId: m.id }, cx);
      }
      return;
    }
    const term = this.conn.hostTerminal();
    if (!term || this.replacing()) return this.flash(`${this.providerName()} is still starting: pick again in a moment`, cx);
    if (!this.agentOpen()) return this.handOff(term, agent, model, cx, { thinking, pending });
    this.log(`switching ${this.providerId()} → ${agent} ${model ?? "(its default)"} before the first message`);
    this.pendingModel = pending;
    this.pendingEffortSend = null;
    this.conn.choose(agent, model, { thinking });
    // Until the new host's snapshot: its agent, not the old one's model and controls.
    this.store.state = { ...this.store.state, provider: agent, providerName: PROVIDER_NAMES[agent] ?? agent, model: null, capabilities: null, thinking: null, limits: null };
    this.limitsOpen = false;
    this.limitsLoading = false;
    this.limitsError = null;
    this.limitsGen = (this.limitsGen ?? 0) + 1;
    this.replaceHost(term, "agent", cx);
    this.debug.mark();
    cx.notify();
  }

  // A portable handoff (T3 Code's): the host keeps this agent's part of the timeline (switch_agent), then the next
  // agent's host starts in its place and its first prompt carries the conversation so far.
  handOff(term, agent, model, cx, { thinking = null, pending = null } = {}) {
    if (this.store.working()) return this.flash(`Wait until ${this.providerName()} is done, or press Esc, before switching agents`, cx);
    const from = this.providerId();
    const fromModel = this.displayModel();
    const fromSel = {
      model: fromModel?.provider && fromModel?.id ? `${fromModel.provider}/${fromModel.id}` : "",
      name: fromModel?.name || fromModel?.id || this.providerName(),
      thinking: this.displayThinking() ?? null,
      agent: from,
      agentName: this.providerName(),
    };
    const toSel = {
      model: model ?? "",
      name: pending?.name || PROVIDER_NAMES[agent] || agent,
      thinking,
      agent,
      agentName: PROVIDER_NAMES[agent] ?? agent,
    };
    const userCount = this.store.items.filter((i) => i.kind === "user" && !i.parent).length;
    cx.spawn(async (cx) => {
      try {
        const d = await this.req("switch_agent", { provider: agent }, cx);
        this.log(`handoff ${from} → ${agent} ${model ?? "(its default)"}: ${d?.handoff ? "with the conversation" : "nothing to carry"}`);
      } catch (e) {
        return this.flash(`Couldn't switch to ${PROVIDER_NAMES[agent] ?? agent}: ${message(e)}`, cx);
      }
      this.pendingModel = pending;
      this.pendingEffortSend = null;
      this.pendingHandoff = { from: fromSel, to: toSel, pending: true, userCount };
      this.conn.choose(agent, model, { handoff: true, thinking });
      this.store.state = { ...this.store.state, provider: agent, providerName: PROVIDER_NAMES[agent] ?? agent, model: null, capabilities: null, thinking: null, limits: null };
      this.limitsOpen = false;
      this.limitsLoading = false;
      this.limitsError = null;
      this.limitsGen = (this.limitsGen ?? 0) + 1;
      this.replaceHost(term, "handoff", cx);
      this.debug.mark();
      cx.notify();
    });
  }

  // Permission modes (capabilities.permissionModes): Ask, Accept edits, Plan… as the agent names them.
  openModePicker(cx) {
    const s = this.store.state;
    const items = (s.capabilities?.permissionModes ?? []).map((m) => ({ value: m.id, label: m.label, detail: m.description ?? "", current: m.id === s.permissionMode }));
    if (!items.length) return this.flash(`${this.providerName()} has no permission modes`, cx);
    this.openPicker(new Picker("permission", "Permission mode", items, (it, cx) => {
      this.closePicker(cx);
      this.fire("set_permission_mode", { mode: it.value }, cx);
    }, { hint: keyHint("mode") }), cx);
  }

  // What the agent can do (state.capabilities); null until the host says.
  caps() {
    return this.store.state.capabilities ?? null;
  }

  thinkingLevels() {
    return this.caps()?.thinkingLevels ?? [];
  }

  /** The chat's agent; null while the person hasn't picked one (undecided). */
  providerId() {
    return this.store.state.provider ?? this.conn.provider ?? this.provider ?? null;
  }

  providerName() {
    return this.store.state.providerName ?? PROVIDER_NAMES[this.providerId()] ?? "the agent";
  }

  // /resume: this folder's sessions, or every folder's (Tab, as in Pi's own picker),
  // every one, newest first. The host searches them (name, first message, folder) as
  // the filter changes, and is asked again while it's still reading them (`loading`).
  // This folder's switches this chat; another folder's opens in a chat tab there.
  openSessionsPicker(cx) {
    const SCOPES = ["cwd", "all"];
    let seq = 0;
    const row = (s, scope, now) => ({
      value: s.path, s, current: s.path === this.store.state.sessionFile,
      label: oneLine(s.name || s.firstMessage) || baseName(s.path),
      meta: [scope === "all" && s.cwd ? tildePath(s.cwd, this.homeDir) : null, s.messageCount == null ? null : plural(s.messageCount, "message"), relTime(s.modified, now)]
        .filter(Boolean).join(" · "),
    });
    const load = (cx, refresh) => {
      const n = ++seq;
      const live = () => n === seq && this.picker === picker;
      cx.spawn(async (cx) => {
        try {
          for (let again = refresh; ; again = false) {
            const scope = SCOPES[picker.scopes.index];
            const d = await this.req("sessions", { scope, query: picker.query, refresh: again }, cx);
            if (!live()) return;
            const now = Date.now();
            picker.empty = scope === "all" ? "No sessions yet" : "No sessions in this folder yet";
            // A host from before this picker (a chat open across the upgrade) ignores `query`, has no
            // `loading`: the picker filters what it sent itself, as it did then.
            if (d && !("loading" in d)) picker.onQuery = null;
            picker.setItems((d?.sessions ?? []).map((s) => row(s, scope, now)), { progress: d?.loading ?? null }, cx);
            this.debug.mark();
            cx.notify();
            if (!d?.loading) return;
            await cx.sleep(300);
            if (!live()) return;
          }
        } catch (e) {
          if (!live()) return;
          picker.setItems([], {}, cx);
          this.flash(`sessions: ${message(e)}`, cx);
        }
      });
    };
    const picker = new Picker("sessions", "Resume a session", [], (it, cx) => {
      this.closePicker(cx);
      // (A host older than `here` lists only this folder's.)
      if (it.s.here !== false || !it.s.cwd) this.fire("switch_session", { path: it.value }, cx);
      else this.newChat(cx, { cwd: it.s.cwd, session: it.value });
    }, {
      hint: keyHint("resume"), loading: true,
      scopes: { labels: ["This folder", "All folders"], index: 0, onChange: (_i, cx) => load(cx, true) },
      onQuery: (cx) => load(cx, false),
    });
    this.openPicker(picker, cx);
    load(cx, true);
  }

  // An empty chat's 5 newest sessions in this folder, under the composer. Asked again each time the
  // chat turns empty with a running host, as a /new or another agent changes what the list is.
  wantRecent(cx) {
    const key = this.conn.status === "connected" && this.store.loaded && !this.sub && !this.undecided() && this.isEmpty()
      ? `${this.providerId()}:${this.store.state.cwd}` : null;
    if (key === (this.recent?.key ?? null)) return;
    const recent = (this.recent = key && { key, rows: [] });
    this.debug.mark();
    if (!recent) return cx.notify();
    cx.spawn(async (cx) => {
      try {
        for (let refresh = true; ; refresh = false) {
          const d = await this.req("sessions", { scope: "cwd", query: "", refresh }, cx);
          if (this.recent !== recent) return;
          const now = Date.now();
          recent.rows = (d?.sessions ?? []).filter((s) => s.path !== this.store.state.sessionFile && s.messageCount !== 0).slice(0, 5)
            .map((s) => ({ path: s.path, label: oneLine(s.name || s.firstMessage) || baseName(s.path),
              meta: [s.messageCount == null ? null : plural(s.messageCount, "message"), relTime(s.modified, now)].filter(Boolean).join(" · ") }));
          this.debug.mark();
          cx.notify();
          if (!d?.loading) return;
          await cx.sleep(300);
          if (this.recent !== recent) return;
        }
      } catch (e) {
        this.log(`recent sessions: ${message(e)}`);
      }
    });
  }

  // /fork: the person's messages, newest first. The pick makes a new session up to
  // that message (the agent's own fork; this one stays as it was) and puts the
  // message back in the composer, to edit and send.
  openForkPicker(cx) {
    if (this.sub) return this.flash("/fork isn't available in a sub-agent's chat: its parent drives this session", cx);
    cx.spawn(async (cx) => {
      try {
        const d = await this.req("fork_points", {}, cx);
        const items = (d?.points ?? []).map((p, i) => ({ value: p.id, label: oneLine(p.text) || "(an image)", detail: i === 0 ? "the last message" : null }));
        if (!items.length) return this.flash("Nothing to fork from yet", cx);
        this.openPicker(new Picker("fork", "Fork from a message", items, (it, cx) => {
          this.closePicker(cx);
          this.fire("fork", { point: it.value }, cx, (r, cx) => {
            this.composer.set(r?.text ?? "");
            this.composer.focus();
          });
        }), cx);
      } catch (e) {
        this.flash(`fork: ${message(e)}`, cx);
      }
    });
  }

  // ---- keys ---------------------------------------------------------------------

  action(a, cx) {
    if (this.composer?.pastedSecrets?.editor) {
      this.debug.mark();
      if (a === "herdrchat_escape") {
        this.composer.pastedSecrets.editor.finish(cx, false);
        this.composer.focus();
      }
      return;
    }
    if (a === "herdrchat_escape" && this.heldSend) return this.cancelHeldSend(cx);
    if (a === "herdrchat_escape" && this.selection.shown() && this.selection.dismiss(cx)) return;
    if (this.bgWork.open) {
      if (a === "herdrchat_escape") this.bgWork.close(cx);
      return;
    }
    if (this.rewindAsk) {
      if (a === "herdrchat_escape") this.rewindAct("cancel", cx);
      return;
    }
    this.log(`action ${a}`);
    const pk = this.picker;
    const m = this.composer.menu?.items?.length ? this.composer.menu : null;
    const dlg = this.visibleDialog();
    // A permission or questions card, the composer empty: 1–9, ↑↓, Space, Enter, Esc answer it.
    if (!pk && !m && dlg && this.composer.askCard && !this.dialog.form?.collapsed && !this.composer.value.trim() && this.askAction(a, dlg, cx)) {
      this.debug.mark();
      cx.notify();
      return;
    }
    if (!pk && !m && dlg && this.composer.dialogKeys && !this.composer.value.trim() && ["herdrchat_up", "herdrchat_down", "herdrchat_enter"].includes(a)) {
      const n = dlg.method === "select" ? (dlg.options ?? []).length : 2;
      if (a === "herdrchat_enter") {
        if (dlg.method === "select") this.answer("value", dlg.options[this.dialog.sel], cx);
        else this.answer("confirm", this.dialog.sel === 0, cx);
      } else if (n) this.dialog.sel = (this.dialog.sel + (a === "herdrchat_up" ? -1 : 1) + n) % n;
    } else if (pk instanceof ModelPicker) {
      return pk.action(a, cx);
    } else if (pk) {
      if (a === "herdrchat_up") pk.move(-1);
      else if (a === "herdrchat_down") pk.move(1);
      else if (a === "herdrchat_enter") pk.choose(null, cx);
      else if (a === "herdrchat_tab") pk.tab(cx);
      else if (a === "herdrchat_escape") this.closePicker(cx);
    } else if (a === "herdrchat_up" && m) this.composer.moveSel(-1);
    else if (a === "herdrchat_down" && m) this.composer.moveSel(1);
    else if (a === "herdrchat_enter" && m) return this.pickMenu(null, cx);
    else if (a === "herdrchat_tab" && m) return this.pickMenu(null, cx, { complete: true });
    else if (a === "herdrchat_up") this.composer.recall(this.store.sentPrompts(), -1, this.quotes);
    else if (a === "herdrchat_down") this.composer.recall(this.store.sentPrompts(), 1, this.quotes);
    else if (a === "herdrchat_enter") this.send(cx);
    else if (a === "herdrchat_stop") this.abort(cx);
    else if (a === "herdrchat_escape") {
      if (m) this.composer.menu = null;
      else if (this.editingQueued?.id) this.finishRevision(cx, "cancel");
      else if (dlg?.review) return; // its comments took time: only its own ✕ closes it
      else if (this.visibleDialog()) this.answer("cancel", null, cx);
      else if (this.store.working()) this.abort(cx);
      else if (this.peekMode) return this.closePeek();
    }
    this.debug.mark();
    cx.notify();
  }

  askAction(a, d, cx) {
    const digit = /^herdrchat_digit_(\d)$/.exec(a);
    if (digit && this.composer.repeatedDigit(digit[1])) return true;
    if (d.method === "permission") {
      const n = (d.choices ?? []).length;
      if (digit) return this.answer("choice", this.dialog.choiceFor(d, Number(digit[1])), cx), true;
      if (a === "herdrchat_enter") return this.answer("choice", this.dialog.choiceFor(d, "enter"), cx), true;
      if (a === "herdrchat_escape") {
        const deny = this.dialog.choiceFor(d, "escape");
        if (deny) this.answer("choice", deny, cx); else this.answer("cancel", null, cx);
        return true;
      }
      if ((a === "herdrchat_up" || a === "herdrchat_down") && n) { this.dialog.sel = (this.dialog.sel + (a === "herdrchat_up" ? -1 : 1) + n) % n; return true; }
      return false;
    }
    if (d.method === "questions") {
      const key = /^herdrchat_(up|down|space|enter)$/.exec(a)?.[1];
      if (a === "herdrchat_escape") this.answer("cancel", null, cx);
      else if (digit) this.dialog.form.digit(Number(digit[1]), cx);
      else if (key) { const ans = this.dialog.form.key(key); if (ans) this.answer("answers", ans, cx); }
      else return false;
      return true;
    }
    return false;
  }

  answer(kind, value, cx) {
    const d = this.visibleDialog();
    if (!d || this.dialog.responding || this.conn.status !== "connected") return;
    let args;
    if (kind === "cancel") args = { dialog: d.id, cancelled: true };
    else if (kind === "confirm") args = { dialog: d.id, confirmed: Boolean(value) };
    else if (kind === "submit") args = { dialog: d.id, value: this.dialog.value() };
    else if (kind === "choice") { if (!value) return; args = { dialog: d.id, ...value }; }
    else if (kind === "review") args = { dialog: d.id, ...value };
    else if (kind === "answers") { if (!value) return; args = { dialog: d.id, answers: value }; }
    else args = { dialog: d.id, value };
    this.lastAnswer = { ...args, at: Date.now() };
    this.dialog.responding = true;
    if (this.dialog.form) this.dialog.form.disabled = true;
    this.fire("dialog_answer", args, cx, undefined, () => {
      if (this.dialog.id === d.id) { this.dialog.responding = false; this.specReview.failed(); this.focusInput(); }
    });
    cx.notify();
    this.composer.focus();
  }

  toggle(id, cx) {
    if (id.startsWith("g-")) {
      const now = this.groups.get(id) ?? false;
      this.groups.set(id, !now);
      this.animateGroup(id, now ? "close" : "open", cx);
    } else if (this.expanded.has(id)) this.expanded.delete(id);
    else this.expanded.add(id);
    if (this.workFocus.has(id) && this.appearance?.motion !== false) {
      const start = Date.now();
      this.chevrons.set(id, start);
      cx.spawn(async cx => {
        while (this.chevrons.get(id) === start) {
          await cx.sleep(16);
          if (Date.now() - start >= 200 && this.chevrons.get(id) === start) this.chevrons.delete(id);
          cx.notify();
        }
      });
    }
    if (id.startsWith("code:")) this.setCodeProps(id.slice(5), null, cx);
    this.debug.mark();
    cx.notify();
  }

  // A group's cards slide open or shut: step 0 draws the start height, step
  // 1 the end one (the transition runs natively between them), then the
  // explicit height goes. `groupH` keeps each open group's natural height.
  animateGroup(id, target, cx) {
    const a = { target, step: 0, h: this.groupH.get(id) ?? null, at: Date.now() };
    this.groupAnims.set(id, a);
    cx.spawn(async (cx) => {
      if (target === "close" || a.h != null) {
        await cx.sleep(20);
        if (this.groupAnims.get(id) !== a) return;
        a.step = 1;
        cx.notify();
      }
      await cx.sleep(240);
      if (this.groupAnims.get(id) === a) { this.groupAnims.delete(id); cx.notify(); }
    });
  }

  // h: as on_size_change reports it (window pt); kept in layout px, the unit .h() takes.
  groupMeasured(id, pt, cx) {
    const h = pt / uiScale();
    if (Math.abs((this.groupH.get(id) ?? -1) - h) < 0.01) return;
    this.groupH.set(id, h);
    const a = this.groupAnims.get(id);
    if (a?.target === "open" && a.h == null) {
      a.h = h;
      a.step = 1;
      cx.notify();
    }
  }

  setHover(id, on, cx) {
    const next = on ? id : this.hover === id ? null : this.hover;
    if (next === this.hover) return;
    this.hover = next;
    if (next && this.store.get(next)?.kind === "assistant") this.quotes.peek(cx);
    this.debug.mark();
    cx.notify();
  }

  // The diagram under the pointer (rich.js shows its ⤢ enlarge hint).
  setSvgHover(key, on, cx) {
    const next = on ? key : this.svgHover === key ? null : this.svgHover ?? null;
    if (next === (this.svgHover ?? null)) return;
    this.svgHover = next;
    this.debug.mark();
    cx.notify();
  }

  // The status chips' popover (chrome.js), opened and closed by its trigger.
  // The footer's limits popover; opening it asks the agent for fresh numbers.
  setLimitsOpen(open, cx) {
    this.limitsOpen = open;
    if (open) this.refreshLimits(cx);
    this.debug.mark();
    cx.notify();
  }

  refreshLimits(cx) {
    if (this.limitsLoading) return;
    const gen = (this.limitsGen = (this.limitsGen ?? 0) + 1);
    this.limitsLoading = true;
    this.limitsError = null;
    cx.spawn(async (cx) => {
      try {
        await this.req("refresh_limits", {}, cx, { timeout: 35_000 });
      } catch (e) {
        if (this.limitsGen === gen) this.limitsError = message(e);
      }
      if (this.limitsGen === gen) this.limitsLoading = false;
      this.debug.mark();
      cx.notify();
    });
  }

  // The recovery banner's Resume at reset / Snooze until reset (and their undo).
  limitRecovery(what, cx) {
    if (this.limitPending) return;
    this.limitPending = true;
    cx.spawn(async (cx) => {
      try {
        await this.req("limit_recovery", what, cx);
      } catch (e) {
        this.flash(`${"autoResume" in what ? "Could not change auto-resume" : "Could not snooze thread"}: ${message(e)}`, cx);
      }
      this.limitPending = false;
      cx.notify();
    });
    cx.notify();
  }

  setStatusesOpen(open, cx) {
    this.statusesOpen = open;
    this.debug.mark();
    cx.notify();
  }

  // Text selected in a code block (codeview.js), on ⌘C.
  copySelection(text, cx) {
    cx.write_to_clipboard(text);
    this.lastCopy = { id: "code-selection", len: text.length, text: text.slice(0, 500) };
    this.flash(`Copied ${text.length} character${text.length === 1 ? "" : "s"}`, cx);
  }

  copy(id, text, cx) {
    if (cx.write_to_clipboard(text ?? "") === false) {
      this.flash("Failed to copy", cx);
      return;
    }
    this.copied = (text ?? "").length;
    this.copiedAt.set(id, Date.now());
    this.lastCopy = { id, len: (text ?? "").length };
    if (id.startsWith("code:")) this.setCodeProps(id.slice(5), null, cx);
    this.debug.mark();
    cx.notify();
  }

  // An answer's Reply: the composer replies to it.
  replyTo(it, cx) {
    if (!this.quotes.replyTo(it)) return;
    this.composer.focus();
    this.debug.mark();
    cx.notify();
  }

  // The selection toolbar's Cite: the selected passage as a chip in the composer,
  // with the comment editor opened at the selected passage (T3 Code).
  citeSelection(cite, cx, anchor = null) {
    const source = this.selection.sel?.item;
    const box = anchor ?? this.selection.anchorBounds() ?? this.selection.lastAnchor;
    const token = this.quotes.cite(this.composer, cite);
    this.takeSelection(cx);
    if (token && box) this.chipPopover.show("comment", token, box, cx, { align: "left", source, rowY: this.timeline.offsets.get(source) - this.timeline.top });
    else this.composer.focus();
    this.debug.mark();
    cx.notify();
  }

  takeSelection(cx) {
    const item = this.selection.take();
    if (item) for (const k of this.codeViews.keys()) if (k.startsWith(`${item}:`)) this.setCodeProps(k, null, cx);
  }

  copyPromptLink(it, cx) {
    this.fire("prompt_link", { item: it.id }, cx, (d, cx) => {
      const text = "herdr-chat://" + encodeURIComponent(this.chat) + "/prompt/" + d.key;
      try {
        this.copy("link:" + it.id, text, cx);
      } catch {
        this.flash("Could not copy prompt link", cx);
        return;
      }
      this.lastCopy.text = text;
      this.flash("Prompt link copied · paste in chat and press Enter", cx);
    });
  }

  openPrompt(key, cx) {
    this.fire("prompt_link", { key }, cx, (d, cx) => this.find.bring(d.item, cx));
  }

  forkAnswer(it, cx) {
    if (this.sideReason()) return this.flash(this.sideReason(), cx);
    this.fire("side_chat", { after: it.id }, cx, (r, cx) => {
      const chat = "c-" + hexId(8);
      const hostEnv = props()?.hostEnv;
      const space = this.place?.space;
      run("tab.new", { name: "Fork", ...(space ? { space } : {}), mod: MOD,
        props: { chat, provider: r.provider, cwd: r.cwd, session: r.session, sideOf: this.chat, fork: true,
          base: r.base, parentName: this.store.state.sessionName || this.store.state.title, parentSession: this.store.state.sessionFile, ...(hostEnv ? { hostEnv } : {}) } });
      rememberSideChat(this.chat, chat, "Fork · " + it.text, this.store.state.sessionFile, true);
      this.lastSideChat = chat;
      this.debug.mark();
    });
  }

  returnToParent(cx) {
    const p = props();
    if (this.returning) return;
    if (this.store.working()) return this.flash("Wait for the response to finish", cx);
    this.returning = true;
    cx.notify();
    cx.spawn(async cx => {
      try {
        const d = await this.req("branch_context", { base: p.base, session: p.session }, cx);
        const text = d.messages.map(m => m.role + ": " + parseSent(m.text).parts.map(partText).join("")).join("\n\n");
        if (text.length > 64000) throw new Error("Conversation exceeds 64,000 characters. Cite a shorter passage.");
        this.focusChat(this.sideOf, cx, { source: this.chat, fork: Boolean(p.fork), text, parentSession: p.parentSession });
      } catch (error) {
        this.flash((p.fork ? "Could not merge back. " : "Could not add to chat. ") + message(error), cx);
      } finally {
        this.returning = false;
        cx.notify();
      }
    });
  }

  addConversation(transfer, cx) {
    const end = this.composer.value.length;
    this.composer.ta.set_selected_range({ start: end, end });
    this.quotes.addContext(this.composer, {
      kind: transfer.fork ? "result" : "excerpt", label: transfer.fork ? "Fork results" : "Side chat",
      title: transfer.source, text: transfer.text,
    });
  }

  receiveTransfer(transfer, cx) {
    if (transfer.key) return this.openPrompt(transfer.key, cx);
    if (transfer.parentSession !== this.store.state.sessionFile) return this.flash("The parent session changed. Nothing added.", cx);
    if (this.editingQueued) return this.flash("Finish editing the queue and try again", cx);
    if (transfer.fork && this.composer.tokens().some(t => this.quotes.contextOf(t.token.id)?.kind === "result")) {
      return this.flash("Send or remove the pending merge first", cx);
    }
    this.addConversation(transfer, cx);
    this.composer.focus();
    this.debug.mark();
    cx.notify();
  }

  sideReason() {
    if (this.sideOf && !this.isFork) return "Open a side chat from the main conversation";
    if (this.sub || this.peekMode || !this.caps()?.sideChat) return "Side chats are unavailable for this session";
    if (this.conn.status !== "connected") return "Connect the agent to open a side chat";
    return null;
  }

  askInSideChat(cite, cx, prompt = "") {
    if (this.sideReason()) return this.flash(this.sideReason(), cx);
    const original = this.composer.value;
    const me = this.myPane();
    if (!me) return this.flash("This chat has no pane to open a side chat beside", cx);
    this.takeSelection(cx);
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const r = await this.req("side_chat", {}, cx);
        const chat = `c-${hexId(8)}`;
        const hostEnv = props()?.hostEnv; // (E2E: the fake agent's scenario)
        const before = new Set(panes().map((x) => x.pane));
        run("pane.split", { direction: "right", pane: me.pane, mod: MOD,
          props: { chat, provider: r.provider, cwd: r.cwd, session: r.session, draft: cite ? sideDraft(cite) : prompt, sideOf: this.chat, base: r.base, parentName: this.store.state.sessionName || this.store.state.title, parentSession: this.store.state.sessionFile, ...(hostEnv ? { hostEnv } : {}) } });
        this.lastSideChat = chat;
        if (!cite && this.composer.value === original && !this.composer.chips.length) {
          this.composer.clear();
          this.composer.menu = null;
        }
        rememberSideChat(this.chat, chat, cite?.text || prompt || "Side chat", this.store.state.sessionFile);
        for (let i = 0; i < 50; i++) {
          const mine = panes().find((x) => !before.has(x.pane) && x.mod === MOD && x.tab === me.tab);
          if (mine) { run("pane.focus", { pane: mine.pane }); break; }
          await cx.sleep(100);
        }
      } catch (e) {
        this.flash(`side chat: ${message(e)}`, cx);
      }
      this.debug.mark();
      cx.notify();
    });
  }

  // An answer's "Quote selection": the passage on the clipboard, as a chip in the composer.
  quoteClip(it, cx) {
    this.quotes.peek(cx);
    const c = this.quotes.clipCitation(it);
    if (!c) return this.flash("Copy a passage of this answer first", cx);
    this.quotes.cite(this.composer, c);
    this.composer.focus();
    this.debug.mark();
    cx.notify();
  }

  // E2E: what typing in the find field, Enter, Shift+Enter and Esc do.
  findCommand(c, cx) {
    if (c.startsWith("type:")) {
      if (!this.find.open) this.find.show(cx);
      this.find.input.set_value(c.slice(5));
      this.find.query = c.slice(5);
      this.find.search(cx, { fromView: true });
    } else if (c === "next") this.find.step(1, cx);
    else if (c === "prev") this.find.step(-1, cx);
    else if (c === "close") this.find.close(cx);
  }

  // Edit and resend: the message's text back in the composer.
  editResend(it, cx) {
    const env = /^\s*<hc from="[^"]*"[^>]*>([\s\S]*?)<\/hc>\s*$/.exec(it.text ?? "");
    const sent = parseSent(it.text);
    if (!env && !it.skills?.length && (sent.reply || sent.parts.length > 1)) this.quotes.restore(this.composer, it.text);
    else this.composer.set(env ? env[1] : typedText(it));
    this.composer.focus();
    this.debug.mark();
    cx.notify();
  }

  askRewind(it, cx) {
    if (this.store.working()) return this.flash(`Wait until ${this.providerName()} is done, or press Esc, before rewinding`, cx);
    cx.spawn(async (cx) => {
      try {
        const preview = await this.req("rewind_preview", { item: it.id }, cx);
        if (this.store.working() || !this.store.get(it.id) || this.modalOpen()) return;
        const attachments = (it.imagePaths ?? []).map((path, i) => ({ path, size: it.imageSizes?.[i] }));
        for (const file of it.files ?? []) if (file.bytes != null) attachments.push({ path: file.path, bytes: file.bytes });
        this.rewindAsk = { item: it.id, preview, attachments, busy: false, selected: "cancel" };
        this.focusInput();
      } catch (e) {
        this.flash(`Rewind: ${message(e)}`, cx);
      }
      this.debug.mark();
      cx.notify();
    });
  }

  moveRewind(step, cx) {
    const ask = this.rewindAsk;
    if (!ask || ask.busy) return;
    const files = ask.preview.files;
    const choices = files?.restorable && files.count ? ["cancel", "files", "chat"] : ["cancel", "chat"];
    ask.selected = choices[(choices.indexOf(ask.selected) + step + choices.length) % choices.length];
    this.debug.mark();
    cx.notify();
  }

  rewindAct(kind, cx) {
    const ask = this.rewindAsk;
    if (!ask || ask.busy) return;
    if (kind === "cancel") {
      this.rewindAsk = null;
      this.focusInput();
    } else {
      ask.busy = true;
      const files = kind === "files";
      cx.spawn(async (cx) => {
        try {
          const r = await this.req("rewind", { item: ask.item, files, ...(files ? { token: ask.preview.files?.token } : {}) }, cx);
          this.composer.set(r?.text ?? "");
          for (const file of ask.attachments) {
            if (!this.composer.chips.some((chip) => chip.path === file.path)) this.composer.addChip(file.path, file);
          }
        } catch (e) {
          this.flash(`Rewind: ${message(e)}`, cx);
        }
        this.rewindAsk = null;
        this.focusInput();
        this.debug.mark();
        cx.notify();
      });
    }
    this.debug.mark();
    cx.notify();
  }

  // An image or diagram, big, in a dialog over the window. `gallery` ({items: [{path, size, name}], index}):
  // the answer's images the viewer pages through with ← →, the one shown among them.
  setDetailsOpen(open, cx) {
    this.detailsOpen = open;
    if (this.dockDetails || !open) localStorage.setItem("herdr-chat:dock:" + this.chat, open ? "1" : "0");
    if (!open) this.detailsChoosing = false;
    this.debug.mark();
    cx.notify();
  }

  // Thread details' rows (details.js).
  detailsControl(what, cx) {
    const s = this.store.state;
    const close = () => this.setDetailsOpen(false, cx);
    if (what === "choose") { this.detailsChoosing = !this.detailsChoosing; this.debug.mark(); return cx.notify(); }
    if (what.startsWith("show:")) { toggleSection(what.slice(5)); this.debug.mark(); return cx.notify(); }
    if (what === "folder") {
      close();
      return openWithSystem(s.activeCwd || s.cwd || this.cwd).catch((e) => this.flash(message(e), cx));
    }
    if (what === "session") {
      if (!s.sessionFile) return;
      cx.write_to_clipboard(s.sessionFile);
      this.lastCopy = { id: "session", len: s.sessionFile.length, text: s.sessionFile };
      return this.flash("Copied the session's path", cx);
    }
    if (what === "branch") return this.control("branch", cx);
    if (what === "running") { close(); return this.bgWork.control("bg:details", cx); }
    if (what === "plan") { close(); this.planOpen = true; this.debug.mark(); return cx.notify(); }
    if (what === "parent") { close(); return this.focusChat(this.sideOf ?? this.chat, cx); }
    if (what.startsWith("side:")) { close(); return this.focusChat(what.slice(5), cx); }
    if (what.startsWith("agent:")) {
      close();
      const id = what.slice(6);
      this.find.reveal(id, 0);
      this.debug.mark();
      return cx.notify();
    }
    this.log(`details:${what}: unknown`);
  }

  // Another chat's pane (not a subagent's), focused; a flash when it isn't open in this window.
  focusChat(chat, cx, transfer = null) {
    cx.spawn(async (cx) => {
      try {
        this.docPanes = modPanes(await readDoc(), MOD);
      } catch {}
      const other = this.docPanes?.find((x) => x.props?.chat === chat && !x.props?.subagent && panes().some((p) => p.pane === x.pane));
      if (other) {
        if (transfer) {
          const key = "herdr-chat.inbox." + chat;
          const pending = inbox().get(key);
          if (pending?.expires > Date.now()) return this.flash("Another transfer is pending", cx);
          const expires = Date.now() + 15000;
          inbox().set(key, { ...transfer, expires });
          cx.timer.after(15000, () => {
            if (inbox().get(key)?.expires === expires) inbox().delete(key);
          });
        }
        run("tab.select", { id: other.tab });
        run("pane.focus", { pane: other.pane });
      } else this.flash("That chat isn't open in this window", cx);
      this.debug.mark();
      cx.notify();
    });
  }

  // An HTML block's Preview: the page drawn by the host (html_preview), in the image viewer; without a browser to
  // draw it, the page itself in the person's browser.
  previewHtml(code, cx) {
    if (this.previewingHtml) return;
    this.previewingHtml = code;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const r = await this.req("html_preview", { html: code }, cx);
        this.lastPreview = r;
        if (r.image) this.enlarge(r.image, { w: r.w, h: r.h }, cx, null, { page: r.page, name: "HTML preview" });
        else {
          await openWithSystem(r.page);
          this.flash(`Opened the page in the browser: ${r.error}`, cx);
        }
      } catch (e) {
        this.flash(`HTML preview: ${message(e)}`, cx);
      }
      this.previewingHtml = null;
      this.debug.mark();
      cx.notify();
    });
  }

  enlarge(path, size, cx, gallery = null, extra = null) {
    const rel = homeRel(path, appHome());
    if (!rel) return this.flash("Can't show a file outside the app's folder", cx);
    const w = Math.min(1400, Math.max(320, (size?.w ?? 900) + 48));
    const h = Math.min(1000, Math.max(240, (size?.h ?? 600) + 80));
    this.enlarged = path;
    const items = gallery?.items?.length > 1
      ? gallery.items.map((g) => ({ path: homeRel(g.path, appHome()), w: g.size?.w ?? null, h: g.size?.h ?? null, name: g.name, source: g.source ?? null })).filter((g) => g.path)
      : null;
    const name = extra?.name ?? gallery?.items?.[gallery.index]?.name ?? null;
    openOverlay({ mod: MOD, kind: "dialog", width: 0.85, height: 0.85, props: { viewer: {
      path: rel, w: size?.w ?? null, h: size?.h ?? null, want: [w, h], name, source: gallery?.items?.[gallery.index]?.source ?? null, page: extra?.page ?? null,
      ...(items ? { gallery: items, index: items.length === gallery.items.length ? gallery.index : Math.max(0, items.findIndex((g) => g.path === rel)) } : {}),
    } } });
    this.debug.mark();
  }

  // A finished run's diff (changed.js), in a dialog at the file `abs`: each file's edit cards, in order.
  openTurnDiff(ch, abs, cx) {
    const me = this.myPane();
    const files = ch.files.map((f) => ({
      path: f.path, abs: f.abs, stat: f.stat,
      edits: f.edits.map((id) => {
        const d = this.store.get(id)?.detail;
        if (d?.diffLines?.length) return { diffLines: d.diffLines };
        if (d?.diff) return { diff: d.diff };
        return { wrote: d?.type === "write" ? (d.bytes != null ? `Wrote ${count(d.bytes)} bytes` : "Wrote the file") : null };
      }),
    }));
    this.turnDiffOpen = { id: ch.id, focus: abs };
    openOverlay({ mod: MOD, kind: "dialog", width: 0.85, height: 0.85,
      props: { turnDiff: { files, appearance: this.appearance, focus: abs, open: { cwd: this.cwd ?? this.store.state.cwd, tab: me?.tab ?? null, space: this.place?.space ?? null } } } });
    this.debug.mark();
  }

  // An SVG's natural size, from its viewBox / width / height (read once, off
  // render). Raster images come with theirs (items' `imageSizes`): the mod
  // can't read them (no fs.read grant), and a size read late would resize a drawn row.
  svgSize(path) {
    if (!path) return null;
    if (this.svgSizes.has(path)) return this.svgSizes.get(path);
    if (/\.svg$/i.test(path)) (this.svgWanted ??= new Set()).add(path);
    return null;
  }

  loadSizes(cx) {
    const want = [...this.svgWanted];
    this.svgWanted.clear();
    for (const p of want) this.svgSizes.set(p, null);
    cx.spawn(async (cx) => {
      for (const p of want) {
        try {
          const sz = await readSvgSize(p);
          if (sz) this.svgSizes.set(p, sz);
        } catch {}
      }
      cx.notify();
    });
  }

  // A link clicked in Markdown prose: local file links open in the editor, web links open in the OS browser.
  openLink(url, cx) {
    const raw = String(url ?? "").trim();
    if (!raw || raw.startsWith("herdr-image://")) return;
    const cwd = this.cwd ?? this.store.state.cwd;
    const target = !isExternalUrl(raw) ? parseFileTarget(raw, cwd) : null;
    if (target) {
      this.lastLink = { kind: "file", path: target.abs, rel: target.rel, line: target.line ?? 1, url: raw };
      this.openFile(target.abs, target.line ?? 1, cx);
      return;
    }
    this.lastLink = { kind: "external", url: raw };
    openWithSystem(raw).catch((e) => this.flash(`open link: ${message(e)}`, cx));
    this.debug.mark();
    cx.notify();
  }

  openLinkMenu(url, pos, cx, source = null) {
    if (url.startsWith("herdr-image://")) {
      if (!source) return;
      const root = this.selection.root;
      const local_position = { x: pos.x - (root?.x ?? 0), y: pos.y - (root?.y ?? 0) };
      return this.media.show("inline", { local_position }, source, cx);
    }
    const cwd = this.cwd ?? this.store.state.cwd;
    const target = /^https?:\/\//i.test(url) ? { url } : parseFileTarget(url, cwd);
    if (!target) return;
    this.fileMenu.show(`link:${url}`, { position: pos }, target, cx, this.selection.root);
    this.debug.mark();
  }

  openFileMenu(id, e, info, cx) {
    const cwd = this.cwd ?? this.store.state.cwd;
    const raw = info?.abs ?? info?.path ?? "";
    const parsed = parseFileTarget(raw, cwd) ?? { abs: raw, rel: info?.rel ?? null, line: info?.line ?? 1 };
    const target = {
      abs: info?.abs ?? parsed.abs,
      rel: info?.rel ?? parsed.rel,
      line: info?.line ?? parsed.line ?? 1,
      openDiff: info?.openDiff ?? null,
    };
    this.fileMenu.show(id, e, target, cx, this.selection.root);
    this.debug.mark();
  }

  // A file a tool touched, in an editor (files.js).
  openFile(path, line, cx) {
    const me = this.myPane();
    // Absolute: /…, or C:\… on Windows. A network path (\\server\…) is refused in openFile.
    const abs = /^(\/|[A-Za-z]:[\\/])/.test(path) ? path : `${this.cwd ?? this.store.state.cwd}/${path}`;
    this.lastOpen = { path: abs, line, at: Date.now(), how: null };
    cx.spawn(async (cx) => {
      try {
        const r = await openFile({ path: abs, line, cwd: this.cwd ?? this.store.state.cwd, pane: me?.pane, tab: me?.tab, space: this.place?.space });
        this.lastOpen.how = r.how;
        if (r.terminal) {
          this.editorTerm = { address: r.terminal, at: Date.now(), seen: false };
        }
      } catch (e) {
        this.lastOpen.how = "failed";
        this.flash(`open ${path}: ${message(e)}`, cx);
      }
      this.debug.mark();
      cx.notify();
    });
  }

  // Extension statuses: the non-empty ones, minus those hidden from the footer.
  visibleStatuses() {
    if (this.caps()?.extensionUi === false) return []; // this agent has no extension UI
    const hidden = new Set(this.prefs.hiddenStatuses);
    return this.store.state.statuses.map((x) => ({ key: x.key, spans: x.spans, text: spansText(x.spans).trim() }))
      .filter((x) => x.text && !hidden.has(x.key));
  }

  hiddenStatuses() {
    const hidden = new Set(this.prefs.hiddenStatuses);
    return this.store.state.statuses.filter((x) => hidden.has(x.key) && spansText(x.spans).trim());
  }

  widgetOpen(key) {
    return Boolean(this.prefs.widgetsOpen[key]);
  }

  more(id, cx) {
    this.fire("tool_output", { item: id }, cx, (d) => {
      this.full.set(id, d?.text ?? "");
      this.debug.mark();
    });
  }

  // The click handlers' code, by name (also `chat.click:<name>`).
  control(name, cx) {
    const what = name;
    const d = this.store.state.dialog;
    if (what.startsWith("review:") && d?.review) return this.specReview.control(what.slice(7), cx);
    switch (what) {
      case "chip:model": return this.openModelPicker(cx);
      case "chip:thinking": return this.openEffort(cx);
      case "chip:permission": return this.openModePicker(cx);
      case "handoff:return": return this.returnToChat(cx);
      case "handoff:show": return this.showHandoff(cx);
      case "handoff:close": return this.closeTui(cx);
      case "handoff:cancel": this.confirmClose = null; break;
      case "rewind:cancel": case "rewind:files": case "rewind:chat": return this.rewindAct(what.slice(7), cx);
      case "conflict:go": return this.goToConflict(cx);
      case "conflict:take": return this.fire("take_over", {}, cx);
      case "conflict:new": return this.fire("new_session", {}, cx);
      case "statuses": return this.setStatusesOpen(!this.statusesOpen, cx);
      case "update:restart": this.updater.want(); break;
      case "branch": {
        const what = this.store.state.git?.name;
        if (!what) return;
        cx.write_to_clipboard(what);
        this.copied = what.length;
        this.lastCopy = { id: "branch", len: what.length, text: what };
        return this.flash(`Copied ${what}`, cx);
      }
      case "details": return this.setDetailsOpen(!this.detailsOpen, cx);
      case "related": return this.setRelatedOpen(!this.relatedOpen, cx);
      case "status:toggle-hidden": this.showHidden = !this.showHidden; break;
      case "plan": this.planOpen = !this.planOpen; break;
      case "bg:details": case "bg:stop": return this.bgWork.control(what, cx);
      case "minimap:prev": case "minimap:next": {
        const to = this.minimap.neighbour(what === "minimap:prev" ? -1 : 1);
        return to == null ? this.log(`${what}: no turn there`) : this.minimap.go(to, cx);
      }
      case "minimap:focus": this.minimap.focus.focus(); break;
      case "branch-return": return this.returnToParent(cx);
      case "comment": {
        const chip = this.quotes.chips(this.composer)[0];
        if (chip) this.chipPopover.tokenClick(chip, cx);
        this.debug.mark();
        return;
      }
      case "prompt-link": {
        const it = this.store.items.find(item => item.kind === "user");
        if (it) this.copyPromptLink(it, cx);
        return;
      }
      case "selection:cite": case "selection:side": {
        const cite = this.selection.citation();
        if (!cite) return this.log(`${what}: nothing selected in an answer`);
        return what === "selection:cite" ? this.citeSelection(cite, cx) : this.askInSideChat(cite, cx);
      }
      case "latest": this.timeline.animateTo(Infinity, cx, true); break;
      case "keep-session":
        this.freshSession = false;
        this.debug.mark();
        return cx.notify();
      case "compact-toggle": return this.toggleCompact(cx);
      case "send": return this.send(cx);
      case "peek:tab": return this.openAsTab(cx);
      case "peek:close": return this.closePeek();
      case "force-stop":
        if (this.stopPhase !== "timedOut") return;
        this.stopPhase = "forcing";
        cx.spawn(async cx => {
          try { await this.req("force_stop", {}, cx); }
          catch (e) {
            if (this.stopPhase === "forcing") this.stopPhase = "timedOut";
            this.flash(message(e), cx);
          }
          cx.notify();
        });
        return cx.notify();
      case "stop": return this.abort(cx);
      case "restart":
        if (this.conn.status === "stopped" || this.conn.status === "failed") { this.byeAt = null; this.conn.restart(); }
        else this.fire("resume", {}, cx);
        break;
      case "limits": return this.setLimitsOpen(!this.limitsOpen, cx);
      case "limit:resume": return this.limitRecovery({ autoResume: !this.store.state.limitStop?.autoResume }, cx);
      case "limit:snooze": return this.limitRecovery({ snooze: !this.store.state.limitStop?.snoozed }, cx);
      case "dialog:submit": return this.answer("submit", null, cx);
      case "dialog:cancel": return this.answer("cancel", null, cx);
      default:
        if (what.startsWith("child:")) return this.childApprovals.control(what.slice(6), cx);
        if (what.startsWith("dialog:choice:")) {
          const ch = d?.choices?.find((x) => x.id === what.slice(14));
          if (ch) return this.answer("choice", this.dialog.choiceAnswer(ch), cx);
          break;
        }
        if (what === "recent:all") return this.openSessionsPicker(cx);
        if (what.startsWith("recent:")) {
          const r = this.recent?.rows[Number(what.slice(7))];
          return r && this.fire("switch_session", { path: r.path }, cx);
        }
        if (what.startsWith("dialog:reason:")) { this.dialog.field?.set_value?.(what.slice(14)); break; }
        if (what.startsWith("dialog:other:")) { // dialog:other:<question index>:<text>
          const [qi, ...rest] = what.slice(13).split(":");
          this.dialog.form?.setOther(Number(qi), rest.join(":"));
          break;
        }
        if (what.startsWith("bg:")) return this.bgWork.control(what, cx);
        if (what.startsWith("details:")) return this.detailsControl(what.slice(8), cx);
        if (what.startsWith("plan:")) { // plan:<menu|copy|download|save|save-ok|save-cancel>:<item id>[:<path>]
          const [, act, id, ...rest] = what.split(":");
          const it = this.store.get(id);
          if (!it || it.kind !== "proposed_plan") break;
          if (act === "menu") return this.planCards.setMenu(id, this.planCards.menu !== id, cx);
          if (act === "save-ok") {
            if (rest.length) this.planCards.save?.field.set_value(rest.join(":"));
            return this.planCards.submitSave(it, cx);
          }
          if (act === "save-cancel") return this.planCards.cancelSave(cx);
          return this.planCards.pick(act, it, cx);
        }
        if (what.startsWith("mcp:")) { // mcp:<start|open|copy|paste|finish|cancel>:<item id>[:<pasted address>]
          const [, act, id, ...rest] = what.split(":");
          const it = this.store.get(id);
          if (!it || it.kind !== "mcp_sign_in") break;
          if (act === "start") return this.mcpCards.begin(it, cx);
          if (act === "open") return this.mcpCards.open(it, cx);
          if (act === "copy") return this.mcpCards.copyLink(it, cx);
          if (act === "paste") return this.mcpCards.paste(it, rest.join(":"), cx);
          if (act === "finish") return this.mcpCards.finish(it, cx);
          if (act === "cancel") return this.mcpCards.cancel(it, cx);
          break;
        }
        if (what.startsWith("secret:")) { // secret:<decline|submit|manual>:<item id>[:...]
          const [, act, id, ...rest] = what.split(":");
          const it = this.store.get(id);
          if (!it || it.kind !== "secret_request") break;
          if (act === "decline") return this.secretCards.decline(it, cx);
          if (act === "manual") {
            const st = this.secretCards.cards.get(it.id);
            if (st) {
              st.source = "manual";
              const [varName, ...valParts] = rest;
              const vs = st.vars.get(varName);
              if (vs) vs.manualField.set_value(valParts.join(":"));
              cx.notify();
            }
            break;
          }
          if (act === "submit") return this.secretCards.submit(it, cx);
          break;
        }
        if (what.startsWith("picker:scope:")) return this.picker?.scope(Number(what.slice(13)), cx);
        if (what.startsWith("picker:fav:")) return this.picker?.toggleFavorite?.(Number(what.slice(11)), cx);
        if (what.startsWith("picker:effort:")) return this.picker?.pickEffort?.(Number(what.slice(14)), cx);
        if (what.startsWith("picker:")) return this.picker?.choose(Number(what.slice(7)), cx);
        if (what.startsWith("copy:")) {
          const it = this.store.get(what.slice(5));
          if (it) this.copy(`msg:${it.id}`, it.kind === "user" ? typedText(it) : it.text ?? "", cx);
          break;
        }
        if (what.startsWith("edit:")) {
          const it = this.store.get(what.slice(5));
          if (it) this.editResend(it, cx);
          break;
        }
        if (what === "reply:cancel") { this.quotes.reply = null; break; }
        if (what.startsWith("reply:") || what.startsWith("quote:")) {
          const it = this.store.get(what.slice(6));
          if (it) return what.startsWith("reply:") ? this.replyTo(it, cx) : this.quoteClip(it, cx);
          break;
        }
        if (what.startsWith("go:")) return this.find.bring(what.slice(3), cx);
        if (what.startsWith("enlarge:chip:")) {
          const ch = this.composer.chips[Number(what.slice(13))];
          if (ch) this.enlarge(ch.path, ch.size, cx);
          break;
        }
        if (what.startsWith("retry-chip:")) return this.retryAttachment(this.composer.chips[Number(what.slice(11))], cx);
        if (what.startsWith("chip-x:")) {
          this.composer.removeChip(Number(what.slice(7)));
          break;
        }
        if (what.startsWith("mdmenu:") || what.startsWith("mdretry:")) {
          // An answer's k-th image (drawn or not): its right-click menu at (10, 10), or that menu's item;
          // mdretry: a click on its "Image unavailable".
          const [op, id, k, act, ...into] = what.split(":");
          const it = this.store.get(id);
          const im = (it?.blocks ?? []).flatMap(blockImages)[Number(k)];
          if (op === "mdretry") this.retryMedia(id, cx);
          else if (im && act) void this.media.act(act, mediaSource(im, im, this.cwd), cx, into.join(":") || null);
          else if (im) { this.media.open = { on: im, x: 10, y: 10, src: mediaSource(im, im, this.cwd), n: (this.media.open?.n ?? 0) + 1 }; cx.notify(); }
          break;
        }
        if (what.startsWith("mdimg:")) {
          const [, id, k] = what.split(":");
          const it = this.store.get(id);
          const all = (it ? gallery(it, this.cwd) : []).map((g) => ({ ...g, size: g.size ?? this.svgSize(g.path) }));
          const g = all[Number(k)];
          if (g) this.enlarge(g.path, g.size, cx, { items: all, index: Number(k) });
          break;
        }
        if (what.startsWith("enlarge:")) {
          const [, id, k] = what.split(":");
          const it = this.store.get(id);
          const svg = it?.blocks?.[Number(k)]?.svg;
          const img = svg ?? it?.images?.[Number(k)] ?? it?.imagePaths?.[Number(k)];
          if (img) this.enlarge(img, svg ? this.svgSize(svg) : it.imageSizes?.[Number(k)] ?? null, cx);
          break;
        }
        if (what.startsWith("turndiff:")) {
          const [, id, k] = what.split(":");
          const ch = buildRows(this.store.items, this.store.state, (x) => this.expanded.has(x)).map((r) => r.changed).find((x) => x?.id === id);
          if (ch) this.openTurnDiff(ch, ch.files[Number(k)]?.abs ?? ch.files[0]?.abs, cx);
          break;
        }
        if (what.startsWith("open:")) {
          const it = this.store.get(what.slice(5));
          const d = it?.detail;
          if (d?.path) this.openFile(d.path, lineOf(d), cx);
          break;
        }
        if (what.startsWith("fork-answer:")) {
          const it = this.store.get(what.slice(12));
          if (it?.kind === "assistant") return this.forkAnswer(it, cx);
        }
        if (what.startsWith("queue:")) {
          const [, op, id] = what.split(":");
          return this.queueRow(op, id, cx);
        }
        if (what.startsWith("widget:")) {
          const k = what.slice(7);
          this.prefs.widgetsOpen[k] = !this.prefs.widgetsOpen[k];
          savePrefs(this.prefs);
          break;
        }
        if (what.startsWith("status:hide:") || what.startsWith("status:show:")) {
          const k = what.slice(12);
          const set = new Set(this.prefs.hiddenStatuses);
          if (what.startsWith("status:hide:")) set.add(k); else set.delete(k);
          this.prefs.hiddenStatuses = [...set];
          savePrefs(this.prefs);
          break;
        }
        this.log(`unknown control ${name}`);
    }
    this.debug.mark();
    cx.notify();
  }

  commands(cx) {
    const queue = [];
    let wake = null;
    cx.spawn(async () => {
      for (;;) {
        queue.push(await nextCommand());
        if (wake) wake();
      }
    });
    cx.spawn(async (cx) => {
      for (;;) {
        if (!queue.length) await new Promise((r) => (wake = r));
        wake = null;
        const c = queue.shift();
        try {
          this.command(c, cx);
        } catch (e) {
          this.log(`command ${c}: ${message(e)}`);
        }
        this.debug.mark();
        cx.notify();
      }
    });
  }

  command(c, cx) {
    this.log(`command ${c}`);
    // codesel:<block key>:<line>:<col>:<line>:<col>: select in a code block, as a drag does (E2E).
    if (c.startsWith("codesel:")) {
      const [r0, c0, r1, c1] = c.split(":").slice(-4).map(Number);
      const key = c.slice(8).split(":").slice(0, -4).join(":");
      const v = this.codeSel.get(key);
      if (v) { v.sel = { a: { r: r0, c: c0 }, b: { r: r1, c: c1 } }; v.focus?.focus(); cx.notify(this.codeViews.get(key)?.entity); }
      else this.log(`codesel: no code block ${key}`);
      return;
    }
    if (c === "focus") this.focusInput(); else if (c.startsWith("toggle:")) this.toggle(c.slice(7), cx);
    else if (c.startsWith("click:rewind-item:")) { const it = this.store.get(c.slice(18)); if (it) this.askRewind(it, cx); }
    else if (c.startsWith("click:")) this.control(c.slice(6), cx);
    else if (c.startsWith("scroll:by:")) {
      const dy = Number(c.slice(10));
      if (Number.isFinite(dy)) this.timeline.scrollBy(dy); else this.log(`scroll:by: not a number: ${c.slice(10)}`);
    }
    else if (c === "scroll:up") this.timeline.scrollBy(600);
    else if (c === "scroll:down") this.timeline.scrollBy(-600);
    else if (c.startsWith("key:")) this.action(`herdrchat_${c.slice(4)}`, cx);
    else if (c.startsWith("drop:")) this.drop(c.slice(5).split(","), cx);
    else if (c.startsWith("focus-work:")) this.workFocus.get(c.slice(11))?.focus();
    else if (c.startsWith("minimap:go:")) this.minimap.go(Number(c.slice(11)), cx);
    else if (c.startsWith("preview:")) {
      const [id, k] = [c.slice(8, c.lastIndexOf(":")), Number(c.slice(c.lastIndexOf(":") + 1))];
      const b = this.store.get(id)?.blocks?.[k];
      if (b?.type === "code") this.previewHtml(b.code ?? "", cx); else this.log(`${c}: no code block there`);
    }
    else if (c.startsWith("hover:")) this.setHover(c.slice(6) || this.hover, Boolean(c.slice(6)), cx);
    else if (c.startsWith("svghover:")) this.setSvgHover(c.slice(9) || this.svgHover, Boolean(c.slice(9)), cx);
    else if (c === "clear") this.composer.clear();
    else if (c.startsWith("wheel:")) this.wheel(Number(c.slice(6)), cx);
    else if (c === "outside") this.outside(cx);
    else if (c.startsWith("shortcut:")) this.shortcut(c.slice(9), cx);
    else if (c.startsWith("find:")) this.findCommand(c.slice(5), cx); // find:type:<query> | next | prev | close
    else if (c.startsWith("cite:")) { // cite:<itemId>:<text>: Quote selection with <text> on the clipboard, which E2E never touches
      const [id, ...rest] = c.slice(5).split(":");
      const it = this.store.get(id);
      const q = it && citationOf(it, rest.join(":"));
      if (q) { this.quotes.cite(this.composer, q); this.composer.focus(); } else this.log(`cite: not in ${id}`);
    }
    else if (c.startsWith("link:")) this.openLink(c.slice(5), cx);
    else if (c.startsWith("filemenu:")) {
      const [act, ...rest] = c.slice(9).split(":");
      if (act === "link") this.openLinkMenu(rest.join(":"), { x: 120, y: 120 }, cx);
      else if (act === "open") this.openFileMenu("cmd", { position: { x: 120, y: 120 } }, { path: rest.join(":") }, cx);
      else if (act === "run") this.fileMenu.run(rest.join(":"), cx);
      else if (act === "close") this.fileMenu.close(cx);
    }
    else if (c.startsWith("groupscroll:")) {
      const [, gid, dy] = c.split(":");
      const grp = (this.rows ?? []).find((r) => r.kind === "group" && r.id === gid);
      if (grp) {
        this.workScroll.scrollBy(gid, Number(dy) || 0, this.timeline.viewH || 800, grp.items, this.expanded);
        this.saveReadingPosition();
      }
    }
    else if (c.startsWith("type:")) { this.composer.set(this.composer.value + c.slice(5)); this.updateMenu(cx); } // E2E: when the window drops keys
  }

  // ---- terminal hand-offs ----------------------------------------------------------

  showTranscript(cx) {
    // The host's pane is hidden (a zoom can't show it): a peek over the tab.
    const term = this.conn.hostTerminal();
    if (!term) return this.flash("The chat's host isn't running", cx);
    run("terminal.peek", { terminal: term.address });
    this.transcript = "peek";
    this.debug.mark();
    cx.notify();
  }

  // mode "session": the chat's session in the agent's TUI (op handoff → its
  // argv, then resume); "utility": a built-in's own argv (/login, /settings),
  // in the chat's folder, then resume. Either runs in a terminal with no pane,
  // shown in a dialog over the chat (openTermDialog): the chat stays where it
  // is, and the dialog closes when the terminal ends. `input`: typed into the
  // terminal once the agent is idle ("/login"), so the person lands on that screen.
  startHandoff(mode, name, cx, utilityArgv, input) {
    if (this.sub) return this.flash(`/${name} isn't available in a sub-agent's chat: its parent drives this session (/transcript shows the host's terminal)`, cx);
    if (this.handoff) return this.flash(`${this.providerName()}'s terminal is already open`, cx);
    this.handoff = { mode, name, terminal: null, at: Date.now(), overlay: null };
    this.debug.mark();
    cx.spawn(async (cx) => {
      try {
        const cfg = await readConfig();
        // The TUI's command: the adapter's (e.g. `claude --resume <id>`). The
        // person's settings `<agent>.tui` replaces the program, keeping its arguments.
        const prog = cfg.agent(this.providerId()).tui;
        let argv;
        if (mode === "session") {
          const d = await this.req("handoff", {}, cx, { timeout: 20000 });
          if (!d?.argv?.length) throw new Error("this chat has no session yet");
          argv = prog ? withProgram(d.argv, prog) : [...d.argv];
        } else argv = prog ? withProgram(utilityArgv, prog) : [...utilityArgv];
        // No herdr.space/tab labels: no pane, so the layout and the chat's tab stay as they are.
        const r = await hc(["run", "--bg", "--json", "--no-parent", "--name", `chat-tui-${this.chat}`, "--cwd", this.cwd ?? this.store.state.cwd ?? "/",
          "--label", `herdr-chat.tui=${this.chat}`, "--", ...argv]);
        if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || "hc run failed");
        this.handoff.terminal = JSON.parse(r.stdout).address;
        this.handoff.argv = argv;
        this.log(`handoff ${name}: ${argv.join(" ")} in ${this.handoff.terminal}`);
        this.openTermDialog();
        // The host owns the hand-off: it watches this terminal and resumes when it ends.
        if (mode === "session") this.req("handoff_started", { terminal: this.handoff.terminal }, cx)
          .then(() => { this.handoff && (this.handoff.reported = true); }, () => {});
        if (input) this.typeWhenIdle(this.handoff.terminal, input);
      } catch (e) {
        this.flash(`/${name}: ${message(e)}`, cx);
        const wasSession = this.handoff?.mode === "session"; // (a utility never stopped the agent)
        this.handoff = null;
        if (wasSession && this.store.state.phase === "handoff") this.fire("resume", {}, cx);
      }
      this.debug.mark();
      cx.notify();
    });
  }

  // The hand-off's terminal in a dialog over the window, under termbar.js's bar.
  openTermDialog() {
    const h = this.handoff ?? (this.store.state.handoff?.terminal ? { mode: "session", name: "tui", terminal: this.store.state.handoff.terminal } : null);
    if (!h?.terminal) return;
    const agent = this.providerName();
    const termbar = { terminal: h.terminal, mode: h.mode, provider: this.providerId(), agent,
      title: h.name === "tui" ? `${agent} · terminal UI` : `${agent} · /${h.name}` };
    h.overlay = openOverlay({ kind: "dialog", modal: true, width: 0.86, height: 0.86, layout: { type: "column", children: [
      { type: "block", size: { px: 40 }, content: { mod: MOD, props: { termbar } } },
      { type: "block", content: { terminal: h.terminal } },
    ] } });
    if (!this.handoff) this.handoff = { ...h, at: Date.now(), seen: true, reported: true };
  }

  // Types `text` into a terminal once its agent is idle (`hc wait`, then `hc send --if idle`).
  typeWhenIdle(terminal, text) {
    hc(["wait", terminal, "--timeout", "30", "--json"])
      .then(() => hc(["send", terminal, text, "--if", "idle", "--json"]))
      .then((r) => this.log(`typed ${text} into ${terminal}: ${(r?.stdout ?? "").trim()}`), (e) => this.log(`typing ${text} into ${terminal}: ${message(e)}`));
  }

  // A host that owns the hand-off (state.handoff) resumes by itself; an older one is asked to.
  hostOwnsHandoff() {
    return "handoff" in this.store.state;
  }

  finishHandoff(cx) {
    const h = this.handoff;
    this.handoff = null;
    this.confirmClose = null;
    if (h.overlay) closeOverlay(h.overlay);
    this.log(`handoff ${h.name} finished`);
    if (h.mode === "utility" || !this.hostOwnsHandoff() || !h.reported) this.fire("resume", {}, cx);
    const me = this.myPane();
    if (me) run("pane.focus", { pane: me.pane });
    this.refocus(cx);
    this.debug.mark();
  }

  // The banner's Show it: the hand-off's terminal in its dialog again (closed, or
  // gone with an app restart), else its tab when Open as tab gave it one.
  showHandoff(cx) {
    const term = this.handoff?.terminal ?? this.store.state.handoff?.terminal ?? null;
    if (!term) return;
    const pane = panes().find((p) => p.terminal === term);
    if (pane) run("pane.focus", { pane: pane.pane });
    else this.openTermDialog();
    this.debug.mark();
    cx.notify();
  }

  // The banner's Return to chat: a TUI still running is closed first, after a confirm.
  returnToChat(cx) {
    const term = this.store.state.handoff?.terminal ?? this.handoff?.terminal ?? null;
    const live = term && terminals().some((t) => t.address === term && t.state === "live");
    if (live) {
      this.confirmClose = Date.now();
      this.debug.mark();
      cx.notify();
      return;
    }
    this.closeTui(cx);
  }

  closeTui(cx) {
    const term = this.store.state.handoff?.terminal ?? this.handoff?.terminal ?? null;
    this.confirmClose = null;
    if (term) run("terminal.kill", { terminal: term });
    if (this.handoff?.overlay) closeOverlay(this.handoff.overlay);
    this.log(`return to chat${term ? `: closed ${term}` : ""}`);
    this.handoff = null;
    this.fire("resume", {}, cx);
    const me = this.myPane();
    if (me) run("pane.focus", { pane: me.pane });
    this.refocus(cx);
    this.debug.mark();
    cx.notify();
  }

  // The conflict banner's Go to that chat: its own pane (the layout document), else its host's terminal.
  goToConflict(cx) {
    const c = this.store.state.conflict;
    if (!c) return;
    cx.spawn(async (cx) => {
      try {
        this.docPanes = modPanes(await readDoc(), MOD);
      } catch {}
      const other = this.docPanes?.find((x) => x.props?.chat === c.chat && panes().some((p) => p.pane === x.pane));
      if (other) {
        run("tab.select", { id: other.tab });
        run("pane.focus", { pane: other.pane });
      } else if (c.terminal) run("agent.focus", { terminal: c.terminal });
      else this.flash("The other chat isn't open in this window", cx);
      this.debug.mark();
      cx.notify();
    });
  }

  close() {
    if (this.viewer || this.termbar) return;
    saveDraft(this.draftId, this.composer.ta);
    this.keepDraft();
    clearWraps(this.uid);
    owners.delete(this.uid);
    this.pendingShine = null;
    for (const v of this.shineViews?.values() ?? []) v.entity.release();
    this.secretCards.releaseAll();
    this.composer.pastedSecrets.clear();
    this.childApprovals.close();
    // A sub-agent's host is its parent's: closing its peek or its tab leaves it running.
    if (this.sub || this.conn.hostTerminal()?.parent) {
      this.conn?.close();
      return;
    }
    // The chat's pane closed alone leaves the host's hidden pane, a tab that
    // shows nothing. The host watches for that itself (host/panewatch.ts): it
    // closes its pane, and the tab with it.
    this.conn?.close();
  }

  // ---- a sub-agent's chat ----------------------------------------------------------

  subTerm() {
    return this.sub ? terminals().find((t) => t.address === this.sub) ?? null : null;
  }

  subStatus() {
    return agents().find((a) => a.address === this.sub)?.status ?? this.subTerm()?.status ?? null;
  }

  subKey() {
    const k = this.subTerm();
    return `${k?.state}:${this.subStatus()}:${k?.name}:${k?.parent}`;
  }

  closePeek() {
    const id = props()?.overlay;
    if (id) closeOverlay(id);
  }

  // Open as tab: the chat in a tab of the parent's space (the one already open, if any). The host
  // stays paneless, under its parent: a tab closed (which ends its panes' terminals) leaves it running.
  openAsTab(cx) {
    const k = this.subTerm();
    const all = terminals();
    const parent = k?.parent ? all.find((t) => t.address === k.parent) : null;
    const tabOf = (addr) => parent?.labels?.["herdr.tab"] ?? panes().find((p) => p.terminal === addr)?.tab ?? null;
    const ptab = parent ? tabOf(parent.address) : null;
    const space = parent?.labels?.["herdr.space"] ?? spaces().find((sp) => sp.tabs.some((x) => x.id === ptab))?.id ?? focused()?.space ?? null;
    const name = k?.name || this.displayName();
    const provider = this.store.state.provider ?? this.conn.provider ?? this.provider ?? null;
    cx.spawn(async (cx) => {
      let open = null;
      try {
        open = modPanes(await readDoc(), MOD).find((x) => x.props?.chat === this.chat && x.props?.subagent && panes().some((p) => p.pane === x.pane));
      } catch {}
      if (open) {
        run("tab.select", { id: open.tab });
        run("pane.focus", { pane: open.pane });
      } else {
        run("tab.new", { name: name.length > 32 ? name.slice(0, 31) + "…" : name, ...(space ? { space } : {}), mod: MOD,
          props: { chat: this.chat, subagent: this.sub, ...(provider ? { provider } : {}), ...(this.cwd ? { cwd: this.cwd } : {}) } });
      }
      this.log(`open as tab: ${open ? `tab ${open.tab} already has it` : `new tab in ${space ?? "the focused space"}`}`);
      this.closePeek();
      this.debug.mark();
      cx.notify();
    });
  }

  // The bar on top of a sub-agent's chat, as the peek mod draws it: who, how it's doing, from whom.
  setRelatedOpen(on, cx) {
    this.relatedOpen = Boolean(on);
    if (this.relatedOpen) this.detailsOpen = false;
    this.debug.mark();
    cx.notify();
  }

  subBar(t) {
    const k = this.subTerm();
    const st = this.subStatus();
    const s = this.store.state;
    const parent = k?.parent ? terminals().find((p) => p.address === k.parent) : null;
    const parentChat = parent?.labels?.["herdr-chat.chat"] ?? null;
    const words = { working: "Working", blocked: "Needs input", done: "Finished", idle: "Idle", error: "Failed" };
    const color = st === "error" ? t.ansi1 : t[st] ?? t.dim;
    const button = (id, label, what) => div().id(id).flex_none().px(8).py(2).rounded(5).text_color(t.muted).cursor_pointer()
      .hover((x) => x.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => this.control(what, cx)).child(label);
    const ended = k?.state !== "live";
    const modelLabel = s.model?.name || s.model?.id || null;
    const effort = s.thinking && s.thinking !== "off" ? s.thinking[0].toUpperCase() + s.thinking.slice(1) : null;
    const provider = s.provider ?? this.provider ?? null;
    return h_flex().id("sub-bar").flex_none().h(34).w_full().px(12).gap(8).items_center().bg(t.surface).border_b_1().border_color(t.border).text_size(12)
      .child(provider ? providerIcon(provider, 15) : (st === "working" && !ended ? spinner(11) : div().w(12).flex_none().text_color(color).child(ended ? "·" : "●")))
      .child(div().truncate().font_semibold().text_color(t.foreground).child(k?.name || k?.template || this.displayName()))
      .when(Boolean(modelLabel), (e) => e.child(div().flex_none().text_size(11.5).text_color(t.muted).child(effort ? `${modelLabel} · ${effort}` : modelLabel)))
      .child(div().flex_none().text_color(ended ? t.dim : color).child(ended ? "Ended" : words[st] ?? st ?? ""))
      .child(div().flex_1())
      .child(div().flex_none().text_size(11.5).text_color(t.dim).child("Runs on its own"))
      .when(Boolean(parentChat), (e) => e.child(button("sub-parent", "↖ Open parent", "details:parent")))
      .when(this.peekMode && !ended, (e) => e.child(button("sub-tab", "↗ Open as tab", "peek:tab")))
      .when(this.peekMode, (e) => e.child(button("sub-close", "✕", "peek:close")));
  }

  // ---- what the E2E reads -------------------------------------------------------

  rowState(s) {
    if (this.pendingHandoff) {
      const users = this.store.items.filter((i) => i.kind === "user" && !i.parent).length;
      if (users > this.pendingHandoff.userCount) this.pendingHandoff = null;
    }
    const created = s.sessionFile ? sideChatsOf(this.chat).filter(x => x.session === s.sessionFile).reverse() : [];
    if (created.length || this.isFork) s = { ...s, created, forkSource: this.isFork ? this.sideOf : null };
    return this.pendingHandoff ? { ...s, pendingHandoff: this.pendingHandoff } : s;
  }

  dump() {
    const s = this.store.state;
    const host = this.conn.hostTerminal();
    const me = this.myPane();
    const m = this.composer.menu;
    // Built here too, not taken from the last render: a window that isn't drawn (locked screen) doesn't render.
    const rows = buildRows(this.store.items, this.rowState(s), (id) => this.expanded.has(id), this.find.visibility);
    const group = (r) => {
      const open = this.groups.get(r.id) ?? false;
      return { items: r.items.map((x) => x.id), open, cards: groupCards(r, open, rows.children).map((x) => x.id) };
    };
    return {
      chat: this.chat, cwd: this.cwd, props: props(), renders: this.renders ?? 0,
      sub: this.sub, peekMode: this.peekMode, subStatus: this.sub ? this.subStatus() : null, subState: this.subTerm()?.state ?? null,
      connection: { status: this.conn.status, error: this.conn.error, connects: this.conn.connects, autoStart: this.conn.autoStart, link: this.conn.link?.kind ?? null },
      seq: this.store.seq, snapshots: this.store.snapshots,
      recent: this.recent ? this.recent.rows.map((r) => r.path) : null,
      provider: s.provider ?? this.conn.provider ?? this.provider ?? null, providerName: this.providerName(),
      capabilities: s.capabilities ?? null, permissionMode: s.permissionMode ?? null,
      phase: s.phase, error: s.error, model: s.model ? `${s.model.provider}/${s.model.id}` : null, thinking: s.thinking,
      chipPopup: this.chipPopover.dump(), visibility: this.visibility, sessionFile: s.sessionFile, sessionName: s.sessionName, usage: s.usage, queue: s.queue,
      plan: s.plan?.steps?.length ? { ...planProgress(s.plan), steps: s.plan.steps.map((x) => [x.text, x.status]), open: Boolean(this.planOpen) } : null,
      background: s.background?.length ? { title: presentBackground(s.background)?.title, progress: s.background.map(x => x.progress), details: this.bgWork?.showDetails, ids: s.background.map((x) => x.id), open: Boolean(this.bgWork?.open), outputs: [...(this.bgWork?.outputs.keys() ?? [])] } : null,
      shellMode: Boolean(this.shellMode),
      heldRequest: this.heldRequest,
      dialog: this.visibleDialog() ? { id: s.dialog.id, method: s.dialog.method, title: s.dialog.title, value: this.dialog.field ? this.dialog.value() : null, warnings: s.dialog.choices?.filter(x => x.warning).map(x => x.id), commandShown: this.dialog.commandShown ?? null,
        ...this.dialog.form?.debugState() } : null,
      review: this.specReview.dump(),
      childApprovals: this.childApprovals.debugState(),
      statuses: s.statuses.map((x) => ({ key: x.key, text: x.spans.map((y) => y.text).join("") })),
      widgets: s.widgets.map((w) => w.key), commands: s.commands.length, commandNames: s.commands.map((c) => c.name),
      items: this.store.items.map((it) => ({ id: it.id, kind: it.kind, ...(it.parent ? { parent: it.parent } : {}), ...(it.status ? { status: it.status } : {}), ...(it.streaming ? { streaming: true } : {}), ...(it.shell ? { shell: true } : {}),
        ...(it.detail?.type === "agent" ? { live: cardLive(it, rows.children).map((x) => x.id) } : {}),
        ...(it.kind === "user" ? { text: it.text.slice(0, 200), source: it.source, from: it.from ?? null, skills: skillsOf(it).map((s) => s.name), ...(it.stopped ? { stopped: true } : {}), ...(it.checkpoint != null ? { checkpoint: it.checkpoint } : {}) } : {}),
        ...(it.interrupted ? { interrupted: true } : {}),
        ...(it.kind === "tool" ? { name: it.name, title: it.title, images: it.images ?? [] } : {}),
        ...(it.kind === "mcp_sign_in" ? { server: it.server, state: it.state, error: it.error ?? null } : {}),
        ...(it.kind === "secret_request" ? { label: it.label, vault: it.vault, state: it.state, source: it.source ?? null } : {}),
        ...(it.kind === "assistant" ? { len: it.text.length, stopReason: it.stopReason ?? null } : {}),
        ...(it.kind === "notice" ? { level: it.level, text: (it.text ?? "").slice(0, 200), source: it.source ?? null } : {}) })),
      hasOlder: this.store.hasOlder, held: this.store.held, loadingOlder: this.loadingOlder || Boolean(this.olderWanted),
      expanded: [...this.expanded], full: [...this.full.keys()], folds: rows.filter((r) => r.kind === "fold").map((r) => ({ id: r.id, ms: r.ms, stopped: r.stopped === true })),
      sticky: this.timeline.sticky, atEnd: this.timeline.atEnd, turnAnchor: this.timeline.turnAnchor?.id ?? null, top: Math.round(this.timeline.top), viewH: this.timeline.viewH, visibleH: Math.round(this.timeline.viewH - (this.timeline.pad ?? 0)), pad: Math.round(this.timeline.pad ?? 0), scale: uiScale(), rowsAt: this.timeline.rowsAt(), shown: this.timeline.shown,
      freshSession: Boolean(this.freshSession), compactTokens: this.compactTokens(), keepHistory: Boolean(this.keepHistory),
      stopPhase: this.stopPhase,
      questionStop: this.store.working() && this.visibleDialog()?.method === "questions",
      sending: this.sending, sendNotice: this.sendNotice,
      composer: { addingSecret: Boolean(this.composer.pastedSecrets.editor), failed: this.composer.chips.filter(c => c.error).length, text: this.composer.value, pills: this.composer.tokens().map((x) => ({ ...x.range, id: x.token.id, label: x.token.label ?? null })), cursor: this.composer.cursor, message: this.composer.message(), chips: this.composer.chips.map((c) => c.path), pending: this.composer.chips.filter((c) => c.pending).length, chipImages: this.composer.chips.map((c) => homeRel(c.path, appHome())), chipSizes: this.composer.chips.map((c) => c.size), focused: this.composer.focused, context: this.composer.context(), history: this.composer.history ? this.composer.history.i : null, promptTooLong: this.promptTooLong },
      menu: m ? { kind: m.kind, query: m.query, start: m.start ?? null, sel: m.sel, top: m.top ?? 0, count: m.items.length,
        items: m.items.slice(0, 12).map((x) => (typeof x === "string" ? x : x.path ?? x.name ?? x.label)) } : null,
      picker: this.picker ? pickerDump(this.picker) : null,
      closedBy: this.closedBy ?? null, footerTier: this.footerTier ?? null, footerStatuses: this.footerStatuses ?? null, bottomH: this.bottomH ?? null, queueLabels: queueLabels(s).map((x) => x[0]), byeAt: this.byeAt ?? null,
      handoff: this.handoff, transcript: this.transcript, hostHandoff: s.handoff ?? null, conflict: s.conflict ?? null,
      media: this.media.dump(), fileMenu: this.fileMenu.dump(), lastLink: this.lastLink ?? null, find: this.find.dump(), workScroll: this.workScroll.dump(), announcer: this.announcer.dump(), reply: this.quotes.reply, htmlPreview: this.lastPreview ?? null, details: this.detailsOpen ? { open: true, choosing: Boolean(this.detailsChoosing), shown: this.detailsShown ?? null } : { open: false, model: detailsModel(this) }, related: { open: Boolean(this.relatedOpen), ...relatedModel(this) }, selection: this.selection.dump(), stash: this.stash.dump(), minimap: this.minimap.dump(), sideChat: this.lastSideChat ?? null,
      // Where rows are (layout px from the timeline's top) and the chat is (window px): the e2e's pointer drags.
      layoutAt: { root: this.selection.root, scale: uiScale(), colLeft: this.colLeft(), top: this.timeline.top, viewH: this.timeline.viewH, total: this.timeline.total,
        rows: (this.timeline.laid?.items ?? []).map((r, i) => ({ id: r.id, y: this.timeline.laid.offs[i], h: this.timeline.h(r) })).slice(-30) }, quotes: this.quotes.chips(this.composer).map((x) => this.quotes.cited.get(x.token.id)),
      focusedWork: this.workOrder.find((id) => this.workFocus.get(id)?.is_focused()) ?? null,
      confirmClose: Boolean(this.confirmClose), hover: this.hover ?? null,
      rewindAsk: this.rewindAsk ? { modal: this.modalFocus.is_focused(), selected: this.rewindAsk.selected, item: this.rewindAsk.item, busy: this.rewindAsk.busy, conversation: this.rewindAsk.preview?.conversation, files: this.rewindAsk.preview?.files?.count ?? null } : null,
      checkpoints: s.checkpoints ?? null,
      placeFrom: this.placeFrom, placeError: this.placeError ?? null, healed: this.healed ?? 0,
      hostHidden: this.hide?.hidden ?? null, hostNodePane: this.hide?.pane ?? null, hostNodeTab: this.hide?.tab ?? null, hideWrites: this.hide?.writes.length ?? 0, hideWaits: this.hide?.waits ?? 0, hidePhased: this.phased ?? 0, hideUnphased: this.unphased ?? 0,
      hideError: this.hide?.error ?? null, widths: this.widths ?? [],
      hostAgent: ((a) => (a ? { pane: a.pane, tab: a.tab, status: a.status, pinned: a.pinned } : null))(host && agents().find((x) => x.address === host.address)),
      windowActive: Boolean(appWindow()?.active), tabStatus: spaces().flatMap((sp) => sp.tabs).find((x) => x.id === me?.tab)?.status ?? null, fallback: this.fallback, redirects: this.redirects ?? 0, redirectsFromRender: this.redirectsFromRender ?? 0, seenSent: this.seenSent ?? null,
      hostTab: host?.labels?.["herdr.tab"] ?? null, tabPanes: panes().filter((p) => p.tab === me?.tab).map((p) => ({ pane: p.pane, terminal: p.terminal, mod: p.mod ?? null })),
      shortcuts: this.keysReady ? shortcuts() : null, keyErrors: keyErrors, lastShortcut: this.lastShortcut ?? null, lastNewChat: this.lastNewChat ?? null,
      reports: this.store.items.filter((it) => it.kind === "user" && isReport(it)).map((it) => it.id),
      place: this.place, zoomed: me?.zoomed ?? null, zoomedPane: panes().find((p) => p.tab === me?.tab && p.zoomed)?.pane ?? null, paneTitle: me?.title ?? null, name: this.displayName(),
      tabName: spaces().flatMap((sp) => sp.tabs).find((x) => x.id === me?.tab)?.name ?? null, host: host ? { address: host.address, status: host.status } : null,
      hostPane: this.hostPane()?.pane ?? null, focusedPane: focused()?.pane ?? null,
      flash: this.flashText?.text ?? null, lastAnswer: this.lastAnswer ?? null, copied: this.copied ?? null,
      ops: this.ops.slice(-20).map((o) => ({ op: o.op, ok: o.ok, error: o.error, data: o.op === "send" || o.op === "abort" || o.op === "handoff" ? o.data : undefined })),
      log: this.logLines.slice(-30),
      // v2 view state
      width: this.width, colW: this.colW(), empty: this.isEmpty(),
      rows: space(rows).map((r) => ({ id: r.id, kind: r.kind, gap: r.gap, slot: r.slot, ...(r.kind === "group" ? group(r) : {}),
        ...(r.footer ? { footer: r.footer } : {}), ...(r.kind === "item" ? { item: r.item.kind } : {}),
        ...(r.changed ? { changed: { id: r.changed.id, files: r.changed.files.map((f) => f.path), stats: r.changed.files.map((f) => f.stat), totals: r.changed.totals } } : {}) })),
      turnDiffOpen: this.turnDiffOpen ?? null,
      activity: this.activity(), lastCopy: this.lastCopy ?? null,
      tableMenus: tableMenuState(), lastRun: this.lastRun ?? null,
      codeBlocks: [...this.codeSel].map(([key, v]) => ({ key, linesW: Math.round(v.linesW), viewW: Math.round(v.viewW), sel: v.sel, focused: Boolean(v.focus?.is_focused?.()) })), lastOpen: this.lastOpen ?? null, editorTerm: this.editorTerm ?? null,
      statusesShown: this.visibleStatuses().map((x) => x.key), statusesHidden: this.prefs.hiddenStatuses, footerChips: this.footerChips ?? null, branch: this.branchShown ?? null,
      update: { ...this.updater.dump(this.conn.welcome), healing: this.healing ?? null },
      widgetsOpen: this.prefs.widgetsOpen, themeSent: Boolean(this.themeSent), themeOk: this.themeOk ?? null,
      enlarged: this.enlarged ?? null, svgHover: this.svgHover ?? null, svgSizes: Object.fromEntries(this.svgSizes),
      heightsSeen: this.timeline.heightsSeen?.dump() ?? null, thumbsSeen: this.thumbsSeen?.dump() ?? null,
      blocks: this.store.items.filter((it) => it.kind === "assistant" && it.blocks?.length).map((it) => ({ id: it.id, types: it.blocks.map((b) => b.type + (b.open ? "*" : "")), titles: it.blocks.map(b => b.title).filter(Boolean) })),
      renderError: this.renderError ?? null,
      limits: s.limits ?? null, limitStop: s.limitStop ?? null, limitBanner: recoveryWords(this), limitsOpen: Boolean(this.limitsOpen), limitsLoading: Boolean(this.limitsLoading), limitsError: this.limitsError ?? null,
      planCards: this.planCards.dump(), mcpCards: this.mcpCards.dump(), secretCards: this.secretCards.dump(),
      switches: this.store.items.filter((it) => it.modelSwitch).map((it) => ({ id: it.id, ...it.modelSwitch })),
      switchNotes: this.store.items.filter((it) => it.modelSwitch && !isAgentSwitch(it.modelSwitch)).map((it) => ({ id: it.id, label: switchLabel(it.modelSwitch, (m) => this.modelName(m)) })),
      pendingHandoff: this.pendingHandoff ? { from: this.pendingHandoff.from, to: this.pendingHandoff.to } : null,
      perf: this.perf ? { renders: this.perf.n, avgMs: +(this.perf.total / this.perf.n).toFixed(2), maxMs: this.perf.max } : null,
      settings: { font_family: settings()?.font_family ?? null, font: settings()?.font ?? null, dark: settings()?.dark ?? null },
    };
  }

  // ---- view -------------------------------------------------------------------------

  banner(t) {
    const c = this.conn;
    const s = this.store.state;
    // buttons: [[id, label, control]] (the first is the main one)
    const row = (color, iconEl, text, buttons = []) => h_flex().w_full().px(12).py(8).gap(10).items_center().rounded(10).border_1()
      .border_color(alpha(color, 0.35)).bg(alpha(color, 0.08)).text_size(12.5).text_color(t.foreground)
      .child(iconEl.text_color(color)).child(div().flex_1().min_w(0).child(text))
      .children(buttons.map(([id, label, what], i) => h_flex().id(id).flex_none().h(26).px(10).items_center().rounded(6).cursor_pointer()
        .bg(i === 0 ? t.solid : t.raised).text_color(i === 0 ? t.solid_foreground : t.foreground)
        .border_1().border_color(i === 0 ? t.solid : t.input).text_size(12).hover((x) => x.opacity(0.85))
        .on_click((_e, cx) => this.control(what, cx)).child(label)));
    const restart = (label) => [["banner-btn", label, "restart"]];
    if (this.sub && (c.status === "stopped" || c.status === "failed")) return row(t.muted, icon("info", 13), "The sub-agent ended. Its parent started it and ends it; the session is kept.");
    if (c.status === "stopped" && this.byeAt) return row(t.muted, icon("info", 13), "This chat was closed: its session moved to another chat (Take over there).", restart("Reopen here"));
    if (c.status === "undecided") return null;
    if (c.status === "stopped") return row(t.blocked, icon("alert", 13), "The chat's host stopped. The session is kept.", restart("Restart"));
    if (c.status === "failed") return row(t.ansi1, icon("alert", 13), c.error ?? "Couldn't start the host", restart("Retry"));
    if (c.status === "starting") return row(t.muted, providerIcon(this.providerId(), 16), startingLabel(this.providerName()));
    if (c.status === "connecting" && !this.store.loaded) return row(t.muted, spinner(12), c.error ? `Connecting… (${c.error})` : "Connecting…");
    if (c.status === "reconnecting" || c.status === "connecting") return row(t.blocked, spinner(12), "Reconnecting…");
    if (s.phase === "exited" || s.phase === "error") return row(t.ansi1, icon("alert", 13), s.error ?? `${this.providerName()} exited`, restart(`Restart ${this.providerName()}`));
    const backendSt = (s.statuses ?? []).find((x) => x.key === "local-backend");
    const backendText = backendSt ? spansText(backendSt.spans).trim() : "";
    if (backendText) return row(t.muted, spinner(12), backendText);
    if (s.phase === "starting" && !this.store.items.some(it => it.kind === "user")) return row(t.muted, providerIcon(this.providerId(), 16), startingLabel(this.providerName(), s.startingPhase));
    if (s.phase === "handoff") {
      if (this.confirmClose) return row(t.blocked, icon("terminal", 13), `Close ${this.providerName()}'s terminal UI? What it's doing there stops.`,
        [["handoff-close", "Close it", "handoff:close"], ["handoff-cancel", "Cancel", "handoff:cancel"]]);
      return row(t.muted, icon("terminal", 13), `${this.providerName()} is open in its terminal UI. Quit it there, or come back here.`,
        [["handoff-show", "Show it", "handoff:show"], ["handoff-return", "Return to chat", "handoff:return"]]);
    }
    if (s.phase === "conflict") {
      const k = s.conflict ?? {};
      const where = k.chat ? "another chat" : `another ${this.providerName()}${k.pid ? ` (pid ${k.pid})` : ""}`;
      if (!k.chat) return row(t.blocked, icon("alert", 13), `This session is open in ${where}. Quit it there, then check again.`,
        [["conflict-new", "New session", "conflict:new"], ["conflict-again", "Check again", "restart"]]);
      return row(t.blocked, icon("alert", 13), `This session is open in ${where}. Two writers would corrupt it.`,
        [["conflict-new", "New session", "conflict:new"], ["conflict-go", "Go to that chat", "conflict:go"], ["conflict-take", "Take over", "conflict:take"]]);
    }
    const u = this.updater.bar(c.welcome, this.providerName());
    if (u) return row(t.muted, icon("rotate", 13), u.text, u.button ? [["update-restart", "Restart", "update:restart"]] : []);
    return null;
  }

  // A new chat: nothing said yet (startup notices don't count). While starting a fresh chat (picked
  // from undecided, or brand-new with no registry yet), stay in the empty layout instead of dropping
  // to the timeline bottom and jumping back to center once the empty snapshot arrives.
  isEmpty() {
    if (this.undecided()) return true;
    if (!this.store.loaded) {
      return !this.sub && !this.conn.o.session && !this.conn.o.handOver && !this.conn.o.handoff
        && (Boolean(this.conn.o.chosen) || (this.conn.entryRead && !this.conn.entry));
    }
    return !this.store.hasOlder && !this.store.items.some((it) => it.kind !== "notice") && !this.store.working();
  }

  activity() {
    return liveActivity(this.store.state, this.store.items, this.providerName(), this.find?.visibility ?? this.visibility, this.visibleDialog());
  }

  get maxWidth() {
    return Object.hasOwn(WIDTHS, this.contentWidth) ? WIDTHS[this.contentWidth] : WIDTHS.comfortable;
  }

  column(el) {
    const inner = el.w_full();
    return div().w_full().px(this.pad()).flex().justify_center()
      .child(Number.isFinite(this.maxWidth) ? inner.max_w(this.maxWidth) : inner);
  }

  // The widths the chat was laid out at, newest last (the E2E counts a split's reflows).
  sized(w) {
    (this.widths ??= []).push(Math.round(w));
    if (this.widths.length > 16) this.widths.shift();
    this.debug.mark();
  }

  // Layout px: the width as reported, at the zoom now (a zoom change needn't re-report it).
  get dockDetails() {
    return this.paneWidth >= 1000;
  }

  get width() {
    return this.widthPt / uiScale();
  }

  pad() {
    return this.width && this.width < 640 ? 12 : 20;
  }

  // The answers' left edge in the chat, layout px.
  colLeft() {
    const w = this.widthPt / uiScale();
    return Math.max(this.pad(), (w - this.maxWidth) / 2);
  }

  colW() {
    return Math.max(0, Math.min(this.maxWidth, (this.width || 832) - 2 * this.pad()));
  }

  syncQueueFocus(order, cx) {
    if (!order.length && !this.queueFocus?.size) { this.queueSignature = null; return; }
    const signature = JSON.stringify(order);
    if (signature === this.queueSignature) return;
    this.queueSignature = signature;
    cx.spawn(async cx => {
      await cx.sleep(1);
      if (this.queueSignature !== signature) return;
      for (const [key, handle] of this.queueFocus) if (!order.includes(key)) {
        handle.release();
        this.queueFocus.delete(key);
      }
      for (const key of order) if (!this.queueFocus.has(key)) this.queueFocus.set(key, cx.focus_handle());
      cx.notify();
    });
  }

  syncMessageFocus(order, cx) {
    const ids = new Set(order);
    if (ids.size === this.messageFocus.size && order.every(id => this.messageFocus.has(id))) return;
    cx.timer.after(0, cx => {
      for (const id of this.messageFocus.keys()) if (!ids.has(id)) {
        this.messageFocus.get(id).release();
        this.messageFocus.delete(id);
      }
      for (const id of ids) if (!this.messageFocus.has(id)) this.messageFocus.set(id, cx.focus_handle());
      cx.notify();
    });
  }

  syncWorkFocus(order, cx) {
    if (order.length === this.workOrder.length && order.every((id, i) => id === this.workOrder[i])) return;
    this.workOrder = order;
    // GPUI forbids allocating focus handles during render. Only retain the rows the timeline drew.
    cx.spawn(async (cx) => {
      await cx.sleep(1);
      if (order !== this.workOrder) return;
      const visible = new Set(order);
      for (const [id, handle] of this.workFocus) {
        if (visible.has(id)) continue;
        handle.release();
        this.workFocus.delete(id);
      }
      for (const id of order) if (!this.workFocus.has(id)) this.workFocus.set(id, cx.focus_handle());
      cx.notify();
    });
  }

  workKey(id, action, cx) {
    if (this.modalOpen()) return;
    if (action === "toggle") return this.toggle(id, cx);
    const offset = action === "prev" ? -1 : 1;
    const next = action === "first" ? this.workOrder[0] : action === "last" ? this.workOrder.at(-1) : this.workOrder[this.workOrder.indexOf(id) + offset];
    if (action === "leave" || !next) this.focusInput();
    else this.workFocus.get(next)?.focus();
    this.debug.mark();
    cx.notify();
  }

  ctx(t) {
    const approvals = this.childApprovals?.pending?.() ?? [];
    return {
      approvals,
      owner: this.uid,
      tokenClick: (e, cx) => this.chipPopover.tokenClick(e, cx),
      trackChip: (id, trigger) => this.chipPopover.trackChip(id, trigger),
      blockFades: this.blockFades, tableScrolls: this.tableScrolls,
      shineViews: this.shineViews, shineLabels: new Map(),
      noteJump: this.noteJump,
      navigateNote: (item, dest, cx) => {
        this.noteJump = { item, ...dest };
        cx.notify();
      },
      revealNote: (bounds, cx) => {
        if (!this.noteJump) return;
        this.noteJump = null;
        const top = (bounds.y - (this.selection.root?.y ?? 0)) / uiScale();
        this.timeline.animateTo(this.timeline.top + top - 48, cx);
      },
      openAgent: (id, cx) => { this.expanded.add("kids:" + id); this.find.bring(id, cx); },
      dismissFailure: cx => { this.failedDelivery = null; cx.notify(); },
      foreground: this.store.state.foreground,
      stopping: this.bgWork.stopping,
      stopAgent: (id, cx) => this.bgWork.control("bg:stop:" + id, cx),
      gapStatus: this.gapStatus ??= new Map(),
      fillGap: (gap, cx) => cx.spawn(async cx => {
        if (this.gapStatus.get(gap.id) === "loading") return;
        this.gapStatus.set(gap.id, "loading");
        cx.notify();
        try {
          const snapshot = this.store.snapshots;
          const page = await this.req("history_window", { target: gap.before, gaps: [gap] }, cx);
          if (snapshot === this.store.snapshots && this.store.insertWindow(page)) {
            this.syncIcons(page.items, cx);
            this.timeline.prepended();
            this.debug.mark();
          }
          cx.notify();
          this.gapStatus.delete(gap.id);
        } catch (e) { this.gapStatus.set(gap.id, message(e)); }
        cx.notify();
      }),
      background: this.store.state.background ?? [],
      limitStop: this.store.state.limitStop,
      recoverAccount: this.sub ? null : cx => this.pickerSource().manage(cx),
      canRetry: this.store.state.capabilities?.shell && !this.store.working(),
      retryCommand: (command, cx) => {
        if (this.composer.value || this.composer.chips.length) return this.flash("Save the current draft before retrying", cx);
        this.composer.focus();
        this.composer.ta.replace("!" + command);
        cx.notify();
      },
      reviseCommand: (command, cx) => {
        if (this.composer.value || this.composer.chips.length) return this.flash("Save the current draft before editing", cx);
        this.composer.focus();
        this.composer.ta.replace(command);
        cx.notify();
      },
      replyTitle: id => {
        const items = this.store.items;
        const titles = [];
        for (let i = items.indexOf(this.store.get(id)) - 1; i >= 0 && items[i].kind !== "user"; i--) {
          if (items[i].detail?.type === "agent") titles.unshift(items[i].detail.description || items[i].title);
        }
        return titles.filter(Boolean).join(", ");
      },
      toolWidths: this.toolWidths ??= new Map(),
      queueFocus: this.queueFocus, queueOrder: [],
      decimal: this.store.state.calendar?.decimal,
      clock: this.appearance?.clock === "locale" ? this.store.state.calendar ?? "locale" : this.appearance?.clock,
      messageFocus: this.messageFocus, messageOrder: [], chevrons: this.chevrons, workFocus: this.workFocus, workPointer: this.workPointer, workOrder: [], workKey: (id, action, cx) => this.workKey(id, action, cx),
      t, width: this.width, appearance: this.appearance, mono: this.appearance?.code?.family ?? PLATFORM.mono, tasks: this.tasks, expanded: this.expanded, full: this.full, cwd: this.cwd, colW: this.colW(), viewH: this.timeline.viewH || 800, now: Date.now(), clockOffset: this.clockOffset,
      workScroll: this.workScroll, onGroupScroll: () => { this.saveReadingPosition(); this.debug.mark(); },
      desktopIcons: this.desktopIcons, siteIcons: this.siteIcons, codeBg: t.background, line: alpha(t.border, 0.7), hover: this.hover, activity: this.activity(),
      codeView: (key) => this.codeViews.get(key)?.entity ?? null,
      toggle: (id, cx) => this.toggle(id, cx), more: (id, cx) => this.more(id, cx),
      userBodyH: (id) => this.userBodyHeights.get(id) ?? 0,
      measureUserBody: (id, hPt, cx) => {
        const h = hPt / uiScale();
        const prev = this.userBodyHeights.get(id) ?? 0;
        if (Math.abs(h - prev) <= 1) return;
        this.userBodyHeights.set(id, h);
        if ((prev < 352) !== (h < 352)) { this.debug.mark(); cx.notify(); }
      },
      copy: (id, text, cx) => this.copy(id, text, cx), copied: (id) => this.copiedAt.has(id),
      previewHtml: (code, cx) => this.previewHtml(code, cx),
      enlarge: (p, size, cx, gallery) => this.enlarge(p, size, cx, gallery), media: this.media, svgSize: (p) => this.svgSize(p), traceThumb: (p, w, h) => this.thumbsSeen?.add(p, w, h),
      openFile: (p, line, cx) => this.openFile(p, line, cx), openLink: (u, cx) => this.openLink(u, cx),
      openLinkMenu: (u, pos, cx, source) => this.openLinkMenu(u, pos, cx, source), openFileMenu: (id, e, info, cx) => this.openFileMenu(id, e, info, cx),
      editResend: (it, cx) => this.editResend(it, cx),
      downloadAttachment: (file, cx) => cx.spawn(async cx => {
        try {
          const saved = await saveAttachment(file);
          if (saved) this.flash("Saved " + saved.dest, cx);
        } catch (e) { this.flash(message(e), cx); }
      }),
      openAttachment: (p, cx) => this.openAttachment(p, cx), openTurnDiff: (ch, abs, cx) => this.openTurnDiff(ch, abs, cx),
      setHover: (id, on, cx) => this.setHover(id, on, cx), svgHover: this.svgHover ?? null,
      setSvgHover: (key, on, cx) => this.setSvgHover(key, on, cx), groupOpen: (id) => this.groups.get(id),
      groupAnim: (id) => this.groupAnims.get(id) ?? null, groupMeasured: (id, h, cx) => this.groupMeasured(id, h, cx),
      modelName: (m) => this.modelName(m), showCost: this.caps()?.cost !== false, planCards: this.planCards,
      mcpCards: this.mcpCards, secretCards: this.secretCards, mcpSignIn: this.caps()?.mcpSignIn === true, agentName: this.providerName(), provider: this.providerId(),
      childNeedsApproval: (it) => approvals.some((p) => p.title && it.title?.includes(p.title)),
      children: this.children, color: (fg) => (fg?.startsWith("#") ? fg : theme()[fg] ?? null),
      openSource: (id, cx) => this.focusChat(id, cx),
      find: (id) => this.find.marker(id, t.accent), goTo: (id, cx, text) => this.find.jump(id, cx, text),
      promptLink: this.sub ? null : (it, cx) => this.copyPromptLink(it, cx),
      forkAnswer: !this.sideReason() ? (it, cx) => this.forkAnswer(it, cx) : null,
      rewindBusy: this.store.working() || Boolean(this.rewindAsk), rewind: this.sub ? null : (it, cx) => this.askRewind(it, cx),
      reply: (it, cx) => this.replyTo(it, cx), quote: (it, cx) => this.quoteClip(it, cx),
      // A Herdr whose TextView reports selections has the toolbar (selection.js); else the clipboard's passage.
      quotable: this.nativeSelect ? null : (it) => this.quotes.clipCitation(it),
      selected: (it) => (this.nativeSelect && (it.kind === "assistant" || it.kind === "proposed_plan") ? (view, s, cx) => { this.selection.changed(it.id, view, s); cx.notify(); } : null),
      selId: (item, id) => this.selection.idOf(item, id),
    };
  }

  modelName(m) {
    const raw = String(m ?? "");
    if (!raw) return "";
    const s = this.store.state.model;
    const bare = raw.includes("/") ? raw.slice(raw.indexOf("/") + 1) : raw;
    const noCtx = bare.replace(/\[[^\]]+\]$/, "");
    if (s) {
      if (s.name && s.id !== "default") {
        this.rememberModels([s]);
        const sResolved = s.resolvedId ? String(s.resolvedId).replace(/\[[^\]]+\]$/, "") : "";
        if (`${s.provider}/${s.id}` === raw || s.id === raw || s.id === bare || (sResolved && sResolved === noCtx)) return s.name;
        // An alias resolved by the agent ("haiku" → "claude-haiku-5-5", "claude-fable-5-2[1m]" → "claude-fable-5-2"): the current model's name.
        const base = s.id ? String(s.id).replace(/\[[^\]]+\]$/, "").toLowerCase() : "";
        if (base && bare.toLowerCase().includes(base)) return s.name;
      } else if (s.resolvedId && s.resolvedName) {
        const sResolved = String(s.resolvedId).replace(/\[[^\]]+\]$/, "");
        if (sResolved === noCtx) return s.resolvedName;
      }
    }
    const known = this.modelNames.get(raw) ?? this.modelNames.get(bare) ?? this.modelNames.get(noCtx);
    if (known) return known;
    const low = noCtx.toLowerCase();
    for (const [k, name] of this.modelNames) {
      if (!k.includes("/") && k.length >= 4 && k !== "default" && low.includes(k.toLowerCase())) return name;
    }
    return raw.split("/").pop();
  }

  render(cx) {
    if (this.viewer) return this.viewer.render(cx);
    if (this.termbar) return this.termbar.render(cx);
    if (this.turnDiff) return this.turnDiff.render(cx);
    // The host's hidden pane took the focus (agent.focus, the agents list, cmd-]): a
    // focus change re-renders, so give it back now, not on the next tick.
    const fp = focused()?.pane;
    if (fp && fp === this.place?.pane) {
      const cwd = this.store.state.activeCwd || this.store.state.cwd || this.cwd;
      if (cwd) setShared("chat.folder", { pane: fp, cwd });
    }
    if (fp && fp === this.hide?.pane && !this.handoff) cx.spawn(async (cx) => { await cx.sleep(1); if (this.redirectFocus(cx)) { this.redirectsFromRender = (this.redirectsFromRender ?? 0) + 1; this.debug.mark(); cx.notify(); } });
    let el;
    try {
      el = this.renderChat(cx);
      if (this.dockDetails && this.detailsOpen && !this.sub) {
        const t = theme();
        el = h_flex().size_full().bg(t.background).child(div().flex_1().min_w(0).h_full().child(el)).child(detailsCard(this, t));
      }
      if (this.modalOpen()) {
        const t = theme(), c = this.ctx(t), height = this.heightPt / uiScale();
        const signIn = this.mcpCards?.active;
        const content = signIn ? div().w(Math.min(440, this.width - 32)).max_h(height - 32).overflow_y_scroll().id("signin-dialog")
          .child(this.mcpCards.view(signIn, { ...c, signInDialog: true })) : this.planCards.save ? this.planCards.saveForm(this.planCards.save, { ...c, viewH: height }) : this.rewindAsk
          ? rewindCard(this.rewindAsk, t, c, (kind, cx) => this.rewindAct(kind, cx), height)
          : this.bgWork.details(t, c, height);
        const modal = div().id("chat-backdrop").absolute().top(0).bottom(0).left(0).right(0).p(16)
          .flex().items_center().justify_center().bg("#00000080").track_focus(this.modalFocus)
          .key_context(this.rewindAsk ? "HerdrChatRewind" : "HerdrChatBackground")
          .on_action("herdrchat_modal_close", (_e, cx) => signIn ? this.mcpCards.cancel(signIn, cx) : this.planCards.save ? this.planCards.cancelSave(cx) : this.rewindAsk ? this.rewindAct("cancel", cx) : this.bgWork.close(cx))
          .when(Boolean(this.rewindAsk), (e) => e
            .on_action("herdrchat_rewind_accept", (_e, cx) => this.rewindAct(this.rewindAsk?.selected ?? "cancel", cx))
            .on_action("herdrchat_rewind_next", (_e, cx) => this.moveRewind(1, cx))
            .on_action("herdrchat_rewind_prev", (_e, cx) => this.moveRewind(-1, cx)))
          .child(content);
        el = div().relative().size_full().child(el).child(blocking(modal));
      }
    } catch (e) {
      // A render that throws keeps the last frame: say why in the dump (and on screen).
      this.renderError = `${message(e)} ${String(e?.stack ?? "").split("\n").slice(0, 4).join(" | ")}`;
      this.debug.mark();
      return div().p(16).text_color(theme().ansi1).child(`render failed: ${this.renderError}`);
    }
    this.renderError = null;
    return div().size_full().on_size_change((sz, cx) => {
      const wide = this.dockDetails;
      this.paneWidth = sz.width / uiScale();
      if (this.restoreDock && this.dockDetails) this.detailsOpen = true;
      if (sz.width > 0) this.restoreDock = false;
      if (wide !== this.dockDetails) cx.notify();
    }).child(el);
  }

  // The background is painted over the pane's own, so it has to round the same
  // corners the layout gives panes, except the side the header sits on.
  corners(el) {
    const find = (n) => {
      if (!n || typeof n !== "object") return null;
      if (n.content?.tab) return n.content.pane ?? {};
      for (const c of n.children ?? []) { const f = find(c); if (f) return f; }
      return null;
    };
    const pane = find(layout());
    const r = Number(pane?.radius) || 0;
    if (!r) return el;
    const header = pane.header?.position;
    return header === "top" ? el.rounded_b(r) : header === "bottom" ? el.rounded_t(r) : el.rounded(r);
  }

  renderChat(cx) {
    this.renders = (this.renders ?? 0) + 1;
    this.nativeSelect ??= typeof TextView?.markdown === "function" && canSelect(TextView.markdown("herdr-chat-probe", " "));
    const t = diffTheme(theme(), this.appearance, settings()?.dark !== false);
    const s = this.store.state;
    this.find.watch(cx);
    const projected = buildRows(this.store.items, this.rowState(s), id => this.expanded.has(id), this.find.visibility);
    const failed = this.failedDelivery;
    if (failed && failed.session === s.sessionFile) projected.splice(projected.length - Number(projected.at(-1)?.kind === "activity"), 0,
      { kind: "failedDelivery", id: failed.id, failed });
    const rows = (this.rows = space(projected));
    if (this.find.open && rows.length) rows[0].gap = Math.max(56, rows[0].gap ?? 0);
    this.children = rows.children;
    const c = this.ctx(t);
    rows.push(...this.specReview.rows(rows.length, c));
    const empty = this.isEmpty();
    const banner = this.banner(t);
    const widgets = s.capabilities?.extensionUi === false ? [] : s.widgets;
    const above = widgets.filter((w) => w.placement !== "belowEditor");
    const below = widgets.filter((w) => w.placement === "belowEditor");
    // The open menu or picker: an overlay above the composer (a Popup anchored to it,
    // painted over the timeline), never in the flow.
    const menu = this.picker ? this.picker.view(t, (a, cx) => this.action(a, cx), {
      onOutside: (cx) => this.outside(cx),
      ...(this.picker instanceof ModelPicker ? { appearance: this.appearance, width: this.colW(), height: Math.max(96, this.heightPt / uiScale() - 34) } : {}),
    })
      : menuView(this.composer.menu, t, { onPick: (i, cx) => this.pickMenu(i, cx), onWheel: (dy, cx) => this.wheel(dy, cx),
        onOutside: (cx) => this.outside(cx), keys: (name) => this.slashKey(name) });
    const working = this.store.working();
    // The oversized warning lifts once the prompt fits, as T3 Code recomputes it on every change.
    if (this.promptTooLong) {
      const text = this.composer.message().replace(/\s+$/, "");
      this.promptTooLong = promptLengthMessage(text, this.quotes.wrap(text, this.composer));
    }
    this.timeline.reducedMotion = this.appearance?.motion === false;
    const question = working && this.visibleDialog()?.method === "questions" && !this.visibleDialog().review && !this.dialog?.form?.collapsed;
    if (this.dialog?.form) this.composer.askCard = this.dialog.form.collapsed ? null : "questions";
    const abort = cx => this.abort(cx);
    const shell = shellCommandOf(this.composer.value, s) !== null;
    this.shellMode = shell;
    const footer = shell ? h_flex().min_w(0).gap(2).items_center().child(shellChip(this, t)).child(footerControls(this, t, { width: this.colW() - 170 }))
      : footerControls(this, t, { width: this.colW() - 50 });
    const hintText = this.flashText?.text ?? null;
    const stashTab = !question && this.stash?.badge(t, { tiny: this.colW() < 500 });
    const composer = Popup.new("composer-anchor", this.composer.view(t, { ...c, discardField: field => cx.timer.after(0, () => field.release()), working, footer, shell, question, abort,
      chooseLanguage: (languages, current, apply, cx) => this.openPicker(new Picker("language", "Search languages",
        languages.map(l => ({ label: l.label, value: l.id, detail: l.id, current: l.id === current })),
        (it, cx) => { this.closePicker(cx); apply(it.value); }, { empty: "No languages found" }), cx),
      nav: () => blocked(this) ? [] : edges(this.composer.ta), navigate: (key, cx) => navigate(this, key, cx),
      retryAttachment: this.conn.status === "connected" ? (ch, cx) => this.retryAttachment(ch, cx) : null,
      compactTokens: shell ? null : this.compactTokens(), keepHistory: this.keepHistory, toggleCompact: cx => this.toggleCompact(cx),
      busy: this.sending || Boolean(this.stopPhase), held: Boolean(this.heldSend) || Date.now() < this.stopGuardUntil, updating: Boolean(this.editingQueued?.id),
      suggestion: !this.store.working() && !this.visibleDialog() && !this.editingQueued && this.store.state.suggestion,
      acceptSuggestion: text => text === this.store.state.suggestion && !this.store.working() && !this.visibleDialog(),
      placeholder: this.visibleDialog()?.method === "permission" ? "Redirect the agent or give feedback…" : this.visibleDialog()?.review ? "Say what should change…" : this.undecided() ? "Choose a model to start…" : null,
      resumable: !shell && this.canResume(), canSteer: s.capabilities?.steer, queue: cx => this.send(cx, "followUp"),
      followUp: this.editingQueued?.lane === "followUp" || (working && !s.capabilities?.steer),
      stopPhase: this.stopPhase, guardSend: () => Date.now() < this.stopGuardUntil, promptLengthError: this.promptTooLong, editing: Boolean(this.editingQueued), action: (a, cx) => this.action(a, cx), attach: (cx, folder) => this.pickAttachments(cx, folder), securePastedSecrets: (cx) => this.securePastedSecrets(cx) }))
      .anchor("bottom_left").w_full()
      .when(Boolean(menu), (e) => e.content(div().w(this.colW()).pb(8).child(menu)));
    // Its height is in the dump: an open menu must not change it (an overlay, not the flow).
    const bottom = v_flex().id("chat-bottom").w_full().gap(8)
      .when(Boolean(s.fallback && this.dismissedFallback !== s.fallback), e => e.child(h_flex().gap(8).items_center().text_size(12).text_color(t.muted)
        .child(icon("alert", 14).text_color(t.blocked))
        .child(div().flex_1().min_w(0).truncate().child("Using " + s.fallback.to + " instead of " + s.fallback.from + (s.fallback.reason ? " · " + s.fallback.reason : "")))
        .child(div().id("restore-model").cursor_pointer().text_color(t.accent).hover(x => x.underline())
          .on_click((_, cx) => this.fire("set_model", { provider: s.model?.provider, modelId: s.fallback.from }, cx)).child("Return to " + s.fallback.from))
        .child(div().id("dismiss-model").cursor_pointer().tooltip("Dismiss").on_click((_, cx) => {
          this.dismissedFallback = s.fallback;
          cx.notify();
        }).child(icon("x", 12)))))
      .when(Boolean(s.mcpIssues?.length), e => e.child(v_flex().id("mcp-issues").max_h(96).overflow_y_scroll()
        .children(s.mcpIssues.map(issue => h_flex().gap(8).items_center().text_size(12).text_color(t.muted)
          .child(icon("alert", 14).text_color(t.blocked))
          .child(div().flex_1().min_w(0).truncate().tooltip(issue.server).child(issue.server + " · " + issue.status))
          .child(div().id("disable-" + issue.server).cursor_pointer().text_color(t.accent).hover(x => x.underline())
            .on_click((_, cx) => this.fire("mcp_disable", { server: issue.server }, cx)).child("Disable server"))))))
      .children([terminalOffer(t, { tab: this.place?.tab,
        add: (entry, cx) => {
          this.quotes.addContext(this.composer, entry);
          this.composer.focus();
          this.debug.mark();
          cx.notify();
        }, flash: (text, cx) => this.flash(text, cx),
      })].filter(Boolean))
      .on_size_change((sz, cx) => { if (sz.height !== this.bottomH) { this.bottomH = sz.height; this.debug.mark(); cx.notify(); } })
      .when(Boolean(this.stopPhase), (e) => {
        const unresponsive = this.stopPhase === "timedOut" || this.stopPhase === "forcing";
        const forcing = this.stopPhase === "forcing";
        const stopAge = this.stopRequestedAt ? elapsed(c.now - this.stopRequestedAt) : null;
        return e.child(h_flex().id("stop-now").px(4).gap(6).items_center().text_size(12).text_color(t.muted).min_h(24).bg(t.background)
          .child(icon(unresponsive ? "alert" : "circle-stop", 14).text_color(unresponsive ? t.blocked : t.dim))
          .child(div().flex_none().child(unresponsive ? "Agent not responding to Stop" : "Stopping"))
          .child(div().flex_1().min_w(0).truncate().text_color(alpha(t.muted, 0.72))
            .child(unresponsive ? "It may be short on memory. Force stop kills its processes." : ""))
          .child(h_flex().flex_none().ml(6).gap(10).items_center()
            .children(stopAge ? [div().flex_none().text_color(t.dim).child(stopAge)] : [])
            .when(unresponsive, (a) => a.child(div().id("force-stop").flex_none().text_color(forcing ? t.dim : t.accent)
              .when(!forcing, (b) => b.cursor_pointer().hover((s) => s.text_decoration_1()).on_click((_e, cx) => this.control("force-stop", cx)))
              .child(forcing ? "Force stopping..." : "Force stop")))));
      })
      .children([this.childApprovals.view(t, c, { hideAttention: Boolean(this.visibleDialog()) })].filter(Boolean))
      .when(this.picker?.kind === "mention" && Boolean(menu), e => e.child(menu))
      .when(Boolean(this.visibleDialog()?.review), (e) => e.child(this.specReview.card(s.dialog, t, c)))
      .when(Boolean(this.visibleDialog()) && !this.visibleDialog().review, (e) => e.child(this.dialog.view(s.dialog, s.dialogsPending, t, (k, v, cx) => this.answer(k, v, cx), { offline: this.conn.status !== "connected",
        ...c, room: this.dialogRoom(), questionFocus: this.questionFocus,
        pickAnswerFiles: (form, q, cx) => cx.spawn(async cx => {
          try {
            const paths = await pickFiles(this.cwd);
            if (paths.length && this.dialog.form === form) form.addFiles(q, paths, cx);
          } catch (e) { this.flash(message(e), cx); }
        }),
        mentionAnswer: (form, q, cx) => {
          const refs = terminals().filter(x => x.state === "live" && x.labels?.["herdr-chat.chat"] && x.labels["herdr-chat.chat"] !== this.chat);
          this.openPicker(new Picker("mention", "Mention a thread", refs.map(x => ({
            value: x.address, label: x.name || x.title || x.address, detail: x.labels["herdr-chat.chat"],
          })), (it, cx) => {
            this.closePicker(cx);
            if (this.dialog.form !== form) return;
            form.addThread(q, it, cx);
          }), cx);
        },
        focusAnswer: () => this.focusInput(),
        hideDialogMessage: Boolean(s.dialog?.method === "permission" && s.dialog.message?.trim() && this.store.items.some((it) => it.kind === "proposed_plan" && it.text?.trim() === s.dialog.message.trim())),
        stop: question ? stopButton(t, abort, this.colW() < 640 ? 32 : 28, this.stopPhase) : null,
      })))
      .when(Boolean(this.freshSession), e => e.child(h_flex().gap(8).items_center().bg(t.surface).px(12).py(8).rounded(10)
        .child(icon("eraser", 15).text_color(t.accent))
        .child(v_flex().flex_1().min_w(0).text_size(13).text_color(t.foreground).child("Your next message starts a fresh session")
          .child(div().text_size(12).text_color(t.muted).child("The agent won't see earlier messages in this thread.")))
        .child(div().id("keep-session").p(4).cursor_pointer().tooltip("Keep the current session")
          .on_click((_e, cx) => this.control("keep-session", cx)).child(icon("x", 14)))))
      .children([solid(recoveryBanner(this, t), 10, t), solid(widgetTray(this, above, t), 10, t), solid(queueChips(this, s, t, c), 10, t), planStrip(this, s, t), this.bgWork.view(t, c)].filter(Boolean))
      .children([this.quotes.banner(t, { go: (id, cx, text) => this.find.jump(id, cx, text), cancel: (cx) => { this.quotes.reply = null; this.debug.mark(); cx.notify(); } })].filter(Boolean))
      .when(Boolean(this.heldSend), e => {
        const pending = this.composer.chips.filter(ch => ch.pending);
        const noun = pending.some(ch => ch.file) ? "attachment" : "image";
        const title = pending.length === 1 ? `Sending once ${noun} is ready` : `Sending once ${pending.length} ${noun}s are ready`;
        const spinner = icon("loader-2", 14);
        return e.child(h_flex().id("held-send").items_center().rounded(10).p(10).gap(8).bg(glass(t, t.raised)).text_size(13)
          .child(typeof spinner.spin === "function" ? spinner.spin(900) : spinner)
          .child(v_flex().flex_1().child(title).child(div().text_size(12).text_color(t.muted).child("Edit or press Esc to cancel")))
          .child(div().id("cancel-held-send").cursor_pointer().p(4).on_click((_, cx) => this.cancelHeldSend(cx)).child("Cancel")));
      })
      .when(Boolean(this.sendNotice), e => e.child(v_flex().w_full().rounded(10).p(12).gap(4).bg(alertGlass(t, t.ansi1)).text_size(13)
        .child(div().font_medium().child(this.sendNotice.title))
        .when(Boolean(this.sendNotice.detail), b => b.child(div().text_color(t.muted).child(this.sendNotice.detail)))))
      .child(v_flex().relative().w_full().gap(8).pb(4)
        .when(!empty && !this.timeline.atEnd, e => e.child(div().absolute().left(0).right(0).h(20).bottom(0).bg(t.background)))
        .when(Boolean(stashTab), el => el.child(h_flex().justify_end().pr(14).mb(-9).child(stashTab)))
        .when(!this.dialog?.form || this.dialog.form.collapsed, el => el.child(composer))
        .children([solid(widgetTray(this, below, t), 10, t)].filter(Boolean))
        // A flash message and the branch, under the card.
        .child(h_flex().min_h(24).px(8).pt(8).gap(8).items_center().rounded(6).bg(glass(t, t.background))
          .child(empty && !hintText ? folderChip(this, t) ?? div().flex_1() : div().flex_1().min_w(0).text_size(uiSize(this, 11)).truncate().text_color(this.flashText ? t.blocked : t.dim).child(hintText ?? ""))
          .when(Boolean(this.sideOf && Number.isInteger(props()?.base)), e => e.child(h_flex().id("branch-return").gap(4).items_center()
            .text_size(uiSize(this, 11.5)).text_color(t.muted)
            .tooltip(this.store.working() ? "Wait for the response to finish" : "Attach this conversation to the next message in " + (props().parentName || "the parent chat"))
            .when(!this.store.working() && !this.returning, b => b.cursor_pointer().hover(s => s.text_color(t.foreground))
              .on_click((_e, cx) => this.returnToParent(cx)))
            .child(this.returning ? icon("loader-2", 12).spin(900) : icon(props().fork ? "git-branch" : "plus", 12))
            .child(props().fork ? "Merge back" : "Add to chat")))
          .when(Boolean(this.sideOf && !this.store.working()), e => e.child(div().id("close-side-chat")
            .cursor_pointer().tooltip("Close this pane and keep the session").text_color(t.muted).hover(s => s.text_color(t.foreground))
            .child(icon("x", 12)).on_click((_, cx) => {
              const pane = this.myPane()?.pane;
              if (!pane) return this.flash("Could not find this chat pane", cx);
              run("pane.close", { pane });
            })))
          .children([this.sub ? null : relatedChip(this, t), this.sub ? null : detailsChip(this, t), branchChip(this, t, { width: this.colW() })].filter(Boolean))));
    const rootCtx = this.selection.shown?.() && !this.selection.focused?.() ? `HerdrChat ${SELECTION_READY_KEY}` : "HerdrChat";
    const pointer = (e, cx) => {
      if (!e.pressed_button) this.minimap.release(cx);
      const press = this.workPointer.press;
      if (press?.start && e.position && Math.hypot(e.position.x - press.start.x, e.position.y - press.start.y) > 4 * uiScale())
        press.dragged = true;
      this.selection.pointer(e, cx);
    };
    this.syncQueueFocus(c.queueOrder, cx);
    let root = font(this.corners(v_flex().id("herdr-chat").key_context(rootCtx).size_full().min_h(0).bg(t.background)).text_color(t.foreground), this.appearance?.ui, 13)
      .on_action("herdrchat_sel_focus", (_e, cx) => this.selection.focusFirst(cx))
      .on_action("herdrchat_sel_dismiss", (_e, cx) => this.selection.dismiss(cx, { refocus: true }))
      .on_size_change((sz, cx) => {
        if (Math.abs(sz.height - this.heightPt) > 0.5) { this.heightPt = sz.height; cx.notify(); }
        if (Math.abs(sz.width - this.widthPt) > 0.5) { this.widthPt = sz.width; this.sized(this.width); cx.notify(); }
      })
      .on_key_up(() => { this.effortKey = null; })
      .on_key_down((e, cx) => pasteToComposer(this, e, cx))
      .on_drop((e, cx) => { if (!this.modalOpen()) this.drop(e.paths ?? [], cx); else this.setFileDrag(false, cx); })
      .on_mouse_move(pointer)
      .on_window_mouse_up("left", (_e, cx) => this.minimap.release(cx))
      .on_mouse_up("left", (e, cx) => { this.minimap.release(cx); pointer(e, cx); })
      .child(chatGrain(this.widthPt / uiScale(), this.heightPt / uiScale()))
      .children(this.sub ? [this.subBar(t)] : []);
    if (typeof root.on_file_drag === "function") root = root.on_file_drag((e, cx) => this.setFileDrag(e.active, cx));
    for (const a of Object.keys(SHORTCUTS)) root = root.on_action(actionName(a), (_e, cx) => this.shortcut(a, cx));

    if (empty) {
      // Startup notices (an extension's warning) don't end the empty state: they show under it.
      // Any banner ("Starting…") overlays the top of the empty pane so appearing/disappearing never shifts the centered composer.
      const notes = rows.filter((r) => r.kind === "item" && r.item.kind === "notice").slice(-3);
      return this.hud(root.child(div().relative().flex_1().min_h(0).flex().flex_col()
        .child(v_flex().flex_1().min_h(0).justify_center().pb(40)
          .child(this.column(v_flex().child(emptyState(this, t)).child(bottom)
            .children([recentSessions(this, this.recent?.rows, t)].filter(Boolean))
            .when(notes.length > 0, (e) => e.child(v_flex().gap(2).children(notes.map((r) => row(r, c))))))))
        .when(Boolean(banner), (e) => e.child(div().absolute().top(10).left(0).right(0).child(this.column(div().child(banner)))))));
    }
    if (banner) root = root.child(div().flex_none().pt(10).child(this.column(div().child(banner))));
    const overlayH = this.overlayH();
    if (overlayH + CLEAR !== this.timeline.pad) this.debug.mark();
    const timeline = this.timeline.view(rows, (r) => this.column(r.kind === "review" ? this.specReview.rowView(r, t, c) : row(r, c)), {
      onNearTop: () => this.wantOlder(),
      thumb: settings()?.dark === false ? "#d9d9d9" : alpha("#ffffff", 0.36),
      thumbHover: settings()?.dark === false ? "#bfbfbf" : alpha("#ffffff", 0.45),
      pad: overlayH + CLEAR,
      selected: this.selection.sel?.item,
    });
    this.syncMessageFocus(c.messageOrder, cx);
    this.syncWorkFocus(c.workOrder, cx);
    syncShine(this, c.shineLabels, cx);
    const sides = this.sub || this.timeline.atEnd ? [] : sideChatsOf(this.chat);
    const sideWaiting = sides.length && terminals().some(term => term.status === "blocked" && sides.some(side => side.chat === term.labels?.["herdr-chat.chat"]));
    const waiting = (s.background?.filter(task => task.needsUserAction).length ?? 0) + c.approvals.length;
    if (this.timeline.atEnd || this.find.open) this.latestButton = null;
    else if (!this.latestButton) {
      const button = this.latestButton = {};
      cx.spawn(async cx => {
        await cx.sleep(150);
        if (button === this.latestButton) { button.visible = true; cx.notify(); }
      });
    }
    const queued = (s.queue?.steering?.length ?? 0) + (s.queue?.followUp?.length ?? 0);
    return this.hud(root
      .child(div().relative().flex_1().min_h(0).flex().flex_col()
        .on_key_down((e, cx) => this.typeToComposer(e, cx))
        .child(timeline)
        .when(Boolean(this.historyFailure || this.loadingOlder), e => e.child(v_flex().absolute().top(8).left(this.pad()).right(this.pad())
          .id("history-retry").p(8).gap(6).rounded(8).bg(glass(t, t.surface)).text_size(12).text_color(t.muted)
          .when(this.loadingOlder, x => x.children([75, 52, 64].map(w => div().h(10).w(w + "%").rounded(4).bg(t.hover))))
          .when(Boolean(this.historyFailure), x => x.cursor_pointer().tooltip(this.historyFailure)
            .on_click((_, cx) => { if (!this.loadingOlder) this.fetchOlder(cx); cx.notify(); }).child("Couldn't load work. Click to retry."))))
        .when(!banner && this.timeline.top > 0, (e) => e.child(topFade(t)))
        .children([this.find.bar(t, Math.min(360, Math.max(200, (this.width || 400) - 24)))].filter(Boolean).map((bar) => div().absolute().top(12).right(12).child(bar)))
        .children([this.minimap.view(t, { gutter: this.colLeft(), viewH: this.timeline.viewH, header: Math.max(0, this.heightPt / uiScale() - this.timeline.viewH) })].filter(Boolean))
        .children([this.selection.view(t, { left: this.colLeft(), bottom: overlayH, sideChat: !this.sideReason() })].filter(Boolean))
        // T3's ScrollToEndButton: just above the overlay, whatever it holds.
        .when(Boolean(this.latestButton?.visible), (e) => e.child(div().absolute().left(0).right(0).bottom(overlayH + 4).py(6).flex().justify_center()
          .child(h_flex().id("latest").h(24).px(7).gap(6).items_center()
            .rounded(12).bg(glass(t, t.surface)).border_1().border_color(alpha(t.border, 0.6)).shadow_sm()
            .text_size(12).font_medium().text_color(t.foreground).cursor_pointer()
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .hover((x) => x.border_color(t.border)).on_click((_e, cx) => this.control("latest", cx))
            .child(icon("chevron-down", 14).text_color(t.muted)).child("Scroll to end")
            .when(Boolean(sideWaiting), x => x.child(div().text_color(t.muted).child("· Side chat waiting")))
            .when(waiting > 0, x => x.child(div().text_color(t.muted).child(waiting === 1 ? "· Subagent waiting" : `· ${waiting} subagents waiting`)))
            .when(queued > 0, (x) => x.child(div().text_color(t.muted).child(`· ${queued} queued`))))))
        // The composer and what stacks on it float over the timeline's bottom, which scrolls on under them.
        .child(div().absolute().left(0).right(0).bottom(0).pt(OVERLAY_TOP).child(this.column(div().child(blocking(bottom, (e, cx) => this.wheelTimeline(e, cx))))))));
  }

  // Type to focus (stash.js typedChar): something in the timeline has the keys (a card's button, the minimap)
  // and no field there is open.
  typeToComposer(e, cx) {
    const ch = typedChar(e);
    if (!ch || this.composer.fenceEdit || this.chipPopover.open || this.composer.focused || this.picker || this.find.open || this.modalOpen() || (this.store.state.dialog && !this.store.state.dialog.review) || this.specReview.typing()) return;
    if (this.composer?.pastedSecrets?.editor || this.planCards.save || [...this.mcpCards.flows.values()].some((f) => f?.field) || this.secretCards?.hasFocusField() || Boolean(this.composer?.pastedSecrets?.openId)) return;
    cx.stop_propagation();
    this.composer.focus();
    this.composer.ta.replace(ch);
    this.composer.value = this.composer.ta.value();
    this.debug.mark();
    cx.notify();
  }

  sessionKey() {
    return this.store.state.sessionFile || this.store.state.session || this.chat || null;
  }

  saveReadingPosition() {
    const key = this.lastSessionKey || this.sessionKey();
    if (!key || !this.store.items.length) return;
    this.lastSessionKey = key;
    rememberTimelinePosition(key, {
      ...this.timeline.snapshotPosition(),
      expanded: [...this.expanded],
      groups: [...this.groups.entries()],
      groupScrolls: this.workScroll.snapshot(),
    });
  }

  wheelTimeline(e, cx) {
    this.timeline.wheel(e, cx);
    this.saveReadingPosition();
  }

  // The floating overlay's height, layout px, as last drawn.
  overlayH() {
    return (this.bottomH ?? 0) / uiScale() + OVERLAY_TOP;
  }

  // Height left for a questions card's list: the chat minus everything else at the bottom, minus a strip
  // of timeline (DIALOG_TIMELINE_MIN) so the card's Submit row never leaves the window. Both heights are
  // last frame's (window pt), which settles in one more frame since the list re-renders when it resizes.
  dialogRoom() {
    if (!this.heightPt) return null;
    const rest = (this.bottomH ?? 0) - (this.dialog.form?.listH ?? 0);
    return Math.max(DIALOG_LIST_MIN, (this.heightPt - rest) / uiScale() - OVERLAY_TOP - CLEAR - DIALOG_TIMELINE_MIN);
  }

  // The FPS HUD (debug/fps): on top of the chat, last child of the root.
  hud(el) {
    if (this.fileDragActive) el = el.relative().child(fileDragOverlay(theme()));
    const popup = this.chipPopover.view(theme(), this.selection.root, this.timeline, this.overlayH());
    if (popup) el = el.relative().child(popup);
    const inlineMenu = this.media?.open?.on === "inline" && this.media.view("inline", theme());
    if (inlineMenu) el = el.relative().child(inlineMenu);
    const fmenu = this.fileMenu.view(theme());
    if (fmenu) el = el.relative().child(fmenu);
    // Two polite live regions (detail + status), avoiding role="status" per Orca compatibility.
    const a11yDetail = withA11y(div().id("a11y-live-detail").absolute().w(0).h(0).overflow_hidden(), { role: "region", live: "polite", label: this.announcer.detailText });
    const a11yStatus = withA11y(div().id("a11y-live-status").absolute().w(0).h(0).overflow_hidden(), { role: "region", live: "polite", label: this.announcer.statusText });
    el = el.child(a11yDetail).child(a11yStatus);
    return this.debug?.fps ? el.relative().child(fps_monitor()) : el;
  }

  // From render: only notice; tick() fetches.
  wantOlder() {
    if (!this.historyFailure && this.store.hasOlder && !this.loadingOlder && this.store.items.length) this.olderWanted = true;
  }

  fetchOlder(cx) {
    this.olderWanted = false;
    this.historyFailure = null;
    this.loadingOlder = true;
    const before = this.store.items[0]?.id;
    const snapshot = this.store.snapshots;
    cx.spawn(async (cx) => {
      try {
        const d = await this.req("history", { before, limit: 100 }, cx);
        const older = d?.items ?? [];
        if (this.store.items[0]?.id !== before || snapshot !== this.store.snapshots) return;
        this.timeline.prepended();
        this.store.prepend(older, d?.hasOlder);
        this.syncIcons(older, cx);
      } catch (e) {
        if (snapshot === this.store.snapshots) this.historyFailure = message(e);
      } finally {
        this.loadingOlder = false;
        this.debug.mark();
        cx.notify();
      }
    });
  }
}

// The open picker in the debug dump: its first 12 rows.
function pickerDump(pk) {
  if (pk.dump) return pk.dump();
  const items = pk.items();
  const top = items.slice(0, 12);
  return {
    kind: pk.kind, sel: pk.sel, top: pk.top ?? 0, count: items.length, hint: pk.hint,
    items: top.map((x) => x.value), labels: top.map((x) => x.label), metas: top.map((x) => x.meta ?? null),
    scope: pk.scopes?.index ?? null, scopeLabels: pk.scopes?.labels ?? null, loading: pk.loading, stale: pk.stale, progress: pk.progress,
  };
}

// A message on one line, for a picker row.
function oneLine(text) {
  const t = (text ?? "").replace(/\s+/g, " ").trim();
  return t.length > 140 ? t.slice(0, 139).trimEnd() + "…" : t;
}

// A message another agent sent (cards.js draws it as a report card): an
// `hc send` report (source external, or queued as a steer first) with its sender.
function isReport(it) {
  return Boolean(it.from ?? unwrapHc(it.text).from);
}

// An argv with its program replaced (settings `<agent>.tui`), keeping an
// `env K=V…` prefix (Pi's hand-off: `env HERDR_CHAT_HANDOFF=… pi --session <f>`).
function withProgram(argv, prog) {
  let i = 0;
  if (/(^|\/)env$/.test(argv[0] ?? "")) {
    i = 1;
    while (i < argv.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(argv[i])) i++;
  }
  return [...argv.slice(0, i), ...prog, ...argv.slice(i + 1)];
}

// Per-key choices that outlive the chat: statuses hidden from the footer,
// widgets left open (localStorage, per mod copy).
function loadPrefs() {
  try {
    const p = JSON.parse(localStorage.getItem("herdr-chat.prefs") ?? "{}");
    return { hiddenStatuses: Array.isArray(p.hiddenStatuses) ? p.hiddenStatuses : [], widgetsOpen: p.widgetsOpen ?? {} };
  } catch {
    return { hiddenStatuses: [], widgetsOpen: {} };
  }
}

function savePrefs(p) {
  try {
    localStorage.setItem("herdr-chat.prefs", JSON.stringify(p));
  } catch {}
}
