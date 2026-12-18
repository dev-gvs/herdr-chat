// The OS the host acts for: process.platform, or HERDR_CHAT_PLATFORM when set
// (protocol.md "Host env"). The tests set it to run the Linux clipboard and
// ImageMagick paths on any machine, with stand-in tools on PATH.
export const OS = (process.env.HERDR_CHAT_PLATFORM || process.platform) as NodeJS.Platform;
export const IS_MAC = OS === "darwin";
export const IS_WIN = OS === "win32";

export function desktopIconCandidates(name: string): string[] {
  if (OS !== "linux" || !/^[a-z0-9][a-z0-9_.-]{0,79}$/i.test(name)) return [];
  return [...[32, 48, 64, 128, 256].map(n => `/usr/share/icons/hicolor/${n}x${n}/apps/${name}.png`), `/usr/share/pixmaps/${name}.png`];
}
