#!/usr/bin/env bash
# Scene: checkpoint rewind (protocol.md v3.15). A Pi chat in a git repo, two turns that edit files, and an
# edit of the person's own between them. Hovering the first message shows "Rewind to here"; its card names
# the files and the outside edit; "Revert files too" cuts the chat to before that message, puts its text
# back in the composer and the files back as they were.
#   tests/box/box scene <item> tests/box/scenes/rewind.sh --run after --allow-dirty
# On main there is no rewind button: the hover finds nothing to click.
set -euo pipefail
app() { /opt/box/app.sh "$@"; }
until_() { for _ in $(seq "${2:-100}"); do eval "$1" && return 0; sleep 0.1; done; return 1; }
users='len([i for i in d["items"] if i["kind"] == "user"])'
case ${1:?setup, play, check or crop} in
  setup)
    . /home/box/live/env
    app chat rewind rewind >/dev/null
    until_ '[ "$(app dbg "d[\"connection\"][\"status\"]")" = connected ] && [ "$(app dbg "d[\"phase\"]")" = idle ]' 150
    app do chat.focus >/dev/null; sleep 0.3
    app type "add a second module"; app key Return
    until_ '[ "$(app dbg "d[\"phase\"]")" = idle ] && [ "$(app dbg "$users")" -ge 1 ] && [ "$(app dbg "len([i for i in d[\"items\"] if i[\"kind\"] == \"assistant\"])")" -ge 1 ]' 150
    sleep 1
    printf 'the person wrote this\n' >"$PROJ/NOTES.md"
    app type "rename a to alpha"; app key Return
    until_ '[ "$(app dbg "d[\"phase\"]")" = idle ] && [ "$(app dbg "len([i for i in d[\"items\"] if i[\"kind\"] == \"assistant\"])")" -ge 2 ]' 150
    sleep 1
    app move 900 400 900 400
    ;;
  play)
    # The first message's hover actions, then its "Rewind to here", the card, and "Revert files too" (by the
    # buttons' own code, chat.click:<control>, as the e2e flows click).
    . /home/box/live/env
    id=$(app dbg '[i["id"] for i in d["items"] if i["kind"] == "user"][0]')
    DEV_DIR=/home/box/live "$REPO/tests/e2e/dev-ctl.sh" cmd "hover:$id" >/dev/null
    sleep 0.6
    app shot /home/box/out/rewind-hover.png >/dev/null
    DEV_DIR=/home/box/live "$REPO/tests/e2e/dev-ctl.sh" cmd "click:rewind-item:$id" >/dev/null
    until_ '[ "$(app dbg "d[\"rewindAsk\"] is not None")" = True ]' 50 || true
    sleep 0.8
    app shot /home/box/out/rewind-card.png >/dev/null
    DEV_DIR=/home/box/live "$REPO/tests/e2e/dev-ctl.sh" cmd "click:rewind:files" >/dev/null
    until_ '[ "$(app dbg "d[\"rewindAsk\"] is None")" = True ] && [ "$(app dbg "$users")" = 0 ]' 100 || true
    sleep 1
    app shot /home/box/out/rewind-done.png >/dev/null
    ;;
  check)
    . /home/box/live/env
    n=$(app dbg "$users")
    [ "$n" = 0 ] || { echo "FAIL the chat still shows $n user messages after rewinding to the first"; exit 1; }
    text=$(app dbg 'd["composer"]["text"]')
    [ "$text" = "add a second module" ] || { echo "FAIL the composer holds '$text', not the rewound message"; exit 1; }
    [ ! -e "$PROJ/src/b.ts" ] || { echo "FAIL src/b.ts, made by the rewound turn, is still there"; exit 1; }
    [ "$(cat "$PROJ/src/a.ts")" = "export const a = 1;" ] || { echo "FAIL src/a.ts wasn't put back: $(cat "$PROJ/src/a.ts")"; exit 1; }
    [ ! -e "$PROJ/NOTES.md" ] || { echo "FAIL NOTES.md (named as the person's edit) wasn't reverted"; exit 1; }
    echo "ok: chat cut, composer '$text', files restored"
    ;;
  crop) echo '960:720:310:120' ;;
esac
