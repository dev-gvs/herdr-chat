#!/usr/bin/env bash
# Scene: in a chat with a turn behind it, open the model picker (T3 Code's: the agents' rail, the list, the
# effort column) from the composer's trigger with the mouse, filter it by typing, pick a model with the keys
# (the picker stays open on its levels, as T3's), close it with Esc.
#   tests/box/box scene <item> tests/box/scenes/model-picker.sh --run before
# A scene has four parts (Herdr's scripts/notes-clips, plus check): setup builds
# the state (not filmed), play is filmed, check reads the state after play and
# prints "FAIL <what the user sees>" and exits 1 when it's wrong, crop is the
# region (width:height:x:y in window px). It runs in the box; `app <verb>` is
# the live app's verbs (tests/box/README.md).
set -euo pipefail
app() { /opt/box/app.sh "$@"; }
until_() { for _ in $(seq 100); do eval "$1" && return 0; sleep 0.1; done; return 1; }
case ${1:?setup, play, check or crop} in
  setup)
    app chat tools picker >/dev/null
    until_ '[ "$(app dbg "d[\"connection\"][\"status\"]")" = connected ] && [ "$(app dbg "d[\"phase\"]")" = idle ]'
    # One turn first: the composer then sits at the bottom, where the chip is filmed.
    app do chat.focus >/dev/null; sleep 0.3
    app type "look around"; app key Return
    until_ '[ "$(app dbg "d[\"phase\"]")" = idle ] && [ "$(app dbg "len(d[\"items\"])")" -gt 3 ]'
    app move 900 400 900 400
    sleep 0.5
    ;;
  play)
    app sequence '[["move",900,400,1010,705,30],["sleep",0.4],["click",1010,705],["sleep",0.6]]'
    app shot /home/box/out/picker-open.png >/dev/null
    app type "son"
    sleep 0.6
    app shot /home/box/out/picker-search.png >/dev/null
    app key Return
    sleep 1
    app shot /home/box/out/picker-picked.png >/dev/null
    app key Escape
    sleep 0.6
    ;;
  check) # the picker closed after Esc, and the chat runs on the filtered model
    until_ '[ "$(app dbg "d[\"picker\"]")" = null ]' || { echo "FAIL the model picker is still open: $(app dbg 'd["picker"]')"; exit 1; }
    m=$(app dbg 'd["model"]')
    [ "$m" = anthropic/claude-sonnet-5 ] || { echo "FAIL the chat's model is $m, not the picked anthropic/claude-sonnet-5"; exit 1; }
    echo "ok: picked $m"
    ;;
  crop) echo '960:480:310:300' ;;
esac
