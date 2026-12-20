export function startingLabel(name, phase) {
  switch (phase) {
    case "plugins": return `Loading ${name} plugins`;
    case "mcp": return `Starting ${name} MCP servers`;
    case "hooks": return `Loading ${name} hooks`;
    case "skills": return `Loading ${name} rules and skills`;
    case "resume": return `Resuming ${name} session`;
    case "connecting": return `Connecting to ${name}`;
    default: return `Starting ${name}`;
  }
}

function previewLine(text) {
  const title = /^\s*\*\*([^*\r\n]+)\*\*[ \t]*(?:\r?\n|$)/.exec(text)?.[1];
  const plain = (title || text).replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s*(?:#{1,6}|[-*+]|\d+\.)\s+/gm, "").replace(/\*\*|~~|`+/g, "")
    .replace(/(^|\s)([_*])([^\n]+?)\2(?=\W|$)/g, "$1$3").replace(/\s+/g, " ").trim();
  if (title) return plain;
  const end = /[.!?]["'”’)]?(?=\s)|[。！？]["'”’）」』]?/.exec(plain);
  return end ? plain.slice(0, end.index + end[0].length) : plain;
}

export function liveActivity(state, items, provider, visibility, dialog) {
  if (dialog) return { text: "Waiting for you", waiting: true, since: null };
  if (state.phase === "starting") return { text: startingLabel(provider, state.startingPhase), starting: true };
  if (state.phase !== "working") return null;
  let preview, since, waiting = 0, visible = false;
  const hidden = visibility === "zen" || visibility === "hideAll";
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it.parent) continue;
    if (it.kind === "user") { since = it.ts; break; }
    if (it.kind === "tool" && (it.status === "running" || it.status === "pending")) {
      if (it.detail?.agentType === "wait") waiting += it.detail.count || 1;
      else if (!hidden || it.shell) visible = true;
    }
    if (it.kind === "assistant" || it.kind === "thinking") {
      if (it.streaming && (it.kind === "assistant" ? it.text?.trim() : !hidden)) return null;
      if (!preview && visibility === "zen" && it.text?.trim()) {
        preview = previewLine(it.text);
      }
    }
  }
  if (waiting) return { text: `Waiting on ${waiting} subagent${waiting === 1 ? "" : "s"}`, bot: true, since };
  if (visible) return null;
  return { text: preview || "Thinking", since };
}
