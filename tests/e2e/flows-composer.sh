# The floating composer (T3 Code's composer overlay): the timeline runs to the pane's bottom under
# it, keeps the overlay's height as room under its last row, and the overlay takes the pointer only
# over its stack. Sourced by run.sh. Real wheel events need Linux (the run's KWin or the test box).

if want composer; then
  step "composer: the timeline runs under the floating composer, which keeps its end in view"
  CHAT=$(open_chat composer long-markdown)
  ready
  # A long prompt, so the answer's "Worked for" row can be scrolled anywhere on screen (below).
  cmd "type:write the long answer, about:
$(seq -f '- topic %g' 1 40)"
  cmd click:send
  expect '[ "$(phase)" = idle ] && [ "$(d "len(d[\"folds\"])")" = 1 ]' "the long answer finished, its work folded" 30
  if needs_frames "the overlay's height and the room under the last row (drawn)"; then
    until_ '[ "$(d "d[\"pad\"]")" != 0 ]' 3 || true
    VH=$(d 'd["viewH"]'); SH=$(d 'd["visibleH"]'); P0=$(d 'd["pad"]'); B0=$(d 'd["bottomH"]'); S=$(d 'd["scale"]')
    note "timeline $VH px, $SH px of it clear of the composer; room under the last row $P0 px; overlay stack $B0 pt"
    python3 -c 'import sys; v, s, b, sc = map(float, sys.argv[1:]); sys.exit(0 if v - s >= b / sc else 1)' "$VH" "$SH" "$B0" "$S" \
      && ok "the timeline runs on under the composer ($VH px, the composer over its last $((VH - SH)) px)" || fail "the timeline stops above the composer: $VH vs $SH px"
    [ "$(d 'd["sticky"] or d["turnAnchor"] is not None')" = true ] && ok "the end of the answer is in view (sticky), or its turn is anchored at the top (T3 Code)" || fail "neither sticky nor anchored after the answer"
    shot composer-1-end 0.4

    step "composer: a five-line draft grows the composer, and the end of the chat moves up with it"
    cmd click:latest
    expect '[ "$(d "d[\"sticky\"]")" = true ]' "back at the end of the chat" 5
    P0=$(d 'd["pad"]')
    cmd "type:one
two
three
four
five"
    expect '[ "$(d "d[\"bottomH\"]")" != "$B0" ]' "the composer grew" 5
    expect '[ "$(d "d[\"pad\"]")" -gt "$P0" ] && [ "$(d "d[\"sticky\"]")" = true ]' "the room under the last row grew with it, still at the end" 5
    note "the room under the last row: $P0 → $(d 'd["pad"]') px"
    shot composer-2-tall-draft 0.4
    cmd clear
    expect '[ "$(d "d[\"pad\"]")" = "$P0" ] && [ "$(d "d[\"sticky\"]")" = true ]' "cleared: the room is $P0 px again, still at the end" 5

    step "composer: an oversized prompt is caught before the send (the 120,000-character cap)"
    SENDS=$(d "sum(1 for o in d['ops'] if o['op']=='send')")
    cmd "type:$(python3 -c 'import sys; sys.stdout.write("x" * 120_001)')"
    expect '[ "$(d "len(d[\"composer\"][\"text\"])")" = 120001 ]' "the oversized draft is in the composer" 5
    cmd click:send
    expect '[ "$(d "d[\"composer\"][\"promptTooLong\"]")" = "Prompt is 1 character over the 120,000-character limit. Shorten or split it before sending." ]' "the send is caught: the warning stands over the editor" 5
    expect '[ "$(d "len(d[\"composer\"][\"text\"])")" = 120001 ] && [ "$(d "sum(1 for o in d[\"ops\"] if o[\"op\"]==\"send\")")" = "$SENDS" ]' "the draft stays, nothing was sent" 3
    shot composer-prompt-length 0.4
    cmd clear
    expect '[ "$(d "d[\"composer\"][\"promptTooLong\"]")" = null ]' "the warning lifts once the draft is gone" 5

    step "composer: a click over the composer stays in it; the same row above it opens"
    if [ "$(uname -s)" = Linux ]; then
      # Window pt in the run's 1280×820 window: the chat pane's bottom edge is at about y 810, the
      # column at x 395–1145; x 440 is on the row's label. FOLD is the answer's "Worked for" row, which a click opens.
      PANE_B=810; X=440
      FOLD=$(d '[r["id"] for r in d["folds"]][0]')
      # The long prompt folds (T3 Code); opened, it puts the row low enough to sit under the composer.
      cmd "toggle:user-fold:$(d '[i["id"] for i in d["items"] if i["kind"] == "user"][0]')"
      row_y() { d "([r['y'] for r in d['rowsAt'] if r['id'] == '$FOLD'] or [None])[0]"; }
      # Puts FOLD's top at y $1 in the timeline (layout px), by the mod's scroll command.
      put_row() {
        local y i
        for i in 1 2 3 4; do
          y=$(row_y)
          [ "$y" = null ] && y=-600
          [ "$y" = "$1" ] && return 0
          cmd "scroll:by:$(($1 - y))"; sleep 0.4; cmd hover:; sleep 0.3
        done
      }
      # The row's label: under the 16 px gap after the prompt, and the row's own 4 px.
      at_window() { echo $((PANE_B - $(d 'd["viewH"]') + $1 + 32)); }
      VH=$(d 'd["viewH"]')
      # Under the composer's text field (its footer has the paperclip, which opens a file dialog).
      put_row $((VH - 120))
      Y=$(row_y)
      note "the row is at $Y px, under the composer (the timeline's visible part ends at $(d 'd["visibleH"]') px)"
      shot composer-3-row-under-card 0.3
      click "$X" "$(at_window "$Y")"
      sleep 0.6; cmd hover:; sleep 0.3
      [ "$(d "\"$FOLD\" in d[\"expanded\"]")" = false ] && ok "a click on the composer didn't reach the \"Worked for\" row under it" \
        || fail "a click on the composer opened the row under it"
      put_row 300
      Y=$(row_y); click "$X" "$(at_window "$Y")"
      expect '[ "$(d "\"$FOLD\" in d[\"expanded\"]")" = true ]' "the same click on that row above the composer opens it (row at $Y px)" 3
      shot composer-4-row-opened 0.3
      click "$X" "$(at_window "$Y")"
      expect '[ "$(d "\"$FOLD\" in d[\"expanded\"]")" = false ]' "a second click shuts it" 3
      if [ -z "${KWIN:-}" ]; then
        step "composer: the wheel scrolls the timeline over the composer and beside it"
        cmd click:latest; sleep 0.4
        T0=$(d 'd["top"]')
        wheel "774:774" "$((PANE_B - 60))" 120 >>"$LOG"
        sleep 0.6; cmd hover:; sleep 0.3
        [ "$(d 'd["sticky"]')" = false ] && [ "$(d 'd["top"]')" != "$T0" ] && ok "a wheel over the composer scrolls the timeline" \
          || fail "a wheel over the composer didn't scroll the timeline (sticky $(d 'd["sticky"]'), top $T0 → $(d 'd["top"]'))"
        cmd click:latest; sleep 0.4
        wheel "300:300" "$((PANE_B - 10))" 120 >>"$LOG"
        sleep 0.6; cmd hover:
        expect '[ "$(d "d[\"sticky\"]")" = false ]' "a wheel beside the composer, under its bottom edge, scrolls the timeline behind it" 3
      else
        skip "real wheel events over the overlay: the headless KWin's fake wheel never reaches GPUI (no discrete steps); tests/box runs them"
      fi
    else
      skip "real clicks and wheel over the overlay (Linux only: the run's KWin or the test box)"
    fi
  fi
fi
