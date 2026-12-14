# Find in chat and quote/reply (flows `find` and `quote`), sourced by run.sh.
# A Pi chat on the `find` scenario: 224 items of history, so the first turn,
# which holds three of the six "defaultOpen" matches, isn't in the snapshot.

fd() { d "d['find']$1"; }
# The text of the last prompt fake Pi got.
agent_prompt() { grep '"type":"prompt"' "$BASE/fake-pi.log" | tail -1 | python3 -c 'import json,sys; print(json.loads(sys.stdin.read())["message"])'; }

if want find; then
  step "find: the bar counts matches in history the chat hasn't loaded"
  CHAT=$(open_chat find find)
  ready
  expect '[ "$(d "d[\"hasOlder\"]")" = true ]' "the first turn isn't loaded (hasOlder)"
  FIRST_Q=$(host | python3 -c 'import json,sys; print(json.load(sys.stdin)["items"][0]["id"])' 2>/dev/null || true)
  # The real key, not the mod's command: a lost binding has to fail here.
  FIND_KEY=$([ "$PK" = ctrl ] && echo 3:ctrl,shift || echo 3:cmd)
  keys "$FIND_KEY"
  until_ '[ "$(fd "[\"open\"]")" = true ]' 3 || { note "the find key didn't land: again, primed"; cmd focus; sleep 0.3; keys 56:shift "$FIND_KEY"; }
  expect '[ "$(fd "[\"open\"]")" = true ]' "the find shortcut opens the bar"
  cmd "find:type:defaultopen"
  expect '[ "$(fd "[\"total\"]")" = 6 ]' "6 matches over the whole chat, case folded" 8
  # Like t3code, it starts at the first match at or after the top of the screen: the newest answer.
  [ "$(fd '["label"]')" = "4/6" ] && ok "the count starts on screen: 4/6" || fail "label $(fd '["label"]')"
  LAST=$(d "[i['id'] for i in d['items'] if i['kind']=='assistant'][-1]")
  expect '[ "$(fd "[\"current\"][\"id\"]")" = "$LAST" ] && [ "$(d "\"$LAST\" in d[\"find\"][\"marked\"]")" = true ]' "the current match is in the newest answer, drawn with marks"
  shot find-1-bar 0.8
  cmd find:next
  expect '[ "$(fd "[\"label\"]")" = "5/6" ]' "Enter (next) steps to 5/6"
  shot find-1-next 1.5
  # 3/6 is in the first turn: the bar pages history until its message is here.
  cmd find:prev; cmd find:prev
  expect '[ "$(fd "[\"label\"]")" = "3/6" ] && [ "$(fd "[\"current\"][\"id\"]")" = "$(fd "[\"matches\"][1][\"id\"]")" ]' "Shift+Enter (previous) twice: 3/6, in the first turn"
  expect '[ "$(d "d[\"hasOlder\"]")" = false ] && [ "$(d "d[\"items\"][0][\"kind\"]")" = user ]' "stepping to it paged the history in" 10
  expect '[ "$(fd "[\"current\"][\"id\"]")" != "" ] && [ "$(d "d[\"find\"][\"current\"][\"id\"] in d[\"shown\"]")" = true ]' "and scrolled to it (its row is on screen)" 5
  shot find-2-paged 0.8
  cmd find:prev; cmd find:prev; cmd find:prev
  expect '[ "$(fd "[\"label\"]")" = "6/6" ]' "previous wraps from 1/6 to 6/6"
  cmd find:type:nowhere-at-all
  expect '[ "$(fd "[\"label\"]")" = "0/0" ]' "no match: 0/0"
  shot find-3-none 0.6
  cmd find:close
  expect '[ "$(fd "[\"open\"]")" = false ]' "Esc (close) hides the bar"
  until_ '[ "$(d "d[\"composer\"][\"focused\"]")" = true ]' 3 && ok "the keyboard is back in the composer" || note "the composer didn't report focus (an unfocused window)"

  step "find: highlights in collapsed >30-line code blocks and mermaid source"
  send_text "show deep"
  expect '[ "$(phase)" = idle ]' "deep code + mermaid reply finished" 10
  DEEP=$(d "[i['id'] for i in d['items'] if i['kind']=='assistant'][-1]")
  keys "$FIND_KEY"
  until_ '[ "$(fd "[\"open\"]")" = true ]' 3 || { cmd focus; sleep 0.3; keys 56:shift "$FIND_KEY"; }
  cmd "find:type:deepNeedle"
  expect '[ "$(fd "[\"label\"]")" = "1/1" ] && [ "$(d "\"$DEEP\" in d[\"find\"][\"marked\"]")" = true ]' "deepNeedle found and highlighted in long code block" 8
  expect '[ "$(d "any(x.startswith(\"code:$DEEP:\") for x in d[\"expanded\"])")" = true ]' "long code block auto-expanded to reveal deepNeedle" 5
  shot find-4-code-expand 0.8
  cmd "find:type:mermaidNeedle"
  expect '[ "$(fd "[\"label\"]")" = "1/1" ] && [ "$(d "\"$DEEP\" in d[\"find\"][\"marked\"]")" = true ]' "mermaidNeedle found and highlighted in mermaid source" 8
  expect '[ "$(d "any(x.startswith(\"src:$DEEP:\") for x in d[\"expanded\"])")" = true ]' "mermaid diagram auto-expanded its source to reveal mermaidNeedle" 5
  shot find-5-mermaid-expand 0.8
  cmd find:close
  expect no_mod_errors "no mod errors" 3
fi

if want quote; then
  step "quote: reply to an answer, quote a passage of one, and the sent message's cards"
  CHAT=$(open_chat quote find)
  ready
  LAST=$(d "[i['id'] for i in d['items'] if i['kind']=='assistant'][-1]")
  cmd "hover:$LAST"
  shot quote-1-hover 0.6
  cmd "click:reply:$LAST"
  expect '[ "$(d "(d[\"reply\"] or {}).get(\"id\")")" = "$LAST" ]' "Reply puts a \"Replying to\" banner over the composer"
  cmd "type:Which one does t3code do? "
  cmd "cite:$LAST:keep it for declined approvals only"
  expect '[ "$(d "len(d[\"quotes\"])")" = 1 ] && [ "$(d "d[\"quotes\"][0][\"text\"]")" = "keep it for declined approvals only" ]' "a copied passage of the answer is a quote chip in the composer"
  shot quote-2-composer 0.6
  cmd click:send
  expect '[ "$(d "d[\"composer\"][\"text\"]")" = "" ] && [ "$(d "d[\"reply\"]")" = null ]' "send clears the composer and the reply"
  expect '[ "$(phase)" = idle ] && agent_prompt | grep -q "assistant_citations"' "the agent got the quote and the reply" 10
  agent_prompt | grep -q 'Which one does t3code do? \[assistant-quote-1\]' && ok "the chip became [assistant-quote-1] in the text" || fail "prompt: $(agent_prompt | head -5)"
  agent_prompt | grep -q '<context kind="response" id="response_'"$LAST"'">' && ok "the reply names the answer it replies to" || fail "reply context"
  expect '[ "$(d "[i[\"text\"] for i in d[\"items\"] if i[\"kind\"]==\"user\"][-1].startswith(\"Which one\")")" = true ]' "the sent message is in the timeline"
  SENT=$(d "[i['id'] for i in d['items'] if i['kind']=='user'][-1]")
  cmd "hover:$SENT"
  shot quote-3-sent 0.8
  cmd "click:edit:$SENT"
  expect '[ "$(d "len(d[\"quotes\"])")" = 1 ] && [ "$(d "(d[\"reply\"] or {}).get(\"id\")")" = "$LAST" ] && [ "$(d "d[\"composer\"][\"text\"]")" = "Which one does t3code do? [Assistant quote 2]" ]' "edit and resend brings back the text, the quote chip and the reply"
  shot quote-4-edit 0.6
  expect no_mod_errors "no mod errors" 3
fi

if want plan-find; then
  step "Find and cite a passage in a folded proposed plan"
  CHAT=$(open_chat_p plan-find codex plan-find)
  ready
  send_text "make a plan"
  expect '[ "$(count_kind proposed_plan)" = 1 ] && [ "$(phase)" = idle ]' "plan on the timeline" 12
  PLAN=$(d 'next(i["id"] for i in d["items"] if i["kind"]=="proposed_plan")')
  shot plan-folded 0.3
  cmd shortcut:find
  cmd find:type:checksum
  expect '[ "$(d "\"plan:$PLAN\" in d[\"expanded\"] and \"$PLAN\" in d[\"find\"][\"marked\"]")" = true ]' "find opens the plan and marks the match" 8
  shot plan-match 0.8
  cmd find:close
  cmd "cite:$PLAN:final checksum"
  expect '[ "$(d "len(d[\"quotes\"])")" = 1 ]' "cited the proposed plan" 5
  shot plan-cite 0.3
fi
