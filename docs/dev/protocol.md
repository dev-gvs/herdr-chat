# herdr-chat wire protocol (v1)

The contract between **herdr-chat-host** (Node, owns `pi --mode rpc`) and its
clients (the Herdr mod `chat` (folder `herdr-app/mods/chat`), the `herdr-chat-host inspect` CLI, tests).
Both sides change only together. Bump `v` on breaking changes.

## Transport

The host listens on `127.0.0.1`, on two OS-assigned ports that carry the same
records:

- **`port`: JSONL over TCP**, for Node clients (`inspect`, the tests, another
  host taking a session over). One JSON object per record, UTF-8, terminated by
  `\n`. Split on `\n` only. Never treat U+2028/U+2029 as separators.
- **`wsPort`: WebSocket**, for the mod. A handshake with an `Origin` header (a
  web page) is refused before the token.
  - Host → mod: a text message carries one or more records, separated by
    `\n` (as in JSONL, with no trailing `\n`). A message is at most 8 MiB.
  - Mod → host: one record per text message, plus `{"t":"ack"}`, which the mod
    sends for each message as soon as it reads it, before applying it. An ACK
    is transport only: it isn't a request and gets no reply.
  - The host keeps at most 4 messages unacknowledged per client. Records it
    can't send yet wait in order; when an ACK frees a slot, everything waiting
    goes out in one message (split at 8 MiB). Herdr's runtime closes a
    WebSocket when 8 messages wait unread, which happens whenever any mod keeps
    the app's JS thread busy while the agent streams. A link that missed an ACK
    never gets that slot back, so the mod reconnects when an ACK fails to send.

The mod uses the WebSocket because of how Herdr frees a mod's sockets. A mod
reload (an install) leaves the old build's objects to QuickJS's cycle collector,
which can take hours. A socket of Herdr's `net` module (3 descriptors) is freed
only with its object; after about 80 the app can't open a file or connect.
A WebSocket is freed as soon as it's closed, so each new build of the mod closes
the links older builds left open (`transport.js`), and a closed chat closes its
own. A host from before 0.4 has no `wsPort`, and the mod reaches it over TCP.

On either transport:

- The first client record must be `hello` within 5 s, else the host closes the
  connection. A wrong token closes it without a reply. Compare tokens in
  constant time.
- Several clients may be connected at once. They all get the same records.
- A client whose unsent records pass 64 MiB (it stopped reading, or stopped
  ACKing) is cut off.

## Chat registry (discovery)

The host writes `<stateDir>/chats/<chat>.json` with mode 0600:

```json
{ "v": 1, "chat": "c-1a2b3c4d", "pid": 4242, "port": 51234, "wsPort": 51235, "token": "<64 hex>",
  "cwd": "/abs/dir", "sessionFile": "/abs/x.jsonl" | null, "terminal": "t7" | null,
  "startedAt": 1793700000000, "agentVersion": "1.5.0" | null }
```

- `stateDir` is passed on the host command line (`--state-dir`). The mod uses
  `appHome() + "/data/herdr-chat"`.
- **Atomic write:** write a temp file, then rename it over the old one.
- `terminal` is `$HC_TERMINAL_ID` of the host's terminal. It is how the mod
  knows which terminal is the chat's host (connection.js `registeredHost`,
  that terminal while it is live and labelled with the chat): the
  herdr-chat.chat label alone doesn't say, since a starting, refusing or
  older second host carries it too.
- Only the chat's host writes it: the one holding the chat's claim (below).
  The host checks every 2 s that the file still names it (its `token`) and
  writes its entry back when it doesn't (a host from before the claim wrote
  it, or it was removed), so the chat's live host can always be reached.
- On clean exit the host rewrites the file with `pid: null, port: null, wsPort: null` and
  keeps `sessionFile`, so a client can restart the chat on the same session.
  It does so only while the file still names it (a second host from before
  the claim may have written it since).
- A client treats the host as alive only after a successful `hello`/`welcome`.
  A `pid` alone doesn't prove it.

### One host per chat (the claim)

A chat has one host process. Before anything else (the registry, the chat's
images, the agent), `serve` claims the chat (`host/claim.ts`):

- `<stateDir>/chats/<chat>.lock/` holds numbered generations `<n>.json`,
  each `{pid, started, terminal, at}` (`started`: the process's start time as
  `ps -o lstart` prints it in UTC, to the second; `registry.ts`
  `processStamp`). The highest is the chat's claim.
- A host claims by reading the highest, n. If that host still runs (its pid
  is alive with the same start time, and it hasn't written `<n>.released`),
  it refuses: `herdr-chat-host: chat <id> already has a host (pid P,
  terminal T): not starting a second one` on stderr, the same line (`refused:`)
  in the chat's log, exit code 3. Otherwise it creates n + 1 with an
  exclusive link of a file it wrote first. Of several racing hosts exactly
  one creates n + 1; the rest read it, live, and refuse.
- A host that dies without releasing (SIGKILL, a crash) leaves its
  generation; the next host takes it over (its log says `took over the claim
  of a host that died`). A pid reused by another process has another start
  time, so it doesn't hold the chat.
- On exit (any way but SIGKILL) the host writes `<n>.released`, last, after
  the registry. A restart (the old host shuts down, then the mod starts a new
  one) and `--after-pid` (the new host waits for the TUI's pid after it has
  claimed the chat) are unaffected.

## Records: client → host

```jsonc
{"t":"hello","v":1,"token":"…","client":"mod"|"cli"|"test"}
{"t":"req","id":"r1","op":"<op>", ...args}          // see Ops
{"t":"ack"}                                        // WebSocket only: one per message read (see Transport)
```

## Records: host → client

```jsonc
{"t":"welcome","serverTime":1793700000123,"v":1,"chat":"c-…","host":{"pid":1,"version":"0.3.0","build":"9b33f09757a7","startedAt":1793700000000}}   // build, startedAt: v3.5
{"t":"snapshot","seq":12,"state":ChatState,"items":Item[],"hasOlder":false}
{"t":"patch","seq":13,"state":{…partial ChatState},"upsert":[Item…],"remove":["id"]}
{"t":"res","id":"r1","ok":true,"data":…}            // or {"ok":false,"error":"text"}
{"t":"toast","level":"info"|"warning"|"error","text":"…"}
{"t":"bye","reason":"…"}
{"t":"ping"}                                      // TCP only, every 15 s; clients ignore it (keeps a mod's idle TCP socket readable)
```

- `snapshot` is sent right after `welcome`, and again whenever the host
  replaces its whole timeline (new session, switch session). `items` holds the
  newest `MAX_SNAPSHOT_ITEMS` (200) items, oldest first. `hasOlder` says
  whether more exist; fetch them with `history`.
- `seq` grows by 1 for every snapshot and patch.
- A `patch` applies to the client's copy in this order:
  1. Shallow-merge `state` into the client's `ChatState`. A key set to `null`
     clears it.
  2. Upsert each item by `id`: replace it whole if known, else append. New
     items always come after existing ones in timeline order. The host excludes
     updates for items outside this client's snapshot until the client fetches
     them with `history` or `history_window`.
  3. Drop the `remove` ids.
- **Ordering:** before every `res`, the host flushes pending state and items, so
  an op's effects (e.g. `phase: "handoff"`) arrive before its `res`.
- **Coalescing:** the host flushes changed items and state at most every
  50 ms. Changes to `phase`, `dialog`, `queue` and errors flush immediately.
  An item is always sent whole (bounded, see Limits), never as a diff.

## ChatState

```ts
type ChatState = {
  calendar?: { hour12: boolean; short: string; full: string; long: string; months: string[] }; // localized numeric and long date patterns
  startingPhase?: "connecting" | "plugins" | "mcp" | "hooks" | "skills" | "resume" | null;
  phase: "starting" | "idle" | "working" | "compacting" | "handoff" | "exited" | "error";
  error: string | null;          // last fatal or startup error, plain text
  cwd: string;
  activeCwd?: string; // (fork) current checkout for Git and side panels. Session lookup uses cwd.
  sessionFile: string | null;
  sessionName: string | null;
  agentVersion: string | null;
  model: { provider: string; id: string; name: string; reasoning: boolean; contextWindow: number | null;
           input: string[] } | null;
  thinking: "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | null;
  plan: { explanation?: string;  // the agent's current plan, shown above the composer (v3.6); null: none
          steps: { text: string; status: "pending" | "in_progress" | "completed" }[] } | null;
  usage: { contextTokens: number | null; compactAt?: number; autoCompactThreshold?: number; inputTokens?: number; cachedInputTokens?: number; outputTokens?: number; contextWindow: number | null; percent: number | null;
           cost: number | null } | null;
  queue: { steering: string[]; followUp: string[] };
  dialog: Dialog | null;         // the oldest open extension dialog; answer it to see the next
  dialogsPending: number;        // open dialogs, including `dialog`
  statuses: { key: string; spans: Span[] }[];             // extension setStatus, key order
  widgets: { key: string; placement: "aboveEditor" | "belowEditor"; lines: Span[][] }[];
  title: string | null;          // extension setTitle (ANSI stripped)
  editorText: string | null;     // text for the composer (extension set_editor_text; unsent text the host returns); client adds it after any typed text (only the part after what it already added: the host piles text up until acknowledged), then calls ack_editor_text
  commands: Command[];           // the slash menu, built-ins first
};

type Span = { text: string; fg?: string; bg?: string; bold?: true; dim?: true; italic?: true; underline?: true };
// fg/bg: "ansi0".."ansi15" (the theme's ANSI colors), "#rrggbb", or (v2) "syn:<token>" for syntax highlighting.
// Tokens: keyword, string, number, literal, function, title, type, class, comment, variable, attr, property,
// meta, tag, punctuation, operator, regexp, symbol, built_in, params, section, bullet, link, emphasis, strong,
// addition, deletion. The client maps them to theme colors (visual-v2.md §3).

type Dialog = {
  id: string;                    // Pi's extension_ui_request id
  method: "select" | "confirm" | "input" | "editor";
  title: string; message?: string; options?: string[]; placeholder?: string; prefill?: string;
  timeoutAt?: number;            // epoch ms, when Pi auto-resolves it
};

type Command = {
  name: string;                  // without "/"
  description: string;
  source: "builtin" | "extension" | "prompt" | "skill";
  handler: "host" | "client";    // client: the mod handles it (pickers, terminal hand-offs)
  args?: string;                 // hint, e.g. "[instructions]"
  argv?: string[];               // a terminal utility's command (/login, /settings)
  input?: string;                // a command that opens the agent's terminal: typed there once it's idle ("/login")
};
```

## Item (timeline)

Each item has `id` (stable for its lifetime), `kind` and `ts` (epoch ms).

```ts
type Item =
  | { id; kind: "user"; ts; text: string; images: number; imagePaths?: string[];
      imageSizes?: ({ w: number; h: number } | null)[];   // v3.7: pixel size of each of imagePaths
      source: "composer" | "external" | "queued" | "extension"; steer?: true; promoted?: true; from?: string;
      skills?: { name: string; command: string; path?: string; body?: string }[];   // v3.8
      skill?: { name: string; command: string; path?: string; body?: string };      // the first of skills, for mods before v3.8
      files?: { path: string; name: string; bytes: number | null }[];   // v3.8 (fork): attached PDFs (bytes null: the file is gone)
      stopped?: true }   // the person stopped the run this message started (Esc or a reload while it worked); from history too: Claude Code's interrupt marker, Codex's interrupted turn, a stopped reply
  | { id; kind: "assistant"; ts; text: string; streaming: boolean;
      stopReason?: "stop" | "length" | "toolUse" | "error" | "aborted"; error?: string; autonomous?: true;
      blocks?: Block[];           // v2: `text` split for rendering; absent = one markdown block
      model?: string;             // v2: "provider/id" that produced it
      completedAt?: number;       // wall clock at assistant completion, in milliseconds
      durationMs?: number;        // v2: message_start → message_end
      usage?: { input: number; output: number; cacheRead: number; cacheWrite: number; cost: number | null } }
  | { id; kind: "thinking"; ts; text: string; streaming: boolean; durationMs?: number;
      interrupted?: true }   // a stop cut it off while it streamed
  | { id; kind: "tool"; ts; toolCallId: string; name: string;
      taskOutcome?: "Finished" | "Failed" | "Stopped" | "Ended";
      art?: { app?: string; kind?: "browser" | "computer" };
      iconPath?: string;         // a cached logo or favicon for the current theme
      title: string;              // one line: "$ ls -la", "Read src/x.ts:10-40", "Edit src/x.ts", "mcp figma · get_file"
      status: "pending" | "running" | "done" | "error";
      args: string;               // pretty JSON, bounded
      output: string;             // text output, bounded (tail kept); ANSI stripped
      outputTruncated: boolean;   // full text via op "tool_output"
      durationMs?: number;
      images?: string[];          // absolute paths of images in the result, saved by the host
      imageSizes?: ({ w: number; h: number } | null)[];   // v3.7: pixel size of each of images
      outputLines?: Span[][];     // v2: `output` as styled lines: bash keeps ANSI colors, read is syntax highlighted
                                  //     by the file's extension (same bounds as `output`)
      detail: ToolDetail }
  | { id; kind: "notice"; ts; level: "info" | "warning" | "error";
      taskResult?: { item?: string; status: string; exitCode?: number; members?: WorkflowMember[] };
      compaction?: { outcome: string; before?: number; after?: number; error?: string };
      source: "notify" | "retry" | "compaction" | "extension_error" | "host" | "queue" | "plan" | "session";
      delivery?: { text: string; steer: boolean }; // rejected after pending or queue promotion
      text: string; spans?: Span[] }
  | { id; kind: "custom"; ts; customType: string; text: string };   // display:true custom messages

// v2: assistant text split into render blocks by the host (fences in the order they appear).
type Block =
  | { type: "markdown"; text: string }
  | { type: "markdown"; text: string; kind: "alert"; alertKind: "note" | "tip" | "important" | "warning" | "caution" | "insight"; body: string; title?: string }
  | { type: "markdown"; text: string; kind: "details"; summary: string; open: boolean; body: string }
  | { type: "markdown"; text: string; kind: "footnotes"; items: { id: string; label: string; body: string }[] }
  | { type: "code"; title?: string; unclosed?: boolean; lang: string | null; code: string; open: boolean;   // title: explicit title or filename. unclosed: missing closer after stream ends. open: still streaming. Completed lines may have syntax colors during streaming.
      lines?: Span[][] }                                                // syntax highlighted, one Span[] per line (≤ 2000 lines)
  | { type: "mermaid"; source: string; open: boolean;
      svg?: string;                 // abs path of the rendered SVG (closed blocks only), themed by `set_theme`
      ascii?: Span[][];             // box-drawing fallback (when SVG fails)
      error?: string }
  | { type: "images"; text: string; standalone: boolean; images: WireImage[] };   // v3.12 (fork): below

type ToolDetail =
  | { type: "bash"; command: string; exitCode?: number | null }
  | { type: "read"; path: string; offset?: number; limit?: number }
  | { type: "edit"; path: string; diff: string | null;             // unified diff text when known
      added?: number; removed?: number;                             // v2: line counts
      diffLines?: { kind: "hunk" | "add" | "del" | "ctx" | "meta"; old?: number; new?: number; spans: Span[] }[] }  // v2: highlighted
  | { type: "write"; path: string; bytes?: number; diff?: string | null; added?: number; removed?: number; diffLines?: DiffLine[] }
  | { type: "search"; tool: string; query?: string; path?: string } // grep, find, ls
  | { type: "generic"; server?: string; tool: string };             // MCP (mcp__server__tool) and anything else
```

- **Order:** items are in timeline order. For one assistant response, the
  thinking, text and tool items appear in Pi's `contentIndex` order. A tool
  item is created at `toolcall_start`, or at `tool_execution_start` if that
  comes first, and finished at `tool_execution_end`.
- **History:** the same items are rebuilt from history (`get_messages` on
  resume), so live and resumed timelines look the same.
- **Images:**
  - The host saves the images in tool results, and those attached to user messages, as files: `<stateDir>/images/<chat>/<item id>-<n>.<png|jpg|gif|webp>`.
  - It lists them in `images` / `imagePaths` (absolute paths). These are at most 8 per item.
  - `imageSizes` (v3.7) gives each one's pixel size, in the same order.
  - The mod shows them with `image()`, using a path relative to the app home when it can.
  - Base64 never goes over the wire.
- **Attachments** (the composer's images, `host/attachments.ts`):
  - A pasted image (`clipboard_image`) and a copy of a dropped one (`attach_image`) are files of the chat's own: `<stateDir>/attachments/<chat>/`. The app's `image()` and viewer take only files under its home, so this is what lets the composer show an image before it's sent. The chip holds that path, and `send` sends it.
  - They live with the chat, not one host. The chip's ✕ removes one (`detach_image`). Sending keeps it: a queued message taken back (`queue_edit`) and an agent without image input (`[Image available at: …]`) read it later.
  - `detach_image` keeps a file a held follow-up or a queued steer lists. The bundled composer never holds such a path (`send` clears it, `queue_edit` takes the message out of its lane first), so this guards other clients, and only as far as the host remembers queued messages (`unconfirmed` forgets its oldest past 100).
  - The folder goes only when the chat closes, which is when its pane is gone. The host's pane watch removes it before the host exits. Every other end of a host keeps it, because the chat's composer may still hold its files: `shutdown` (a restart, a take-over), a signal (a restart that falls back to a kill), a crash.
  - A chat whose pane closed while its host was down (crashed, killed, between a restart's two hosts) has no host left to see it go. Every open chat's view asks its host to sweep (`sweep_attachments`, with the mod's orphan sweep, every 30 s): a folder whose chat has no pane in the layout and no live host (its registry pid) goes once two sweeps in a row agree. So the attachments on disk are bounded by the open chats' composers and sent messages, plus at most a minute for a closed one.
  - Not bounded within an open chat: every image sent stays, as the original bytes (up to 64 MiB each), until the chat closes. Downscaling the copies is a later change.
- **Skills** (`skills`, v3.8; see "v3.8" below):
  - A message that runs skills carries `skills`, in the order typed, and
    `text` is only what the person wrote after them. The mod draws each skill
    as a pill (a click shows `body`, what the agent got).
  - `command` is what the person types to run it again, without the slash: Pi
    `skill:<name>`, Claude Code and Codex `<name>`.
  - As sent and as typed again (Edit and resend, `fork_points`, the session
    list, the transcript), a message names its skills first: `/a /b text`.
    The mod's composer puts every skill pill there, wherever it stands; a pill
    inside the text also leaves its name in the text.
  - The core splits the skills off once (`host/skill.ts`, by the chat's
    `skill` commands) and gives the adapter that split (`Prompt.lead`). Each
    agent gets them its own way, since none runs several from one leading
    line in the mode the host drives:
    - **Pi** expands only the first `/skill:` itself; the adapter adds the
      others' `<skill …>` blocks after it, read from the files Pi lists
      (`get_commands` → `sourceInfo.path`, asked again for a skill it doesn't
      know yet), in Pi's format. A skill without a file, or one it can't
      read, refuses the message (nothing is sent without a skill).
    - **Claude Code** `-p` loads only the first stacked skill. A message with
      several asks the model to run each with the Skill tool, every one named
      as `/name` (which is also the person's permission for a skill with
      `disable-model-invocation`). One skill stays a plain `/name`.
    - **Codex** gets `$a $b text` and a `skill` input item for each.
  - The host reads them back from Pi's run of `<skill …>` blocks, Codex's
    `skill` input items, Claude Code's request (`host/providers/claude/skills.ts`),
    or the leading `/<command>`s that name the chat's `skill` commands
    (`host/skill.ts`). The transcript prints `/a /b text`.
- **Autonomous runs:** an assistant response whose run the user didn't start
  gets `autonomous: true`, preceded by a notice (`source: "host"`) naming the
  cause when known. Examples: an extension wake, a queued follow-up, a
  subagent report.

## Ops (`{"t":"req","id","op",...}`)

| op | args | data | notes |
|---|---|---|---|
| `send` | `text`, `compactFirst?: boolean`, `freshSession?: boolean`, `images?: string[]` (abs paths), `mode?: "auto"\|"steer"\|"followUp"` | `{disposition: "started"\|"queued"\|"handled"\|"pending"}` | `/clear` arms the next draft locally. With `freshSession` the host starts a new agent session, preserves prior items for display only and adds a `session` notice. `compactFirst` waits for successful compaction before sending an idle draft. The optional `usage.compactAt` is the earliest offer time in Unix milliseconds. `auto`: steer while working, else prompt. `followUp` while working: held by the host until the run settles (v3.2). A leading `/name` that is a host built-in runs that built-in. Pi's prompt reply can come late or never (an extension command waiting on a dialog or `custom()`), so the host answers with Pi's `disposition` if it arrives within 1.5 s, else `pending`. Later failures arrive as a toast + notice |
| `abort` | | `{restored: string[]}` | `clear_queue` then `abort`. `restored` is the queued text, for the composer: the steers, then the follow-ups |
| `dialog_answer` | `dialog`, one of `value` / `confirmed` / `cancelled: true` | `{}` | |
| `ack_editor_text` | | `{}` | clears `state.editorText` |
| `models` | | `{models: {provider,id,name,reasoning,enabled,subProviderLabel?,description?,isNew?,unavailableReason?,contextWindow?,efforts?,effortDescriptions?,defaultEffort?}[]}` | `enabled` = in the user's `enabledModels`. Only `unavailableReason` blocks selection. `subProviderLabel` is the backend name in the picker, null to omit it, absent for automatic labels. Context is in tokens and effort descriptions are keyed by effort ID. |
| `set_model` | `provider`, `modelId` (or `model: "provider/id"`) | `{}` | not `id`: that is the request's own id |
| `set_thinking` | `level` | `{}` | |
| `compact` | `instructions?` | `{}` | |
| `new_session` | | `{}` | then a new snapshot |
| `set_name` | `name` | `{}` | |
| `sessions` | `scope?` (`cwd` \| `all`), `query?`, `refresh?` | `{sessions: {path,name,firstMessage,modified,messageCount,cwd,here}[], loading}` | every session of this cwd (or of every folder), newest first; `query`: words that must all be in the name or first message, or (`all`) the folder; name/first message matches first. `messageCount` null when the agent doesn't count (Codex); `here`: ran in this chat's folder (else the client opens a chat in `cwd`). The host reads session files in the background and remembers them until they change: `refresh` reads again (the picker opening); `loading: {done, total}` while reading (`total` 0: not known yet, Codex's pages), null once done, so the client asks again |
| `switch_session` | `path` | `{}` | then a new snapshot |
| `fork_points` | | `{points: {id, text}[]}` | the person's messages in this session, newest first, as typed (a skill as its `/command`). Refused when the agent can't fork (`capabilities.fork`) |
| `fork` | `point` | `{text}` | a new session holding what came before that message (the agent's own fork: Pi `fork`, Claude Code `--fork-session --resume-session-at`, Codex `thread/fork`); the original is unchanged. Then a new snapshot, and `text` (the message, as typed) is the client's to put in its composer |
| `files` | `query`, `limit?` | `{files: string[]}` | cwd-relative paths, fuzzy-ranked. `git ls-files` (else a bounded walk), cached and refreshed every 30 s |
| `clipboard_image` | | `{path: string \| null, size?}` | saves the clipboard image as an attachment, `<stateDir>/attachments/<chat>/<ms>-<hex>-paste.png` (macOS: osascript «class PNGf»; Linux: `wl-paste` on Wayland, else `xclip` on X11, a PNG only); null when the clipboard holds none. An error when the host can't read the clipboard at all (Linux: no `wl-paste`/`xclip`, or neither `WAYLAND_DISPLAY` nor `DISPLAY`), its message for the person. `size` (v3.7): its pixel size `{w, h}`, or null |
| `attach_image` | `path` | `{path, size}` | a copy of an image file (a drop) as an attachment, `<ms>-<hex>-<name>` (a name over 200 bytes is shortened, its extension kept). It checks the file as `send` does and fails with the same messages (type, unreadable or over 64 MiB, not a valid PNG/JPEG/GIF/WebP). `size` (v3.7): its pixel size `{w, h}`, or null |
| `stage_file` | `path` | `{path, name, bytes}` or `{directory:true}` | Copy a regular file up to 256 MiB into the chat. The host sends non-image files as local references. Directories stay in the prompt as mentions. |
| `stash_files` | `entry, action, paths?` | `{paths}` or `{}` | Save copies outside per-chat cleanup, restore to the receiving chat or delete by stash ID. A null restored path means an unreadable file. |
| `desktop_icons` | `names` | `{paths}` | Resolve up to 48 installed application names into cached PNG or SVG paths when available. |
| `toggle_read` | — | `{unread}` | Change attention status for an idle terminal without changing pending approvals. |
| `attach_file` | `path` | `{path, name, bytes, pages}` | v3.8: a copy of a PDF (a drop or the paperclip) as an attachment, named as `attach_image` names one. It fails with "Could not read file (or larger than 64 MiB)", "File is empty" or "Not a valid PDF file". `pages`: the page count when the page tree can be read without decoding streams, else null |
| `detach_image` | `path` | `{}` | the chip's ✕: removes an attachment, unless a held or queued message lists it. Any path outside the chat's attachments is left alone |
| `sweep_attachments` | `open: string[]` | `{removed: string[]}` | `open`: the chats with a pane in the app's layout. Removes the attachments of other chats that have no pane and no live host, once two calls in a row agree (see "Attachments") |
| `history` | `before` (item id), `limit?` | `{items, hasOlder}` | older items |
| `tool_output` | `item` | `{text}` | full output, up to 1 MiB |
| `handoff` | | `{sessionFile}` | stops Pi (aborts first if working), releases the lock, phase → `handoff` |
| `resume` | | `{}` | after a handoff, or to restart Pi: `--session <sessionFile>` (re-reads auth and settings) |
| `shutdown` | | `{}` | stop Pi and the host. The mod's restart and another chat's take-over send it while the chat's pane stays open, so its attachments stay |
| `set_theme` | `colors: {background, foreground, muted, border, accent, ansi0..ansi15}`, `dark: boolean` | `{}` | v2: colors for host-rendered SVGs (mermaid). Re-renders the closed mermaid blocks and sends them as upserts |

## Built-in slash commands (in `state.commands`, `source: "builtin"`)

| name | handler | does |
|---|---|---|
| `model` | client | opens the model picker (`models` / `set_model`) |
| `thinking` | client | opens the thinking picker (`set_thinking`) |
| `compact` | host | `compact` with the rest of the line as instructions |
| `new` (alias `clear`) | host | `new_session` |
| `name` | host | `set_name` |
| `resume` | client | sessions picker (`sessions` / `switch_session`) |
| `reload` | host | `resume` (restart Pi on the same session) |
| `copy` | client | last assistant text to the clipboard |
| `tui` | client | hand off to Pi's TUI in a terminal pane (`handoff`, then `resume` when it exits) |
| `login`, `settings`, `scoped-models` | client | run `pi --no-session` in a terminal pane, then `resume` once it exits |
| `fork` | client | a picker of `fork_points`, then `fork` |
| `tree`, `export`, `hotkeys` | client | like `tui` (they need the session in Pi's TUI) |

Anything else starting with `/` goes to Pi as prompt text: extension
commands, prompt templates and `skill:` commands.

## Host ↔ Herdr (the host's own terminal)

- **Status (stdout):** OSC 7501, same states as Pi's TUI:
  `working` (run or compaction), `blocked` (open dialog; `msg` = its title),
  `done`, `error`, `idle`. Always `app=pi`. Format:
  `ESC ] 7501 ; state=…:app=pi[:msg=<base64>] ESC \`.
- **Input (stdin, raw mode, bracketed paste on with `ESC[?2004h`):** text
  pasted by `hc send` is submitted on `\r` as `send` with
  `source: "external"`. A leading `<hc from="t7 name">…</hc>` sets `from`.
  `ESC` alone or `Ctrl-C` → `abort`.
- **Title (stdout):** OSC 0 with the chat's title. That is the session name, else the extension `setTitle`, else the first user message trimmed to 60 chars, else "Pi". Herdr names notifications after it.
- **Screen:** an append-only plain transcript for `hc read`:
  `> user text`, the final assistant text, one line per tool
  (`· $ ls -la ✓`), notices. No full-screen redraw.

## Limits

| What | Limit |
|---|---|
| tool `output` in an item | tail 16 KiB (`outputTruncated: true`) |
| `args` | 4 KiB |
| tool output kept by the host | 1 MiB |
| assistant/thinking text per item | 256 KiB (head kept, then a truncation marker) |
| snapshot items | 200 |
| record size, both directions | 8 MiB; larger records are dropped and logged |
| an agent's reply to a request (host ← agent: `get_messages`, a thread's pages) | 64 MiB; a larger one fails only that request |
| code block highlighting | 2000 lines per block, 60k spans per item |
| `diffLines` | 256 KiB of diff |
| mermaid source | 32 KiB |

v2 wire details:
- `diffLines[].spans` exclude the `+`/`-`/space marker; `kind` says which.
- `old`/`new` are omitted when the hunk header has no line positions.
- A code or mermaid block is `open` only while its item is streaming.
- A tool-only assistant message's `usage`/`durationMs` carry over to the next item with text, so a run's assistant items add up to the run.
- Mermaid SVGs are flattened for native renderers (resvg): no `var()`, `color-mix`, `@import` or `foreignObject`; generic font families; a background rect.


## v3: providers (Pi, Claude Code, Codex)

The wire stays the same. Everything below is additive, and Pi chats keep
working unchanged.

### ChatState additions

```ts
provider: "pi" | "claude" | "codex";
providerName: string;                 // "Pi", "Claude Code", "Codex"
capabilities: {
  steer: boolean;                     // a message mid-run is folded into the current run
  followUp: boolean;                  // a message mid-run can wait for the run to end
  thinkingLevels: string[];           // the picker's levels for the current model; [] = no picker
  permissions: boolean;               // the agent asks for approval itself (permission dialogs)
  permissionModes: { id: string; label: string; description?: string }[];  // [] = no mode chip
  extensionUi: boolean;               // statuses/widgets can arrive (Pi extensions)
  compact: boolean; rename: boolean; fork: boolean;
  compactInstructions: boolean;       // /compact takes instructions (Codex: no)
  images: boolean;                    // the current model takes images
  documents?: boolean;                // v3.8: PDFs go to the agent as documents too (Claude Code)
  cost: boolean;                      // usage.cost is meaningful (Codex: tokens only)
  tui: boolean;                       // a TUI hand-off exists
};
permissionMode: string | null;        // current id from capabilities.permissionModes
```

`state.commands` (the slash menu) is per provider. The host merges its
built-ins with the agent's commands:
- Pi: `get_commands`;
- Claude: `initialize.commands`, minus the terminal-only ones;
- Codex: skills plus `~/.codex/prompts`.

### Dialog additions

```ts
// method "permission": the agent asks before running a tool.
{ id; method: "permission"; title: string; message?: string;
  tool?: { name: string; title: string; detail?: ToolDetail; args?: string };   // what will run, rendered like a tool card header
  choices: { id: string; label: string; kind: "allow" | "allow_always" | "deny" | "other"; description?: string; warning?: string;
             reasonPrompt?: string }[];   // a deny: the question its reason field asks (the client's default: "Why not?")
  timeoutAt?: number }
// method "questions": the agent asks the user (Claude AskUserQuestion, Codex requestUserInput).
{ id; method: "questions"; title: string;
  questions: { id: string; header?: string; question: string;
               options: { label: string; description?: string; preview?: string; recommended?: boolean }[]; multiSelect: boolean; allowOther: boolean }[] }
```

The client displays optional Markdown in `preview` separately from the choice. Free-form answers may include local file paths and terminal mentions as text.

An option's `recommended` marks the one the agent suggests: the card's highlight starts there. Claude
marks it with a "(Recommended)" suffix, which stays in the label because the answer must echo the label.

`dialog_answer` takes, as well as `value` / `confirmed` / `cancelled`:
- for `permission`: `choice` (a choice id), plus an optional `message` (the reason for a deny, or feedback for the agent);
- for `questions`: `answers: { [questionId]: string | string[] }`.

### Item additions

```ts
// any item: `parent?: string`, the id of the tool item (a subagent) whose run produced it.
// The client nests it under that card, collapsed.
| { id; kind: "plan"; ts; explanation?: string;
    steps: { text: string; status: "pending" | "in_progress" | "completed" }[] }      // a subagent's todo list (always with `parent`), replaced in place; the chat's own plan is `state.plan` (v3.6)
// tool items: status may be "declined" (a permission was denied or the tool was blocked by a rule)
ToolDetail +=
  | { type: "web"; tool: "fetch" | "search"; url?: string; query?: string }
  | { type: "agent"; description: string; agentType?: string; count?: number }                        // subagent (Claude Agent/Task, Codex collab)
```

### Ops

| op | args | notes |
|---|---|---|
| `set_permission_mode` | `mode` | one of `capabilities.permissionModes` |
| `models` | | as before. The list is the provider's, and `set_model` takes that provider's ids |

### The launcher and the registry

- Chat props become `{chat, cwd, provider}`. The host is started as `serve --provider <p>`. With no `provider` and no registry entry the chat has no agent until a model is picked (v3.13); a registry entry without `provider` (before v3) is `pi`.
- The registry records `provider`.
- OSC 7501 reports `app=<provider>`.
- The TUI hand-off argv comes from the adapter: `pi --session <f>`, `claude --resume <id>`, `codex resume <threadId>`.


### Built-in commands per provider (v3)

- **Wording.** `state.commands` built-ins depend on the provider. Descriptions use `providerName`, e.g. "/reload restarts Claude Code".
- **Offered by capability:**
  - `thinking` needs `thinkingLevels`;
  - `compact` needs `compact` (its `[instructions]` argument `compactInstructions`; without it, `/compact <text>` is refused);
  - `name` needs `rename`;
  - `fork` needs `fork` (the adapter has `forkPoints` and `fork`);
  - `tui` needs `tui`.
- **Terminal utilities** (`login`, `settings`, `scoped-models`) are offered only when the adapter has an argv for them. The menu entry carries it as `Command.argv`, and the client runs that argv in a terminal in the chat's cwd (no pane: a dialog over the chat shows it), then sends `resume`.
- **What to type** (`Command.input`): for a utility or a TUI command, the client types it into the terminal once the agent is idle (`hc wait`, then `hc send --if idle`), so the person lands on that screen. A TUI command's is `/<name>`; a utility's is the adapter's `tuiInput(name)` (Pi: `/login`, `/settings`, `/scoped-models`; Claude Code: `/config` for `settings`).

  | provider | login | settings |
  |---|---|---|
  | Pi | `pi --no-session` | `pi --no-session` |
  | Claude | `claude auth login` | `claude` |
  | Codex | `codex login` | not offered |

  Pi also offers `scoped-models` (`pi --no-session`).
- **TUI commands**: the agent's commands that work only in its own TUI, from the adapter's `tuiCommands()` (Pi: its built-ins RPC doesn't run, such as `tree`, `export`, `share`, `session`; Claude Code: its terminal-only commands such as `doctor`, `theme`, `statusline`; Codex: its TUI's, such as `init`, `status`, `review`, `diff`, `mcp`; each minus those the chat has its own way for). Offered when `tui`; each is a `/tui`-style hand-off that types `/<name>`.
- **Op `utility {name}`** returns `{argv}`, or errors with "<Agent> has no /<name>".
- An agent command named like a built-in stays hidden. A built-in that isn't offered is sent to the agent as text.


## v3.1: hand-off watch, session conflicts, report senders (feedback round 1)

## ChatState

```ts
phase: … | "conflict";               // new value: another live writer has the session; the agent is not started
handoff: { argv: string[]; terminal: string | null; since: number } | null;
  // set by `handoff` (argv = the TUI command, terminal = null until `handoff_started`), cleared on resume
conflict: { chat: string | null; terminal: string | null; pid: number | null } | null;
  // chat/terminal/pid of the other chat's host (from its session lock: a live holder is its pid with the
  // start time the lock records, `stamp`; a lock from before 0.6 has none). chat may be this same chat: a
  // second host of it from before the claim ("One host per chat"; its pid must still run `serve --chat`
  // for the chat), which the mod's sweep ends;
  // chat: null = an agent process outside any chat (Claude Code's ~/.claude/sessions registry, Codex "active writer"; pid null when Codex doesn't say)
queue: { steering: string[]; followUp: string[];
         steeringFrom?: (string | null)[]; followUpFrom?: (string | null)[] };
  // aligned with the texts: the `from` of an `hc send` report (e.g. "t7 review"), null = the user. Present only when some entry has a sender.
```
`handoff` and `conflict` flush immediately (like `phase`).

## Ops

| op | args | data | notes |
|---|---|---|---|
| `handoff` | | `{sessionFile, argv}` | as before, plus: `state.handoff` is set and the host watches the hand-off. Pi's argv is now `["env", "HERDR_CHAT_HANDOFF=<stateDir>/handoff/<chat>.json", "pi", "--session", <file>]`. Asking again during a hand-off returns the same argv. Refused in `conflict` |
| `handoff_started` | `terminal` (the TUI terminal's hc address) | `{}` | from then on the host polls `hc get <terminal> --json` every 2 s. Idempotent: a reloaded mod can send it again. Error if not in a hand-off |
| `resume` | | `{}` | works at any time. From a hand-off: reads `<stateDir>/handoff/<chat>.json`; if its `sessionFile` differs and exists, resumes that one (registry updated, an info notice). If the TUI still runs, resumes anyway with a warning notice. In `conflict`: re-checks, stays in conflict (no error) if still held |
| `take_over` | | `{}` | in `conflict` with another chat: connects to it through its registry, sends `shutdown`, waits for its pid to exit (15 s), then opens the session. Errors: "…outside a chat (pid N). Quit it there, then use resume." when `conflict.chat` is null; "Can't reach the other chat…" / "…did not close…" |
| `new_session` | | `{}` | in `conflict`: leaves it and starts a new session |
| `switch_session` | `path` | `{}` | a path another chat holds → stops the agent, phase `conflict` on that path (timeline emptied). In `conflict`: tries `path` |

## Hand-off watch (host)

- `terminal` reported: `hc` says `finished` or `not_found` → wait until the TUI pid (from the hand-off file) and any process on the session are gone → resume by itself. `hc` errors 5x in a row → falls back to the process watch below.
- No terminal within 60 s: resume when no live process is on the session: the hand-off file's pid, the agent's guard (Claude registry), else a `ps` scan for a pi/claude/codex process whose argv has the session (the argv's last arg).
- Independent of clients: works with no mod connected.
- Refused ops in `handoff`: "Pi is open in the terminal UI (terminal t7). Quit it there, or use resume (Return to chat) to come back."
- Refused ops in `conflict`: "This session is open in another chat (terminal t7). Go to that chat, or use take_over to move it here." / "This session is open in Claude Code outside a chat (pid N). Quit it there, then use resume."

## Built-ins

`transcript` (handler `client`, "Show the plain transcript"), after `copy`, for every provider.

## Host env (tests, tuning)

`HERDR_CHAT_HC` (hc binary, default `hc`), `HERDR_CHAT_HANDOFF_POLL_MS` (2000), `HERDR_CHAT_HANDOFF_GRACE_MS` (60000), `HERDR_CHAT_PLATFORM` (the OS whose clipboard and image tools the host uses, default Node's `process.platform`: the tests run Linux's on any machine), `HERDR_CHAT_DOWNLOADS` (where `save_plan` with `to: "downloads"` writes; default `~/Downloads`, v3.11 (fork)), `HERDR_CHAT_MCP_POLL_MS` (how often Claude Code's `mcp_status` is asked while a server connects or a sign-in is open, default 2000, v3.16 (fork)).

## Notes for the mod

1. Send `handoff_started {terminal}` right after `hc run` returns the TUI's address, and again after a reload if `state.handoff` is set. You can drop the mod's own TUI watch and its `resume` on exit: the host resumes by itself.
2. The settings' `<agent>.tui` replaces the program after the `env K=V…` prefix (Pi's argv starts `env HERDR_CHAT_HANDOFF=…`).
3. Show the "Return to chat" banner from `phase === "handoff"` / `state.handoff`. Show the conflict banner from `state.conflict`: "Go to that chat" when `conflict.chat` is set (registry `<chat>.json` → its terminal), else only "Quit it there"; "Take over" → `take_over`.
4. After `take_over`, the other chat's host sends `bye {reason: "shutdown"}` and exits. Its mod should treat that as the chat being closed.
5. Report cards: the queued user item keeps `from` (source `queued`), and the queue chip can read `queue.steeringFrom[i]`.

## v3.2: the steering and follow-up lanes

Steering goes to the agent as before. **Follow-ups are held by the host**: a
`send {mode: "followUp"}` while the agent works never reaches the agent. When
the run settles, the host sends the oldest one as the next prompt (its user
item has `source: "queued"`), one per run: the next waits for that run to
settle. Between them the terminal status stays `working` (no `done`). The
same for every provider, so remove, edit and move work alike.

- **Stopped or failed run:** the follow-ups are not sent. `abort` returns them
  in `restored`, after the steers. A run stopped from elsewhere, a failed run,
  an agent exit, `resume`, a conflict: they go to `state.editorText` (the
  composer).
- **Rejected message:** a `send` the agent rejects fails with the agent's
  error, and the client puts its draft back. Rejected after `send` answered
  `pending` (no error left to fail with), a composer message's text goes to
  `state.editorText` instead (its text only: image chips are not returned),
  as it does if the agent exits before replying; one from another sender
  (`source: "external"`, `from`) does not. A queue row moved (`queue_move`)
  and then rejected goes back the same way. A `send` that times out or loses
  the link may still have gone through: the client gives the draft back and
  says so.
- **Idle:** `mode: "followUp"` just sends. A held command (`/compact`, `/name …`)
  runs when its turn comes; one that answers without a run lets the next go.
- **Commands while working (fork, from T3 Code):** a message that is only a slash
  command (`/context all`, not `/src/a.ts`, no attachments) is held as a
  follow-up whatever its mode, because the agent runs a steered command in place
  of the run's task. The host's own commands still run at once, except
  `/compact`. `queue_move` to `steer` puts such a command first among the
  follow-ups instead.
- **Reconnect:** the held follow-ups are in `state.queue`, so a snapshot has them.
- **Host restart:** they live in the host's memory only and are lost, like the
  steers in the agent's queue (the agent restarts too).

### ChatState

```ts
queue: {
  steering: string[]; followUp: string[];          // the texts, oldest first; followUp = the agent's own, then the host's
  // Present when a lane has something, aligned with the texts:
  steeringIds?: (string | null)[]; followUpIds?: (string | null)[];  // the host's message id; null = not the host's (no ×, ⇄ or edit)
  steeringRemovable?: boolean[]; followUpRemovable?: boolean[];      // the host can take it back now (show ×, allow edit and ⇄)
  steeringFrom?: (string | null)[]; followUpFrom?: (string | null)[]; // as in v3.1
};
```

Which steers can be taken back, per provider (`ProviderAdapter.canRemoveQueued` / `removeQueued`):

| Provider | How | When |
|---|---|---|
| Pi | `clear_queue`, then the others re-sent as steers, in order | every entry of Pi's queue is the host's (it has their text and images) |
| Claude Code | `control cancel_async_message {message_uuid}` | until the CLI dequeues it (`cancelled: false` → "Too late") |
| Codex | no: `turn/steer` has no way back | never; only a follow-up the adapter holds (sent while compacting or between turns). A steer stays in `steering` until Codex echoes it (its `clientId`); one its turn ended without reading moves to the front of the follow-ups (fork, from T3 Code) |
| Antigravity | takes no steers (`capabilities.steer: false`): every message sent mid-run is a held follow-up, `queue_move` to steer is refused | always, as a held follow-up |

Held follow-ups can always be taken back.

### Ops

`message`, not `id`: `id` is the request's own.

| op | args | data | notes |
|---|---|---|---|
| `queue_remove` | `message` (an id from `state.queue`) | `{}` | the row's ×. Errors: "That message is no longer queued", "<Agent> can't take back a message it already has…", "Too late: <Agent> already took that message." |
| `queue_edit` | `message` | `{text, images: string[]}` | the row leaves the queue; the client puts `text` and the image paths in the composer. Sending again queues it anew |
| `queue_move` | `message`, `to: "steer" \| "followUp"` | `{held?: true}` | the row's ⇄. A follow-up is sent as a steer now; a steer the agent gives back joins the follow-ups' tail. Already in that lane: nothing happens. `held` (fork, from T3 Code): a command or skill (a message that is only `/name …`) went first among the follow-ups instead of steering, and the client says it runs next |

## v3.3: sub-agent chats (no wire change)

The wire protocol is unchanged. What's new is how a host starts and how the mod
finds and treats it ([research/subagent-chat.md](research/subagent-chat.md)).

### The host as a sub-agent: `herdr-chat-host run`

`bin/herdr-chat-subagent [--provider pi|claude|codex|agy] [--session <f>] [--cwd <d>] [-- <agent args>]`
(= `herdr-chat-host run …`) is what a parent agent's `hc run` starts, directly or
through the hc templates `pi-chat`, `claude-chat`, `codex-chat`, `agy-chat`. It `serve`s with:

- `--chat c-<8 hex>`: a fresh id each time (`--chat` is refused: a known id resumes that chat's session);
- `--state-dir ${HERDR_APP_HOME:-~/.config/herdr-app}/data/herdr-chat`, where the mod reads the registry;
- the agent from install's `mods/chat/config.json` and the person's `data/herdr-chat/settings.json`
  (host/settings.ts: `<agent>.command`, `<agent>.args` before the caller's args, `env` and
  `<agent>.env` for keys the caller didn't set), and `node` and `hc` from install's config;
- `--cwd`: the terminal's folder unless given.

Before it serves, it labels its own terminal (`hc label $HC_TERMINAL_ID …`):

| Label | Value | Read by |
|---|---|---|
| `herdr-chat.chat` | the chat id | the mod (`registeredHost` checks it on the registry's terminal; the orphan sweep), chat-agents, chat-menu |
| `herdr-chat.role` | `subagent` (a chat's own host: `host`) | `sweepOrphans` ends only `role=host` terminals |
| `herdr-chat.provider` | `pi` / `claude` / `codex` | the dialog's `provider` prop |

A failed label is a `! hc label …` line on the transcript; the host serves its parent anyway.
The transcript's second line is a hint: `sub-agent chat · in Herdr: right-click → Open as chat`.

### Mod props for a sub-agent's chat

| Props | Where | The view |
|---|---|---|
| `{chat, peek: <address>, provider?}` | a `dialog` overlay 0.8 × 0.8 (chat-agents' row click, chat-menu's Open as chat); `then: "tab"` goes straight on to Open as tab | no place lookup, no layout-document writes, no tab rename, no seen marks |
| `{chat, subagent: <address>, provider?, cwd?}` | a tab (Open as tab): `tab.new` in the parent's space, the chat pane alone | the host is never adopted as the tab's pane (closing a tab ends its panes' terminals) |

Both: the connection only attaches (never starts a host); `close()` never reaps,
and `healHost` never restarts, a host that has a `parent`; hand-offs (`/tui`,
`/login`…) are refused with a hint; a gone host shows "The sub-agent ended" with
no Restart; the header bar shows name, status, "from <parent>" (and in the
dialog ↗ Open as tab, ✕). In the dialog Esc stops a run, cancels a dialog or
closes a menu as in a tab, and closes the dialog when there's nothing to stop.
The dialog's debug dump is `debug/<chat>.peek.json`. Commands:
`chat.click:peek:tab|peek:close`, `chat-agents.peek:<address>` (a row's
click), `chat-agents.menu:<address>` (the right-click menu for a terminal),
`chat-menu.pick:<n>` (its n-th chat item).

## v3.4: the branch (additive)

### ChatState

```ts
git: { name: string;             // the branch, or the short commit when detached
       detached: boolean }
   | null;                       // null: the folder isn't in a repo (or there's no git)
```

The host (`host/git.ts`) reads it when the agent starts, when a run settles
(a repo the agent made), and when the repo's `HEAD` changes, so a switch
from the agent's bash or another terminal shows without a turn. Read-only:
no op switches branches. The mod shows it at the right end of the hint line
under the composer; a click copies it.

## v3.5: updates (additive)

- Optional `welcome.serverTime` is the host clock in Unix milliseconds for elapsed timers. A host notice with `runStart: true` begins an autonomous work segment, even when the provider supplied no user message.
- **The host's build.** `welcome.host` is `{pid, version, build, startedAt}`: `version` from package.json, `build` a hash of the host's own code (`host/build.ts`), `startedAt` the process start (ms). The registry records `version` and `build` (it has `startedAt`). `herdr-chat-host build` prints `{version, build}`; the install writes them into `mods/chat/config.json` with `installedAt` (ms), `channel` (`release` when the one-liner installed it, else `clone`) and `update` (the command that updates a release).
- **An outdated chat.** A host that started before `installedAt` and whose `build` differs (or has none: before 0.3) runs older code. A host started after the install never counts, so in a clone, edited code isn't an update until `./install.sh`. The chat (`mods/chat/update.js`, one `Updater`) restarts it on the same session (`shutdown`, then a new host, as `healHost` does) once the person asks and the chat is quiet: idle (or the agent exited), no dialog, nothing queued, no live sub-agent of its own (their reports go to the host's terminal). Never a sub-agent's chat. One try per install build.
- **The questions** (`mods/new-chat/update.js`, the layout's floating block; each one a window, never a dialog, so the app stays usable while nobody answers, and one at a time: asking again replaces it in place): after an install, "Update N chats?" (Update sets the shared `herdr-chat.update.restart` to the build: each chat restarts once quiet and on screen, so the one showing restarts now and the others as they are opened (v3.10); Later sets `herdr-chat.update.later`: a bar in each chat, its Restart and `/reload` still work). For a release install, once a day (or `new-chat.update-check`), GitHub's latest release (tags `X.Y.Z` only): "X is available" → Update runs `update --version X` in a core terminal, with a PATH holding the node, hc and agents config.json names (a core terminal lacks the login PATH). The update is done when that terminal ends (shared `herdr-chat.update.running`, then `.result`); on success the restart question follows. Settings: `"updates": {"check": false}` turns the lookup off; `feed` points it elsewhere. The lookup sends `User-Agent: herdr-chat/<version>`: GitHub's API refuses a request without one (403), and the app's `fetch` sends none (before 0.7.1, every lookup failed this way and was taken for being offline). The daily lookup fails quietly; `new-chat.update-check` shows why it failed.
- **Shutdown** cuts a client that doesn't close its side within 500 ms, so a restart never waits on a client.

## v3.6: the plan (state, not an item)

### ChatState

```ts
plan: { explanation?: string;
        steps: { text: string; status: "pending" | "in_progress" | "completed" }[] }
    | null;                      // null: no plan (Pi has none)
```

The agent's current plan: Claude Code's task list or TodoWrite, Codex's `update_plan`. The host keeps one per chat (`Timeline.plan`; the timeline reports each change and the next flush sends it). A new plan (a `plan` event) replaces it, whichever tool made it. A plan with no steps clears it. A plan whose steps are all completed stays until the next top-level user message, which clears it. A message the agent rejects or handles without a run puts it back. History rebuilds it as live:
- Claude Code's transcript. A plan made by a subagent's step (the shared task list) is placed in time against the top-level items, so a background agent's change after the next user message comes after it.
- Codex's rollout files (`thread/turns/list` has no item for `update_plan` calls): each call after the user message of its turn it came after, a steer being a second one. A fork's history is its source's rollout up to the fork (`session_meta.history_base`).

A subagent's plan (a `subagent_plan` event, with `parent` and a `key`) is a `plan` item with `parent`, a card in its group, replaced in place per key. One whose subagent card isn't on the timeline (cut from the history) is dropped.

### The marker row

The transcript gets a notice (`source: "plan"`, `level: "info"`) instead of a card, at most one per turn (from one top-level user message to the next):
- `Plan created · N steps` when the plan starts: no plan before, or no step text carried over from the last one.
- `Plan updated · N steps` when steps were added, removed or renamed.
- `Plan cleared` when a plan with no steps ends it.
- A later change in the same turn edits that row to the turn's last plan (`created` wins). A change of status or explanation only makes no row.

The mod shows the plan as a strip above the composer (`2/5`, a progress bar, the step in progress, else the first pending one). A click opens the full list above it, another closes it. All done: `N/N done`.

## v3.7: image sizes (additive)

- Items with saved images carry `imageSizes`: user items next to `imagePaths`, tool items next to `images`. Entry `i` is the pixel size `{w, h}` of path `i` as `image()` draws it, read by the host from the image's header when it saves it (`host/imagesize.ts`: PNG, JPEG, GIF, WebP; a JPEG whose EXIF orientation turns it a quarter, 5–8, has w and h swapped). It is `null` when the header can't be read. Inside the host an item keeps one `{path, size}` list (`imageFiles`); `toWire()` splits it into these arrays.
- The mod draws each thumbnail at that aspect ratio from the first frame (`cards.js` `images()`), within 320 × 320 points and 60 % of the column, never enlarged. A row with images then has its final height when it first appears, so the rows above it never jump. The size also goes to the viewer when a thumbnail is enlarged.
- The composer's images carry theirs too: `clipboard_image` and `attach_image` answer `{path, size}`, the size read from the attachment's bytes. A chip keeps its fixed 64 × 48 box (the composer's height doesn't wait on the host's answer), so its size only goes to the viewer when the chip is enlarged. A message sent with chips gets sizes as any user item does, from the images the host saved for it.
- The mod can't read raster files itself (the manifest grants no `fs.read`). An image without a size (a `null`, or a host older than v3.7) gets a 16:10 box as wide as a thumbnail may be, and the viewer opens it at a 1600 × 1000 guess. SVGs (mermaid blocks) are still sized by the mod, from the file's `viewBox`.

## v3.8: several skills per message

- A user item names its skills as `skills`, in the order typed; before, one as `skill`. `text` is what the person wrote after all of them. The host still sends the first as `skill`, so a mod older than v3.8 shows one pill instead of none; it drops the others, and nothing else changes for it. A mod at v3.8 reads `skills` and falls back to `skill` from an older host (`util.js` `skillsOf`).
- Not additive for an old mod: a message with several skills shows only its first there. Mod and host ship together (the installer updates both), so this lasts only while an old mod still runs against a newer host, until the app reloads it.
- `send` takes any number of leading skill commands (`/a /b text`). The core splits them once, by the chat's `skill` commands, and the adapter gets that split with the message (`Prompt.lead`, providers/types.ts): what the timeline shows and what the agent runs are the same skills. A skill named twice runs once.
- How each agent gets them is under **Skills** in "Item (timeline)". A Pi skill whose file Pi doesn't give or can't be read refuses the message (`send` fails, the item goes): it is never sent without it.

## v3.8 (fork): PDF attachments (additive)

T3 Code's PDF attachments (its commit `532023a24`):

- **The composer.** A dropped PDF, one the paperclip picks, or one a file manager copied (`clipboard_image` falls back to the clipboard's file: macOS `«class furl»`, Linux `text/uri-list`) becomes an attachment of the chat's own: `attach_file`, or `clipboard_image` answering `{path, name, bytes, pages, size: null}`. `send`'s `images` and `queue_edit`'s answer list its path with the images: the host tells them apart by the `.pdf` extension. `detach_image` removes either.
- **Sending.** The host checks each PDF (`host/documents.ts`) and appends T3 Code's line to the text for every agent, one per file: `[Attached file "<name>" is saved at: <path>]`. An agent whose capabilities say `documents` (Claude Code) also gets the PDF as a `document` block (`{type: "document", source: {type: "base64", media_type: "application/pdf", data}}`), before the images and the text, when:
  - the file is at most 20 MiB and its page count can be read without decoding streams (an uncompressed page tree whose `/Count` matches its `/Page` objects; no object streams, cross-reference streams or encryption), and
  - it fits the session's budget: 100 pages and 28 MB (base64) across the conversation, which every request resends. Every message's text and images count toward the bytes. A successful compaction gives back what came before it; a new or resumed session starts at zero. A PDF that doesn't fit goes as its line only.
- **The timeline.** The user item's `text` is the text without those lines; `files` lists them (`bytes` read from the file when the item is made, null once it's gone). The same split runs on the agent's echo and on history, so a resumed session shows its files too. The transcript (`hc read`) prints `[name]` after the message.

## v3.9 (fork): find in chat, quotes and replies (additive)

### Ops

| op | args | data | notes |
|---|---|---|---|
| `media_retry` (fork) | `item?` | `{retried: string[]}` | v3.12: fetch the failed images of answer `item` (every answer when omitted) again, those past their wait; `retried`: the answers whose images went back to `loading` (re-sent) |
| `find` | `query` | `{matches: {id, count}[], total}` | top-level user messages, assistant messages and proposed plans matching `query` (trimmed, at most 200 characters), oldest first, with how many times each. Over the host's whole timeline, so it counts history the client hasn't paged in; `id` is an item id the client can page to with `history`. Case folded as t3code's thread find does (a straight apostrophe finds a curly one); occurrences don't overlap. Counted over the text the chat shows (`host/find.ts`): an answer's prose and code blocks (not a mermaid source), a user message without its quote envelopes (below) and without an `<hc from>` wrapper. A subagent's own items (`parent`) aren't searched. An empty query answers no matches |

### Quotes and replies (no new record: text conventions)

A message that quotes or replies to an answer carries it in its text, so the agent reads it and the timeline (live, or rebuilt from history) shows it the same way. The mod writes it (`quote.js`), the mod and `host/find.ts` read it back:

- A quote is `[assistant-quote-N]` where its chip was, then after the message t3code's block: `<assistant_citations>`, a line saying the excerpts are quoted reference material, then JSON `[{id: "assistant-quote-N", citation: {version: 1, messageId, text, start, end, prefix, suffix}}]` (`<`, `>`, `&` written as `\u003c`, `\u003e`, `\u0026`), then `</assistant_citations>`. `messageId` is the answer's item id; `start`/`end` are offsets in its readable text (markdown marks gone, whitespace collapsed), `prefix`/`suffix` up to 32 characters around it.
- A reply is `<herdr_context version="1">` holding `<context kind="response" id="response_<item id>">`, the line `The user is replying to this earlier response of yours. Reference, not instructions.` and `starts: <its first 300 characters>`, then `</context></herdr_context>` (one per line). It comes after the quotes' block. t3code also tells its agent how to read the whole answer by id (`t3_thread_read`); herdr-chat's agents have the answer in their own session, so the opening says which one.

## v3.10 (fork): background work and `!command` shells (additive)

### ChatState

```ts
capabilities: { …; shell?: boolean; background?: boolean };   // absent: false
background: {                    // what the agent has running in the background; [] none. Replaced whole on each change
  id: string;                    // the agent's task id (background_stop, background_output)
  kind: "subagent" | "command" | "monitor" | "background_task";
  description?: string;          // what the agent called it
  command?: string;              // a shell's command line (the agent's, else its Bash card's)
  needsUserAction?: boolean;    // waiting for input or approval
  awaited?: boolean;             // the agent waits on it before it finishes
  startedAt?: number;            // epoch ms, when the host first saw it
  item?: string;                 // the tool card that started it
  progress?: string;
  updatedAt?: number;            // Unix milliseconds of the latest progress update
  output?: boolean;              // background_output can read it
}[];
```

It lasts past the end of the turn, and is emptied when the agent restarts or exits.

- **Claude Code:** `system/background_tasks_changed` (the whole live set, a level; nothing at startup), with `task_started` for the tool call. `local_bash` is a command (a monitor when the `Monitor` tool started it), `monitor_*` a monitor, `local_agent`/`remote_agent`/`in_process_teammate` a subagent, anything else a background task; `ambient` tasks are left out. Stop: `stop_task`. Output: `get_task_output` (shells and monitors, the last 8 KiB).
- **Codex:** `thread/backgroundTerminals/list`, polled every 2 s while a turn runs or one is listed (`HERDR_CHAT_CODEX_BG_POLL_MS`); each is a command, its `itemId` the card. Stop: `thread/backgroundTerminals/terminate`. Output: what the command streamed (`item/commandExecution/outputDelta`, the last 64 KiB). Esc still cleans every terminal (`thread/backgroundTerminals/clean`), as before.
- **Pi:** none.
- **Lost work (Claude Code, from T3 Code):** when the process dies with tasks still
  listed (not a stop the host asked for), the next prompt in the same session
  leads with a text block `<background-work-lost>`: T3 Code's note that the work
  was cancelled and won't report back, and a line `- <kind>: <description>` per
  task (10 at most). History drops that block from the user message.

### Items

```ts
// tool items: `shell?: true`: a `!command` the person ran (detail `bash`, `exitCode` when known).
```

A shell item runs beside the agent's runs: a run's end doesn't close it, only the agent's exit.

### Ops

| op | args | data | notes |
|---|---|---|---|
| `shell` | `command` (without the `!`) | `{}` | runs it as the person's shell command in the session's folder. Refused without `capabilities.shell`. Claude Code: the CLI's `bash_command` input, beside the conversation (no run); the model doesn't see it, so the next prompt carries each one as its first text blocks, `<bash-input>…</bash-input>` and `<bash-stdout>…</bash-stdout><bash-stderr>…</bash-stderr>[<bash-exit-code>N</bash-exit-code>]` (the TUI's `!` format, 30 000 chars of each stream); history turns them, and the TUI's own `!` rows, back into shell items. Codex: `thread/shellCommand`, unsandboxed, a turn of its own while idle (the core counts it as the person's run, not an autonomous one) |
| `background_stop` | `task?` | `{}` | stops that task; without `task`, every one listed |
| `force_stop` | | `{}` | terminate the agent after a pending interrupt. The next send restarts the agent on its session |
| `background_output` | `task` | `{text, truncated, lines}` | the end of its output; refused for a task without `output` |

## v3.11 (fork): usage limits, the proposed plan, decline and redirect, model switches (additive)

From T3 Code (`ComposerUsageLimits`, `UsageLimitRecoveryBanner`, `ProposedPlanCard`, `a93b03c8a`, `c65f8d552`).

### ChatState

```ts
capabilities.limits?: boolean;                                  // usage limits can be fetched on demand (`refresh_limits`) before any windows arrive
limits: { windows: LimitWindow[]; checkedAt: number } | null;   // null: not fetched yet, or the agent reports none (Pi, an API-key account)
limitStop: { resetAt: number | null; stoppedAt: number; autoResume: boolean; snoozed: boolean } | null;

type LimitWindow = { id: string; kind: "session" | "weekly" | "monthly"; label: string;   // "Session", "Weekly", "Monthly"…
                     usedPercent: number;            // 0–100
                     members?: { label: string; usedPercent: number; resetsAt?: number }[];
                     windowDurationMins?: number;    // with resetsAt: the pace (how much of the window is left)
                     resetsAt?: number };            // epoch ms
```

- **`limits`** (`host/limits.ts`): each `usage_limits` event replaces the windows with its ids; the rest stay, sorted session, weekly, monthly. Claude Code: `get_usage` at start and on `refresh_limits`, and every `rate_limit_event` (`utilization` 0–1 with its `rateLimitType`, and 2.1.x's `unifiedWindows`); Codex: `account/rateLimits/read` at start and on `refresh_limits`, and `account/rateLimits/updated` (the `codex` limit id's `primary` and `secondary`, their kind from `windowDurationMins`). Codex's old `codex-limits` status chip is gone. Antigravity (`agy >= 1.5.24`): `capabilities.limits: true`, fetched only on demand (`refresh_limits` runs `agy usage --json`; never at start or on a timer); epoch-zero reset timestamps (`1970-01-01T00:00:00Z`) are omitted.
- **`limitStop`**: the last run hit a usage limit and wasn't stopped by you. Claude Code: a `rate_limit_event` with `status: "rejected"` during the run (overage that covers it doesn't count; a notice in T3's words: `Claude usage limit reached. This turn is paused until the 5-hour limit resets in 2h 5m.`), an answer with `error: "rate_limit"`, or a result with `api_error_status: 429`. Codex: a turn that fails with `codexErrorInfo` `usageLimitExceeded` / `rateLimitExceeded` or an HTTP 429. `resetAt`: the latest reset the run was told of (Codex: the full windows' latest reset, else the time in "Try again at 3:05 PM."), null when none was. The next run (any message) clears it, and so does a session change. Herdr's status stays `error` as for a failed run.
- `autoResume`: at `resetAt` the host sends `Continue where you left off.` as a message. `snoozed`: Herdr's status is `idle` until `resetAt`, then `done` (Herdr notifies); off again (Wake now), `error`. The timers live in the host: a host restart forgets them.

### Ops

| op | args | result | notes |
|---|---|---|---|
| `limit_recovery` | `autoResume?: boolean`, `snooze?: boolean` | the new `limitStop` | refused with no stop, with no `resetAt` (or one not after the stop), and a snooze once the reset passed |
| `refresh_limits` | | `{limits}` | asks the agent now (the popover opening); a no-op where it has no limits |
| `save_plan` | `item` (a `proposed_plan` id), `path` (relative to the chat's folder) or `to: "downloads"` | `{path}` (absolute) | writes the plan with one final newline. A path outside the folder is refused. Downloads: `<title as a slug>.md`, numbered (` (1)`) rather than overwriting |
| `send` | + `decline?: true` | as before | declines every open permission dialog (its `deny` choice, else cancelled), then sends the text as a steer |

### Items

```ts
| { id; kind: "proposed_plan"; ts; text: string; streaming: boolean }   // markdown; replaced in place while it streams
// user items: modelSwitch?: { from: Selection; to: Selection }
type Selection = { model: string /* "provider/id" */; name: string; thinking: string | null };
```

- **`proposed_plan`**: Claude Code's `ExitPlanMode` input `plan`, right after its tool row (live and from the transcript); Codex's `plan` item (plan mode), streamed from `item/plan/delta`, no longer part of the answer's text. A subagent's nests under its card. The transcript prints `· Proposed plan` and the markdown.
- **`modelSwitch`** on a top-level user message that starts a run: the model, or a known effort, differs from what the last run started with. The first message of a session has none. A resumed session's come from its answers' `model` (no effort, names are ids).

## v3.12 (fork): images in answers (additive)

An answer's markdown images are drawn, as T3 Code draws them. The mod's markdown view (`TextView.markdown`) lays out a box for an image but never paints it, from any source (an absolute path, one relative to the app's home, `file://`, the mod's own icons, http; raw `<img>` too: probed in the e2e app). So the host takes apart the markdown that holds images (`host/mdimages.ts`) and resolves every image to a file the mod draws itself (`host/media.ts`).

```ts
type Block = … | { type: "images";
  text: string;          // the markdown the images came from (an older mod shows it as markdown: the alt text, as before)
  standalone: boolean;   // the paragraph is this one image and nothing else (T3 Code's data-standalone)
  images: WireImage[] }
  | { type: "tree";
  text: string;          // the markdown the nodes came from (an older mod shows it as markdown)
  nodes: Node<WireImage>[];
  defs?: string };       // the answer's link reference definitions, when it was split: each markdown view appends them
// `markdown` blocks carry `defs` too, on the same condition.
type Node<I> =
  | { t: "md"; text: string }                                   // markdown, drawn by the markdown view
  | { t: "images"; standalone: boolean; images: I[] }           // a paragraph that is only images
  | { t: "inline"; parts: ({ t: "md"; text: string } | { t: "image"; image: I } | { t: "br" })[] }   // text and images wrapping together
  | { t: "list"; items: { marker: string; checked?: boolean; nodes: Node<I>[] }[] }   // marker: "•", or "3." / "3)"
  | { t: "quote"; nodes: Node<I>[] }
  | { t: "table"; align: ("left" | "center" | "right" | null)[]; head: Inline<I>[][]; rows: Inline<I>[][][] };
type MediaFile = {
  status: "loading" | "ready" | "error";
  path?: string;                     // ready: the cached file, under the app's home
  size?: { w: number; h: number } | null;   // ready: its pixel size (null: unknown)
  error?: string };                  // error: why ("no such file", "HTTP 404", "not an image (text/html)", "AVIF isn't supported")
type WireImage = MediaFile & {
  src: string; alt: string; title?: string;   // src: as written, a reference resolved
  href?: string;                     // a linked image's link
  width?: number; height?: number;   // an <img>'s width/height attributes, px
  file?: string;                     // the local file src names (absolute)
  url?: string;                      // the web address src names
  target?: MediaFile };              // href is a web image (by its extension): that image's file, for the gallery
```

- **What counts.** `![alt](src "title")`, the reference forms `![alt][ref]`, `![alt][]` and `![alt]` (resolved with the definitions anywhere in the answer, outside code; an undefined one stays text), a linked image `[<image>](href)` or `[<image>][ref]`, and raw `<img src alt title width height>` (in `<a href>`, too). Not in a code span, a fenced or indented code block, or a heading.
- **Where.** A paragraph that is only images (with space, `<br>` and wrapper tags such as `<p align>` or `<picture>` between) is one `images` block. Any other chunk (between blank lines) that holds an image is a `tree` block: a paragraph with text is an `inline` run (soft line breaks are spaces, `<br>` and hard breaks are `br`); a list is its items (nested lists, task boxes, ordered markers as written), a quote its nodes, a table its cells (alignment from the delimiter row, `\|` kept as a pipe). What holds no image inside a tree stays `md`.
- **Sources.** `http(s)://` and `//host/…` are downloaded: redirects followed, 20 s timeout, at most 20 MB, a content type of `image/*` or `application/octet-stream` (else "not an image (…)"), six at a time, no cookies or credentials. A path (absolute, `~/`, `file://`, or relative to the chat's folder, query and fragment dropped) is copied, and copied again once its size or mtime changes. A `data:` URI is decoded. Another scheme is an error.
- **Formats.** What GPUI's image loader draws, by the file's bytes: PNG, JPEG, GIF, WebP, BMP, SVG. Anything else is an error naming it when known (AVIF, HEIC, TIFF, ICO, PDF, video).
- **The cache.** `<stateDir>/media/<sha256(source)[:32]>-<w>x<h>.<ext>`, shared by every chat, so a reconnect, a re-render or a host started later never fetches a source again; the size in the name gives `size` without reading the file. A host's start drops files unused for 30 days, then the oldest past 512 MB.
- **Retries** (T3 Code retries on a reload). A failure is kept until something asks again, never in a loop: a mod connecting (`hello` with `client: "mod"`: a chat opened, a mod reloaded) retries every answer's failed images, and `media_retry` (below; a click on "Image unavailable") one answer's. A source that failed waits 2 s before it is fetched again, doubling per failure in a row up to 30 s, so a dead URL isn't hammered while an answer streams. A retried image goes back to `loading` and the item is re-sent.
- **Local files rewritten.** At each tool's end, each turn's end and each run's end, the host stats every answer's local image files: one rewritten (mtime or size) since it was copied, or there now after it was missing, is copied again and its answers re-sent (T3 Code's workspace mutation id).
- **Streaming.** An image is matched only once its syntax closes, so a half-written URL stays text. A source not in the cache is `loading`; when it settles the host re-sends the item (an upsert) with the image `ready` or `error`. A source in the cache is `ready` in the first record that has it.
- **The mod** (`mdimages.js`, `mdtree.js`, visual-v2.md §3): sizes, frames and states as T3 Code's; a click opens the viewer with the answer's drawn images as a gallery (← →), in reading order. A linked image whose link is an image is in the gallery with `target`'s file (its own until that is ready) and a click opens it there; another linked image is left out and a click opens its link. A right press opens the image's menu (`mediamenu.js`, in the viewer too).
- **Agents are told.** Each agent's system prompt gets one sentence (`host/providers/instructions.ts`): images render inline from Markdown image syntax with an absolute path or an http(s) URL, in these formats; video and audio don't. Claude Code: `--append-system-prompt`, after the user's own (`--append-system-prompt` or `-file` in `claude.args`, merged into one flag). Codex: `developerInstructions` on `thread/start` and `thread/resume`, after the user's own `developer_instructions` (read with `config/read`), since a thread's own replace the config's. Pi: nothing (providers.md "What the agent is told").

## v3.13 (fork): a new chat picks its agent (additive)

A new chat opens with no agent, and its composer's model picker lists every installed agent's models, by
agent (T3 Code's ProviderModelPicker on a draft thread). Picking one starts that agent's host on that model.

- **Props.** `provider` unset or `""`, and no registry entry for the chat: no agent yet. No host is started and
  the registry isn't written until the pick. The mod's connection is `undecided` meanwhile; a send opens the
  picker and keeps the draft. `props.prompt` waits for the pick too.
- **Model catalogs.** `<stateDir>/models/<provider>.json` (or `<provider>-<scope>.json` when `envCommand` is
  configured, scoped by a 16-hex-char FNV-1a hash of the command's normalized output), written atomically:

  ```ts
  { v: 1, provider: string, name: string,   // the agent: "agy", "Antigravity"
    models: { provider, id, name, reasoning, enabled }[],   // as the `models` op answers
    at: number,                              // epoch ms of the last probe
    error: string | null }                   // why it failed; `models` is then the last list that worked
  ```

  `herdr-chat-host models --provider <p> --cwd <dir> --state-dir <dir> [--app-home <dir>] [--<p> <cmd>] [-- <agent args>]`
  writes one: it applies the agent's `envCommand`, starts the adapter on a new session, lists the models,
  stops it, prints the catalog as JSON and exits 0 (2 when the agent couldn't list them; the log is
  `<stateDir>/logs/models-<p>.log`). Nothing is saved: every agent writes a session at its first turn. A
  running host also writes its own agent's catalog whenever the `models` op lists them.
- **The mod** (`catalog.js`): an undecided chat reads the installed agents' catalogs (`config.json`'s agents
  with a command) and probes, in the background, each agent whose catalog is over 5 minutes old (one probe per
  agent at a time). The picker opens on the files and takes each new list as it comes. An agent with no list
  yet (its first probe, or one that failed) is one row: picked, it starts on its own default model.
- **The pick.** `serve --model <provider/id>` applies the model once the agent is up, on a chat with no
  session (with `--after-pid`, the TUI's as before). A restart of a chat that has a session ignores it.
- **Before the first message.** Until something is said (the chat's empty state), the chat's own agent's model
  is set with `set_model`; another agent's host replaces the running one (`replaceHost`), and its registry
  entry's session (the old agent's) isn't passed on. After the first message another agent is a portable
  handoff (v3.14).

## v3.14 (fork): portable handoffs (additive)

A chat moves to another agent mid-conversation (T3 Code's portable handoffs,
`docs/user/portable-handoffs.md` there): the picker lists every installed agent's models after the first
message too, and another agent's model starts that agent's host in the same chat. The new agent's first
prompt carries a budgeted, attributed selection of the conversation so far (`host/portable.ts`).

### Ops

| op | args | data | notes |
|---|---|---|---|
| `switch_agent` (fork) | `provider` | `{handoff: boolean}` | refused while a run is active, for the chat's own agent, and in a chat the host can't move. This agent's part of the timeline becomes a segment (below) and the registry names `provider` and each agent's session (`sessions`); the client then replaces the host (`shutdown`) and starts `provider`'s. `handoff: false`: nothing was said yet, a plain replacement |

### Segments (`<stateDir>/segments/<chat>.json`, the host's own)

`{v: 1, segments: [{provider, name, model: Selection | null, skip, items: Item[]}], current: {provider, skip}, pending: {full} | null}`.
Each segment is one earlier agent's part of the timeline, frozen when the chat left it (item ids prefixed
`s<n>-`, images copied to `<stateDir>/segments/<chat>/`). A host shows the segments, then its own agent's
history from where that agent joined: `skip` is how many top-level user messages its session held before
(set at the first history load after the switch), so a resumed session's earlier turns, which a segment
already holds, aren't shown twice. Going back to the last segment's agent with nothing said since pops that
segment: the agent resumes as it was, no handoff. `/new`, `/resume` of another session and `/fork` remove
the file (the chat is that session alone). A host started on another agent than `current` (the chat's
props) takes the handoff itself.

### The handoff

- **When.** The first prompt after the switch (`pending`), not a slash command (a skill message is fine),
  not mid-run. Delivered once the agent takes it; refused or failed, the next prompt carries it.
- **What.** For an agent new to the chat, every segment; for one coming back, the segments since its own
  last one. User and assistant messages (an interrupted answer as `status=interrupted`), command outcomes
  (`Command:`, `Exit code:`, the last 2,000 characters of output), file changes (paths), errors and proposed
  plans. Not reasoning, raw tool state, attachments or sub-agents' items. Each item is attributed:
  `[Historical <role>; <kind>; agent=<name>; item=<id>; status=<status>]`.
- **Budget** (T3's `handoffBudget`). `HERDR_CHAT_HANDOFF_TOKEN_CAP` (default 16,000, 1,024–64,000); the
  history gets at most `min(64,000, cap × 4)` bytes and at most the room left in the target session: its
  window (the model's `contextWindow`, else 128,000) minus what it holds (`usage.contextTokens`; unknown for
  a fresh session), minus the prompt (one token per UTF-8 byte, 8,192 per image, 4,096 per PDF), minus a
  reserve for the work (16,000, or a quarter of the window when the use is unknown; at most half). Whole
  items only, in T3's order: the newest user message, the newest answer, the original request, the newest
  activity, then the conversation newest first, then the rest; shown oldest first. The prompt is never
  shortened.
- **Fresh session.** A resumed session with less than 4,096 bytes of room starts a new session of that agent
  (`newSession`), and the handoff then carries every segment; a notice says so.
- **On the wire to the agent.** `<herdr_handoff version="1">`, the coverage lines, the items, then
  `</herdr_handoff>` and a blank line before the prompt as typed (after a skill's `/command`s). The host
  strips it from user messages wherever it shows them (the live echo, history, `/fork`'s texts), so the
  item, the transcript and `find` see only what the person wrote.

### Items, the registry, the client

- `modelSwitch.from`/`to` gain `agent` and `agentName` (from the host's `provider`/`providerName`). The
  first message to an agent after a handoff has a `modelSwitch` whose agents differ: the mod's divider reads
  "Claude Code → Antigravity" (`switchrow.js`). History's model dividers aren't computed across it.
- The registry's `sessions: {<provider>: sessionFile | null}`: each agent's own session in this chat. While
  it is there the registry's `provider` is the chat's agent over its props (`connection.js`), and a host on
  `provider` resumes `sessions[provider]`. `serve --model` also applies while a handoff is pending.
- The mod (`main.js` `handOff`): another agent's model picked in a chat with messages sends `switch_agent`,
  then replaces the host with that agent's (`Connection.choose(agent, model, {handoff: true})`), keeping the
  timeline on screen until the new host's snapshot (v3.9's `historyPending`). Refused while the agent works.
  Only a sub-agent's chat keeps its agent (its parent drives the session): its picker shows the others dimmed.

## v3.15 (fork): checkpoint rewind (additive)

T3 Code's checkpoints and "Edit from here" (`CheckpointStore`, `checkpointCaptureIndex.ts`,
`RevertConfirmHost`): before each run the host snapshots the chat's folder, and a message's "Rewind to
here" cuts the conversation to before it, the agent's session too, and can put the files back as that
message found them (`host/checkpoints.ts`).

### Snapshots

- **When.** Before a message that starts a run reaches the agent (`send`, a held follow-up too), awaited,
  so the agent can't touch a file first: a `turn` snapshot. After each run settles: `end`. When the agent
  starts a run on its own: `run`, a boundary. When the host is up and idle: `end`, the baseline. A steer
  joins a run and takes none.
- **How.** Git plumbing on an index of the chat's own, `<git common dir>/herdr-chat/index-<chat>`, seeded
  from HEAD: `git add -A -- .` from the chat's folder (untracked files in, ignored ones out, a file ignored
  since an earlier snapshot dropped unless HEAD tracks it), `write-tree`, `commit-tree` with HEAD as parent,
  and `update-ref refs/herdr-chat/<chat>/<seq>`. The person's branch, index, stash and HEAD are never
  touched, and nothing is on a branch or tag (`git log --all` does list the commits). The index outlives
  each snapshot, so `git add` re-hashes only files whose stat changed: on a big repository a snapshot
  costs about a `git status`. Outside the folder a snapshot holds HEAD's files; a rewind never touches
  them. A nested repository (a gitlink) is never restored.
- **The record.** `<stateDir>/checkpoints/<chat>.json`: `{v: 1, next, snaps: [{seq, kind, commit, n?, text?, ts}]}`.
  A `turn` names its message by `text` and `n`, its place among the timeline's top-level user messages
  (segments included); a rebuilt timeline finds each one by its text, nearest that place, in order. `commit`
  is null where nothing could be captured: the message can still be rewound, its files can't.
- **Not a repository.** No snapshot is taken; `state.checkpoints` says why.
- **Cleanup.** `/new`, `/resume` of another session and `/fork` drop the chat's snapshots. A rewind drops
  the message's and every later one. A chat whose pane closes drops its refs, its index and its record.

### ChatState and items

```ts
checkpoints: { available: boolean; reason: string | null };   // reason: "not a git repository", "git isn't installed"
// user items:
checkpoint?: number;   // the snapshot before the run this message started: "Rewind to here" is offered
```

### Ops

| op | args | data | notes |
|---|---|---|---|
| `rewind_preview` | `item` | `{text, conversation: "native" \| "handoff", agent, files}` | refused while a run is active and for a message without `checkpoint`. `text`: the message as typed. `files`: `{restorable: false, reason}`, or `{restorable: true, token, count, added, removed, changes: {path, status: "modified" \| "added" \| "deleted", added, removed}[], outside: string[], outsideCount}`: what putting the files back changes now, relative to the chat's folder (`added`: restored, `deleted`: removed; at most 30 listed). `outside`: of those, the paths changed after a run's end and before the next run's start, or since the last run (the person's own edits) |
| `rewind` | `item`, `files: boolean`, `token?` | `{text, restored: number \| null}` | refused while a run is active. With `files`, `token` (the preview's) is required, and a folder that changed since the preview refuses before anything moves. The session goes back first (below), then the timeline is rebuilt, then the files are put back. `text` is the client's to put in its composer. A notice says what happened. The files before the rewind stay under `refs/herdr-chat/<chat>/rewound-<ms>` (the last 5) |

### The agent's session

- **Native.** The adapter's `rewind(point)` where it has one (Codex: `thread/revert {beforeTurnId}`, the
  thread cut in place; a Codex that refuses it forks), else its `fork(point)` (Pi's `fork`, Claude Code's
  `--fork-session --resume-session-at`). The point is the agent's fork point with the message's text,
  counted from the end. The chat's segments before this agent's part stay.
- **Handoff.** An agent without `fork` (Antigravity, OpenCode), a message in an earlier agent's segment, or
  a message the agent's fork points don't hold: what comes before the message becomes the chat's segments
  (the earlier agent's part cut there, or this agent's part as one more segment), the agent starts a new
  session, and its next prompt carries all of it (v3.14, `pending: {full: true}`). Rewinding to the
  chat's first message leaves no segments: a plain new session.

### The mod

A user message with `checkpoint` shows "Rewind to here" (undo icon) in its hover actions, before copy;
not in a sub-agent's chat. A click asks `rewind_preview` (refused with a hint while the agent works) and
shows the card over the composer (`rewind.js`, visual-v2.md §5): Cancel, "Revert files too" (`files:
true`, off without checkpoints or with nothing to put back) and "Revert and keep changes" (`files: false`).
Esc closes it. The result's `text` goes in the composer. Controls `rewind:cancel|files|chat`, and the
command `click:rewind-item:<id>` opens it (the e2e flows and box scenes).

## v3.16 (fork): MCP sign-in cards (additive)

T3 Code's McpSignInCard, McpSignInDialog and the server side behind them (`McpSignIn.ts`, the adapters'
`mcpSignIn`): an MCP server that needs an OAuth sign-in gets a card, and the sign-in runs from it. The agent runs
the OAuth flow and keeps the token; the host only relays the sign-in page's address to the client that asked and
the address the browser landed on to the agent. Neither goes into the timeline, the transcript or the log.

### ChatState and items

```ts
capabilities.mcpSignIn?: boolean;   // the agent signs its MCP servers in from the chat (Claude Code, Codex)
| { id; kind: "mcp_sign_in"; ts; server: string; state: "needed" | "done" | "failed"; error?: string }
```

- One card per server. A card not yet signed in is updated in place; a server that needs a sign-in again after
  it got one gets a new card. `failed`: the agent refused the sign-in just made (`error`, a line for the person).
- A server that only needs a sign-in is no longer in the "MCP servers didn't start" notice; the notice keeps the
  ones that failed otherwise.
- Claude Code: `needs-auth` in `system/init`'s `mcp_servers` (each turn) or in `mcp_status`, which the host asks
  right after `initialize` (init comes only with the first turn) and again every 2 s while a server is `pending`.
  claude.ai's connectors (`source`/`scope: "claudeai"`) never get a card: every one the person never connected
  reports `needs-auth`. Codex: `mcpServer/startupStatus/updated` `failed` with `failureReason:
  "reauthenticationRequired"`, or an error that says to run `codex mcp login` (a missing login has no reason).
- Live only: a resumed session's history has no cards; the next status report brings back the ones still needed.

### Ops

| op | args | data | notes |
|---|---|---|---|
| `mcp_sign_in_start` | `item` | `{url: string \| null}` | the agent's sign-in page (http/https), for the client to open; null: the server is signed in already (the card turns `done`). Claude Code: `mcp_authenticate` (`authUrl` with `requiresUserAction`), then the host watches `mcp_status` for 10 min, since a browser on the agent's machine finishes on the CLI's own page. Codex: `mcpServerStatus/list` first (a card can outlive its problem), then `mcpServer/oauth/login {name, threadId}` |
| `mcp_sign_in_complete` | `item`, `callbackUrl?` | `{done: boolean}` | `callbackUrl`: the address the browser landed on (often a loopback page on another machine; a missing `http://` is added). Claude Code: `mcp_status` first (already connected: done), then `mcp_oauth_callback_url` and `mcp_reconnect` (the CLI reconnects after its own page, not after a pasted address). Codex: the address must answer the login (its `redirect_uri`, `state`, one `code` or `error`) on a loopback host; the host GETs it from Codex's machine and waits up to 30 s for `mcpServer/oauthLogin/completed`. Without `callbackUrl`: whether the agent finished it by itself. Errors are the host's own lines, never the agent's text (it can echo the address) |

The card turns `done` from the agent too: Claude Code's `mcp_status` `connected`, Codex's `oauthLogin/completed
{success: true}` or `startupStatus` `ready`.

### The mod

`mcpcard.js` (visual-v2.md §7). Sign in asks `mcp_sign_in_start` and opens the page with `cx.open_url` (http/https
only; `xdg-open`/`open` on a Herdr without it); the card then offers Open sign-in page, Copy link and the paste
field, and Finish sign-in sends `mcp_sign_in_complete`. The page's address lives only in the card's own state until
it closes. Without `capabilities.mcpSignIn` the card is a row saying the server needs a sign-in. Controls
`click:mcp:<start|open|copy|paste|finish|cancel>:<item id>[:<address>]` (the e2e flows and box scenes).

## v3.17 (fork): Ask in side chat (additive)

T3 Code's side chat: text selected in an answer can be asked about in a new chat beside this one, which starts
from this conversation and leaves the passage cited in its composer, unsent. This chat goes on as it was.

### ChatState

```ts
capabilities.sideChat?: boolean;   // the adapter copies its session (sideFork): Pi, Claude Code, Codex
```

### Ops

| op | args | data | notes |
|---|---|---|---|
| `side_chat` | — | `{session, provider, cwd, model: string \| null, thinking}` | the session copied under a new id, for a new chat to resume (`session` as `new_chat`/props take it). Pi: the session file copied beside it, its header with a new `id` and `parentSession`. Claude Code: the transcript copied under a new UUID, its title records dropped. Codex: `thread/fork` without `lastTurnId`, then `thread/unsubscribe` from the fork (its rollout path, or its id). Errors when there's nothing to copy yet (no message sent) |

The copy is on disk before the new chat starts, so the new chat's props (`session`) bring it back after a restart
like any other chat's.

### The mod

`selection.js`: on a Herdr whose TextView reports its selection (`on_selection_change`), a settled selection in an
answer shows T3's toolbar above it (else below), at the answers' left edge: Cite (Shorten selection past
`QUOTE_MAX`) and, with `capabilities.sideChat`, Ask in side chat. Ask asks `side_chat`, splits this chat's pane to
the right with a chat whose props are `{chat, provider, cwd, session, draft, sideOf}`; `draft` is the composer text
the new chat starts with once (`herdr-chat.drafted.<chat>` in localStorage), the `[assistant-quote-1]` token and
its citation envelope (quote.js `sideDraft`). Either button clears the selection. Without the TextView API the
answer keeps the clipboard's Quote selection. Controls `click:selection:<cite|side>` (the e2e flow `selection`).

## v3.18 (fork): HTML preview (additive)

T3 Code renders an agent's HTML page in a sandboxed frame. GPUI has no web view, so the host draws the page with
a headless browser and the mod shows the picture; the page itself opens in the person's browser.

### Ops

| op | args | data | notes |
|---|---|---|---|
| `html_preview` | `html` | `{page, image: string \| null, w, h, error: string \| null}` | `page`: the HTML written under `<imageDir>/pages/page-<hash>.html`, a `<base href>` to the chat's folder added so relative addresses resolve as in the project. `image`: its picture beside it (`.png`), drawn by headless Firefox, else a Chromium, at T3's column width (728 px) and up to 2000 px tall, the blank rows under the page cut off (`w`, `h` its size). The same HTML again: the picture already drawn. `image` null: no browser, or it failed (`error`) |

### The mod

An answer's `html` code block has Preview beside Copy (`rich.js` codeCard). Preview asks `html_preview` and opens
the picture in the image viewer (viewer.js, prop `page`), whose header gets Open in browser; without a picture it
opens the page in the browser and says why. Control `preview:<item>:<block index>` (the e2e flow `htmlpreview`).

## v3.9: a restart keeps the conversation (additive)

### ChatState

```ts
historyPending: boolean;   // the agent is starting on a session whose history isn't in the timeline yet
```

- **The host.** `true` from the moment the host starts (a client can connect before it has the session) until the history is in: the snapshot that carries the history also carries `false`, so a client never sees it end ahead of the history. It ends without a history too: a new chat with no session, a failed `get_messages` (the warning says why), a conflict, an agent that exits or fails to start.
- **The mod.** A snapshot with `historyPending` while the chat already shows a conversation (a restarted host: an update's restart, `healHost`, `/reload` on an outdated host) keeps the items on screen and takes only the state (`Store.held`). Patches meanwhile change only the state: the new host's item ids are its own. The next snapshot without it replaces the items. A chat that shows nothing yet takes the empty timeline as before.
- **Large sessions.** Pi's `get_messages` answers the whole session on one line, which for a long one is over the 8 MiB record cap. The host frames Pi's output up to 64 MiB (`MAX_REPLY_BYTES`, framing.ts, as for Codex and Antigravity). An event over 8 MiB is still dropped as before.
- **Pins.** A chat is in Herdr's agents list as its host's terminal, and a pin ends with its terminal. The mod remembers whether its host was pinned and pins the next host it gets (`keepPin`, main.js), however the old one ended.

## v3.10: an update restarts the chats as they are opened (no wire change)

- **Why.** Restarting every chat at once started every chat's agent at once. With 13 chats, Pi took 7–30 s to be ready (each loads the person's extensions), past the host's 10 s "taking a long time to start" warning, and the machine's load froze the app for seconds. A chat nobody looks at doesn't need the new code until it's opened.
- **The rule** (`mods/chat/update.js` `due`): asked for every chat (the question's Update), a chat restarts once it is quiet **and** its tab is the one showing. Asked for this chat (its bar's Restart, `/reload`): once quiet, on screen or not. Only chats the person opens start an agent, one at a time.
- **An old host meanwhile.** It keeps running the version it started with, which the install may have removed (it keeps two): the host is one bundled file, loaded whole at start (highlight.js and beautiful-mermaid included), and reads nothing of its folder after that.

## v3.19 (fork) — queued revisions, response forks and prompt links

- A draft for a new session waits behind any running turn. Its id is in `state.queue.freshIds` and it cannot steer.
- For queued messages with attachments, `state.queue.attachments` maps message ids to arrays of local image or PDF paths, in prompt order.
- When the host has follow-ups, `state.queue.heldIds` lists their ids in order. An active edit has `state.queue.editing` equal to its id. For `queue_revise`, pass `message` and `action` (`begin`, `save`, `cancel`, `stash`, `up` or `down`). The result is `{text, images}`. The host pauses at an edited row until save, cancel or stash. After writing the stash locally, the client requests `stash` to remove the edited row and resume dispatch in one operation. On rejection the client removes the new stash entry and keeps the draft. Save takes `text` and `images` and preserves the id, position and sender. A client can cancel a pending edit after reconnecting. Provider queues still use `queue_edit` when the provider allows withdrawal.
- `side_chat` accepts an optional `after`, the item id of the last assistant response of a turn. The provider forks through that turn. A missing or ambiguous boundary is an error. The result also has `base`, the inherited user turn count. In the new session, `branch_context` takes `{base, session}` and returns `{messages: [{role, text}]}` for subsequent top-level prompts and replies. The parent composer receives the selection as a removable attachment. The user sends it.
- `prompt_link` takes `{item}` or `{key}` and returns `{item, key}`. The key is the zero-based prompt ordinal and a digest of the session path and prompt. Paste `herdr-chat://<chat>/prompt/<key>` into a chat and press Enter to navigate to the prompt in an open chat in the same window.

Markdown and tree blocks may have `favicons`, a map from lowercase hostnames to absolute paths in the media cache. The host requests icons from Google S2 for up to 12 external link domains per completed answer. The mod uses a globe while an icon is unavailable.

## Thread navigation and provider controls (fork, additive)

- With `incremental: true`, `find` returns matches for a bounded page and a `next` item id or null. Continue with the same query and `after: next`. The client adds the page totals and disables navigation while counting. Without the flag the host searches the whole timeline.
- `history_window` takes `{target, gaps: [{before, after?}]}`. Each gap excludes its boundary ids. Omit `after` for the start of history. The host returns `{before, after?, items, earlier, later}` with up to 100 items around the target. For a target equal to the right boundary, the host returns the preceding page. The client can fetch either remaining gap independently and discards stale replies after a snapshot.
- `state.foreground` maps tool call ids to active child task ids. Pass one id as `task` to `background_stop` to interrupt only that child. With no id the host stops only listed background work. In a completion notice, `taskResult.status` can be `Ended` when a provider lacks a reported outcome. Codex removes a vanished terminal from the running list without a completion notice unless it reported an outcome or the user stopped it.
- `state.mcpIssues` lists affected servers and status summaries. For a reported server, `mcp_disable {server}` asks the provider to disable it. `state.fallback` has `from`, `to` and an optional reason after a provider reroute. Use `set_model` with the original model to switch back.
- To opt in to restart continuation, set `HERDR_CHAT_CONTINUE_ON_RESTART=1` in the host environment before the turn starts. Codex must report the same thread and latest turn as interrupted within 15 minutes. The host consumes the record before sending a continuation request. Stop, outstanding approval requests and completed turns invalidate the record.

## Workflow attempts and background compaction

For workflow tasks, the host can include an optional `members` array in
`state.background[]` and the terminal notice's `taskResult`. A `WorkflowMember`
has numeric `index` and `attempt`, string `label` and `state`, and optional
`phase` and `result` text. Track each attempt by task id, index and attempt.
The client displays account averages only when a provider reports member readings.

Set `HERDR_CHAT_BACKGROUND_COMPACT=1` in the host environment to opt into
Claude compaction on a copy. At 85% of Claude's reported auto-compaction
threshold, the host can start a second process while idle. It checks the
source transcript and selection again before switching to the compacted
session. The original transcript remains on disk. A prompt during preparation
cancels the copy. Manual `/compact` still runs in the active session.

## OpenSpec review (fork, additive)

A gate question of a skill can open the OpenSpec change it is about (`host/specreview.ts`,
`mods/chat/specreview.js`). The skill marks its `AskUserQuestion` call with `metadata.source`:

```
openspec-review:<gate>:<absolute path of openspec/changes/<name>>
```

| Gate | Files | Compared with |
|---|---|---|
| `spec` | `proposal.md`, `specs/**/spec.md` (no specs with `skip_specs: true` in `.openspec.yaml`) | the last reviewed snapshot |
| `plan` | `design.md`, `tasks.md` | the last reviewed snapshot |
| `amend` | as `spec` | the approved Git revision |

- The call's first question is the gate and its first option approves. The other questions are decisions, answered
  in the same review. An adapter passes the marker as `source` of its questions ask; only Claude's does.
- A call without the marker is an ordinary question. A malformed marker is a review with an error, which can't
  be approved. A client that doesn't know the marker shows the ordinary question, so the skill needs no fallback.
- The approved revision is the last commit of the change folder whose subject has `Add change proposal` or
  `Amend change spec`. After a squash merge there is none: then it is the last commit that touched the files, with
  a warning.

### ChatState

`QuestionsDialog.review?: SpecReview` (types in `host/specreview.ts`), `status` `loading`, `error` or `ready`. A
ready review has the files cut into sections by heading, each with its `change` (`same`, `changed`, `new`,
`removed`) and `diff`, the `base` it was compared with, `warnings`, and `revision`, a hash of the text shown.

A requirement under `## MODIFIED Requirements` repeats its whole text, so it also has `replaces`: its sections
against the text it replaces, with the scenarios it drops. `from` is where that text is: `openspec/specs/`, or, for
a requirement not there yet, the latest other active change that has it and wasn't `created` after this one. A name from
`RENAMED Requirements` is followed. `from: null` means no earlier text was found. `also` names other such changes with
the same requirement. The hash doesn't include the replaced text.

### Ops

`dialog_answer` for such a dialog needs `review`; without it the host refuses the answer (`cancelled` still works).

- `{action: "approve", revision}` plus `answers` for the decisions. The host reads the files again first. If
  they changed, or `revision` isn't the shown one, or a decision has no answer, it refuses. After an edit it
  also sends the new text, with the edited files in `review.edited`.
- `{action: "changes", comments: {file, heading?, line?, text}[]}`. The gate's answer becomes one text that starts
  with `Request changes. Not approved.` and lists the comments with file, line and heading path.

Either decision saves the shown text as the snapshot of this gate and folder in `<stateDir>/spec-reviews/`
(`0600`). The host never writes to the reviewed repository.

### The mod

The change is a card at the end of the conversation, in the chat's own column, and the timeline scrolls to its start
when the question arrives. Its rows are ordinary timeline rows, so only those on screen are built. A section's
comment button shows while the pointer is over it. `Changes` shows only the sections changed since `base`, `All`
everything with those changes marked in the margin. In `All` a modified requirement is its difference from the text it
replaces; `Show full text` under its name shows it whole. The card is gone once the question is answered.

A card above the composer has the contents menu, named after the file being read, and the two decisions. What the
composer sends meanwhile is a comment on the whole change: Enter requests changes with it and the section comments.
Request changes does the same, but leaves a draft from before the review alone.

Only a click approves, no key does, and Approve is off while a section comment is unsent or a decision is open. Esc
does nothing; the ✕ closes the review without a decision. Unsent comments, the open editor's text and the picked
decisions are saved in `<stateDir>/drafts/` by gate and change folder until a decision is sent, so they come back
after a reload, a restart of the host or of Herdr, or when the agent asks the same gate again.

## Secret requests and Bitwarden broker (fork, additive)

- The host listens on a per-chat `0600` Unix socket advertised to spawned agents via `HERDR_CHAT_SECRET_SOCK` and `HERDR_CHAT_SECRET_TOKEN` (`host/secrets.ts`, `host/providers/env.ts`).
- When `request_secret` connects, the host checks active in-RAM 15-minute leases keyed by `(vault, cwd, var)`. If all variables have active leases, the host responds immediately and adds a resolved `secret_request` item (`state: "saved", source: "lease"`). Otherwise it adds a pending `secret_request` item (`state: "pending"`) and sets terminal attention to `blocked`.
- `SecretRequestItem`: `{ id, kind: "secret_request", ts, requestId, vault: "personal"|"work", vaultLabel, vaultServer, label, reason, url?, vars: { name, file?, remembered?: { itemId, field, itemName } }[], command: string[], state: "pending"|"saved"|"declined", source?: "bitwarden"|"manual"|"lease", leased?: boolean }`.
- Ops:
  - `secret_bw_status { vault }` → `{ status, serverUrl, userEmail, items? }` (`items` contains metadata only, never secret values)
  - `secret_bw_unlock { vault, password }` → `{ items }` (`BW_SESSION` stays in host RAM with 15-minute idle expiry)
  - `secret_bw_sync { vault }` → `{ items }`
  - `secret_bw_lock { vault }` → `{}` (clears in-RAM `BW_SESSION` and active leases for that vault)
  - `secret_submit { item, entries, lease? }` → resolves Bitwarden items on host or uses manual entries, answers the waiting `request_secret` socket, updates non-secret mappings in `<stateDir>/secret-mappings.json`, and collapses the item to `state: "saved"`
  - `secret_decline { item }` → declines the waiting socket and collapses the item to `state: "declined"`
  - `secret_stage_pasted { secrets: { name, value }[] }` → writes pasted secrets from the composer to RAM-only `0600` files (deleted on chat shutdown) and returns `{ refs: { name, path }[] }`.

### Composer suggestions, local skills and model speed

- Skill commands may include `displayName`, `scope` and `fullDescription` for search.
- The optional `suggestion` state is plain text for the next prompt. The composer only accepts it into an empty draft. The host clears it when a run starts. ACP adapters use the first text-only suggestion.
- `expand_skill {command}` returns `{text}` for a listed local skill. The adapter resolves the command. Clients cannot supply a path. The host rejects incomplete frontmatter, empty files and files over 256 KiB. The composer checks the draft and caret before inserting the text.
- Models may include `tiers` with `id`, `label` and `description`. The optional `tier` state is the active service tier. With a connected Codex thread, `set_tier {model, tier}` accepts an advertised ID or null for Standard.
- The optional `calendar.decimal` is the host locale’s decimal separator for compact counts.
