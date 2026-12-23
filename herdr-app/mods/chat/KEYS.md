# Chat shortcuts

The chat binds these keys in its own key context only: they work while the
chat pane has the keyboard, never in a terminal pane, and none of them is one
of Herdr's keys or a key in the shipped `keys.json`. The same actions work for
every agent. An action the agent can't do (permission modes for Pi, effort for
a model without levels) says so in the hint line under the composer.

The defaults below are macOS's (`keys.default.json`).

**On Linux and Windows** `keys.default.linux.json` replaces the chords that differ there:
Ctrl where macOS has ⌘ (Super belongs to the desktop), on chords that Herdr's
own Linux keys, the desktop and the chat's text fields leave free:

| Action | Linux default |
|---|---|
| `model` / `effort` / `mode` | Ctrl+Shift+M / Ctrl+Shift+I / Ctrl+Shift+A |
| `tui` | Ctrl+Alt+Shift+T |
| `resume` | Ctrl+Shift+R |
| `latest` | Ctrl+Shift+↓ |
| `focusComposer` | Ctrl+L |
| `newChat` | Ctrl+Alt+N |
| `find` | Ctrl+Shift+F |
| `copyThread` | Ctrl+Alt+Shift+C |
| `toggleRead` | Ctrl+Alt+U |
| `stash` | Ctrl+S |
| `citeSelection` | Ctrl+Alt+C |

The others are the same as on macOS. Ctrl+C is a text field's copy there, so
`stop` on Ctrl+C works outside the composer and the pickers' fields only (the
Stop button's tooltip leaves it out); Esc stops the run anywhere. Checked
against Herdr 0.1.16's Linux keys, gpui-kit's text fields
(`crates/base/src/input/base/state.rs`), GNOME's defaults
(`org.gnome.desktop.wm.keybindings`, gnome-shell, gnome-settings-daemon's
media keys with Ubuntu's Ctrl+Alt+T) and KDE Plasma's (KWin, plasma-workspace,
Konsole's Ctrl+Alt+T).

| Action | Default | What it does |
|---|---|---|
| `steerQueued` | Cmd/Ctrl+Shift+Enter | Steer with the first queued follow-up. |
| `editQueued` | Alt+Up | Edit the last available queued message. |
| `steer` | ↩ (`enter`) | Sends the message. While the agent works, it **steers**: the message joins the Steer queue and reaches the agent at its next step. |
| `followUp` | ⌥↩ (`alt-enter`) | Sends the message. While the agent works, it **queues a follow-up**: the message waits in the Follow-up queue and is sent when the run ends, one per run. |
| `model` | ⇧⌘M (`cmd-shift-m`) | Opens the model picker. Press it again to close the picker. In the picker: ↑↓ move, Enter picks (the picker stays open on the model's effort levels), → at the end of the search goes to the effort levels and ← back, ← in an empty search or ⇧⇥ goes to the agents on the left, ⇧⌘↑ / ⇧⌘↓ switch agent, ⌘1–⌘9 pick one of the first nine models, Esc closes it. These are fixed. |
| `effort` | ⇧⌘T (`cmd-shift-t`) | Opens the model picker with the keyboard in the model's effort levels. |
| `copyThread` | ⌘⌥⇧C | Copy the active chat terminal address or its chat ID when disconnected. |
| `toggleRead` | ⌘⌥U | Toggle an idle chat between read and unread. |
| `previousEffort` | Ctrl+Shift+, | Step back through the model’s thinking levels. |
| `cycleEffort` | Ctrl+Shift+. | Switches to the next thinking level the model allows, wrapping around, and says it in the hint line ("Thinking: high"). It works only in the composer, and not while a menu is open. |
| `mode` | ⇧⌘A (`cmd-shift-a`) | Opens the permission-mode picker (Claude Code, Codex, Antigravity, OpenCode). |
| `cycleMode` | ⇧⇥ (`shift-tab`) | Switches to the next permission mode. For an agent with no permission modes (Pi), it switches to the next thinking level. It works only in the composer, and not while a menu is open. |
| `stop` | ⌃C (`ctrl-c`) | Stops the agent's run. Esc stops it too. |
| `tui` | ⌥⌘T (`cmd-alt-t`) | Continues the chat in the agent's own terminal UI (`/tui`). |
| `resume` | ⇧⌘R (`cmd-shift-r`) | Opens the sessions picker (`/resume`). |
| `latest` | ⇧⌘B (`cmd-shift-b`) | Scrolls to the latest message. |
| `previousTurn` | none | Jumps to the previous user turn in the timeline. |
| `nextTurn` | none | Jumps to the next user turn in the timeline. |
| `focusComposer` | ⌘L (`cmd-l`) | Puts the keyboard back in the composer and closes an open picker. |
| `newChat` | ⇧⌘N (`cmd-shift-n`) | Opens a new chat tab with the same agent in the same folder. |
| `find` | ⌘F (`cmd-f`) | Opens the find bar over the chat, or puts the keyboard back in it with its text selected. In the field, Enter goes to the next match, Shift+Enter to the previous one, Esc closes it. |
| `stash` | ⌘S (`cmd-s`) | T3 Code's prompt stash: puts the composer's prompt aside (its quotes, reply and images with it) and empties the composer. On an empty composer it puts back the only stashed prompt, or opens the list (the bookmark chip in the footer). Use ↑ and ↓ to select, Enter to restore, Ctrl+Backspace to delete and Escape to close. A prompt put back goes after what the composer has. |
| `citeSelection` | ⌥⌘C (`cmd-alt-c`) | Cites the active selection in an assistant response or proposed plan and opens the comment editor at the selection. When the selection toolbar is shown, press Tab to focus it, ← / → (or Tab / Shift+Tab) to move between actions, Enter or Space to run the focused action, and Esc to dismiss it. |

While working, Ctrl-click Send (Cmd-click on macOS) to queue. Alt+Enter on an empty draft steers with the first follow-up.

`steer` and `followUp` work in the composer only. In a menu Enter picks, and
on an approval card with nothing typed it answers. Shift+Enter is always a new
line. If you unbind `steer` (or move it to another chord), Enter in the composer
types a new line.

## Markdown and context

- Shift+Enter continues a list or task, ends an empty item, or keeps the indentation inside a code fence. Tab and Shift+Tab change list nesting or code indentation.
- Type the start of a fenced block and a language prefix. Pick a language with Enter or Tab.
- Use Ctrl+B, Ctrl+I, Ctrl+E or Ctrl+Shift+X for bold, italic, inline code or strikethrough. On macOS use Cmd instead of Ctrl. Click formatted text to edit its source or a task box to toggle it. Use `/rich-text` to toggle live formatting.
- Click a citation to comment. Enter saves. Esc cancels and asks before discarding unsaved changes. Click a context chip to review or remove it.
- Select text in a Herdr terminal and choose **Add to chat** above the composer. Side chats have **Add to chat** below the composer. In a response fork, use **Merge back**. Review the resulting draft before sending it.
- Click a queued follow-up to edit it. Enter saves and Esc cancels. Use the arrows to reorder pending follow-ups.
- Use `/activity` to choose Show all, Hide successful, Hide all or Zen. Open Find to search all activity.

## Cards

With nothing typed in the composer, a card the agent waits on takes the keys:

- An approval card: 1–9 pick a choice, Enter the allow choice, Esc denies.
  With text typed, `steer` (Enter) declines every waiting approval and sends
  the text as the redirect (T3 Code).
- The plan card's Save to workspace form: Enter saves, Esc cancels.
- The MCP sign-in card's address field: Enter finishes the sign-in, Esc cancels.
- The rewind card ("Rewind to here" on a message): Esc cancels. Its buttons
  take no key: a rewind that reverts files is a click.
- A question card shows one question at a time. ↑↓ highlight an option and
  1–9 choose it. A single choice advances after 200 ms. Space toggles
  multiple choices. Enter accepts the highlighted answer or submits when
  all questions have answers. Previous lets you revise an answer.
  In the answer editor, digits type normally and Alt+1–9 choose options.
  Esc returns to the options. Click the header to collapse the card and
  return to your unsent draft.

A digit held down counts once (T3 Code): its repeats don't toggle an option
back and forth or answer the next card, and once its card has closed they
don't type the digit into the composer.

## The image viewer

An enlarged image or diagram (a click on it) opens in a dialog with fixed keys:
⌘ or Ctrl + scroll zooms, scroll and drag pan, + / − zoom, 0 fits, 1 shows
100 %, Esc closes. An answer's image opens with the answer's other images:
← and → go to the previous and next one, wrapping (T3 Code).

## The queue

The lanes above the composer hold what you sent while the agent works, oldest
first. On each row you can:
- click it: the text (and its images) goes back into the composer and leaves
  the queue. Sending puts it back: a follow-up back with the follow-ups, a
  steer as a steer;
- ⇄: a follow-up steers now; a steer waits for the run's end instead;
- ×: remove it.

Esc while the agent works stops it, and both lanes come back into the composer.

A steer that the agent already has can't always be taken back. Pi and Claude
Code let it go until the agent takes it. Codex has no way back, so its steer
rows have no ×, ⇄ or click. Antigravity takes no steers: Enter while it
works queues a follow-up too. Follow-ups always do: the chat holds them, not
the agent.

The keys that open a chat (the launcher, ⌘I by default, and one per agent)
aren't chat keys: they are Herdr's global keys. Set them in the `"global"`
part of the same file, then run `./install.sh` again (it puts them in Herdr's
`keys.json`):

```json
{ "global": { "open": "cmd-i", "pi": "cmd-j p", "claude": null, "codex": null } }
```

`open` is the launcher (`mod.open:new-chat`), `pi`/`claude`/`codex`/`agy`/`opencode` open that
agent's chat at once (`new-chat.pi`…). Left out: the default (⌘I for `open`,
⌘J A when ⌘I is taken; on Linux and Windows Ctrl+Alt+Shift+P; the others unbound). A chord you choose replaces what
had it, and uninstall puts that back. In the launcher, P, C and X pick.

macOS turns ⌘. into Esc before an app sees it, so `stop` uses ⌃C.

## Your own keys

Put your overrides in `~/.config/herdr-app/data/herdr-chat/keys.json`. It uses the
same shape as `keys.default.json` in this folder, and goes over the defaults
(on Linux, over the Linux ones):

```json
{
  "model": "cmd-shift-y",
  "stop": null,
  "latest": ["cmd-shift-b", "cmd-shift-down"]
}
```

- A string binds one chord. A list binds several.
- `null` unbinds the action.
- Actions you leave out keep their defaults.
- Chords use Herdr's spelling: `cmd`, `ctrl`, `alt`, `shift`, joined with `-`.
  A space separates the steps of a sequence. `cmd` is the platform key: ⌘ on
  macOS, Super on Linux (where the desktop often takes it), so on Linux you
  usually want `ctrl`. The chat and the installer show `cmd` as "Super" there.
- On Linux a chord that is a text field's own key (Ctrl+C, Ctrl+A, Ctrl+Z,
  Ctrl+End and the other Ctrl editing keys) works outside the chat's text
  fields only, whatever action you bind it to: inside them it stays theirs.
- A chord you give one action leaves the action that has it by default. For
  example `{"cycleEffort": "shift-tab"}` takes Shift+Tab from `cycleMode`, so
  you don't have to unbind `cycleMode` too.
- If a chord is invalid, only its own action loses its binding. The chat's
  debug dump lists the error under `keyErrors`, along with a chord you bound
  to two actions.

Pi's TUI keys, for example:

```json
{
  "model": "ctrl-l",
  "cycleEffort": "shift-tab",
  "cycleMode": null
}
```

Nothing in the composer binds ⌃L, so `ctrl-l` reaches the chat's action.

The chat reads the file when it starts. After you edit it, restart the app.
A mod reload rebinds your keys too, but a key that you removed can stay bound
until the app restarts.

Tooltips (the model, effort and mode chips, the Stop button), picker titles and
the `/` menu (`/model`, `/thinking`, `/resume`, `/tui`) show the key that is
bound now.

## Chat commands

- `/side` or `/btw` followed by an optional question opens a side chat with the question ready to review.
- `/font diff blue-orange` switches diff colors for this chat. Use `/font diff default` to restore them.
- `/font motion off` disables message streaming fades. Use `/font motion on` to restore them.
