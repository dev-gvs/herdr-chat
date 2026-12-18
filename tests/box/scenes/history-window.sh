#!/usr/bin/env bash
set -euo pipefail
app() { /opt/box/app.sh "$@"; }
wait_for() {
  for _ in $(seq 100); do
    if [[ $(app dbg "$1") == true ]]; then return; fi
    sleep 0.1
  done
  echo "FAIL $1"
  exit 1
}
case "$1" in
  setup)
    . /home/box/live/env
    python3 - "$REPO" <<'PY'
import sys,json
sc=json.load(open(sys.argv[1]+"/tests/fake-pi/scenarios/find.json"))
items=sc["history"]
sc["history"]=items[:2]+items[2:102]*7
json.dump(sc,open("/tmp/long-history.json","w"))
PY
    c="c-$(openssl rand -hex 4)"
    app do tab.new "{\"name\":\"history\",\"space\":\"$SPACE\",\"mod\":\"chat\",\"props\":{\"chat\":\"$c\",\"provider\":\"pi\",\"cwd\":\"$PROJ\",\"hostEnv\":{\"FAKE_PI_SCENARIO\":\"/tmp/long-history.json\"}}}" >/dev/null
    echo "$c" >/home/box/live/chat
    wait_for 'd["phase"] == "idle" and len(d["items"]) == 200'
    ;;
  play)
    DEV_DIR=/home/box/live /home/box/live/src/tests/e2e/dev-ctl.sh cmd "find:type:group open by itself"
    wait_for 'd["find"]["total"] == 1 and not d["find"]["paging"]'
    app shot /home/box/out/first-match.png >/dev/null
    ;;
  check)
    wait_for 'len(d["items"]) < 400 and any(i["kind"]=="gap" for i in d["items"]) and d["items"][0]["id"] == d["find"]["current"]["id"]'
    ;;
  crop) echo '960:480:220:60' ;;
esac
