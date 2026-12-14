# The platform's input, in one place: macOS (the host) or Linux (the test box,
# tests/box, or outside it the run's own headless KWin: KWIN, set by lib.sh). Sourced by lib.sh and dev-ctl.sh; needs E2E (this folder), PY (a
# python3, with pyobjc's Quartz on macOS) and APP_PID (when a function runs).
#
#   keys SPEC...       keys.py's specs: macOS posts them to the app's process (keys.py),
#                      Linux types them on the box's display (x11input.py spec, XTest)
#   click X Y          Linux: a left click at window pt X, Y on the box's display. macOS refuses:
#                      the app takes no mouse event posted to its process
#   wheel X0:X1 Y DY   one real wheel step up at row Y. macOS: DY pt at the first point of
#                      X0..X1 no other window covers (it moves your pointer for a moment,
#                      so flows run it only with E2E_WHEEL=1). Linux: one notch at X0 on the
#                      box's own pointer (DY is ignored: X11 wheels have notches, not pixels)
#   PK                 the modifier the app's own keys use here, as a keys.py modifier:
#                      macOS's ⌘ (cmd), Ctrl elsewhere (ctrl)
OS=$(uname -s)
if [ "$OS" = Darwin ]; then
  PK=cmd
  keys() { "$PY" "$E2E/keys.py" "$APP_PID" "$@"; }
  click() { echo "click: the app takes no synthetic mouse events on macOS; use the test box (tests/box)" >&2; return 2; }
  wheel() { "$PY" "$E2E/wheel.py" "$APP_PID" "$@"; }
elif [ -n "${KWIN:-}" ]; then
  PK=ctrl
  # wlinput.py: org_kde_kwin_fake_input in the run's KWin, where the maximized window's points are screen points.
  keys() { if [ -n "${HELPER_W:-}" ] && [[ "$*" != *$'\n'* ]] && [[ "$*" != *$'\t'* ]]; then helper_call keys "$@" >/dev/null; else python3 -B "$E2E/keys.py" 0 "$@"; fi; }
  click() { if [ -n "${HELPER_W:-}" ]; then helper_call pointer "$1" "$2" "" 0 >/dev/null; else python3 -B -c 'import sys; sys.path.insert(0, sys.argv[1]); import wlinput; wlinput.pointer(float(sys.argv[2]), float(sys.argv[3]))' "$E2E" "$1" "$2"; fi; }
  wheel() { if [ -n "${HELPER_W:-}" ]; then helper_call pointer "${1%%:*}" "$2" wheel "$3" >/dev/null; else python3 -B -c 'import sys; sys.path.insert(0, sys.argv[1]); import wlinput; wlinput.pointer(float(sys.argv[2]), float(sys.argv[3]), "wheel", float(sys.argv[4]))' "$E2E" "${1%%:*}" "$2" "$3"; fi; }
  hover() { if [ -n "${HELPER_W:-}" ]; then helper_call pointer "$1" "$2" move 0 >/dev/null; else python3 -B -c 'import sys; sys.path.insert(0, sys.argv[1]); import wlinput; wlinput.pointer(float(sys.argv[2]), float(sys.argv[3]), "move")' "$E2E" "$1" "$2"; fi; }
  drag() { if [ -n "${HELPER_W:-}" ]; then helper_call drag "$1" "$2" "$3" "$4" >/dev/null; else python3 -B -c 'import sys; sys.path.insert(0, sys.argv[1]); import wlinput; wlinput.drag(*map(float, sys.argv[2:6]))' "$E2E" "$1" "$2" "$3" "$4"; fi; }
else
  PK=ctrl
  keys() { python3 "$E2E/x11input.py" spec "$@"; }
  click() { python3 "$E2E/x11input.py" click "$1" "$2"; }
  wheel() { python3 "$E2E/x11input.py" scroll "${1%%:*}" "$2" 1; }
fi
