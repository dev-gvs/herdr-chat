#!/usr/bin/env bash
set -euo pipefail
app() { /opt/box/app.sh "$@"; }
case ${1:?} in
  setup)
    . /home/box/live/env
    if [ -f "$HERDR_APP_HOME/themes/t3-code-dark.json" ]; then
      app do app.theme '{"name":"t3-code-dark"}' >/dev/null
    fi
    app chat timeline-parity parity >/dev/null
    for _ in $(seq 100); do
      if [ "$(app dbg 'd["phase"]')" = idle ]; then break; fi
      sleep .1
    done
    app do chat.focus >/dev/null
    sleep .3
    app type "Check the release notes"
    app key Return
    for _ in $(seq 100); do
      if [ "$(app dbg 'len(d["blocks"])')" = 1 ]; then break; fi
      sleep .1
    done
    app move 950 400 1240 400
    sleep .6 ;;
  play)
    app shot /home/box/out/graphite.png >/dev/null
    . /home/box/live/env
    sed -i 's/"appearance": "dark"/"appearance": "light"/' "$HERDR_APP_HOME/settings.json"
    if [ -f "$HERDR_APP_HOME/themes/t3-code-light.json" ]; then
      app do app.theme '{"name":"t3-code-light"}' >/dev/null
    else
      app do app.theme '{"name":"paper"}' >/dev/null
    fi
    sleep 1
    app shot /home/box/out/paper.png >/dev/null ;;
  check)
    [ "$(app dbg 'd["blocks"][0].get("titles",[""])[0]')" = .gitignore ] || { echo "FAIL missing dotfile title"; exit 1; } ;;
  crop) echo '940:600:60:60' ;;
esac
