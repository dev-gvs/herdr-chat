#!/usr/bin/env bash
set -euo pipefail
app() { /opt/box/app.sh "$@"; }
case $1 in
  setup)
    . /home/box/live/env
    mkdir -p "$BASE/claude-config"
    echo '{"model":"claude-opus-5-5"}' > "$BASE/claude-config/settings.json"
    cat > "$REPO/tests/e2e/claude/picker.json" <<'JSON'
{"models":[
  {"value":"opus","displayName":"Opus","description":"Opus 5.6 · For complex work","resolvedModel":"claude-opus-5-6"},
  {"value":"fable","displayName":"Fable"},
  {"value":"sonnet","displayName":"Sonnet"},
  {"value":"haiku","displayName":"Haiku"},
  {"value":"claude-opus-5-5","displayName":"Opus 5.5","supportsEffort":true}
]}
JSON
    DEV_DIR=/home/box/live "$REPO/tests/e2e/dev-ctl.sh" openc picker claude
    for _ in $(seq 100); do
      if [ "$(app dbg "d['phase']")" = idle ]; then exit 0; fi
      sleep 0.1
    done
    exit 1 ;;
  play)
    app do chat.click:chip:model
    sleep 2
    app shot /home/box/out/picker.png ;;
  check)
    app dbg "d['picker']"
    [ "$(app dbg "d['picker']['sel']")" = 4 ]
    [ "$(app dbg "d['picker']['top']")" = 0 ]
    [ "$(app dbg "d['picker']['labels'][0]")" = "Opus 5.6" ] ;;
  crop) echo '960:480:310:300' ;;
esac
