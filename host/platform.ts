import { homedir } from "node:os";
import { join } from "node:path";

// The OS the host acts for: process.platform, or HERDR_CHAT_PLATFORM when set
// (protocol.md "Host env"). The tests set it to run the Linux clipboard and
// ImageMagick paths on any machine, with stand-in tools on PATH.
export const OS = (process.env.HERDR_CHAT_PLATFORM || process.platform) as NodeJS.Platform;
export const IS_MAC = OS === "darwin";
export const IS_WIN = OS === "win32";

export function desktopRoots() {
  return [process.env.XDG_DATA_HOME || join(homedir(), ".local/share"), ...(process.env.XDG_DATA_DIRS || "/usr/local/share:/usr/share").split(":")].filter(root => root.startsWith("/"));
}

export function desktopIconCandidates(name: string): string[] {
  if (OS !== "linux" || !/^[a-z0-9][a-z0-9_.-]{0,79}$/i.test(name)) return [];
  return desktopRoots().flatMap(root => [
    ...[48, 32, 64, 128, 256].map(n => join(root, "icons/hicolor", n + "x" + n, "apps", name + ".png")),
    join(root, "icons/hicolor/scalable/apps", name + ".svg"),
    join(root, "pixmaps", name + ".png"),
  ]);
}
