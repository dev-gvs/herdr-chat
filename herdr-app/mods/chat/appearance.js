export const appearanceKey = chat => "herdr-chat:appearance:" + chat;

export function loadAppearance(chat) {
  try {
    const value = JSON.parse(localStorage.getItem(appearanceKey(chat)));
    return value && typeof value === "object" ? value : {};
  } catch { return {}; }
}

export function changeAppearance(current, rest) {
  if (/^clock (12|24|locale)$/.test(rest)) return { ...current, clock: rest.slice(6) };
  if (/^diff (default|blue-orange)$/.test(rest)) return { ...current, diff: rest.slice(5) };
  if (/^motion (on|off)$/.test(rest)) return { ...current, motion: rest.endsWith("on") };
  if (rest === "reset") return {};
  if (/^contrast (on|off)$/.test(rest)) return { ...current, contrast: rest.endsWith("on") };
  const m = /^(ui|prose|composer|code) +(\d{1,2}(?:\.5)?)(?: +(.{1,80}))?$/.exec(rest);
  if (!m || +m[2] < 10 || +m[2] > (m[1] === "ui" ? 16 : 22)) return null;
  return { ...current, [m[1]]: { size: +m[2], family: m[3]?.trim() } };
}

export function font(el, style, fallback) {
  el = el.text_size(style?.size ?? fallback);
  return style?.family ? el.font_family(style.family) : el;
}

export const codeHeight = appearance => (appearance?.code?.size ?? 14) * 1.375;

export const uiSize = (c, base) => Math.round(base * (c.appearance?.ui?.size ?? 13) / 13 * 2) / 2;

// T3 Code roots `rem` at 16 layout px (scaled by interface font size); Herdr's
// `window.rem_size()` is `ui_font_size * zoom` (13 at default), which would shrink
// rem-based layout metrics and double-scale under UI zoom.
export const remPx = (appearance) => 16 * (appearance?.ui?.size ?? 13) / 13;

export function diffTheme(t, appearance, dark) {
  return appearance?.diff === "blue-orange" ? { ...t, diffAdd: dark ? "#51a2ff" : "#155dfc", diffDelete: dark ? "#ff8904" : "#f54900" } : t;
}
