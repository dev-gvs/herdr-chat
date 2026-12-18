#!/usr/bin/env bash
set -euo pipefail
app() { /opt/box/app.sh "$@"; }
wait_field() {
  for _ in $(seq 65); do
    if [ "$(app dbg "$1")" = "$2" ]; then return; fi
    sleep 0.1
  done
  echo "FAIL expected $1 to be $2, saw $(app dbg "$1")"
  exit 1
}
case $1 in
  setup)
    DEV_DIR=/home/box/live /home/box/live/src/tests/e2e/dev-ctl.sh openc e2e codex
    wait_field 'd["phase"]' idle
    app do chat.focus >/dev/null
    printf 'before' > /tmp/chat-notes.txt
    ;;
  play)
    app type "Read these notes"
    DEV_DIR=/home/box/live /home/box/live/src/tests/e2e/dev-ctl.sh cmd "drop:/tmp/chat-notes.txt"
    wait_field 'len(d["composer"]["chips"])' 1
    wait_field 'd["composer"]["pending"]' 0
    app key s Control_L
    wait_field 'len(d["stash"]["entries"])' 1
    rm /tmp/chat-notes.txt
    app key s Control_L
    wait_field 'len(d["composer"]["chips"])' 1
    app shot /home/box/out/restored.png >/dev/null
    ;;
  check)
    wait_field 'd["composer"]["text"]' "Read these notes"
    wait_field 'len(d["stash"]["entries"])' 0
    test "$(cat "$(app dbg 'd["composer"]["chips"][0]')")" = before
    ;;
  crop) echo '960:360:220:480' ;;
esac
