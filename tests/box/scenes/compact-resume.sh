#!/usr/bin/env bash
set -euo pipefail
app() { /opt/box/app.sh "$@"; }
wait_for_chat() {
  for _ in {1..35}; do
    if [[ $(app dbg "d['phase'] == 'idle' and ($1)") == true ]]; then return 0; fi
    sleep 0.15
  done
  echo "$1"; app dbg "[d.get('phase'), d.get('items'), d.get('composer')]"
  return 1
}
send_prompt() {
  app do chat.focus >/dev/null
  sleep 0.6
  app do "chat.type:$1" >/dev/null
  sleep 0.4
  app do chat.click:send >/dev/null
}
case $1 in
  setup)
    . /home/box/live/env
    echo '{"default":[{"text":"Ready."}]}' > "$REPO/tests/e2e/claude/compact-resume.json"
    DEV_DIR=/home/box/live "$REPO/tests/e2e/dev-ctl.sh" openc compact-resume claude
    wait_for_chat True
    send_prompt "Open the project"
    wait_for_chat "any(i['kind']=='assistant' for i in d['items'])"
    send_prompt "/compact"
    wait_for_chat "any(i.get('source')=='compaction' for i in d['items'])"
    ;;
  play)
    send_prompt "/reload"
    sleep 3
    ;;
  check)
    wait_for_chat True
    app dbg "d['items']"
    count=$(app dbg "sum(i.get('source')=='compaction' for i in d['items'])")
    [[ $count == 1 ]] || { echo "FAIL saw $count notices after one compaction"; exit 1; }
    ;;
  crop) ;;
esac
