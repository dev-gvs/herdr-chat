// A user message that invokes skills → the skills (drawn as pills) and what
// the person typed after them. As typed, a message runs its skills from the
// front: `/a /b rest`. The core splits it once, by the chat's skill commands,
// and hands that split to the adapter, which says the skills its agent's way.
// Read back, an agent that echoes skills its own way is named by its adapter
// (`user_message.skills`: Pi's expanded blocks, Codex's skill inputs);
// otherwise the message is as typed, and this split runs again.
import { open } from "node:fs/promises";
import type { SkillLead, SkillRef } from "./providers/types.ts";

export type { SkillLead, SkillRef };

/** A skill command → its ref: Pi's `skill:name` is named `name`. */
export function skillRef(command: string): SkillRef {
  return { name: command.replace(/^skill:/, ""), command };
}

/**
 * The skills a message starts with, by the chat's skill commands: `/a /b rest`.
 * `skills`: the names of the chat's commands whose source is "skill". A skill
 * named twice runs once.
 */
export function splitSkills(text: string, skills: Iterable<string>): SkillLead | null {
  const known = new Set(skills);
  const out: SkillRef[] = [];
  let rest = text.trim();
  for (let m; (m = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(rest)) && known.has(m[1]!); rest = (m[2] ?? "").trim()) {
    if (!out.some((s) => s.command === m![1])) out.push(skillRef(m[1]!));
  }
  return out.length ? { skills: out, rest } : null;
}

/** The message as the person would type it again: `/a /b rest`. */
export function typedText(text: string, skills: readonly SkillRef[] | undefined): string {
  const lead = (skills ?? []).map((s) => `/${s.command}`).join(" ");
  return lead ? `${lead}${text ? ` ${text}` : ""}` : text;
}

export async function editableSkill(path: string): Promise<string> {
  const file = await open(path, "r");
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 256 * 1024) throw new Error("Skill is unavailable or too large");
    const data = await file.readFile();
    if (data.length !== stat.size) throw new Error("Skill changed while reading");
    let text = new TextDecoder("utf-8", { fatal: true }).decode(data).replace(/\r\n?/g, "\n");
    if (/^---[ \t]*(\n|$)/.test(text)) {
      const header = /^---[ \t]*\n(?:.*\n)*?---[ \t]*(?:\n|$)/.exec(text);
      if (!header) throw new Error("Incomplete skill frontmatter");
      text = text.slice(header[0].length);
    }
    if (!text.trim() || text.includes("\0")) throw new Error("No editable skill text");
    return text.trim();
  } finally {
    await file.close();
  }
}
