#!/usr/bin/env bash
set -euo pipefail
app() { /opt/box/app.sh "$@"; }
wait_field() {
  for _ in $(seq 80); do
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
    app type "run the tests"
    app key Return
    wait_field 'd["dialog"]["method"]' permission
    app shot /home/box/out/approval.png >/dev/null
    app key Return
    wait_field 'd["lastAnswer"]["choice"]' accept
    wait_field 'd["phase"]' idle
    app type "ask me"
    app key Return
    wait_field 'd["dialog"]["method"]' questions
    ;;
  play)
    app shot /home/box/out/choices.png >/dev/null
    app key 2
    wait_field 'd["dialog"]["cursor"]["q"]' 1
    wait_field 'd["dialog"]["otherFocus"]' name
    app type "service42"
    app shot /home/box/out/answer.png >/dev/null
    app key Return
    ;;
  check)
    wait_field 'd["phase"]' idle
    wait_field 'd["lastAnswer"]["answers"]["db"]' SQLite
    wait_field 'd["lastAnswer"]["answers"]["name"]' service42
    ;;
  crop) echo '960:580:220:180' ;;
esac
