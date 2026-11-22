// A proposed plan's file (T3 Code's proposedPlan.ts): its name from the plan's
// first heading, and the two ways the card saves it: into the chat's folder
// (Save to workspace) and into ~/Downloads (Download as markdown).
import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

export function planTitle(markdown: string): string | null {
  const heading = /^\s{0,3}#{1,6}\s+(.+)$/m.exec(markdown)?.[1]?.trim();
  return heading ? heading : null;
}

export function planFilename(markdown: string): string {
  const name = (planTitle(markdown) ?? "plan")
    .toLowerCase()
    .replace(/[`'".,!?()[\]{}]+/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `${name || "plan"}.md`;
}

export function planExport(markdown: string): string {
  return `${markdown.trimEnd()}\n`;
}

/** Writes the plan to `path`, relative to `cwd`; the path must stay inside it. Returns the absolute path. */
export function savePlanToWorkspace(markdown: string, cwd: string, path: string): string {
  const rel = path.trim();
  if (!rel) throw new Error("Enter a workspace path");
  const abs = resolve(cwd, rel);
  const inside = relative(cwd, abs);
  if (!inside || inside.startsWith("..") || isAbsolute(inside)) throw new Error(`${rel} is outside ${cwd}`);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, planExport(markdown));
  return abs;
}

/** A browser's download: ~/Downloads/<name>.md, numbered rather than overwriting one already there. */
export function downloadPlan(markdown: string, dir = join(homedir(), "Downloads")): string {
  mkdirSync(dir, { recursive: true });
  const name = planFilename(markdown);
  const stem = name.replace(/\.md$/, "");
  let abs = join(dir, name);
  for (let n = 1; existsSync(abs); n++) abs = join(dir, `${stem} (${n}).md`);
  writeFileSync(abs, planExport(markdown));
  return abs;
}
