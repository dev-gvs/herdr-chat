# T3 Code's usage limits, the plan card, decline-and-redirect and the model switch divider, on fake Claude Code
# (sourced by run.sh; flow "limits"). The scenario is tests/e2e/claude/limits.json with its reset times made relative to now.

if want limits; then
  step "limits: the footer's usage chip and its windows"
  LIMITS_SCEN="$BASE/claude-limits.json"
  python3 - "$E2E/claude/limits.json" "$LIMITS_SCEN" <<'EOF'
import json, sys, time
from datetime import datetime, timezone
s = open(sys.argv[1]).read()
iso = lambda dt: datetime.fromtimestamp(time.time() + dt, timezone.utc).isoformat()
s = s.replace("__RESET_5H__", iso(2 * 3600 + 300)).replace("__RESET_7D__", iso(4 * 86400))
open(sys.argv[2], "w").write(s)
EOF
  CHAT="c-$(openssl rand -hex 4)"
  do_ pane.focus --terminal "$SHELL_T"; keys 56:shift
  "$APP" do tab.new "{\"name\":\"claude limits\",\"space\":\"$SPACE\",\"mod\":\"chat\",\"props\":{\"chat\":\"$CHAT\",\"provider\":\"claude\",\"cwd\":\"$PROJ\",\"hostEnv\":{\"FAKE_CLAUDE_SCENARIO\":\"$LIMITS_SCEN\"}}}" >>"$LOG" 2>&1 || fail "tab.new claude limits"
  ready
  expect '[ "$(d "[w[\"id\"] for w in (d[\"limits\"] or {}).get(\"windows\", [])]")" = "[\"five_hour\", \"seven_day\", \"seven_day_model:fable\"]" ]' "get_usage's windows reach the chat" 10
  if needs_frames "the footer's limits chip (drawn)"; then
    expect '[ "$(d "\"limits\" in (d[\"footerChips\"] or [])")" = true ]' "the footer draws the limits chip" 5
  fi
  cmd click:limits
  expect '[ "$(d "d[\"limitsOpen\"]")" = true ]' "a click opens the windows" 3
  expect 'agent_log claude | grep -q "\"get_usage\"" && [ "$(agent_log claude | grep -c "\"get_usage\"")" -ge 2 ]' "opening asks Claude again (get_usage)" 5
  shot limits-1-windows 0.6
  cmd click:limits
  expect '[ "$(d "d[\"limitsOpen\"]")" = false ]' "a second click closes them" 3

  step "limits: a run stopped on the limit, resumed at the reset"
  send_text "hit the limit"
  expect '[ "$(d "d[\"limitStop\"] is not None")" = true ] && [ "$(phase)" = idle ]' "the stop and its reset" 10
  shot limits-2-banner 0.6
  cmd click:limit:resume
  expect '[ "$(d "d[\"limitStop\"][\"autoResume\"]")" = true ]' "Resume at reset schedules it" 5
  shot limits-3-resumes 0.4
  expect '[ "$(d "[i[\"text\"] for i in d[\"items\"] if i[\"kind\"] == \"user\"][-1]")" = "Continue where you left off." ]' "at the reset the chat continues on its own" 15
  expect '[ "$(phase)" = idle ] && [ "$(d "d[\"limitStop\"]")" = null ]' "the new run ends the stop (the banner goes)" 10

  step "limits: the banner's wording turns at the reset, as T3 Code's"
  send_text "let the deadline pass"
  expect '[ "$(d "d[\"limitStop\"] is not None")" = true ]' "the stop and its reset, due in seconds" 10
  until_ '[ "$(d "d[\"limitBanner\"][\"resumeLabel\"]")" = "Resume now" ]' 10 || fail "the banner's resume never turned to Resume now at the reset"
  expect '[ "$(d "d[\"limitBanner\"][\"description\"][:5]")" = "Reset" ]' "the description says Reset once the deadline passed" 5
  shot limits-2b-resume-now 0.6

  step "limits: the proposed plan is a card that stays"
  send_text "make a plan"
  open_dialog permission "the plan's approval card"
  expect '[ "$(count_kind proposed_plan)" = 1 ]' "the plan's card is on the timeline while it waits" 5
  cmd click:dialog:choice:approve
  expect '[ "$(phase)" = idle ] && [ "$(d "d[\"dialog\"]")" = null ]' "approved, the run ends" 10
  PLAN=$(d "[i['id'] for i in d['items'] if i['kind'] == 'proposed_plan'][0]")
  [ "$(count_kind proposed_plan)" = 1 ] && ok "the card stays after the approval" || fail "plan cards $(count_kind proposed_plan)"
  shot limits-4-plan-card 0.6
  cmd "click:plan:menu:$PLAN"
  expect '[ "$(d "d[\"planCards\"][\"menu\"]")" = "$PLAN" ]' "the ⋯ menu opens" 3
  shot limits-5-plan-menu 0.4
  cmd "click:plan:copy:$PLAN"
  expect '[ "$(d "(d[\"lastCopy\"] or {}).get(\"id\")")" = "plan:$PLAN" ]' "Copy to clipboard copies the plan" 3
  cmd "click:plan:save:$PLAN"
  expect '[ "$(d "(d[\"planCards\"][\"save\"] or {}).get(\"value\")")" = plan-find-in-chat.md ]' "Save to workspace asks for a path (the plan's file name)" 3
  shot limits-6-plan-save 0.4
  cmd "click:plan:save-ok:$PLAN:docs/plan.md"
  expect '[ -f "$PROJ/docs/plan.md" ] && grep -q "^# Plan: find in chat" "$PROJ/docs/plan.md"' "the plan is saved in the chat's folder" 5
  expect '[ "$(d "d[\"planCards\"][\"save\"]")" = null ]' "the form closes" 3

  step "limits: typing during an approval declines it and redirects"
  send_text "push it"
  open_dialog permission "the push asks first"
  type_text "Open a PR instead"
  shot limits-7-redirect 0.4
  keys enter
  until_ '[ "$(d "d[\"dialog\"]")" = null ]' 3 || { note "Enter didn't land: the send button's code"; cmd click:send; }
  expect '[ "$(phase)" = idle ] && [ "$(last_tool status)" = declined ]' "the push is declined" 10
  expect '[ "$(d "[i.get(\"len\") for i in d[\"items\"] if i[\"kind\"] == \"assistant\"][-1]")" -gt 13 ]' "and the agent went on with the message (Redirected: …)" 5
  agent_log claude | grep -q '"behavior":"deny"' && ok "Claude got a deny" || fail "no deny reached Claude"

  step "limits: a same-provider model switch draws a quiet note under the user bubble"
  cmd click:chip:model
  expect '[ "$(d "d[\"picker\"][\"kind\"] == \"model\" and len(d[\"picker\"][\"items\"]) > 2")" = true ]' "the model picker" 10
  cmd click:picker:2
  expect 'agent_log claude | grep -q "\"set_model\""' "set_model reached Claude" 8
  cmd key:escape
  expect '[ "$(d "d[\"picker\"]")" = null ]' "Esc closes the model picker" 5
  send_text "after the switch"
  expect '[ "$(phase)" = idle ] && [ "$(d "len(d[\"switches\"])")" = 1 ]' "the message carries the switch" 10
  expect '[ "$(d "[r[\"kind\"] for r in d[\"rows\"]].count(\"switch\")")" = 0 ]' "no divider row for same-provider switch" 3
  expect '[ "$(d "len(d[\"switchNotes\"])")" = 1 ]' "a quiet switch note under the user bubble" 3
  note "switch $(d 'd["switchNotes"][0]["label"]')"
  shot limits-8-switch 0.6

  step "limits: a cross-provider handoff draws a Context handoff divider"
  cmd click:chip:model
  expect '[ "$(d "d[\"picker\"][\"kind\"]")" = model ]' "the model picker opens for handoff" 10
  until_ '[ "$(d "len([l for l in (d[\"picker\"] or {}).get(\"scopeLabels\", []) if l == \"Pi\"])")" = 1 ]' 8
  PI_SCOPE=$(d 'd["picker"]["scopeLabels"].index("Pi")')
  cmd "click:picker:scope:$PI_SCOPE"
  until_ '[ "$(d "(d[\"picker\"] or {}).get(\"tab\")")" = pi ] && [ "$(d "len((d[\"picker\"] or {}).get(\"types\", []))")" -ge 1 ]' 12
  if [ "$(d '(d["picker"] or {}).get("types", [""])[0]')" = section ]; then
    cmd click:picker:0
    until_ '[ "$(d "any(t == \"model\" for t in (d[\"picker\"] or {}).get(\"types\", []))")" = true ]' 5
  fi
  PI_MODEL=$(d '[i for i, t in enumerate(d["picker"]["types"]) if t == "model"][0]')
  cmd "click:picker:$PI_MODEL"
  cmd key:escape
  expect '[ "$(d "d[\"provider\"]")" = pi ] && [ "$(d "d[\"connection\"][\"status\"]")" = connected ] && [ "$(phase)" = idle ]' "handed off to Pi" 25
  expect '[ "$(d "d[\"pendingHandoff\"] is not None and any(r[\"kind\"]==\"switch\" and r[\"id\"]==\"ms-pending\" for r in d[\"rows\"])")" = true ]' "Context handoff pending divider shows before the first message" 5
  shot limits-9-handoff-pending 0.5
  send_text "after the handoff"
  expect '[ "$(phase)" = idle ] && [ "$(d "d[\"pendingHandoff\"] is None")" = true ]' "handoff settles and clears pending" 20
  expect '[ "$(d "[r[\"kind\"] for r in d[\"rows\"]].count(\"switch\")")" = 1 ]' "a Context handoff divider row above the user message" 5
  shot limits-10-handoff 0.6
fi
