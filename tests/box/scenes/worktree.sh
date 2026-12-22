#!/usr/bin/env bash
set -euo pipefail
app() { /opt/box/app.sh "$@"; }
wait_for() {
  for _ in $(seq 100); do
    if [ "$(app dbg "d['$1']")" = "$2" ]; then return 0; fi
    sleep 0.1
  done
  echo "FAIL expected $1 $2, got $(app dbg "d['$1']")"
  return 1
}
case $1 in
  setup)
    . /home/box/live/env
    git -C "$PROJ" branch -M base
    git -C "$PROJ" worktree add -qb topic "$BASE/topic"
    sed "s|@WORKTREE@|$BASE/topic|" "$REPO/tests/e2e/claude/worktree.json" > "$REPO/tests/e2e/claude/topic.json"
    DEV_DIR=/home/box/live "$REPO/tests/e2e/dev-ctl.sh" openc topic claude
    wait_for phase idle
    wait_for branch base
    ;;
  play)
    app do chat.focus >/dev/null
    sleep 0.4
    app type "enter topic"
    app key Return
    sleep 2
    ;;
  check)
    . /home/box/live/env
    wait_for branch topic
    python3 - "$HERDR_APP_HOME/shared.json" "$BASE/topic" "$(app dbg "d['place']['pane']")" <<'PYTHON'
import json, sys
with open(sys.argv[1]) as f:
    folder = json.load(f).get("chat.folder")
assert folder == {"cwd": sys.argv[2], "pane": sys.argv[3]}, folder
PYTHON
    ;;
  crop) echo '960:480:310:300' ;;
esac
