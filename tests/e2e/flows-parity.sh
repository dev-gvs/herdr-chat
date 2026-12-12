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

# The selection toolbar (selection.js): a drag over an answer selects text, and the toolbar beside it cites it in the
# composer or asks about it in a side chat beside this one (side_chat: the session copied, the passage left unsent).
if want selection; then
  CHAT=$(open_chat_p selection claude selection)
  ready
  send_text "explain parsing"
  expect '[ "$(phase)" = idle ] && [ "$(count_kind assistant)" -ge 1 ]' "the answer arrived" 15
  hover 400 300
  sleep 0.4
  line() { d "(lambda L, a: (lambda r, k, R: f\"{R['x'] + (L['colLeft'] + 1) * k:.0f} {R['y'] + (r['y'] - (0 if L['total'] <= L['viewH'] else L['top']) + 24) * k:.0f} {R['x'] + (L['colLeft'] + 220) * k:.0f}\")(next(x for x in L['rows'] if x['id'] == a), L['scale'], L['root']))(d['layoutAt'], [i['id'] for i in d['items'] if i['kind'] == 'assistant'][-1])"; }
  read -r X1 Y X2 <<<"$(line)"
  note "drag $X1,$Y → $X2,$Y"
  drag "$X1" "$Y" "$X2" "$Y"
  expect '[ "$(d "bool(d[\"selection\"] and d[\"selection\"][\"shown\"] and d[\"selection\"][\"text\"])")" = true ]' "a drag over the answer shows the toolbar" 5
  shot selection-bar 0.4
  read -r BX BY <<<"$(d "f\"{d['selection']['at']['x'] + 22 * d['selection']['at']['scale']:.0f} {d['selection']['at']['y'] + 18 * d['selection']['at']['scale']:.0f}\"")"
  click "$BX" "$BY"
  expect '[ "$(d "len([c for c in d[\"quotes\"] if c])")" = 1 ] && [ "$(d "d[\"selection\"]")" = null ]' "Cite puts the passage in the composer and the toolbar goes" 5
  shot selection-cited 0.4
  drag "$X1" "$Y" "$X2" "$Y"
  expect '[ "$(d "bool(d[\"selection\"] and d[\"selection\"][\"shown\"])")" = true ]' "selected again" 5
  cmd "click:selection:side"
  expect '[ "$(d "d[\"sideChat\"]")" != null ]' "Ask in side chat opens a chat" 10
  SIDE=$(d "d['sideChat']")
  expect '[ "$(dbg "$SIDE" "d[\"connection\"][\"status\"]")" = connected ] && [ "$(dbg "$SIDE" "len([i for i in d[\"items\"] if i[\"kind\"] == \"user\"])")" = 1 ]' "the side chat has the conversation" 20
  expect '[ "$(dbg "$SIDE" "len([c for c in d[\"quotes\"] if c])")" = 1 ] && [ "$(dbg "$SIDE" "d[\"composer\"][\"text\"]")" != "" ]' "the passage is cited in its composer, unsent" 10
  expect '[ "$(dbg "$SIDE" "d[\"sessionFile\"] != None")" = true ] && [ "$(dbg "$SIDE" "d[\"sessionFile\"]")" != "$(d "d[\"sessionFile\"]")" ]' "on a session of its own" 5
  shot selection-side 0.8
  expect '[ "$(d "len([i for i in d[\"items\"] if i[\"kind\"] == \"user\"])")" = 1 ]' "this chat is as it was"
  # Thread details (details.js): the side chat knows where it came from, this chat lists it.
  expect '[ "$(dbg "$SIDE" "d[\"details\"][\"model\"][\"parent\"][\"chat\"]")" = "$CHAT" ]' "the side chat's details: side chat of this one" 5
  cmd "click:details"
  expect '[ "$(d "d[\"details\"][\"open\"]")" = true ] && [ "$(d "[x[\"chat\"] for x in d[\"details\"][\"shown\"][\"sideChats\"]]")" = "[\"$SIDE\"]" ]' "this chat's details list the side chat" 5
  expect '[ "$(d "d[\"details\"][\"shown\"][\"folder\"] is not None and d[\"details\"][\"shown\"][\"agent\"] is not None")" = true ]' "and the workspace" 5
  shot details-card 0.5
  cmd "click:details:choose"
  cmd "click:details:show:context"
  shot details-choose 0.5
  cmd "click:details:show:context"
  cmd "click:details:side:$SIDE"
  expect '[ "$(d "d[\"details\"][\"open\"]")" = false ] && [ "$(dbg "$SIDE" "d[\"focusedPane\"]")" = "$(dbg "$SIDE" "d[\"place\"][\"pane\"]")" ]' "a side chat's row goes to it" 8
fi

# The timeline minimap (minimap.js): a strip per turn in the gutter; the pointer over one previews that turn and a
# click goes to it; the arrows go to the turn before and after; with the keyboard focus, up/down and enter.
if want minimap; then
  CHAT=$(open_chat_p minimap claude minimap)
  ready
  for i in 1 2 3 4 5 6; do
    send_text "turn $i: what does the parser do"
    need '[ "$(phase)" = idle ] && [ "$(count_kind assistant)" -ge '"$i"' ]' "turn $i answered" 15
  done
  expect '[ "$(d "d[\"minimap\"][\"count\"]")" = 6 ] && [ "$(d "d[\"minimap\"][\"current\"]")" = 4 ] && [ "$(d "d[\"minimap\"][\"atEnd\"]")" = true ]' "six strips; current: the first user message in view (the fifth)" 5
  shot minimap-rail 0.4
  hover 400 300
  sleep 0.3
  at() { d "(lambda L, g: f\"{L['root']['x'] + (g['left'] + 6) * L['scale']:.0f} {L['root']['y'] + (g['top'] + $1 / 5 * g['height']) * L['scale']:.0f}\")(d['layoutAt'], d['minimap']['geo'])"; }
  read -r MX MY <<<"$(at 0)"
  note "strip 0 at $MX,$MY"
  hover "$MX" "$MY"
  expect '[ "$(d "d[\"minimap\"][\"active\"]")" = 0 ]' "the pointer over the first strip previews the first turn" 5
  shot minimap-preview 0.4
  click "$MX" "$MY"
  expect '[ "$(d "d[\"minimap\"][\"current\"]")" = 0 ] && [ "$(d "d[\"minimap\"][\"atEnd\"]")" = false ]' "a click goes to it" 5
  shot minimap-went 0.4
  cmd "click:minimap:next"
  expect '[ "$(d "d[\"minimap\"][\"current\"]")" = 1 ]' "Next turn goes to the second" 5
  hover 700 300
  cmd "click:minimap:focus"
  expect '[ "$(d "d[\"minimap\"][\"focused\"]")" = true ] && [ "$(d "d[\"minimap\"][\"active\"]")" = 1 ]' "focused, it previews the turn being read" 5
  keys 125
  expect '[ "$(d "d[\"minimap\"][\"active\"]")" = 2 ]' "down previews the next turn" 5
  keys enter
  expect '[ "$(d "d[\"minimap\"][\"current\"]")" = 2 ]' "enter goes to it" 5
  keys 53
  keys 53
  expect '[ "$(d "d[\"minimap\"][\"focused\"]")" = false ] && [ "$(d "d[\"composer\"][\"focused\"]")" = true ]' "escape twice gives the composer the keys" 5
fi

# HTML preview (htmlpreview.ts): an answer's HTML block has Preview, which shows the page as a headless browser
# drew it in the image viewer, with the page itself in the browser a click away.
if want htmlpreview; then
  CHAT=$(open_chat_p htmlpreview claude htmlpreview)
  ready
  send_text "draw a chart"
  expect '[ "$(phase)" = idle ] && [ "$(count_kind assistant)" -ge 1 ]' "the answer arrived" 15
  shot htmlpreview-card 0.6
  ANS=$(d "[i['id'] for i in d['items'] if i['kind']=='assistant'][-1]")
  cmd "preview:$ANS:1"
  expect '[ "$(d "bool(d[\"htmlPreview\"] and d[\"htmlPreview\"][\"image\"])")" = true ]' "the host drew the page" 30
  note "picture: $(d "(d['htmlPreview']['w'], d['htmlPreview']['h'])")"
  expect '[ "$(d "200 <= d[\"htmlPreview\"][\"h\"] <= 400")" = true ]' "cut to the page's height"
  expect '[ "$(dbg viewer "d[\"viewer\"][\"page\"]")" = "$(d "d[\"htmlPreview\"][\"page\"]")" ]' "the viewer shows it, with the page to open" 10
  shot htmlpreview-viewer 0.8
fi

# The model picker's keys (modelpicker.js): with the effort column focused a typed letter finds a level and stays out
# of the search; Tab goes on to the permissions menu, where up/down and Enter pick a mode.
if want pickerkeys; then
  CHAT=$(open_chat_p pickerkeys claude selection)
  ready
  cmd "shortcut:model"
  expect '[ "$(d "d[\"picker\"][\"kind\"]")" = model ] && [ "$(d "d[\"picker\"][\"tab\"]")" = claude ]' "the picker opens on Claude Code" 10
  note "levels: $(d "d['picker']['effort']") · fades: $(d "d['picker']['fades']")"
  keys 48
  expect '[ "$(d "d[\"picker\"][\"area\"]")" = effort ]' "Tab: the effort column has the keys" 5
  WANT=$(d "next(i for i, l in enumerate(d['picker']['effort']) if l.lower().startswith('h'))")
  keys "text:h"
  expect '[ "$(d "d[\"picker\"][\"effortSel\"]")" = "$WANT" ] && [ "$(d "d[\"picker\"][\"query\"]")" = "" ]' "h finds the level that starts with it, the search stays empty" 5
  shot pickerkeys-effort 0.4
  keys 48
  expect '[ "$(d "d[\"picker\"][\"modesOpen\"]")" = true ] && [ "$(d "d[\"picker\"][\"area\"]")" = modes ]' "Tab again: the permissions menu, with the keys" 5
  BEFORE=$(d "d['permissionMode']")
  keys 125
  shot pickerkeys-modes 0.4
  keys enter
  expect '[ "$(d "d[\"picker\"][\"modesOpen\"]")" = false ] && [ "$(d "d[\"permissionMode\"]")" != "$BEFORE" ]' "down and Enter pick the next mode ($BEFORE → $(d "d['permissionMode']"))" 8
fi

# The prompt stash (stash.js) and type to focus: Ctrl+S puts the prompt aside with its quote, the footer's chip
# lists it, Ctrl+S on the empty composer puts it back; a letter typed while the minimap has the keys goes to the
# composer.
if want stash; then
  CHAT=$(open_chat_p stash claude selection)
  ready
  send_text "explain parsing"
  need '[ "$(phase)" = idle ] && [ "$(count_kind assistant)" -ge 1 ]' "the first answer" 15
  send_text "explain parsing again"
  expect '[ "$(phase)" = idle ] && [ "$(count_kind assistant)" -ge 2 ]' "two answers (the minimap shows)" 15
  type_text "keep this for later"
  hover 400 300
  sleep 0.3
  line() { d "(lambda L, a: (lambda r, k, R: f\"{R['x'] + (L['colLeft'] + 1) * k:.0f} {R['y'] + (r['y'] - (0 if L['total'] <= L['viewH'] else L['top']) + 24) * k:.0f} {R['x'] + (L['colLeft'] + 220) * k:.0f}\")(next(x for x in L['rows'] if x['id'] == a), L['scale'], L['root']))(d['layoutAt'], [i['id'] for i in d['items'] if i['kind'] == 'assistant'][-1])"; }
  read -r X1 Y X2 <<<"$(line)"
  drag "$X1" "$Y" "$X2" "$Y"
  expect '[ "$(d "bool(d[\"selection\"] and d[\"selection\"][\"shown\"])")" = true ]' "selected a passage" 5
  cmd "click:selection:cite"
  expect '[ "$(d "len([c for c in d[\"quotes\"] if c])")" = 1 ]' "cited in the prompt" 5
  keys 1:ctrl
  expect '[ "$(d "len(d[\"stash\"][\"entries\"])")" = 1 ] && [ "$(d "d[\"composer\"][\"text\"]")" = "" ]' "Ctrl+S stashes the prompt and empties the composer" 5
  note "stashed: $(d "d['stash']['entries'][0]['snippet']")"
  shot stash-chip 0.4
  keys 1:ctrl
  expect '[ "$(d "len(d[\"stash\"][\"entries\"])")" = 0 ] && [ "$(d "\"keep this for later\" in d[\"composer\"][\"text\"]")" = true ] && [ "$(d "len([c for c in d[\"quotes\"] if c])")" = 1 ]' "Ctrl+S on the empty composer puts it back, quote and all" 5
  cmd "clear"
  cmd "click:minimap:focus"
  keys "text:q"
  expect '[ "$(d "d[\"composer\"][\"focused\"]")" = true ] && [ "$(d "d[\"composer\"][\"text\"]")" = q ]' "a letter typed elsewhere in the chat goes to the composer" 5
fi
