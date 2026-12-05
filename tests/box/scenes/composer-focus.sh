#!/usr/bin/env bash
# Scene: a chat longer than its window, scrolled to the top. Clicking the timeline and then the composer
# gives the field the keyboard back, and the mouse wheel scrolls the timeline with the pointer over the composer.
#   tests/box/box scene <item> tests/box/scenes/composer-focus.sh --run after --allow-dirty
set -euo pipefail
app() { /opt/box/app.sh "$@"; }
click() { app sequence "[[\"move\",$1,$2,$1,$2,1],[\"sleep\",0.3],[\"click\",$1,$2],[\"sleep\",0.7]]" >/dev/null; }
typed() { app type z >/dev/null; sleep 0.5; local t; t=$(app dbg 'd["composer"]["text"]'); app key BackSpace >/dev/null; sleep 0.3; echo "$t"; }
until_() { for _ in $(seq "${2:-100}"); do eval "$1" && return 0; sleep 0.1; done; return 1; }
focused='d["composer"]["focused"]'
case ${1:?setup, play, check or crop} in
  setup)
    . /home/box/live/env
    app chat long-markdown long-markdown >/dev/null
    until_ '[ "$(app dbg "d[\"connection\"][\"status\"]")" = connected ] && [ "$(app dbg "d[\"phase\"]")" = idle ]' 150
    app do chat.focus >/dev/null; sleep 0.3
    for i in 1 2 3; do
      app type "question $i"; app key Return
      until_ '[ "$(app dbg "d[\"phase\"]")" = idle ] && [ "$(app dbg "len([i for i in d[\"items\"] if i[\"kind\"] == \"assistant\"])")" -ge '"$i"' ]' 300
      sleep 1
    done
    DEV_DIR=/home/box/live "$REPO/tests/e2e/dev-ctl.sh" cmd "scroll:by:100000" >/dev/null
    sleep 1
    ;;
  play)
    . /home/box/live/env
    app shot /home/box/out/focus-0-top.png >/dev/null
    app dbg 'd["sticky"], d["top"], d["composer"]["focused"]' > /home/box/out/state-0.txt
    click 760 300            # empty-ish timeline area
    typed > /home/box/out/after-outside.txt
    click 600 738            # the composer's footer row, beside nothing: no text area under it
    typed > /home/box/out/after-composer.txt
    app dbg 'd["top"]' > /home/box/out/top-before-wheel.txt
    app scroll 760 690 -3 >/dev/null 2>&1; sleep 0.5; app scroll 760 690 -3 >/dev/null 2>&1
    sleep 0.6
    app dbg 'd["top"]' > /home/box/out/top-after-wheel.txt
    app shot /home/box/out/focus-1-end.png >/dev/null
    DEV_DIR=/home/box/live "$REPO/tests/e2e/dev-ctl.sh" cmd "scroll:by:-100000" >/dev/null; sleep 0.8
    click 760 300
    click 760 690
    typed > /home/box/out/bottom.txt
    ;;
  check)
    o=/home/box/out
    echo "state-0: $(cat $o/state-0.txt) outside: $(cat $o/after-outside.txt) composer: $(cat $o/after-composer.txt) wheel: $(cat $o/top-before-wheel.txt) -> $(cat $o/top-after-wheel.txt)"
    echo "bottom control: $(tr -d '\n ' < $o/bottom.txt)"
    [ "$(cat $o/after-composer.txt)" = z ] || { echo "FAIL clicking the composer did not focus it"; exit 1; }
    [ "$(cat $o/top-before-wheel.txt)" != "$(cat $o/top-after-wheel.txt)" ] || { echo "FAIL the wheel over the composer did not scroll the timeline"; exit 1; }
    echo ok
    ;;
  crop) echo '1280:820:0:0' ;;
esac
