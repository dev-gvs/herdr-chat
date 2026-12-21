// The platform's key facts, in one place. macOS has Cmd for the app's own
// keys; on Linux (and Windows) Ctrl does that work, Super belongs to the
// desktop, and Ctrl+C and the other Ctrl editing keys are a text field's.

import os from "os";
import * as herdr from "herdr";
import { firstKeystroke } from "./chord.js";

// The app's runtime says "macos" (not Node's "darwin").
const mac = os.platform() === "macos";

// GPUI's text fields' Ctrl editing keys off macOS (gpui-kit crates/base/src/input/base/state.rs).
// On macOS the defaults use none of the fields' ⌘ keys, and a chord you bind there wins, as it always has.
const FIELD_KEYS = ["ctrl-a", "ctrl-c", "ctrl-x", "ctrl-v", "ctrl-z", "ctrl-y", "ctrl-f", "ctrl-h", "ctrl-.", "ctrl-[", "ctrl-]",
  "ctrl-left", "ctrl-right", "ctrl-home", "ctrl-end", "ctrl-shift-left", "ctrl-shift-right", "ctrl-shift-home", "ctrl-shift-end",
  "ctrl-backspace", "ctrl-delete"];
const fieldKeys = new Set(mac ? [] : FIELD_KEYS);

export const PLATFORM = {
  mono: mac ? "Menlo" : ["windows", "win32"].includes(os.platform()) ? "Consolas" : "Liberation Mono",
  mac,
  /** Windows: no sh, /bin/pwd or kill for exec. The runtime's name for it: "windows" as its "macos", or Node's "win32". */
  win: ["windows", "win32"].includes(os.platform()),
  /** The chords that differ from keys.default.json here (shortcuts.js merges them over it); null on macOS. */
  keyOverrides: mac ? null : "keys.default.linux.json",
  /** Submits the editor dialog, where Enter is a new line. */
  submitChord: mac ? "cmd-enter" : "ctrl-enter",
  /**
   * More keys the composer pastes on, besides the field's own. Linux: a terminal app's paste keys, since
   * dictation tools and clipboard managers paste into a terminal app's window with Ctrl+Shift+V or
   * Shift+Insert, whatever its pane shows. Both paste the clipboard here, as GTK and Qt apps do
   * (an X11 terminal's Shift+Insert pastes the PRIMARY selection instead).
   */
  pasteChords: mac ? ["cmd-v"] : ["ctrl-v", "ctrl-shift-v", "shift-insert"],
  /** How the viewer's hint writes "zoom with the modifier and the wheel". */
  zoomScroll: mac ? "⌘ scroll" : "Ctrl+scroll",
  /** Whether a chord's first key is a text field's own (copy, select all…): the chat leaves it to the field. */
  fieldOwns: (chord) => fieldKeys.has(firstKeystroke(chord, mac)),
};

let motionPreference;
let checkedAt = 0;
export function reducedMotion() {
  if (motionPreference && Date.now() - checkedAt < 12000) return motionPreference;
  checkedAt = Date.now();
  const [cmd, args] = PLATFORM.win
    ? ["reg.exe", ["query", "HKCU\\Control Panel\\Desktop\\WindowMetrics", "/v", "MinAnimate"]]
    : mac ? ["defaults", ["read", "com.apple.universalaccess", "reduceMotion"]]
    : ["sh", ["-c", `case "$XDG_CURRENT_DESKTOP" in
      *KDE*) kreadconfig6 --file kdeglobals --group KDE --key AnimationDurationFactor --default 1 ;;
      *XFCE*) xfconf-query -c xsettings -p /Net/EnableAnimations ;;
      *Cinnamon*) gsettings get org.cinnamon.desktop.interface enable-animations ;;
      *) gsettings get org.gnome.desktop.interface enable-animations ;;
    esac`]];
  return motionPreference = herdr.exec(cmd, args, { timeout: 1500 }).then(r => r.code === 0 &&
    (PLATFORM.win ? /MinAnimate\s+REG_SZ\s+0/.test(r.stdout) : mac ? r.stdout.trim() === "1" :
      /^(?:false|0(?:\.0+)?)$/.test(r.stdout.trim()))).catch(() => false);
}
