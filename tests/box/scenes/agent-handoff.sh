#!/usr/bin/env bash
# Scene: a portable handoff. A Pi chat with a turn behind it; the model picker's Claude Code Sonnet is picked
# mid-chat. The chat moves to Claude Code with its timeline kept, and the next message shows a divider
# "Pi → Claude Code" above it, while Claude Code got the earlier conversation with that message.
#   tests/box/box scene <item> tests/box/scenes/agent-handoff.sh --run after
# On main the picker after the first message lists only Pi's models: the pick finds no Claude Code model.
set -euo pipefail
app() { /opt/box/app.sh "$@"; }
until_() { for _ in $(seq "${2:-100}"); do eval "$1" && return 0; sleep 0.1; done; return 1; }
case ${1:?setup, play, check or crop} in
  setup)
    app chat tools handoff >/dev/null
    until_ '[ "$(app dbg "d[\"connection\"][\"status\"]")" = connected ] && [ "$(app dbg "d[\"phase\"]")" = idle ]' 150
    app do chat.focus >/dev/null; sleep 0.3
    app type "look around"; app key Return
    until_ '[ "$(app dbg "d[\"phase\"]")" = idle ] && [ "$(app dbg "len(d[\"items\"])")" -gt 3 ]' 150
    # The other agents' catalogs (the background probes of the fakes) arrive while the picker is open.
    app type "/model"; app key Return
    sleep 3
    app key Escape
    sleep 0.5
    app move 900 400 900 400
    ;;
  play)
    app type "/model"; app key Return
    sleep 0.8
    app type "sonnet 5.5"
    sleep 0.8
    app shot /home/box/out/handoff-picker.png >/dev/null
    app key Return
    sleep 0.5
    app key Escape
    # The Claude Code host replaces Pi's; the timeline stays.
    until_ '[ "$(app dbg "d[\"provider\"]")" = claude ] && [ "$(app dbg "d[\"connection\"][\"status\"]")" = connected ] && [ "$(app dbg "d[\"phase\"]")" = idle ]' 200 || true
    app shot /home/box/out/handoff-switched.png >/dev/null
    app type "and now in Claude Code"; app key Return
    until_ '[ "$(app dbg "d[\"phase\"]")" = idle ] && [ "$(app dbg "len([i for i in d[\"items\"] if i[\"kind\"] == \"user\"])")" -ge 2 ]' 200 || true
    sleep 1
    app shot /home/box/out/handoff-divider.png >/dev/null
    ;;
  check) # Claude Code runs the chat, Pi's turn is still on screen, and the divider names both agents
    p=$(app dbg 'd["provider"]')
    [ "$p" = claude ] || { echo "FAIL the chat runs $p after picking Claude Code's Sonnet mid-chat"; exit 1; }
    users=$(app dbg '[i["text"] for i in d["items"] if i["kind"] == "user"]')
    [[ "$users" == *"look around"* && "$users" == *"and now in Claude Code"* ]] || { echo "FAIL the timeline lost a message across the handoff: $users"; exit 1; }
    [[ "$users" != *herdr_handoff* ]] || { echo "FAIL the handoff's envelope shows in the chat: $users"; exit 1; }
    sw=$(app dbg '" | ".join(str(s["from"].get("agentName")) + " -> " + str(s["to"].get("agentName")) for s in d["switches"])')
    [[ "$sw" == *"Pi -> Claude Code"* ]] || { echo "FAIL no Pi → Claude Code divider: $sw"; exit 1; }
    echo "ok: $p, $users, $sw"
    ;;
  crop) echo '960:600:310:180' ;;
esac
