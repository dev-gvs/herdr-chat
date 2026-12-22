# herdr-chat visual pass (v2)

The user's direction after trying v1: it works, now make the chat **look and
feel** like a first-class chat app. This spec is the target. The protocol
additions it needs are in `protocol.md` (marked v2).

References studied, for *patterns* rather than code; from clones of each
repo at the commits in [`research/sources/COMMITS.txt`](research/sources/COMMITS.txt):
- T3 Code `apps/web/src/components/chat/`: `ComposerFooterControls.tsx`, `ContextWindowMeter.tsx`, `ProviderModelPicker.tsx`, `MessagesTimeline.tsx`, `TimelineWorkGroupRows.tsx`, `MessageCopyButton.tsx`, `markdownStreamBlocks.ts`.
- Orca `src/renderer/src/components/native-chat/`: `NativeChatMessageList*`, `native-chat-transcript-work-runs.ts`, `NativeChatReasoningRow.tsx`, `NativeChatDiffCard.tsx`, `NativeChatMarkdown.tsx`, `NativeChatModelCombobox.tsx`.
- Paseo `packages/app/src/agent-stream/`: `view.tsx`, `turn-footer.tsx`, `turn-collapse/`, and `styles/theme.ts` (`DEFAULT_CONTENT_MAX_WIDTH = 820`).

## 1. Composer owns the controls

Every major app puts the session controls at the bottom with the input. The
composer becomes a single rounded card:

```
┌──────────────────────────────────────────────────────────────────┐
│ Message Pi…                                                        │  textarea (grows 1–10 rows)
│ [▣ ✕] [▣ ✕]                                                        │  image chips
├──────────────────────────────────────────────────────────────────┤
│ ◆ Claude Opus 5.5 ▾   ✦ high ▾   ◔ 23%   $0.42      ⋯ status   ⏎ │  footer row
└──────────────────────────────────────────────────────────────────┘
```

- **Left:** the context meter (a small ring or bar with the %; the tooltip gives tokens/window and the session cost) and the extension statuses. **Right**, by the send button: the model trigger, which opens the model picker (§8).
- **Right:** extension status (see 4), then the primary button: send, or ■ stop while working.
- **The header goes away.** The chat title lives in the Herdr tab. The TUI and Transcript actions move into a small `⋯` menu in the composer footer (or a subtle top-right overlay icon). Herdr already draws a pane header.
- **Image chips:** a pasted or dropped image shows as a 64×48 thumbnail with a ✕ in its corner. The box is fixed, so the composer keeps its height while the image loads, and a dropped image fills it with an image icon until the host has copied the file. Hovering shows the file name; a click enlarges it in the viewer. The thumbnail is the same as a sent message's (`util.js` `thumbnail`), from the chat's copy of the file (protocol.md "Attachments"). A file the app can't show (an older host) is a chip with an image icon and the file name (`util.js` `fileChip`, as on a sent message). A file the host refuses makes no chip: the hint line shows why.
- **File chips** (PDFs, protocol.md v3.8): a row each under the text, above the image chips, as T3 Code's file list: a file icon, the name (a click opens it in the system's viewer), the size (`1 KB`, `1.2 MB`; `Attaching…` while the host copies it) and a ✕. A sent message shows each as a card in its bubble: the icon in a box, the name, `PDF · 1.2 MB`; a click opens the file. A message with files and no text is only the cards.
- **The paperclip** (Attach files) sits at the left of the footer. It opens the system's file dialog (macOS `choose file`, Linux zenity or kdialog); what it picks goes in as a drop does: images and PDFs as chips, anything else as an `@path` mention.
- **An unsent prompt is saved** as it is typed (`<stateDir>/drafts/`, a file per chat, `draftstore.js`): its text, quotes, reply, attachments, and an edit of a queued message in progress. It comes back after a reload of the mods and a restart of Herdr. Sending or clearing it removes it. Pasted secrets and a typed `/secret` are never saved.
- **Queue and steer chips** sit just above the composer card, inside the same column.
- **The composer floats** (T3 Code's composer overlay, `overlay.js`): the card and everything stacked on it (a sub-agent's approval, the dialog, the limit banner, widgets, the queue, the plan strip, background work, the reply banner, the hint line) sit in an overlay at the bottom of the chat, 8 px of padding above the stack, 4 px under the hint line. The timeline runs to the pane's bottom under it and keeps the overlay's height plus 12 px under its last row (`timeline.js` `pad`), so the end of the chat scrolls clear of the card and the stick-to-bottom follows the card as it grows and shrinks. The overlay takes the pointer only over its stack: presses, the wheel and hovers there stop at it, and beside the column the timeline scrolls and clicks as before. GPUI has no backdrop blur, so the card and the banners are opaque (the tinted ones on the page's color) where T3 is glass; the hint line has the page's color behind it while it shows something, as T3's context strip.
- **Scroll to end**: scrolled up, T3's ScrollToEndButton floats 10 px above the overlay, centered: a 24 px pill, a chevron, "Scroll to end", and `· N queued` while messages wait. Hidden while find is open, as in T3.
- **The top fade**: the timeline fades out under the top 24 px (T3's topbar-scroll-fade), drawn as bands of the page's color since GPUI can't mask; not with a banner over the timeline.
- **The line under the card** shows only a flash message (a result or an error, dim 11 px, amber for 6 s) and the branch at its right end; with neither it is empty. It shows no key hints, and the footer has no permission-mode chip: Woolf wanted both gone. The mode picker stays on its shortcuts (KEYS.md `mode`, `cycleMode`).

## 2. A centered content column

- Timeline, dialogs, queue strip and composer share one column: `max_w(800)`, centered, 24 px side padding. Below ~600 px it shrinks to the pane width with 12 px padding. The composer's column floats over the timeline's (§1).
- Assistant prose and code fill the column. User messages are right-aligned bubbles, at most 85% of the column.
- The scrollbar stays at the pane's edge, not the column's.

## 3. Rich content: code, mermaid, diffs, output

- **Code blocks** are cards:
  - a top strip with the language label and a copy button (✓ for 1.5 s after copying);
  - a monospace body in `settings().font_family`, **syntax highlighted**, horizontal overflow scrollable or wrapped;
  - a cap of 30 lines collapsed, with "Show all N lines".

  The host splits assistant text into blocks and highlights code into spans
  (`syn:<token>` colors). The mod maps those tokens to theme colors:

  | Token | Color |
  |---|---|
  | keyword | `ansi5` |
  | string | `ansi2` |
  | number, literal | `ansi3` |
  | function, title | `ansi4` |
  | type, class | `ansi6` |
  | comment | `dim`, italic |
  | variable, attr, property | `foreground` |
  | meta, tag | `ansi1` |
  | punctuation, operator | `muted` |

  Prose stays in `TextView.markdown`.
- **Mermaid:** a closed ```` ```mermaid ```` block renders as a diagram image (host SVG) with a "Show source" toggle and a click to enlarge (overlay window). If the SVG fails, the host's ASCII box art in monospace takes its place. While the fence is still streaming, show the source as a code block.
- **Images** (T3 Code's `ChatMarkdownMedia`, protocol.md v3.12 (fork)): an answer's markdown images draw where their paragraph was, from the file the host resolved each to (`mdimages.js`). At most 480 px (T3's 30rem) wide and high and the column's width, never enlarged, aspect kept, 8 px corners, a hairline border at 40 % of the border color. An `<img>`'s `width`/`height` bound it: both give its width and aspect, one caps that side. Several in a paragraph wrap in a row, 6 px apart. An image alone in its paragraph holds a 16:9 frame (as wide as it may be, muted fill) while it loads, and shows "⚠ Image unavailable · alt" centered in that frame if it fails; one of several takes no space while it loads and fails as a small pill with the same words. The tooltip is the title, link or source (with the error when it failed). A click opens the viewer (zoom and pan) with the answer's drawn images as a gallery: ← → or the round side buttons page through them, wrapping, and the header says `name (i/n)`. A linked image (`[![…](…)](href)`) whose link is an image is in the gallery with the link's image; another opens its link instead.
  - **Where they sit.** The markdown view can't paint an image, so the mod lays out what holds one (`mdtree.js`): a sentence wraps word by word around its images (each word its own small markdown view, emphasis closed and reopened per word; images sit on the line's foot, as an inline-block does), a list item gets its marker (• , "3.", a 13 px task box) in its first line, a quote a 2 px bar and muted text, a table equal columns with hairlines and a tinted header row. Text there isn't selectable across words, and find marks only the tree's plain markdown.
  - **Unavailable.** A click on "Image unavailable" (the frame or the pill) fetches it again; the tooltip says so.
  - **Right press** (T3 Code's MediaActions), on an image, a frame or a pill, and in the viewer: Copy full path and Copy relative path (a local file; relative only inside the chat's folder) or Copy URL (a web image), Open in default app, Save image, Copy image; the last ones off until the file is there. Save image asks for a folder (Herdr has no save dialog) and saves under the source's own name, as "name (2).png" when that is taken, and says so. Copy image puts the bytes on the clipboard with their MIME type (wl-copy, else xclip; AppleScript on macOS for PNG, JPEG, GIF and BMP). Results and failures ("Could not copy image: …") show on the hint line, in the viewer on its header.
- **Diffs (edit tool):** line-number gutter, +/− tints, syntax highlighting inside lines, hunk headers dim. Collapsed cards show `Edit src/x.ts  +3 −1`.
- **read tool:** the expanded card shows the file excerpt highlighted by extension, with line numbers.
- **bash:** the command in mono with a `$` prompt. Output keeps its **ANSI colors** (host spans), with the exit code as a chip, red when non-zero.
- **Images:** inline thumbnails with rounded corners at the image's aspect ratio, within 320 × 320 px and 60 % of the column, never enlarged (the host sends each size: protocol.md v3.7), click to enlarge.

## 4. Extension status: generic and quiet

We can show only what any extension sends through Pi's standard UI API:
`setStatus` (short keyed text), `setWidget` (keyed text lines), `notify`,
`setTitle`, and the four dialogs. TUI-only APIs (`ctx.ui.custom()`,
`setFooter`, `setHeader`, custom editors) don't exist over RPC, for any app.
So the design is **extension-agnostic**: no per-extension code. It is
keyed, ANSI-to-theme, compact, and never in the way.

- **Statuses** are small dim chips at the right of the composer footer, in key order. Each is truncated to ~28 chars with its full text in a tooltip, and emoji are kept.
  - When they don't fit, `+N` opens a popover listing every status: key, full text.
  - Empty statuses are hidden.
  - A status can be hidden from its popover row (persisted per key in `localStorage`), with "show hidden" at the bottom.
- **Widgets** (multi-line) live in a collapsible tray above the composer. Each shows a one-line summary (key + first line) and expands to its lines. The open/closed state is remembered per key. `belowEditor` widgets go in the tray too, under it.
- **notify** becomes a Herdr toast, plus a dim notice row in the timeline: warnings and errors only, since info would be noise.

## 5. Message actions: time and copy

- On hover over a user or assistant message, an action row fades in under it (Orca/T3 pattern):
  - a timestamp: relative ("2m") under 1 h, else "14:32", the absolute date and time in a tooltip;
  - **copy**: the message's markdown;
  - for user messages, also **edit and resend**, which puts the text in the composer;
  - for a user message with a checkpoint (protocol.md v3.15), **Rewind to here** first, an undo icon (T3 Code's revert button, before copy).
- **Edit from here?** (`rewind.js`) opens a centered dialog over the dimmed chat. Cancel receives initial selection. Tab, Shift+Tab and the horizontal arrows cycle through enabled choices. Enter confirms and Escape cancels. Rewinding restores the prompt and its available image and PDF references to the composer. The preview includes session handoff details, up to six file changes with line counts, and a warning for edits made outside chat. When no files can be restored, only Cancel and **Revert and keep changes** are available. While rewinding, all buttons are disabled.
- Assistant messages also show a subtle **turn footer** after the last block of a run: `Claude Opus 5.5 · 12.4s · 1.2k tok · $0.03`, dim, 11 px (Paseo's `turn-footer`).

## 5b. Find in thread, quotes and replies (t3code)

- **Find** (`findbar.js`): ⌘F (`find`, KEYS.md) opens a bar at the top right of the timeline, as t3code's ThreadFindBar: the field ("Find in thread"), the count (`2/5`; `0/0` in red with no match; "Searching…"; "Search failed" with Retry), previous ↑, next ↓, close ✕. Enter steps to the next match, Shift+Enter to the previous one (both wrap), Esc closes the bar and gives the keyboard back to the composer. ⌘F again selects the query, and a search starts at the first match at or after the top of the screen. The host counts over the whole chat (protocol v3.8 `find`); a match in history not paged in yet pages it in, a match folded into a "Worked for …" row opens that row, and the timeline scrolls to it, about where it sits in a long message. Matches are `<mark>`ed in the message's markdown, t3code's search colors (dark: `#8c6c1f`, the current one `#c96900`; light: `#ffde8b`, `#eea52b`); one in inline code marks the whole code span; one in a code block or a link's address counts and scrolls but isn't marked. While the agent writes, an open find counts again 300 ms after the timeline changes and keeps its current match.
- **Reply** (`quote.js`): an answer's hover row has ↩ "Reply to this response". It puts a "Replying to <the answer's opening>" banner over the composer (a click on the label scrolls to the answer, ✕ "Cancel reply").
- **Quote selection**: a mod can't read a TextView's selection, so quoting goes through the clipboard: while the clipboard holds a passage of an answer (read when the pointer enters it), its hover row also has ❝ "Quote selection" ("Shorten selection", disabled, past 8000 characters). It puts the passage in the composer as an inline chip (❝ and its first 64 characters), where the cursor is.
- **The sent message**: the reply as an inset card first, then the text, with each quote's card where its chip was (t3code's ResponseCard: a dark inset, at most two lines, the quoted words marked in their context). A click goes to the answer. Edit and resend brings the text, the chips and the reply back.

## 6. More that makes it feel right

- **Work groups** (Orca `work-runs`, T3 `TimelineWorkGroupRows`, and the user's own pi-declutter):
  - consecutive tool cards and thinking inside one assistant response fold into one row, e.g. `Ran 3 commands · read 2 files · edited 1 file · 14s`, with the status icon of the worst result;
  - click to expand the cards;
  - the group that is running stays open and shows the live card;
  - a finished group stays collapsed, failed or not, until the person opens it (t3code); its header marks a failure.
- **Work rows** support Up/Down and Tab/Shift+Tab between rendered rows. Enter and Space toggle details. Escape returns focus to the composer. Tool, thought, group and agent timestamps appear on hover or focus. Subagent steps expand inline under an indented rule. Active and completed work times include minutes and hours for longer turns.
- **Worked for** (`rows.js` `foldRun`, T3 Code's turn fold): once a run settles, its work and the replies written on the way fold into one "Worked for Ns" row, leaving the answer on screen. A run whose work failed folds too; a failed or unfinished step after its last reply stays on screen beside the fold, out of its group (T3 Code). The fold keeps on screen the reply before a Stop hook's notice, the reply before an answered question (`AskUserQuestion`), and a real answer that a thin sign-off followed (T3's rules: the sign-off is at most 260 characters with no heading, code block, table or real list; the answer is at least 1.5 times as long, at least 180 characters, not first-person narration such as "Let me check…", with at most 4 housekeeping tools such as TaskStop between them). A run the person stopped (`stopped` on its message) stays unfolded while it is the latest run, failed steps and all; once a newer run exists it folds as "You stopped after Ns" ("You stopped this response" without a time).
- **Thinking:**
  - while it streams, a shimmering "Thinking…" (native `.loop("opacity")`) with elapsed seconds;
  - once done, "Thought for 6s", collapsed and expandable, with the text in dim italic;
  - cut off by a stop (`interrupted`), "Stopped thinking", or its text with a dim "Stopped" after it.
- **A live activity line** at the bottom of the timeline while working: `● Running bash · 8s`, `● Waiting for you`, `● Compacting…`. Use the spinner and native animation, no timers.
  - While a thinking streams, the line says `● Working` and one place counts its seconds: its row, or, under a collapsed agent row, the card's live row (`Thinking… 8s`). A folded card shows the steps at work inside it, at any depth, and a closed group shows each card that has one.
- **A sub-agent's approval in the parent chat** (T3 `ChildThreadApprovals`, `childapprovals.js`): a card above the composer per sub-agent chat that waits on a permission, above the chat's own dialog. "Approval needed from <its name>", what it would run (the command, else the tool's title, else the plan) in the terminal font, scrolling past 160 px, the agent's reason in muted text, then text buttons: Deny, Allow once (the agent's labels), and More for the rest (Always allow) in a small menu above it. A failed answer shows its error in red under them. The cards scroll past 320 px together. No keys: the number keys and Esc stay the chat's own dialog's.
- **Changed files** (T3 Code's ChangedFilesTree): under a finished run's answer, above its footer, a card for the files the run's edit and write cards changed (its sub-agents' too, failed and declined ones not). Its header: `3 changed files +42 -17`, a button that opens or shuts every folder (shown when there are folders) and Open diff. Below, the tree: folders first, then files, sorted by name, a folder whose only child is a folder on one row (`herdr-app/mods/chat`), each with its +/- (a write has no line counts). Folders start shut; turning all of them resets each one. A click on a file opens the run's diff in a dialog at that file (`turndiff.js`): each file with its edits' diffs in order, its path opening the file in the editor. Open diff opens it at the first file. A run with no answer gets the card as a row of its own.
- **Empty state** for a new chat: "Pi" and the cwd, with the composer centered vertically.
- **Clickable file paths** in tool cards (read/edit/write) open the file in an editor:
  - herdr-nvim when installed (look for `mods/herdr-nvim` and its CLI, the way gitview's `nvim.js` does);
  - else `$EDITOR` in a terminal pane right of the chat.
- **Spacing and type:** prose 14 px on a 22 px line, UI chrome 12–13 px, code 12.5 px in the terminal font. One radius scale: 6, 10 and 14 px (the user's bubble: 16).
  - Spacing is on one scale (4, 6, 8, 12, 16, 20, 28), in one place (`herdr-app/mods/chat/space.js`): 28 px above a user message, 16 px after it; 12 px between an answer's paragraphs, lists, code, tables and diagrams; headings 20 px above, 6 px below; 8 px between tool rows or groups and the prose around them; 6 px between cards in a group.
  - The hover actions and the run's footer sit in a 20 px row inside the 28 px turn gap, so a turn has the same spacing with or without them. On an answer in the middle of a run they show over its last line instead.
- **Background work** (T3 Code's background-work row and its Details dialog; `background.js`): while `state.background` lists anything, a strip sits above the composer under the plan strip, also after the turn ends.
  - Its row: a terminal icon (only shells and monitors) or a dashed circle (a subagent among them), then the title as T3 words it: `Running · <label>` for one task (`Waiting · …` when the run waits on it: a subagent, a background task, or an `awaited` one), else `Running 2 commands and 1 subagent`, with the labels after it in muted text; one task's elapsed time; **Details**; **Stop** (every task; `Stopping...` until they're gone).
  - Details opens a centered **Background work** dialog. Escape or Close returns focus to the composer. Each entry includes the task title (its description, else "Command"), Running or Waiting, its command in a bordered mono block, its output (polled every second while open), **Open subagent** (expands the inline steps and scrolls to them) and **Stop** (that task alone).
- **`!command` shells** (`shell.js`): a composer text that starts with `!` (when `capabilities.shell`) is a shell command. The composer's edge and the send button turn green, a `Shell · <folder>` chip leads the footer, and the hint reads "Runs in the chat's folder · the agent sees the output next turn". Enter runs it (`shell`). It shows as a card of its own, never in a work group: the command in mono, `exit N · time` (a spinner while it runs), and the output under it; a click on the head folds the output.
- **Motion:** new items appear at once, in the frame that makes room for them. A fade-in would leave a blank space first, because the rows above move at once (#16). Group expand and collapse animate height (`.transition`). The stick-to-bottom scroll stays instant.

## 7. From T3 Code: limits, the plan card, redirects, model switches

- **Usage limits** (`limits.js`): a chip in the composer footer, after the context meter, with a gauge and the share left of the tightest window (amber at 20 % or less, red at 0; the icon alone in narrow tiers). A click (or `/usage-limits`, offered while the agent reports limits) opens T3's limit windows above it: per window the label and `N% left`, a bar of what's left with a tick where even spending would be (the time left in the window), the pace icon (ahead ↗, on, under ↘, each with T3's tooltip) and `resets in 2h 5m`. Opening it asks the agent for fresh numbers.
- **Recovery banner**: above the composer when the last run stopped on a limit. Gauge, "Usage limit reached", "Resets 15:40" (or "Resumes …", "tomorrow at …", "Reset time unavailable; retry manually"), and T3's two text buttons: Resume at reset / Cancel auto-resume, Snooze until reset / Wake now ("Saving..." while the host answers). No buttons when the reset is unknown.
- **The proposed plan** (`plancard.js`): T3's ProposedPlanCard on the timeline, 16 px radius: a "Plan" badge and the plan's first heading (else "Proposed plan"), a ⋯ menu (Copy to clipboard / Copied!, Download as markdown, Save to workspace), then the markdown without its title. A plan over 900 characters or 20 lines folds to its first 10 lines and "...", faded at the bottom, with Expand plan / Collapse plan under it. Save to workspace opens T3's form inside the card: "Save plan to workspace", "Enter a path relative to <folder>.", the path (the plan's file name to start), Cancel / Save.
- **The MCP sign-in card** (`mcpcard.js`, protocol.md v3.16): T3's McpSignInCard on the timeline, 12 px corners, a border at 60 %, the surface at 70 %, 16 px padding, 12 px gaps. The header: a 36 px square (8 px corners, the background, a border) holding the plug icon (18 px), "Sign in to <server>" (13.5 px medium, truncated), and a primary **Sign in** button (28 px) at the right ("Try again" after a failure; "Starting the sign-in…" with a spinner while the host asks). Under it T3's sentence, "<agent> needs this sign-in to use the server. You'll finish it in your browser." T3's McpSignInDialog runs inside the card, as the plan card's save form does: once the page is open, its description ("Approve access in your browser. If it then opens a page that doesn't load, copy that page's address and paste it here."), **Open sign-in page** (globe) and **Copy link** (copy, then "Copied!"), "Address of the page your browser opened" over a mono field (Enter finishes, Esc cancels), then a row: a spinner and "Waiting for your browser…" ("Finishing the sign-in…") at the left, Cancel (outline) and **Finish sign-in** (primary) at the right. An error is a 12.5 px line in the error color at the bottom. Signed in, the card becomes a quiet row: the plug (13 px, dim), "Signed in to <server>" in muted text and a check in the success color. An agent that can't sign servers in shows only the row "<server> needs a sign-in in <agent>". No toast on success (T3 adds one): the row says it. No server icon or summary: the agents don't report them.
- **Sending during an approval**: the composer stays usable. With a permission card open, Enter declines every open approval and sends the text as a steer.
- **Model switch divider** (`switchrow.js`): T3's TimelineSystemDivider above a user message whose run changed the model or effort: rules either side of "Opus 5.5 → Sonnet 5.5", "High → Low", or both, 11 px, muted. It opens the turn (28 px above it, 8 px to the message).

## 8. The model picker (T3 Code's)

`modelpicker.js` draws T3 Code's ProviderModelPicker with its docked effort column (ModelPickerContent,
ModelPickerSidebar, ModelListRow, ComposerEffortColumn, ComposerPickerFooter). The sizes are T3's Tailwind values
at its desktop breakpoint, with its `--radius` of 8 px; colors map T3's tokens to the theme's: `popover`, `border`
at 70 %, `muted-foreground` → `muted`, `foreground/[0.09]` for a highlighted row, `primary` and `ring` → `accent`,
`warning` (a favorite's star) → `blocked`, `accent` (the trigger's hover) → `hover`. T3's `muted` (white at 3 % in
dark) is the foreground at 1.2 % under the list and the column, 0.9 % under the rail.

- **The trigger**, right of the footer by the send button: 28 px high, 8 px sides, 6 px gaps, 8 px corners, 14 px
  medium text at 80 % (full while open or hovered, with the hover fill): the agent's mark (16 px), the model (at most
  224 px), then the effort level in muted text, 4 px after it (T3's default "label" display, not the bars). No
  chevron, no tooltip, as T3's composer-owned trigger. With no agent yet (a new chat): "Choose model" alone.
- **The popup** opens above the trigger, its left edge on the trigger's (T3's `align="start"`, 4 px over it),
  pushed in from the window's edge: 8 px corners, a border, a large shadow, opaque. 552 px wide: the list part
  (360) and the effort column (192), 346 px high whatever the tab, then the footer. A chat column under 552 px
  stacks them, as T3 below `sm`: the list 224 px high, the column 256 px under it.
- **The rail** (44 px): Favorites (a filled star), a rule, then each installed agent's mark (20 px) in a 36 px
  square button, 4 px apart, 6 px corners, hover at foreground 10 %. A 3 × 20 px bar in the accent color marks the
  open tab, 4 px from the right. The tooltip names the agent. After the chat's first message the other agents are
  dimmed to 50 % and can't be chosen ("… is unavailable in this chat. Start a new chat to switch agents.", T3's
  locked provider). It opens on Favorites when a favorite can be picked and the agent isn't locked, else on the
  chat's agent.
- **Search**: 12 px sides, 10 px above; a 16 px search icon at 55 %, the field (26 px, 14 px text, "Search
  models..."), a rule under it in the accent color while the keys are in the list. Typing hides the rail and
  searches every agent's models (only the chat's agent's once locked): each word must match the name, the
  `provider/id`, the agent's name or the backend; favorites rank higher. An agent with no list yet is found by its
  name.
- **Rows** (32 px, 2 px apart, 8 px sides, 4 px corners, highlight at foreground 9 %): the agent's mark (16 px),
  the name (14 px), a check (14 px) on the chat's model, the backend in 12 px muted at 70 % when the agent has
  several, then the star button (24 px, a 12 px star: filled `blocked` on a favorite, else shown only on the
  highlighted row) and the jump key (`Ctrl+1`…`Ctrl+9`, a 20 px key cap at foreground 7 %) on the first nine. The
  pointer highlights a row, as T3's combobox does. Favorites list favorites only, by agent, and their stars show
  only on the highlighted row; an agent's own tab puts its favorites first.
- **Backends** (T3's sub-providers): an agent with models from several providers (Pi's accounts) lists the models
  it enables (Pi's `enabledModels`) first, then a heading per provider ("Claude Code 2", "2 models", a chevron;
  47 px) that opens its other models; the chat's model's heading starts open. An agent with one provider puts the
  models it doesn't enable under a trailing "Show more" / "Show less" (T3's legacy models).
- **Agents without a list** (their first probe, or one that failed): one "Default model" row, which starts the agent
  on its own default, and a note under the list ("Listing its models...", or why it couldn't), in T3's notice style
  (12 px muted, 12 × 8 px, a rule above). Empty lists say "No favorites yet" or "No models found", centered.
- **The effort column**: a header in the search row's box ("Effort", and the chat's model in 12 px at the right),
  then the model's levels (32 px rows, 2 px apart, a check on the current one; "No effort levels" when it has none,
  or before the chat has an agent). A click or Enter sets it; the popup stays open.
- **The footer**, for an agent with permission modes: T3's permissions menu at the right (a shield, the mode, a
  chevron up; 28 px, 12 px text); its menu opens above it over the column. T3's speed and Ultracode segments have
  nothing to show here.
- **Keys**: ↑↓ move the highlight (wrapping) or, in the rail and the column, their own selection. Enter picks a
  model and moves the keys to its levels, as T3's docked picker: the popup stays until Esc or a press outside.
  ← in an empty search, or ⇧⇥, goes to the rail (↑↓, Enter chooses, → back); → at the end of the search goes to the
  levels (picking the highlighted model first when it isn't the chat's), ← back; Tab toggles list and levels.
  Ctrl+Shift+↑/↓ (⌘ on macOS) switch tab, Ctrl+1…9 pick a jump row. The effort shortcut and `/thinking` open the
  picker with the keys in the levels.
- **Favorites** are kept in the mod's `localStorage` (`herdr-chat.favorites`, `agent:provider/id`), shared by
  every chat of this mod copy, as T3 keeps them per environment.

What T3 does that this doesn't, and why:

- No smooth scrolling, scroll fades or virtualization: the list shows the whole rows that fit and the wheel and
  keys move it by rows (GPUI can't clip half a row or mask a fade in a mod).
- No animations: the popup's scale-in, the rail bar's slide.
- Tooltips are GPUI's, under the pointer; T3 puts the rail's to the left. A cut-off model name gets no tooltip (a
  mod can't tell whether text was cut).
- No typed-letter jump in the effort column (the search field keeps the keyboard), no Shift+Enter multi-select
  (T3's only with several models selected), no keyboard in the permissions menu.
- No "New", "Unavailable" or instance badges, no provider setup or update notices, no speed or Ultracode controls,
  no effort bars setting: the agents don't report any of it.
- No glass: the popup is opaque. No touch handling, no background scroll lock (the popup already takes the wheel).

## Out of scope for v2

Remote machines, text selection across messages, find-in-chat.
