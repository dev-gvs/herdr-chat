if want parity; then
  CHAT=$(open_chat_p parity claude t3fixes)
  ready
  cmd "drop:$E2E/../../herdr-app/preview.png"
  expect '[ "$(d "len(d[\"composer\"][\"chips\"])")" = 1 ]' "image attached"
  send_text "fix the test"
  expect '[ "$(phase)" = idle ] && [ "$(count_kind tool)" -ge 2 ]' "the run answers" 15
  cmd "toggle:$(d "d['folds'][0]['id']")"
  expect '[ "$(d "any(r[\"kind\"]==\"group\" for r in d[\"rows\"])")" = true ]' "work group is visible"
  cmd "focus-work:$(d "d['folds'][0]['id']")"
  keys 125
  expect '[ "$(d "d[\"focusedWork\"]")" = "$(d "[r[\"id\"] for r in d[\"rows\"] if r[\"kind\"]==\"group\"][0]")" ]' "down focuses the work group"
  keys enter
  expect '[ "$(d "any(r.get(\"open\") for r in d[\"rows\"] if r[\"kind\"]==\"group\")")" = true ]' "enter expands the work group"
  keys 48
  expect '[ "$(d "d[\"focusedWork\"]")" = "$(d "[i[\"id\"] for i in d[\"items\"] if i[\"kind\"]==\"tool\"][0]")" ]' "tab focuses the first tool"
  shot parity-work 0.5
  item=$(d "[i['id'] for i in d['items'] if i['kind']=='user'][0]")
  cmd "click:rewind-item:$item"
  shot parity-rewind 0.7
  expect '[ "$(d "d[\"rewindAsk\"][\"modal\"]")" = true ]' "rewind takes keyboard focus" 4
  keys 53
  shot parity-escaped 0.5
  expect '[ "$(d "d[\"rewindAsk\"]")" = null ]' "escape cancels" 4
  cmd "click:rewind-item:$item"
  expect '[ "$(d "d[\"rewindAsk\"][\"modal\"]")" = true ]' "dialog reopens"
  keys 48
  shot parity-selected 0.3
  keys enter
  expect '[ "$(d "d[\"composer\"][\"text\"]")" = "fix the test" ] && [ "$(d "len(d[\"composer\"][\"chips\"])")" = 1 ]' "rewind restores the prompt and image" 10
fi

if want inlineagent; then
  CHAT=$(open_chat_p inlineagent claude e2e)
  ready
  send_text "use an agent"
  expect '[ "$(phase)" = idle ] && [ "$(d "any(i.get(\"parent\") for i in d[\"items\"])")" = true ]' "subagent steps arrived" 20
  agent=$(d "[i['parent'] for i in d['items'] if i.get('parent')][0]")
  fold=$(d "next((f['id'] for f in d['folds'] if f['id'] not in d['expanded']), '')")
  [ -z "$fold" ] || cmd "toggle:$fold"
  sleep 0.4
  group=$(d "next((r['id'] for r in d['rows'] if r['kind']=='group' and '$agent' in r['items'] and not r['open']), '')")
  [ -z "$group" ] || cmd "toggle:$group"
  shot parity-agent 0.5
  cmd "focus-work:kids:$agent"
  keys enter
  expect '[ "$(d "d[\"focusedWork\"] in d[\"expanded\"]")" = true ]' "Enter expands the inline agent"
  shot parity-steps 0.5
fi
