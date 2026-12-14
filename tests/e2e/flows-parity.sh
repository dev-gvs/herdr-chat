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
  expect '[ "$(d "bool((d[\"selection\"] or {}).get(\"at\"))")" = true ]' "selection toolbar positioned" 5
  shot selection-bar 0.4
  read -r BX BY <<<"$(d "f\"{d['selection']['at']['x'] + 22 * d['selection']['at']['scale']:.0f} {d['selection']['at']['y'] + 18 * d['selection']['at']['scale']:.0f}\"")"
  click "$BX" "$BY"
  expect '[ "$(d "len([c for c in d[\"quotes\"] if c])")" = 1 ] && [ "$(d "d[\"selection\"]")" = null ]' "Cite puts the passage in the composer and the toolbar goes" 5
  expect '[ "$(d "(d[\"chipPopup\"] or {}).get(\"kind\")")" = comment ] && [ "$(d "(d[\"chipPopup\"] or {}).get(\"align\")")" = left ]' "Cite opens the comment editor anchored at the selection" 5
  shot selection-cited 0.4
  keys esc
  expect '[ "$(d "d[\"chipPopup\"]")" = null ]' "Escape closes the empty comment editor" 5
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
  expect '[ "$(d "d[\"minimap\"][\"count\"]")" = 6 ] && [ "$(d "d[\"minimap\"][\"current\"]")" = 5 ] && [ "$(d "d[\"minimap\"][\"atEnd\"]")" = true ]' "six strips; current: the last turn, anchored at the top (the sixth)" 5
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
  keys esc
  expect '[ "$(d "d[\"chipPopup\"]")" = null ]' "closed the comment editor" 5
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

if want revisions; then
  CHAT=$(open_chat_p revisions claude t3fixes)
  ready
  send_text "build it"
  expect '[ "$(phase)" = working ]' "working" 8
  send_text "/tdd one"
  send_text "/tdd two"
  expect '[ "$(d "len(d[\"queue\"][\"followUp\"])")" = 2 ]' "both follow-ups queued" 5
  ID=$(d 'd["queue"]["heldIds"][1]')
  cmd type:unsent
  cmd "click:queue:edit:$ID"
  expect '[ "$(d "d[\"composer\"][\"text\"]")" = "/tdd two" ]' "edit the second follow-up" 5
  cmd "click:queue:cancel:$ID"
  expect '[ "$(d "d[\"composer\"][\"text\"]")" = unsent ]' "cancel restores the previous draft" 5
  cmd "click:queue:up:$ID"
  expect '[ "$(d "d[\"queue\"][\"heldIds\"][0]")" = "$ID" ]' "reordered" 5
  cmd "click:queue:edit:$ID"
  expect '[ "$(d "d[\"composer\"][\"text\"]")" = "/tdd two" ]' "editing again" 5
  cmd clear
  cmd type:updated
  cmd click:send
  expect '[ "$(d "d[\"queue\"][\"followUp\"][0]")" = updated ] && [ "$(d "d[\"composer\"][\"text\"]")" = unsent ]' "save preserves order and draft" 5
  cmd click:stop
fi

if want forkanswer; then
  CHAT=$(open_chat_p forkanswer claude selection)
  ready
  send_text "first prompt"
  expect '[ "$(phase)" = idle ] && [ "$(count_kind assistant)" -ge 1 ]' "first response" 15
  ANSWER=$(d 'next(i["id"] for i in d["items"] if i["kind"] == "assistant")')
  send_text "second prompt"
  expect '[ "$(phase)" = idle ] && [ "$(count_kind assistant)" -ge 2 ]' "second response" 15
  cmd click:prompt-link
  expect '[ "$(d "str((d[\"lastCopy\"] or {}).get(\"text\", \"\")).startswith(\"herdr-chat://\")")" = true ]' "copied a prompt link" 5
  LINK=$(d 'd["lastCopy"]["text"]')
  cmd type:preserved
  cmd "click:fork-answer:$ANSWER"
  expect '[ "$(d "d[\"sideChat\"]")" != null ]' "forked response" 10
  ORIGINAL=$CHAT
  CHAT=$(d 'd["sideChat"]')
  ready
  expect '[ "$(count_kind user)" = 1 ] && [ "$(count_kind assistant)" = 1 ]' "fork has only the first turn" 10
  expect '[ "$(d "any(r[\"kind\"] == \"fork\" for r in d[\"rows\"])")" = true ]' "fork links to the source" 5
  shot fork-source 0.4
  send_text "a new direction"
  expect '[ "$(phase)" = idle ] && [ "$(count_kind assistant)" -ge 2 ]' "fork response" 15
  cmd click:branch-return
  CHAT=$ORIGINAL
  expect '[ "$(d "d[\"focusedPane\"] == d[\"place\"][\"pane\"]")" = true ]' "parent focused" 6
  expect '[ "$(d "len(d[\"composer\"][\"pills\"])")" = 1 ] && [ "$(d "\"preserved\" in d[\"composer\"][\"text\"]")" = true ]' "merged context into the intact draft" 6
  expect '[ "$(d "any(r[\"kind\"] == \"fork\" for r in d[\"rows\"])")" = true ]' "source links back to fork" 5
  shot fork-target 0.3
  cmd clear
  cmd "type:$LINK"; cmd click:send
  expect '[ "$(d "d[\"ops\"][-1][\"op\"]")" = prompt_link ] && [ "$(count_kind user)" = 2 ]' "prompt link navigated without sending" 5
  cmd type:/activity; cmd click:send
  cmd click:picker:3
  expect '[ "$(d "d[\"visibility\"]")" = zen ]' "Zen mode" 5
fi

if want formatting; then
  CHAT=$(open_chat_p formatting claude selection)
  ready
  cmd 'type:**bold**'
  expect '[ "$(d "any(x[\"id\"].startswith(\"md:bold:\") for x in d[\"composer\"][\"pills\"])")" = true ]' "bold formatting" 5
  cmd clear
  cmd 'type:- one'
  keys enter:shift
  expect '[ "$(d "d[\"composer\"][\"text\"].endswith(chr(10)+\"- \")")" = true ]' "continued a bullet" 5
  cmd clear
  cmd 'type:```kot'
  expect '[ "$(d "(d[\"menu\"] or {}).get(\"kind\")")" = code ]' "language picker" 5
  cmd key:enter
  expect '[ "$(d "\"kotlin\" in d[\"composer\"][\"text\"]")" = true ]' "Kotlin fence" 5
fi

if want comments; then
  CHAT=$(open_chat_p comments claude selection)
  ready
  send_text "explain parsing"
  expect '[ "$(phase)" = idle ] && [ "$(count_kind assistant)" -ge 1 ]' "received response" 15
  ANSWER=$(d 'next(i["id"] for i in d["items"] if i["kind"] == "assistant")')
  cmd "cite:$ANSWER:parser reads"
  cmd click:comment
  expect '[ "$(d "(d[\"chipPopup\"] or {}).get(\"kind\")")" = comment ]' "comment editor opened" 5
  keys "text:explain this"
  expect '[ "$(d "d[\"chipPopup\"][\"draft\"]")" = "explain this" ]' "comment field received input" 5
  keys enter
  expect '[ "$(d "d[\"quotes\"][0].get(\"comment\")")" = "explain this" ]' "Enter saves the note" 5
  cmd click:send
  expect '[ "$(count_kind user)" = 2 ] && host | grep -q "explain this"' "the user message includes the note" 10
fi

if want selectionscroll; then
  CHAT=$(open_chat_p selectionscroll claude minimap)
  ready
  for i in 1 2 3 4 5; do
    send_text "turn $i"
    need '[ "$(phase)" = idle ] && [ "$(count_kind assistant)" -ge '"$i"' ]' "turn $i answered" 15
  done
  hover 400 300
  sleep 0.4
  line() { d "(lambda L, a: (lambda r, k, R: f\"{R['x'] + (L['colLeft'] + 1) * k:.0f} {R['y'] + (r['y'] - (0 if L['total'] <= L['viewH'] else L['top']) + 24) * k:.0f} {R['x'] + (L['colLeft'] + 220) * k:.0f}\")(next(x for x in L['rows'] if x['id'] == a), L['scale'], L['root']))(d['layoutAt'], [i['id'] for i in d['items'] if i['kind'] == 'assistant'][-1])"; }
  read -r X1 Y X2 <<<"$(line)"
  note "drag $X1,$Y → $X2,$Y"
  drag "$X1" "$Y" "$X2" "$Y"
  expect '[ "$(d "bool(d[\"selection\"] and d[\"selection\"][\"shown\"] and d[\"selection\"][\"text\"])")" = true ]' "a drag over the answer shows the toolbar" 5
  expect '[ "$(d "bool((d[\"selection\"] or {}).get(\"at\"))")" = true ]' "selection toolbar positioned" 5
  selected=$(d 'd["selection"]["text"]')
  check_copy() {
    [ -n "$KWIN" ] || return 0
    printf sentinel | wl-copy
    keys 8:$PK
    expect '[ "$(wl-paste --no-newline 2>/dev/null)" = "$selected" ]' "native copy $1" 4
  }
  check_copy "before scrolling"
  cmd hover:
  check_copy "after a no-op command"
  before=$(d 'round(d["selection"]["at"]["y"])')
  cmd scroll:by:40
  expect '[ "$(d "round(d[\"selection\"][\"at\"][\"y\"])")" -gt "$before" ]' "toolbar follows selected text" 4
  check_copy "after scrolling"
  cmd scroll:by:5000
  expect '[ "$(d "d[\"selection\"][\"shown\"]")" = false ]' "offscreen selection hides toolbar" 4
  cmd scroll:by:-5000
  expect '[ "$(d "d[\"selection\"][\"shown\"]")" = true ]' "toolbar returns with selection" 4
  check_copy "after a full scroll away and back"
fi

if want stash-scroll; then
  step "Reach older stashes by keyboard"
  CHAT=$(open_chat_p stash-scroll claude selection)
  ready
  hover 350 620
  for i in {1..12}; do cmd "type:draft $i"; cmd shortcut:stash; done
  cmd shortcut:stash
  expect '[ "$(d "d[\"stash\"][\"open\"]")" = true ]' "stash menu opens" 5
  keys up
  expect '[ "$(d "d[\"stash\"][\"index\"]")" = 11 ]' "Up wraps to the oldest draft" 5
  shot stash-oldest 0.3
  keys 51:ctrl
  expect '[ "$(d "len(d[\"stash\"][\"entries\"])")" = 11 ]' "delete the last row" 5
  keys esc
  expect '[ "$(d "d[\"stash\"][\"open\"]")" = false ]' "Escape dismisses" 5
  cmd shortcut:stash
  sleep 0.3
  keys down enter
  expect '[ "$(d "d[\"composer\"][\"text\"]")" = "draft 11" ]' "Enter restores the selected draft" 5
fi

if want queue-preview; then
  CHAT=$(open_chat_p queue-preview claude t3fixes)
  ready
  send_text "build it"
  expect '[ "$(phase)" = working ]' "working" 8
  cmd "drop:$E2E/../../herdr-app/preview.png"
  expect '[ "$(d "len(d[\"composer\"][\"chips\"])")" = 1 ]' "image attached"
  cmd $'type:review this\n    keep the indentation'
  expect '[ "$(d "d[\"composer\"][\"text\"].startswith(\"review this\")")" = true ]' "the draft is typed" 5
  cmd shortcut:followUp
  expect '[ "$(d "len(d[\"queue\"][\"attachments\"])")" = 1 ]' "queued image" 5
  expect '[ "$(d "any(box[-2:] == [32,32] for boxes in d[\"thumbsSeen\"].values() for box in boxes)")" = true ]' "32px queued thumbnail" 5
  cmd "type:تحقق من الملفات قبل تشغيل الاختبار"
  cmd shortcut:followUp
  expect '[ "$(d "len(d[\"queue\"][\"followUp\"])")" = 2 ]' "second preview with right-to-left text" 5
  shot queue-preview 0.3
  cmd click:stop
fi

if want compact-send; then
  step "Compact a stale context before sending"
  CHAT=$(open_chat_p compact-send claude compact-send)
  ready
  send_text "open the project"
  expect '[ "$(d "bool(d[\"compactTokens\"])")" = true ]' "idle large conversation offers compaction" 12
  cmd click:compact-toggle
  expect '[ "$(d "d[\"keepHistory\"]")" = true ]' "opt out for the next prompt" 5
  shot compact-keep 0.3
  send_text "keep this history"
  expect '[ "$(phase)" = idle ] && [ "$(count_kind assistant)" -ge 2 ]' "second response" 12
  expect '[ "$(d "d[\"keepHistory\"]")" = false ] && [ "$(count_kind notice)" = 0 ]' "kept history once" 5
  cmd type:continue
  shot compact-send 0.3
  cmd click:send
  expect '[ "$(phase)" = compacting ]' "compacts before sending" 5
  expect '[ "$(phase)" = idle ] && [ "$(count_kind assistant)" -ge 3 ]' "prompt ran after compaction" 12
  expect '[ "$(d "d[\"compactTokens\"]")" = null ]' "no offer on short context" 5
fi

if want compact-failure; then
  CHAT=$(open_chat_p compact-failure claude compact-error)
  ready
  send_text "first message"
  expect '[ "$(d "bool(d[\"compactTokens\"])")" = true ]' "idle context offers compaction" 12
  cmd type:continue
  cmd click:send
  expect '[ "$(d "d[\"composer\"][\"text\"]")" = continue ] && [ "$(count_kind user)" = 1 ] && [ "$(phase)" = idle ]' "failure restores the unsent draft" 8
  shot compact-failure 0.3
fi

if want fresh-session; then
  step "Arm, cancel and start a fresh session"
  CHAT=$(open_chat_p fresh-session claude selection)
  ready
  send_text "first prompt"
  expect '[ "$(phase)" = idle ] && [ "$(count_kind assistant)" -ge 1 ]' "first response" 12
  FIRST=$(d 'd["sessionFile"]')
  cmd type:/clear
  cmd click:send
  expect '[ "$(d "d[\"freshSession\"]")" = true ]' "armed" 5
  shot fresh-armed 0.3
  cmd click:keep-session
  expect '[ "$(d "d[\"freshSession\"]")" = false ] && [ "$(d "d[\"sessionFile\"]")" = "$FIRST" ]' "cancel keeps session" 5
  cmd type:/clear
  cmd click:send
  send_text "next prompt"
  expect '[ "$(phase)" = idle ] && [ "$(count_kind assistant)" -ge 2 ]' "both responses remain visible" 15
  expect '[ "$(d "d[\"sessionFile\"]")" != "$FIRST" ] && [ "$(d "any(r[\"kind\"] == \"session\" for r in d[\"rows\"])")" = true ]' "session changed at the divider" 5
  shot fresh-session 0.3
fi

if want queued-fresh; then
  CHAT=$(open_chat_p queued-fresh claude e2e)
  ready
  send_text "slow start please"
  expect '[ "$(phase)" = working ]' "first turn running" 5
  cmd type:/clear
  expect '[ "$(d "d[\"composer\"][\"text\"]")" = /clear ]' "/clear is typed" 5
  cmd click:send
  expect '[ "$(d "d[\"composer\"][\"text\"]")" = "" ]' "/clear is taken" 5
  cmd "type:try again"
  expect '[ "$(d "d[\"composer\"][\"text\"]")" = "try again" ]' "the prompt is typed" 5
  cmd click:send
  expect '[ "$(d "len(d[\"queue\"][\"freshIds\"])")" = 1 ]' "fresh prompt waits for the current run" 4
  shot queued-fresh 0.2
  expect '[ "$(phase)" = idle ] && [ "$(count_kind assistant)" -ge 2 ]' "both turns complete" 20
  expect '[ "$(d "any(r[\"kind\"] == \"session\" for r in d[\"rows\"])")" = true ]' "queued prompt starts a fresh session" 5
fi

if want selection-keys; then
  step "Selection toolbar: multi-line first-line bounds, Tab focus, keyboard cite and anchored comment"
  CHAT=$(open_chat_p selection-keys claude selection)
  ready
  send_text "explain parsing"
  expect '[ "$(phase)" = idle ] && [ "$(count_kind assistant)" -ge 1 ]' "the answer arrived" 15
  hover 400 300
  sleep 0.4
  # Drag downward across multiple paragraphs so first line and last line are well separated.
  coords() { d "(lambda L, a: (lambda r, k, R: f\"{R['x'] + (L['colLeft'] + 1) * k:.0f} {R['y'] + (r['y'] - (0 if L['total'] <= L['viewH'] else L['top']) + 22) * k:.0f} {R['x'] + (L['colLeft'] + 220) * k:.0f} {R['y'] + (r['y'] - (0 if L['total'] <= L['viewH'] else L['top']) + 92) * k:.0f}\")(next(x for x in L['rows'] if x['id'] == a), L['scale'], L['root']))(d['layoutAt'], [i['id'] for i in d['items'] if i['kind'] == 'assistant'][-1])"; }
  read -r X1 Y1 X2 Y2 <<<"$(coords)"
  note "multi-line drag $X1,$Y1 → $X2,$Y2"
  drag "$X1" "$Y1" "$X2" "$Y2"
  expect '[ "$(d "bool(d[\"selection\"] and d[\"selection\"][\"shown\"] and d[\"selection\"][\"text\"])")" = true ]' "multi-line downward drag shows the toolbar" 5
  expect '[ "$(d "bool((d[\"selection\"] or {}).get(\"at\"))")" = true ]' "toolbar positioned" 5
  if [ "$(d 'd["selection"]["hasNativeBounds"]')" = true ]; then
    [ "$(d 'd["selection"]["rect"]["height"] > 40')" = true ] && ok "selection bounds span multiple lines" || fail "rect $(d 'd["selection"]["rect"]')"
    [ "$(d 'd["selection"]["at"]["y"] < d["layoutAt"]["root"]["y"] + d["selection"]["rect"]["top"] * d["selection"]["at"]["scale"]')" = true ] \
      && ok "toolbar sits above the first line of the multi-line selection" || fail "at=$(d 'd["selection"]["at"]') rect=$(d 'd["selection"]["rect"]')"
  else
    note "herdr-app build lacks TextViewSelection.bounds; verified fallback positioning"
  fi
  shot selection-multiline-bar 0.4

  step "Tab focuses the toolbar, arrows move between actions, Escape dismisses"
  keys tab
  expect '[ "$(d "(d[\"selection\"] or {}).get(\"focused\")")" = true ] && [ "$(d "(d[\"selection\"] or {}).get(\"focusIndex\")")" = 0 ]' "Tab focuses the toolbar's first button (Cite)" 5
  shot selection-focused 0.4
  keys right
  expect '[ "$(d "(d[\"selection\"] or {}).get(\"focusIndex\")")" = 1 ]' "Right moves focus to Ask in side chat" 5
  keys left
  expect '[ "$(d "(d[\"selection\"] or {}).get(\"focusIndex\")")" = 0 ]' "Left moves focus back to Cite" 5
  keys esc
  expect '[ "$(d "d[\"selection\"]")" = null ]' "Escape dismisses the toolbar" 5

  step "Tab then Enter cites the selection and opens the anchored comment editor"
  drag "$X1" "$Y1" "$X2" "$Y2"
  expect '[ "$(d "bool(d[\"selection\"] and d[\"selection\"][\"shown\"])")" = true ]' "selected again" 5
  keys tab
  expect '[ "$(d "(d[\"selection\"] or {}).get(\"focused\")")" = true ]' "toolbar focused" 5
  keys enter
  expect '[ "$(d "len([c for c in d[\"quotes\"] if c])")" = 1 ] && [ "$(d "(d[\"chipPopup\"] or {}).get(\"kind\")")" = comment ] && [ "$(d "(d[\"chipPopup\"] or {}).get(\"align\")")" = left ]' "Enter on Cite adds the chip and opens the comment editor at the selection" 5
  shot selection-cite-comment 0.4
  keys "text:check this"
  expect '[ "$(d "(d[\"chipPopup\"] or {}).get(\"draft\")")" = "check this" ]' "comment editor takes typing right away" 5
  keys enter
  expect '[ "$(d "d[\"chipPopup\"]")" = null ] && [ "$(d "d[\"quotes\"][0].get(\"comment\")")" = "check this" ]' "Enter saves the comment" 5

  step "Dedicated citeSelection shortcut (Ctrl+Alt+C) cites directly"
  drag "$X1" "$Y1" "$X2" "$Y2"
  expect '[ "$(d "bool(d[\"selection\"] and d[\"selection\"][\"shown\"])")" = true ]' "selected for shortcut" 5
  keys 8:ctrl,alt
  expect '[ "$(d "len([c for c in d[\"quotes\"] if c])")" = 2 ] && [ "$(d "d[\"selection\"]")" = null ] && [ "$(d "(d[\"chipPopup\"] or {}).get(\"kind\")")" = comment ]' "Ctrl+Alt+C cites the selection and opens the comment editor" 5
  keys esc
  expect '[ "$(d "d[\"chipPopup\"]")" = null ]' "Escape closes the second comment editor" 5
fi
