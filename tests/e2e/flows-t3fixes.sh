# T3 Code fixes (2026-12-03, 2026-12-09), sourced by run.sh: flows `helddigit`, `stopped`, `queuemove`, `failedfold`. A digit key
# held on a card answers once (t3code b7d20ab548): its auto-repeat neither
# toggles a multi-select option back and forth nor, once a permission card has
# closed, types the digit into the composer. Linux only: keys.py holds a key
# down (`hold=<ms>`) in the run's KWin, where GPUI repeats it.

# How many times the mod ran digit $1's action (its log).
digit_actions() { d "sum(1 for l in d['log'] if l.endswith(' action herdrchat_digit_$1'))"; }

if want helddigit; then
  if [ "$(uname)" != Linux ]; then
    skip "helddigit: holding a key needs the Linux KWin (keys.py hold=)"
  else
    step "claude: a held 3 on a multi-select question ticks Lint once"
    CHAT=$(open_chat_p helddigit claude e2e)
    ready
    send_text "ask me"
    open_dialog questions "a questions card"
    ask_key "text:1" '[ "$(qcursor)" = 1:0 ]' "1 picks Postgres and moves on to the checks"
    cmd focus; sleep 0.3
    N=$(digit_actions 3)
    keys 20:hold=1200
    until_ '[ "$(digit_actions 3)" -gt "$N" ]' 3 || true
    sleep 0.4
    REPEATS=$(( $(digit_actions 3) - N ))
    note "the held 3 dispatched $REPEATS digit actions"
    if [ "$REPEATS" -lt 2 ]; then
      skip "no key repeat reached the card ($REPEATS actions)"
    else
      [ "$(d "list(d['dialog']['picked'].values())[1]")" = '["Lint"]' ] && ok "Lint is ticked, once, after $REPEATS repeats" || fail "picked $(d "d['dialog']['picked']") after $REPEATS repeats"
    fi
    shot helddigit-1-questions 0.4
    ask_key enter '[ "$(d "d[\"dialog\"]")" = null ]' "Enter submits"
    expect '[ "$(claude_answers | tr "\n" "|")" = "Postgres|Lint|" ]' "Claude got Postgres and Lint" 5
    expect '[ "$(phase)" = idle ]' "done" 15

    step "claude: a held 1 on a permission card answers it once and types nothing after it closes"
    send_text "run the tests"
    open_dialog permission "Claude asks before the command"
    cmd focus; sleep 0.3
    keys 18:hold=1200
    expect '[ "$(d "d[\"lastAnswer\"][\"choice\"]")" = allow ]' "1 answers Allow once" 5
    sleep 0.4
    [ "$(d 'd["composer"]["text"]')" = "" ] && ok "the composer stays empty" || fail "the repeats typed $(d 'd["composer"]["text"]')"
    expect '[ "$(phase)" = idle ] && [ "$(last_tool status)" = done ]' "the command ran" 15
    shot helddigit-2-permission 0.4
  fi
fi

# Flow `stopped`: thinking cut off by Esc reads "Stopped thinking" (t3code
# 619d18306e); a run stopped mid-tool stays itemized while it's the latest, then
# folds as "You stopped after …" (t3code 4244492908).
if want stopped; then
  step "claude: Esc while it thinks: the thinking is marked stopped, not finished"
  CHAT=$(open_chat_p stopped claude t3fixes)
  ready
  send_text "think hard"
  expect '[ "$(d "any(i[\"kind\"] == \"thinking\" and i.get(\"streaming\") for i in d[\"items\"])")" = true ]' "the thinking streams" 10
  cmd focus; sleep 0.3
  keys_or esc '[ "$(phase)" = idle ]' "key:escape" "Esc stops the run"
  expect '[ "$(d "[i.get(\"interrupted\", False) for i in d[\"items\"] if i[\"kind\"] == \"thinking\"]")" = "[true]" ]' "the thinking is marked interrupted" 5
  [ "$(d "d['folds']")" = "[]" ] && ok "the stopped run, the latest, isn't folded" || fail "folds $(d "d['folds']")"
  shot stopped-1-thinking 0.4

  step "claude: Esc during a tool, then a newer run: the stopped runs fold as 'You stopped after …'"
  send_text "build it"
  expect '[ "$(d "any(i[\"kind\"] == \"tool\" and i.get(\"status\") == \"running\" for i in d[\"items\"])")" = true ]' "the tool runs" 10
  cmd focus; sleep 0.3
  keys_or esc '[ "$(phase)" = idle ]' "key:escape" "Esc stops it"
  expect '[ "$(d "[i.get(\"stopped\", False) for i in d[\"items\"] if i[\"kind\"] == \"user\"]")" = "[true, true]" ]' "both runs are marked stopped" 5
  [ "$(d "[f['stopped'] for f in d['folds']]")" = "[true]" ] && ok "the first stopped run folds now that a newer one ran; the latest stays itemized" || fail "folds $(d "d['folds']")"
  shot stopped-2-tool 0.4
  send_text "next one"
  expect '[ "$(phase)" = idle ] && [ "$(d "d[\"items\"][-1][\"kind\"]")" = assistant ]' "the next run answers" 15
  [ "$(d "[f['stopped'] for f in d['folds']]")" = "[true, true]" ] && ok "both stopped runs are folded as stopped" || fail "folds $(d "d['folds']")"
  shot stopped-3-folded 0.4
fi

# Flow `queuemove`: ⇄ on a queued skill message says it runs next, since a
# command or skill can't join a running turn (t3code 75ba1e99ba).
if want queuemove; then
  step "claude: a skill sent while it works waits; ⇄ says it runs next, not that it steers"
  CHAT=$(open_chat_p queuemove claude t3fixes)
  ready
  send_text "build it"
  expect '[ "$(phase)" = working ]' "Claude works (a 30 s tool)" 8
  send_text "/tdd the parser"
  expect '[ "$(d "d[\"queue\"][\"followUp\"]")" = "[\"/tdd the parser\"]" ]' "the skill waits as a follow-up" 5
  ID=$(d 'd["queue"]["followUpIds"][0]')
  cmd "click:queue:move:$ID"
  expect '[ "$(d "d[\"flash\"]")" = "Commands and skills can'"'"'t join a running turn: it runs next" ]' "the flash says it runs next" 5
  [ "$(d "d['queue']['followUp']")" = '["/tdd the parser"]' ] && ok "still first among the follow-ups" || fail "queue $(d "d['queue']")"
  shot queuemove-1-runs-next 0.2
  expect '[ "$(phase)" = idle ] && [ "$(d "[i[\"skills\"] for i in d[\"items\"] if i[\"kind\"] == \"user\"][-1] == [\"tdd\"]")" = true ] && [ "$(d "d[\"items\"][-1][\"kind\"]")" = assistant ]' "the skill ran after the build" 45
fi

# Flow `failedfold`: a run whose work failed still folds into "Worked for …", so
# its tool calls can be collapsed (t3code 3fd584fdcc).
if want failedfold; then
  step "claude: a run with a failed command folds once it settles, leaving the answer"
  CHAT=$(open_chat_p failedfold claude t3fixes)
  ready
  send_text "fix the test"
  expect '[ "$(phase)" = idle ] && [ "$(d "d[\"items\"][-1][\"kind\"]")" = assistant ]' "the run answers" 15
  [ "$(d "[i[\"status\"] for i in d[\"items\"] if i[\"kind\"] == \"tool\"]")" = '["error", "done"]' ] && ok "the command failed, the read didn't" || fail "tools $(d "[i[\"status\"] for i in d[\"items\"] if i[\"kind\"] == \"tool\"]")"
  [ "$(d "len(d['folds'])")" = 1 ] && ok "the run is folded" || fail "folds $(d "d['folds']")"
  shot failedfold-1-folded 0.4
fi

if want typingguard; then
  step "a new permission waits for a pause in typing"
  CHAT=$(open_chat_p typingguard claude e2e)
  ready
  cmd "type:delayed permission"; cmd click:send
  keys "text:draft"
  expect '[ "$(d "bool(d[\"heldRequest\"]) and d[\"dialog\"] is None")" = true ]' "no permission while typing" 3
  keys "text:1"
  shot typingguard-held 0.1
  open_dialog permission "the request appears after the pause"
  expect '[ "$(d "d[\"composer\"][\"text\"]")" = draft1 ]' "the digit went to the draft" 3
  shot typingguard-shown 0.2
  cmd click:dialog:cancel
fi

if want stop-phase; then
  step "Stop waits for acknowledgement and allows retry after ten seconds"
  CHAT=$(open_chat_p stop-phase codex stop)
  ready
  send_text "start"
  expect '[ "$(count_kind tool)" -ge 1 ]' "command running" 8
  cmd click:stop
  cmd click:stop
  expect '[ "$(d "d[\"stopPhase\"]")" = pending ]' "repeat click ignored" 4
  shot stop-pending 4
  expect '[ "$(d "d[\"stopPhase\"]")" = timedOut ]' "unacknowledged stop times out" 12
  shot stop-timeout 0.3
  cmd click:stop
  expect '[ "$(phase)" = idle ] && [ "$(d "d[\"stopPhase\"]")" = null ]' "retry stops the run" 5
fi
