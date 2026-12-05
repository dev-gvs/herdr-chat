#!/usr/bin/env bash
# Scene: an MCP sign-in card (protocol.md v3.16). A Claude Code chat whose MCP server "tracker" needs a sign-in
# (claude.ai's own connector, which needs one too, gets no card). "Sign in" opens the agent's sign-in page in the
# browser; the browser is elsewhere, so the address it landed on is pasted into the card; "Finish sign-in" hands
# it to Claude Code, and the card settles into "Signed in to tracker ✓".
#   tests/box/box scene <item> tests/box/scenes/mcp-sign-in.sh --run after --allow-dirty
# On main there is no card to click (its fake-claude has no MCP servers to report either).
set -euo pipefail
app() { /opt/box/app.sh "$@"; }
until_() { for _ in $(seq "${2:-100}"); do eval "$1" && return 0; sleep 0.1; done; return 1; }
ctl() { DEV_DIR=/home/box/live "$REPO/tests/e2e/dev-ctl.sh" "$@"; }
card='[i for i in d["items"] if i["kind"] == "mcp_sign_in"]'
case ${1:?setup, play, check or crop} in
  setup)
    . /home/box/live/env
    ctl openc mcp claude >/dev/null
    until_ '[ "$(app dbg "d[\"connection\"][\"status\"]")" = connected ] && [ "$(app dbg "d[\"phase\"]")" = idle ]' 150
    until_ '[ "$(app dbg "len($card)")" -ge 1 ]' 100 || true
    app move 900 400 900 400
    ;;
  play)
    . /home/box/live/env
    sleep 0.8
    id=$(app dbg "$card[0][\"id\"] if $card else \"\"")
    app shot /home/box/out/mcp-card.png >/dev/null
    [ -n "$id" ] || exit 0
    ctl cmd "click:mcp:start:$id" >/dev/null
    until_ '[ "$(app dbg "d[\"mcpCards\"][\"flows\"].get(\"'"$id"'\", {}).get(\"url\")")" = True ]' 50 || true
    until_ 'app opened | grep -q auth.example.com' 30 || true
    sleep 0.8
    app shot /home/box/out/mcp-waiting.png >/dev/null
    # The page the browser was sent to: approving there redirects to the CLI's loopback page, on another machine.
    url=$(app opened | grep auth.example.com | tail -1)
    back=$(python3 -c 'import sys, urllib.parse as u; q = u.parse_qs(u.urlsplit(sys.argv[1]).query); print(q["redirect_uri"][0] + "?code=box-code&state=" + q["state"][0])' "$url")
    ctl cmd "click:mcp:paste:$id:$back" >/dev/null
    sleep 0.8
    app shot /home/box/out/mcp-pasted.png >/dev/null
    ctl cmd "click:mcp:finish:$id" >/dev/null
    until_ '[ "$(app dbg "$card[0][\"state\"]")" = done ]' 100 || true
    sleep 0.8
    app shot /home/box/out/mcp-done.png >/dev/null
    ;;
  check)
    n=$(app dbg "len($card)")
    [ "$n" = 1 ] || { echo "FAIL $n sign-in cards, not one (claude.ai's connector must not get one); notices: $(app dbg '[i.get("text") for i in d["items"] if i["kind"] == "notice"]')"; exit 1; }
    server=$(app dbg "$card[0][\"server\"]")
    [ "$server" = tracker ] || { echo "FAIL the card is for '$server', not tracker"; exit 1; }
    app opened | grep -q '^https://auth.example.com/tracker/authorize?' || { echo "FAIL the sign-in page wasn't opened in the browser: '$(app opened)'"; exit 1; }
    state=$(app dbg "$card[0][\"state\"]")
    [ "$state" = done ] || { echo "FAIL the card is '$state' after finishing the sign-in; flows: $(app dbg 'd["mcpCards"]')"; exit 1; }
    [ "$(app dbg 'len(d["mcpCards"]["flows"])')" = 0 ] || { echo "FAIL the card still shows its sign-in steps"; exit 1; }
    echo "ok: one card ($server), page opened, signed in"
    ;;
  crop) echo '960:400:310:60' ;;
esac
