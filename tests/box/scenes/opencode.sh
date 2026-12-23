#!/usr/bin/env bash
set -euo pipefail
app() { /opt/box/app.sh "$@"; }
case ${1:?} in
  setup)
    . /home/box/live/env
    mkdir -p "$HOME/.local/bin"
    cp "$REPO/tests/fake-agy/fake-agy.mjs" "$HOME/.local/bin/opencode.mjs"
    chmod +x "$HOME/.local/bin/opencode.mjs"
    ln -sf opencode.mjs "$HOME/.local/bin/opencode"
    node -e 'const fs=require("node:fs"), f=process.argv[1]; fs.writeFileSync(f,JSON.stringify({...require(f),opencode:process.argv[2]}))' "$HERDR_APP_HOME/mods/chat/config.json" "$HOME/.local/bin/opencode"
    ;;
  play)
    app do mod.open:new-chat
    sleep 0.6
    app key o
    sleep 2
    app do chat.click:chip:model
    sleep 0.8
    app shot /home/box/out/picker.png
    ;;
  check)
    . /home/box/live/env
    for file in "$STATE"/debug/c-*.json; do
      [ -f "$file" ] && basename "$file" .json > /home/box/live/chat
    done
    for _ in {1..30}; do
      if [ "$(app dbg 'd["provider"] + "/" + d["connection"]["status"]')" = opencode/connected ]; then
        [ "$(app dbg 'd["picker"]["width"] == d["colW"]')" = true ] || { echo "FAIL picker width differs from composer"; exit 1; }
        exit 0
      fi
      sleep 0.2
    done
    echo "FAIL OpenCode chat did not connect"
    exit 1
    ;;
esac
