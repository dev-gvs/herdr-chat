#!/usr/bin/env bash
# Scene: a new chat opened with no agent named. Its picker lists every installed agent's models;
# picking Claude Code's Sonnet starts the chat on Claude Code with that model.
#   tests/box/box scene <item> tests/box/scenes/new-chat-agent.sh --run after
# On main the same chat starts Pi, whose picker has no Claude Code models: the check fails.
set -euo pipefail
app() { /opt/box/app.sh "$@"; }
until_() { for _ in $(seq "${2:-100}"); do eval "$1" && return 0; sleep 0.1; done; return 1; }
. /home/box/live/env
case ${1:?setup, play, check or crop} in
  setup)
    DEV_DIR=/home/box/live "$REPO/tests/e2e/dev-ctl.sh" openu >/dev/null
    # The chat's dump exists, and its catalogs are read (the background probes of the fakes take a moment).
    until_ '[ -n "$(app dbg "d[\"connection\"][\"status\"]")" ]'
    sleep 3
    app do chat.focus >/dev/null; sleep 0.3
    app move 900 400 900 400
    ;;
  play)
    app type "/model"; app key Return
    sleep 0.8
    app shot /home/box/out/picker-undecided.png >/dev/null
    app type "sonnet 5.5"
    sleep 0.8
    app key Return
    sleep 1.5
    ;;
  check) # the chat runs Claude Code, on the model picked
    until_ '[ "$(app dbg "d[\"connection\"][\"status\"]")" = connected ]' 150 || { echo "FAIL no host after the pick: $(app dbg 'd["connection"]')"; exit 1; }
    p=$(app dbg 'd["provider"]')
    [ "$p" = claude ] || { echo "FAIL the chat runs $p, not Claude Code (picked in the new chat's picker)"; exit 1; }
    until_ '[[ "$(app dbg "d[\"model\"]")" == *sonnet* ]]' 50 || { echo "FAIL the chat's model is $(app dbg 'd["model"]'), not Sonnet"; exit 1; }
    echo "ok: $p on $(app dbg 'd["model"]')"
    ;;
  crop) echo '900:560:330:200' ;;
esac
