#!/usr/bin/env bash
# Scene: an unsent prompt with an attachment is still in the composer after the mods reload and after Herdr
# restarts, and a sent one doesn't come back.
#   tests/box/box scene <item> tests/box/scenes/composer-draft.sh --run after
set -euo pipefail
app() { /opt/box/app.sh "$@"; }
want() { # want <dump expression> <value>
  local v=
  for _ in $(seq 80); do v=$(app dbg "$1" 2>/dev/null || true); [ "$v" = "$2" ] && return 0; sleep 0.1; done
  echo "FAIL expected $1 = $2, saw $v" | tee -a /home/box/out/scene-fail; exit 1
}
reload() {
  local renders; renders=$(app dbg 'd["renders"]')
  echo "// reload" >> "$HERDR_APP_HOME/mods/chat/draftstore.js"
  want "d['renders'] < $renders" true
  want 'd["phase"]' idle
}
. /home/box/live/env
case ${1:?setup, play, check or crop} in
  setup)
    DEV_DIR=/home/box/live /home/box/live/src/tests/e2e/dev-ctl.sh openc e2e codex
    want 'd["phase"]' idle
    app do chat.focus >/dev/null
    printf 'notes' > /tmp/chat-notes.txt
    ;;
  play)
    app type "Half a thought"
    DEV_DIR=/home/box/live /home/box/live/src/tests/e2e/dev-ctl.sh cmd "drop:/tmp/chat-notes.txt"
    want 'len(d["composer"]["chips"])' 1
    want 'd["composer"]["pending"]' 0
    sleep 1
    reload
    want 'd["composer"]["text"]' "Half a thought"
    want 'len(d["composer"]["chips"])' 1
    app shot /home/box/out/1-reloaded.png >/dev/null
    app restart >/dev/null
    . /home/box/live/env
    want 'd["phase"]' idle
    want 'd["composer"]["text"]' "Half a thought"
    want 'len(d["composer"]["chips"])' 1
    app shot /home/box/out/2-restarted.png >/dev/null
    app do chat.focus >/dev/null; sleep 0.3
    app key Return
    want 'd["composer"]["text"]' ""
    want 'd["phase"]' idle
    sleep 1
    reload
    want 'd["composer"]["text"]' ""
    want 'len(d["composer"]["chips"])' 0
    echo ok > /home/box/out/done
    ;;
  check)
    [ ! -e /home/box/out/scene-fail ] || { cat /home/box/out/scene-fail; exit 1; }
    [ -e /home/box/out/done ] || { echo "FAIL the scene stopped early"; exit 1; }
    echo ok
    ;;
  crop) echo '960:360:220:480' ;;
esac
