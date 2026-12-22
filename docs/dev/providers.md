# Multiple agents, one chat UI

Goal: the same chat UI (mod `chat`) for **Pi, Claude Code, Codex and
Antigravity**, then others. The rule: nothing provider-specific is hard-coded outside an adapter
(`host/providers/<agent>/`); the core and the mod read capabilities and the
adapter's answers. The ids and names are listed once on each side:
`host/providers/index.ts` (the host) and `herdr-app/mods/chat/util.js` (the mod; a mod
can't import the host's code).

## The seam

```
mod (provider-neutral: renders Items + ChatState, sends ops; adapts to `capabilities`)
   │  protocol.md: unchanged wire, plus `state.provider` and `state.capabilities`
host core (provider-neutral)
   server.ts · registry.ts · terminal.ts (OSC 7501, hc send, transcript) · coalescing · timeline store
   blocks/highlight/mermaid/ansi · images · files · clipboard · sessions lock · built-in slash commands
   │  ProviderAdapter interface (host/providers/types.ts)
   ├── host/providers/pi/       pi --mode rpc           (today's pi-rpc.ts + the Pi half of chat.ts/timeline.ts)
   ├── host/providers/claude/   Claude Code, structured mode (see research)
   ├── host/providers/codex/    Codex app-server JSON-RPC (see research)
   └── host/providers/agy/      Antigravity `agy acp` (ACP, JSON-RPC 2.0; host/providers/jsonrpc.ts, shared with Codex)
```

An **adapter** owns:
- spawning and talking to its agent process;
- turning that agent's events into a small set of **normalized events**;
- carrying out normalized commands.

The core owns everything a user sees, so every provider renders the same way.

### Normalized events (adapter → core), first draft

These are refined after the Claude and Codex research.

- **run:** `run_started {autonomous?, cause?}`, `run_settled {aborted, error?}`, `queue_changed {steering[], followUp[]}`
- **message:**
  - `user_message {text, images, source, from?}`;
  - `assistant_delta {msg, index, kind: "text"|"thinking", delta}`;
  - `assistant_block_end {msg, index, kind, text}`;
  - `assistant_end {msg, stopReason, error?, model?, usage?, durationMs?}`.
- **tool:**
  - `tool_started {callId, name, args}`, `tool_progress {callId, partialOutput}`;
  - `tool_ended {callId, ok, output, images?, exitCode?, diff?}`;
  - `name` is mapped to a ToolDetail by a **shared** classifier (host/tools.ts). Each adapter brings its `tools` (a ToolMap, `host/providers/<agent>/tools.ts`): its names for the shared kinds (Pi `bash`/`read`/`edit`/…, Claude `Bash`/`Read`/`Edit`/`MultiEdit`/`Write`/`Grep`/`Glob`/`WebFetch`/`Task`, Codex `commandExecution`/`fileChange`/`mcpToolCall`/`webSearch`), and hooks for what only it sends (Codex's shell wrapper and parsed command actions, Claude's patch in its edit results). The shared code never names an agent.
- **ask** (one shape for extension dialogs, permission prompts and questions): `ask {id, kind: "select"|"confirm"|"input"|"editor"|"permission", title, message?, options?, tool?: {name, args}, timeoutAt?}`, answered by the `dialog_answer` op. Permission asks render as an approval card: "Allow once / Always / Deny". A `questions` ask may have `source`, the caller's marker, which can open an OpenSpec review (protocol.md "OpenSpec review").
- **limits:** `usage_limits {windows}`, `limit_reached {resetAt}` (host/limits.ts keeps them); **plan card:** `proposed_plan {key, text, streaming?}`
- **decoration:** `status {key, text}`, `widget {key, placement, lines}`, `title {text}`, `notice {level, text}` (from the agent: extensions, hooks, system messages)
- **session:** `session {id, file?, name?}`, `model {provider, id, name, reasoning, contextWindow}`, `thinking {level}`, `usage {contextTokens, contextWindow, cost}`, `compaction {phase, …}`, `retry {…}`
- **MCP sign-in:** `mcp_sign_in {server, state: needed|done|failed, error?}` (protocol.md v3.16)
- **lifecycle:** `exited {code, stderrTail}`

### Commands (core → adapter)

- `prompt {text, images, mode: auto|steer|followUp}`, `abort`, `answer {askId, value}`. The core holds follow-ups itself while a run is on (protocol v3.2), so an adapter sees `followUp` only in its own edge cases
- optional `canRemoveQueued(id)` / `removeQueued(id)`: take back a queued message the agent hasn't taken yet (Pi: clear and re-add; Claude Code: `cancel_async_message`; Codex: none)
- optional `refreshLimits()`: ask the agent for the account's usage limits now (a `usage_limits` event follows)
- `listModels`, `setModel`, `setThinking`, `compact`, `newSession`, `switchSession`, `setName`
- `sessions: SessionSource`: where /resume's sessions come from. `{kind: "files", files(current, scope), describe(path)}` (Pi, Claude Code: the core reads and caches them, `host/sessions.ts`) or `{kind: "agent", list(scope)}` (Codex: `thread/list`, a page at a time). The core lists, searches (name, first message, folder) and marks each `here` the same way for every agent
- `history()`: the normalized events to rebuild a resumed session
- `tuiCommand(session)`: the argv of the agent's own TUI on this session, for hand-offs. Examples: `pi --session <f>`, `claude --resume <id>`, `codex resume <id>`.
- optional `forkPoints()` and `fork(point)`: the person's messages, and a new session holding what came before one of them (resolves with the message's text). Pi: `get_fork_messages` / `fork`. Claude Code: its transcript's prompts, then a restart with `--resume <id> --fork-session --resume-session-at <the answer before>` (the fork's transcript is written at its first prompt; until then the history is the original's up to that answer). Codex: the turns' first `userMessage`, then `thread/fork {lastTurnId: the turn before}` on the same model and effort.
- optional `rewind(point)`: the session as it was before that message, for a rewind (protocol.md v3.15). Codex: `thread/revert` in place (0.174, experimental), forking where Codex refuses it. Without it the chat rewinds with `fork`; with neither it starts a new session carrying the kept conversation as a portable handoff
- optional `shell({id, command})` (and `shellRun`: a shell command while idle is a run of its own), `stopTask(id)`, `taskOutput(id)`: the person's `!command`s and the agent's background work; the adapter reports that work with `background {tasks}` events (the whole list each time)
- optional `mcpSignIn: {start(server), complete(server, callbackUrl)}`, with `capabilities.mcpSignIn`: the agent's own OAuth sign-in for an MCP server (protocol.md v3.16). `start` resolves with the page to approve on (null: signed in already); `complete` passes the address the browser landed on, or without one asks whether the agent finished by itself. Errors are the adapter's own lines, never the agent's text. Claude Code: `mcp_authenticate`, `mcp_oauth_callback_url`, `mcp_reconnect`, `mcp_status` (`host/providers/claude/mcp.ts`). Codex: `mcpServer/oauth/login`, `mcpServer/oauthLogin/completed`, `mcpServerStatus/list`; a pasted address is delivered to Codex's loopback by the host (`host/providers/codex/mcp.ts`)
- optional `tuiInput(name)`: what the chat types into the agent's terminal for a built-in that opens one, so it lands on that screen (Pi `/login`, Claude Code `/config`).

### Capabilities (in `ChatState.capabilities`, the mod adapts)

| capability | Pi | Claude Code | Codex | Antigravity |
|---|---|---|---|---|
| `steer`, `followUp` | yes | yes | yes | no (the host holds mid-run messages) / yes |
| `thinkingLevels` | off…xhigh | the model's efforts | the model's efforts | the model's thought levels |
| `permissions` + `permissionModes` | no (Pi has no approvals) | yes: Ask, Accept edits, Plan, Auto | yes: Ask first, Read only, Auto, Auto-review, Full access, Plan | yes: Ask, Accept edits, Auto, Plan |
| `extensionUi` (statuses, widgets) | yes | no | no | no |
| `compact` / `compactInstructions` | yes / yes | yes / yes | yes / no | when advertised / no |
| `rename`, `fork` | yes | yes | yes | no |
| `images` | per model | yes | per model | yes |
| `cost` | yes | yes | no (tokens only) | no (tokens only) |
| `tui` | yes | yes | yes | yes (`agy --conversation <id>`) |
| `documents` (PDFs as `document` blocks, protocol v3.8) | no: the path line only | yes | no: the path line only | no |
| `shell` (`!command`) | no | yes: `bash_command`, beside the conversation; the next prompt carries it | yes: `thread/shellCommand`, a turn of its own | no |
| `background` (list, output, stop) | no | yes: `background_tasks_changed`, `get_task_output`, `stop_task` | yes: background terminals (polled), their streamed output, `terminate` | no |
| `mcpSignIn` (MCP sign-in cards, protocol v3.16) | no: Pi has no MCP of its own | yes: `needs-auth` (init, `mcp_status`), claude.ai's connectors skipped; `mcp_authenticate`, a pasted address by `mcp_oauth_callback_url` + `mcp_reconnect` | yes: `startupStatus` `reauthenticationRequired` or "codex mcp login" in its error; `mcpServer/oauth/login`, a pasted address GET from the host to Codex's loopback | no: ACP carries no MCP status (agy's sign-in is on its internal RPC only); OpenCode's ACP neither |
| `limits` (on-demand usage limits chip) | no | no (pushed at start) | no (pushed at start) | yes (`agy >= 1.5.24`): `agy usage --json` on click only |

What else differs, from each agent's own mechanism, not from the chat:

| | Pi | Claude Code | Codex | Antigravity |
|---|---|---|---|---|
| Terminal utilities (`utilityCommand`) | login, settings, scoped-models | login, settings (`/config`) | login | none |
| TUI commands (`tuiCommands`) | its built-ins RPC doesn't run (tree, export, share, session…) | its terminal-only commands (doctor, theme…) | its TUI's (init, status, review, diff, mcp…) | none |
| Another process on the session | the lock extension | its `~/.claude/sessions` registry (`sessionHolder`) | its "active writer" error | none (the chat's lock only) |
| The chat follows a session switch made in `/tui` | yes (the lock extension's hand-off file) | no | no | no |
| Continue as chat: the TUI's session (`tui.ts`) | the lock extension's label | its `~/.claude/sessions/<pid>.json` | the rollout it has open, else the newest in its folder | the conversation database it has open (none on Windows: no open-file list) |
| The plan (`state.plan`; a subagent's is a `plan` card) | none | TodoWrite: the chat's plan from the call, a subagent's as its card. TaskCreate/TaskUpdate/TaskList: the chat's plan, subagents' changes included, from the results (`plans.ts`), in task id order; a resume carries the transcript's list on, a fork starts a new one | `turn/plan/updated`, each turn's update replaces the plan; a subagent thread's is its card. Resume reads the rollout's `update_plan` calls (`rollout.ts`; code mode's `exec` JS too), and a fork's source's up to the fork | ACP `plan` updates, each one replaces the plan |
| Usage limits (`state.limits`, `limitStop`; protocol.md v3.8) | none | `get_usage` and `rate_limit_event` (5-hour, weekly); stopped on a rejected request, `error: "rate_limit"` or a 429 | `account/rateLimits/read` and `/updated` (primary, secondary); stopped on `usageLimitExceeded`, `rateLimitExceeded` or a 429 | on-demand `agy usage --json` (`refresh_limits` only, never at start or polled; `agy >= 1.5.24`) |
| The proposed plan (`proposed_plan` card) | none | `ExitPlanMode`'s `plan` | plan mode's `plan` item | no |
| Send during an approval (`send` `decline`) | no approvals | denies, then steers | declines, then steers | no |

### Rewind (protocol.md v3.15)

The files are the core's (`host/checkpoints.ts`, git only, the same for every agent). The conversation
follows each agent's own mechanism:

| | Pi | Claude Code | Codex | Antigravity | OpenCode |
|---|---|---|---|---|---|
| How the session goes back | native: Pi's `fork` at the message's entry (a new session file; the old one stays) | native: a restart with `--resume <id> --fork-session --resume-session-at <the answer before>` (a new session id) | native: `thread/revert {beforeTurnId}`, the same thread cut; a Codex that refuses it (older, or a thread that isn't paginated): `thread/fork` through the turn before | handoff: a new `agy acp` session whose next prompt carries the kept conversation (portable.ts) | handoff, as Antigravity |
| The message is the session's first | a new session | a new session | a new thread | a new session | a new session |

A Local chat follows the agent it wraps. A message from an earlier agent's part of the chat (a segment) is
a handoff for every agent: its session never held it. Antigravity is driven as always: the unmodified
`agy acp`, one human-sent prompt per turn, its login untouched.

Find in chat, quotes and replies (protocol v3.8) need nothing from an agent: the core searches its own timeline, and a quote or a reply is text in the message, so they work the same for Pi, Claude Code and Codex.

## Process (one host process per chat)

- **One host per chat.** A host claims its chat before it writes the
  registry or starts the agent, and refuses to serve one another live host
  has (protocol.md "One host per chat"). So two starts at once (a restart's
  two paths, two windows, a stale terminal list) give one host and one agent
  on the session, whichever agent it is: the claim is the host's, not the
  adapter's.
- **The registry names the host.** The mod takes the chat's host terminal
  from the registry's `terminal` (connection.js `registeredHost`), never from
  the first terminal labelled with the chat: hiding, labels, the seen mark,
  restarts and the update question all act on that one. Its orphan sweep ends
  a chat's other host terminals (a second host from before the claim).
- **What a Claude Code CLI leaves running (fork, from T3 Code).** Its Bash tool starts each shell in a
  session of its own, so the group kill misses a dev server or a `nohup … &` job a Bash call (or a
  `!command`) started. When the CLI exits (stop, `/new`, `/clear`, `/reload`, the chat closing, a crash)
  the host SIGKILLs what it left: what it recorded in the CLI's process tree that is still the same
  process (pid and start time), and what started since the CLI with its marker in the environment
  (`HERDR_CHAT_CLAUDE_CLI=<a uuid per CLI>`). The tree is read (`ps`) every second only while the CLI
  works, from a prompt or `!command` to the run's result, so an idle chat costs nothing
  (`host/providers/claude/leftovers.ts`). Never touched: what the CLI didn't start, such as sub-agent
  chats (`hc run` starts them from Herdr, without the marker), the local backend and its reaper (the
  host's), anything from another terminal. Not on Windows (the CLI's tree is ended with `taskkill /T`).
  A host killed with SIGKILL leaves them, as before.
- **Launcher:** ⌘I opens `new-chat`, which offers each agent install found.
- The provider is a chat prop: `{chat, cwd, provider}`. The host gets it as `serve --provider pi|claude|codex|agy`.
- The registry records it, so reopening uses the same provider.
- A chat with no `provider` prop (or `""`) and no registry entry has no agent yet: its composer's picker lists
  every installed agent's models, and picking one starts that agent's host on it (`serve --model`). Until the
  first message another agent can still be picked (its host replaces the running one); after it, the picker
  lists only the chat's agent's models. The lists come from catalogs on disk (protocol.md v3.13): each
  adapter's `listModels` must answer right after `start(null)`, before any turn, since the probe
  (`probeModels` in `host/providers/index.ts`) starts the agent only that far, and must not write a session.
- After the first message another agent's model is a portable handoff (protocol.md v3.14): the host keeps
  the earlier agents' parts of the timeline as segments and the next agent's first prompt carries a budgeted
  selection of them as text. It needs nothing from an adapter: the selection is read from timeline items,
  the agent gets it as part of an ordinary prompt (`prompt`), and a fresh session is `newSession`. Each
  agent keeps its own session in the chat (registry `sessions`).
- The Herdr agent status (OSC 7501) reports `app=pi|claude|codex|antigravity` (the registry's `herdrApp`, else the id), so Herdr shows the right icon.

## What the agent is told

A short note about the chat goes into each agent's system prompt (`host/providers/instructions.ts`, as T3 Code's `runtimeInstructions.ts` does): images in a reply render inline from Markdown image syntax with an absolute path or an http(s) URL; and (fork) how to start sub-agents that open as chats (`hc run … claude-chat "<task>"`). Nothing about video, audio or file links: the chat shows no video or audio and doesn't open a path an answer links.

- **Claude Code:** `--append-system-prompt`. Claude Code takes one, so a user's own `--append-system-prompt` or `--append-system-prompt-file` (relative to the chat's folder) in `claude.args` is merged into it, first. A `-file` the host can't read is left as is, and the chat's sentence is dropped.
- **Codex:** `developerInstructions` on `thread/start` and `thread/resume`. A thread's own replace the config's, so the user's `developer_instructions` (from `config/read`) go first. T3 Code sends its text as a turn's `additionalContext`, which Codex 0.173 doesn't have.
- **Pi:** nothing. Pi's `--append-system-prompt` replaces the user's `APPEND_SYSTEM.md` (research/sources/findings-paseo.md), and the extension route (`before_agent_start`, as T3 Code and Paseo do) wasn't checked against a Pi here.
- **Antigravity:** nothing.

## Adding an agent

1. `host/providers/<id>/`: the adapter (`ProviderAdapter`), its `tools.ts` (ToolMap), a fake agent under `tests/fake-<id>/`, host tests.
2. Register it in `host/providers/index.ts` (with `herdrApp` when Herdr names it differently), and its name and icon in `herdr-app/mods/chat/util.js` (`PROVIDER_NAMES`, `icons/providers/<id>.svg`).
3. The launcher's entry (`herdr-app/mods/new-chat/main.js` `CHOICES`, and `HERDR_AGENTS` there and in chat-menu for Herdr's names of it), its `tuiSession` for Continue as chat (`host/providers/<id>/tui.ts`), its key name (`install/keys.ts`), its template in the sub-agents note and, if it reads one, its instruction file (`install/instructions.ts`), `PROVIDERS` in `install/app.sh`, and `updateArgv` in `herdr-app/mods/new-chat/update.js`.
4. An agent that can't take a message mid-run says `capabilities.steer: false`: the host then holds every such message as a follow-up (protocol.md v3.2).
