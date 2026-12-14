# Sub-agent approvals in the parent chat (childapprovals.js), sourced by run.sh:
# flow `childapprovals`. A Claude chat's host starts a Claude sub-agent chat
# with `hc run --parent <its host> … claude-chat "<task>"`, as the chat's agent
# would from its shell; the sub-agent's fake Claude asks before its Bash. The
# parent chat shows the ask above its composer and answers it from there
# (`chat.click:child:<address>:<choice id>`, the buttons' code). Checks read the
# parent's dump (`childApprovals`) and `hc read` of the sub-agent.

if want childapprovals; then
  step "child approvals: a Claude chat, and a Claude sub-agent chat under its host"
  CHAT=$(open_chat_p ca-parent claude e2e)
  ready
  PARENT_HOST=$(d 'd["host"]["address"]')
  mkdir -p "$XDG_CONFIG_HOME/herdr-core/templates"
  cat >"$XDG_CONFIG_HOME/herdr-core/templates/claude-chat.md" <<EOF
---
description: Claude Code as a sub-agent the person can open as a chat in Herdr.
command: env FAKE_CLAUDE_SCENARIO='$E2E/claude/e2e.json' '$REPO/bin/herdr-chat-subagent' --provider claude
installed-by: herdr-chat
---
You are a sub-agent.
EOF
  RUN=$(hc run --bg --json --parent "$PARENT_HOST" --name tester --cwd "$PROJ" claude-chat "run the tests" 2>>"$LOG") || fail "hc run claude-chat"
  echo "hc run: $RUN" >>"$LOG"
  KID=$(echo "$RUN" | python3 -c 'import json,sys; print(json.load(sys.stdin)["address"])')
  expect '[ "$(hc get "$KID" --json | python3 -c "import json,sys; print((json.load(sys.stdin).get(\"status\") or {}).get(\"state\"))")" = blocked ]' "the sub-agent waits on its Bash (status blocked)" 20

  step "the parent chat shows the sub-agent's approval above its composer"
  expect '[ "$(d "len(d[\"childApprovals\"])")" = 1 ]' "one approval in the parent's dump" 10
  [ "$(d 'd["childApprovals"][0]["address"]')" = "$KID" ] && [ "$(d 'd["childApprovals"][0]["title"]')" = tester ] &&
    ok "from the sub-agent, titled by its name (tester)" || fail "approval: $(d 'd["childApprovals"]')"
  [ "$(d '",".join(d["childApprovals"][0]["choices"])')" = "allow,always,deny" ] && ok "its choices: allow, always, deny" || fail "choices $(d 'd["childApprovals"][0]["choices"]')"
  [ "$(d 'd["dialog"]')" = null ] && ok "the parent's own dialog stays empty" || fail "the parent has a dialog"
  shot childapprovals-card
  cmd "click:child:$KID:more"
  expect '[ "$(d "d[\"childApprovals\"][0][\"moreOpen\"]")" = true ]' "More opens the other choices (Always allow)" 5
  shot childapprovals-more
  cmd "click:child:$KID:more"

  step "Allow once from the parent: the sub-agent runs its Bash"
  cmd "click:child:$KID:allow"
  expect '[ "$(d "len(d[\"childApprovals\"])")" = 0 ]' "the approval leaves the parent" 10
  expect 'screen "$KID" | grep -q "2 tests"' "the sub-agent ran the command and answered (hc read)" 20

  step "Deny from the parent: the sub-agent's Bash is declined"
  hc send "$KID" "run the tests" >>"$LOG" 2>&1 || fail "hc send $KID"
  expect '[ "$(d "len(d[\"childApprovals\"])")" = 1 ]' "a second approval in the parent" 20
  cmd "click:child:$KID:deny"
  expect '[ "$(d "len(d[\"childApprovals\"])")" = 0 ]' "the approval leaves the parent" 10
  expect '[ "$(hc get "$KID" --json | python3 -c "import json,sys; print((json.load(sys.stdin).get(\"status\") or {}).get(\"state\"))")" != blocked ]' "the sub-agent no longer waits" 10
  hc send "$KID" "ask me" >>"$LOG" 2>&1 || fail "send a question"
  expect '[ "$(d "any(x[\"method\"] == \"questions\" for x in d[\"childApprovals\"])")" = true ]' "child question in the parent" 15
  shot child-question
  hc kill "$KID" >>"$LOG" 2>&1
  no_mod_errors && ok "no mod or render errors" || fail "mod or render errors (run.log)"
fi
