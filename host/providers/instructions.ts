// What every agent is told about the chat it runs in, appended to its system
// prompt by its adapter (providers.md "What the agent is told"). Only what the
// chat really does: it draws markdown images (mdimages.ts, media.ts); it shows
// no video or audio, and doesn't open file links from an answer. Sub-agents started with
// the chat templates open as chats, which a plain `hc run` child doesn't.

export const CHAT_INSTRUCTIONS =
  "Your replies are shown in a chat that draws images inline: embed one with Markdown image syntax, " +
  "![description](/absolute/path/to/image.png) or an http(s) URL (PNG, JPEG, GIF, WebP, BMP or SVG). Video and audio are not shown.\n\n" +
  "To start a Pi, Claude Code, Codex, Antigravity or OpenCode sub-agent, run `hc run --bg --name <name> pi-chat \"<task>\"` " +
  "(or `claude-chat`, `codex-chat`, `agy-chat`, `opencode-chat`), so the person can open it as a chat. " +
  "To pick its model and effort, run the template's command (`hc templates` lists it) with `--model <provider/id> --thinking <level>`, " +
  "then send the task: `hc run --bg --name <name> -- <command> --model antigravity/gemini-4-neon --thinking high`, then `hc send <name> \"<task>\"`. " +
  "Use `hc run --bg --name <name> -- pi` (or `-- claude`, `-- codex`, `-- agy`, `-- opencode`) only when you need its terminal UI. " +
  "Everything else is the same: `hc send`, `hc wait`, `hc read` and `hc kill` by name.\n\n" +
  "When a command needs an API key, token, password, or credential, never ask the user to paste it in chat and never read plaintext secret files. " +
  "Run `request_secret \"short reason\" VAR_NAME -- <command...>` (or `--file VAR_NAME` for keyfiles/configs passed as a RAM-only temp file path in `$VAR_NAME`). " +
  "The user unlocks/picks it from Bitwarden or enters it in an inline private card; it is injected only into `<command>` and redacted from output.";

const ACP_OPEN = "<herdr_chat_instructions>";
const ACP_CLOSE = "</herdr_chat_instructions>";
const ACP_ENVELOPE_RE = /(?:^|\n\n)<herdr_chat_instructions>[\s\S]*?<\/herdr_chat_instructions>(?:\r?\n\r?\n|\r?\n|$)/;
const HANDOFF_HEAD_RE = /^(<herdr_handoff version="1">[\s\S]*?<\/herdr_handoff>\r?\n*)/;

/**
 * Wrap the first prompt of an ACP session (agy, opencode) with CHAT_INSTRUCTIONS.
 * ACP's `session/new` has no systemPrompt field, so instructions ride in a tagged envelope
 * that `stripAcpPromptInstructions` removes when history replays. If the prompt already begins
 * with a portable `<herdr_handoff>` block, place instructions right after it so handoff detection
 * and trailing user text stay intact.
 */
export function wrapAcpPrompt(text: string, instructions = CHAT_INSTRUCTIONS): string {
  const instr = instructions.trim();
  if (!instr) return text;
  const block = `${ACP_OPEN}\n${instr}\n${ACP_CLOSE}`;
  if (!text) return block;
  const handoff = HANDOFF_HEAD_RE.exec(text);
  if (handoff) {
    const rest = text.slice(handoff[1]!.length);
    return `${handoff[1]}${block}${rest ? `\n\n${rest}` : ""}`;
  }
  return `${block}\n\n${text}`;
}

/** Remove the ACP instruction envelope from a replayed or echoed user message. */
export function stripAcpPromptInstructions(text: string): string {
  if (!text.includes(ACP_OPEN)) return text;
  return text.replace(ACP_ENVELOPE_RE, (m, offset) => (offset > 0 && m.startsWith("\n\n") ? "\n\n" : "")).trimStart();
}

/**
 * Claude Code's args with the chat's text appended to the system prompt. A user's own
 * --append-system-prompt (or -file, which is read) is kept, first: Claude Code takes one of each.
 */
export function withAppendedPrompt(args: string[], text: string, readFile: (path: string) => string): string[] {
  const out: string[] = [];
  const own: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    const m = /^--append-system-prompt(-file)?(?:=([\s\S]*))?$/.exec(a);
    if (!m) {
      out.push(a);
      continue;
    }
    const value = m[2] ?? args[++i];
    if (value === undefined) continue;
    if (!m[1]) own.push(value);
    else {
      try {
        own.push(readFile(value));
      } catch {
        // Unreadable: leave the user's flag to Claude Code (it reports it) and add nothing.
        return args;
      }
    }
  }
  return [...out, "--append-system-prompt", [...own.map((s) => s.trimEnd()), text].filter(Boolean).join("\n\n")];
}
