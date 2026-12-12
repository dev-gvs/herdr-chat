# Background work and !command shells, sourced by run.sh: flow `bg`. A Claude
# Code chat on fake-claude (tests/e2e/claude/bg.json) leaves a dev server and a
# subagent running after its turn: the strip above the composer lists them,
# Details shows each one with the server's live output, Stop ends one. Then a
# `!command` typed in the composer runs as a shell card, not a prompt.
#
# What could go wrong: the list goes when the turn ends; Details shows no
# output; Stop stops the wrong task (or every one); a `!` line goes to the
# agent as a prompt; the shell card folds into the agent's work.

bg_ids() { d '(d["background"] or {}).get("ids") or []'; }

if want bg; then
  step "bg: what the turn left running is listed above the composer after it ends"
  CHAT=$(open_chat_p bg claude bg)
  ready
  send_text "Start the dev server and check the flows"
  expect '[ "$(phase)" = idle ]' "the turn ends" 20
  expect '[ "$(bg_ids)" = "[\"bdev\", \"afake0\"]" ] || [ "$(d "len((d[\"background\"] or {}).get(\"ids\") or [])")" = 2 ]' "two tasks listed after the turn" 10
  note "strip: $(d '(d["background"] or {}).get("title")')"
  [ "$(d '(d["background"] or {}).get("title")')" = "Waiting on 1 subagent and 1 command" ] && ok "titled as T3 Code does" || fail "title $(d '(d["background"] or {}).get("title")')"
  shot bg-1-strip 0.6

  step "bg: Details lists each one with the dev server's live output"
  cmd click:bg:details
  expect '[ "$(d "(d[\"background\"] or {}).get(\"open\")")" = true ]' "Details opens" 5
  expect '[ "$(d "\"bdev\" in ((d[\"background\"] or {}).get(\"outputs\") or [])")" = true ]' "the dev server's output was read" 6
  expect 'agent_log claude | grep -q "\"get_task_output\""' "get_task_output reached Claude" 5
  shot bg-2-details 1.2
  subagent=$(d "next(i for i in d['background']['ids'] if i!='bdev')")
  cmd "click:bg:open:$subagent"
  expect '[ "$(d "not d[\"background\"][\"open\"] and any(k.startswith(\"kids:\") for k in d[\"expanded\"])")" = true ]' "Open subagent expands the inline steps" 5
  shot bg-inline 0.4
  cmd click:bg:details

  step "bg: Stop on one task ends only that one"
  cmd click:bg:stop:bdev
  expect 'agent_log claude | grep -q "\"stop_task\""' "stop_task reached Claude" 5
  expect '[ "$(d "len((d[\"background\"] or {}).get(\"ids\") or [])")" = 1 ]' "only the subagent is left" 6
  shot bg-3-one-left 0.6
  keys 53
  expect '[ "$(d "d[\"background\"][\"open\"]")" = false ] && [ "$(d "d[\"composer\"][\"focused\"]")" = true ]' "Escape closes Details and focuses the composer" 5
  cmd click:bg:stop
  expect '[ "$(d "d[\"background\"]")" = null ]' "Stop ends the rest; the strip goes" 6

  step "bg: a !command runs as the person's shell, shown as a shell card"
  cmd focus
  type_text "!echo hello from the shell"
  expect '[ "$(d "d[\"shellMode\"]")" = true ]' "the composer is in shell mode" 4
  shot bg-4-shell-mode 0.6
  N=$(agent_log claude | grep -c '"type":"user"' || true)
  keys enter
  until_ '[ "$(d "d[\"composer\"][\"text\"]")" = "" ]' 3 || cmd click:send
  expect 'agent_log claude | grep -q "\"bash_command\""' "bash_command reached Claude" 5
  expect '[ "$(d "[i[\"status\"] for i in d[\"items\"] if i.get(\"shell\")]")" = "[\"done\"]" ]' "a done shell card" 8
  [ "$(agent_log claude | grep -c '"type":"user"' || true)" = "$N" ] && ok "no prompt went to Claude" || fail "a prompt went to Claude"
  [ "$(phase)" = idle ] && ok "no run" || fail "phase $(phase)"
  shot bg-5-shell-card 0.6
fi
