# PDF attachments and the changed-files card (T3 Code ports), on Claude Code (fake-claude,
# tests/e2e/claude/files.json). Sourced by run.sh.

# --- flow: a dropped PDF is a file row in the composer, a card on the sent message ----------------
if want pdf; then
  step "pdf: a dropped PDF is a file row in the composer, and goes to Claude as a document"
  CHAT=$(open_chat_p pdf claude files)
  ready
  cmd "drop:$PROJ/spec.pdf"
  expect '[ "$(d "d[\"composer\"][\"failed\"]")" = 1 ]' "a missing PDF stays in the composer" 5
  shot pdf-failed 0.2
  python3 - "$PROJ/spec.pdf" <<'EOF'
import sys
pages = [f"{i + 3} 0 obj << /Type /Page /Parent 2 0 R >> endobj" for i in range(3)]
kids = " ".join(f"{i + 3} 0 R" for i in range(3))
open(sys.argv[1], "w").write("\n".join(["%PDF-1.4", "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
  f"2 0 obj << /Type /Pages /Kids [{kids}] /Count 3 >> endobj", *pages, "trailer << /Root 1 0 R >>", "%%EOF"]))
EOF
  cmd click:retry-chip:0
  expect '[ "$(d "len(d[\"composer\"][\"chips\"])")" = 1 ] && [ "$(d "d[\"composer\"].get(\"pending\", 0)")" = 0 ]' "the drop made one chip, copied" 5
  expect '[ "$(d "d[\"composer\"][\"failed\"]")" = 0 ]' "PDF retry succeeded" 5
  ATT=$(d 'd["composer"]["chips"][0]')
  [[ "$ATT" == "$STATE/attachments/$CHAT/"*-spec.pdf ]] && ok "the chip holds the chat's copy ($ATT)" || fail "chip path $ATT"
  shot pdf-1-chip 1
  cmd "type:what does it say"
  cmd click:send
  expect '[ "$(phase)" = idle ] && [ "$(count_kind assistant)" -ge 1 ]' "answered" 15
  agent_log claude | grep -q '"type":"document"' && ok "Claude got a document block" || fail "no document block in fake-claude's log"
  host >"$ART/pdf-host.json"
  python3 -c 'import json,sys; u=[i for i in json.load(open(sys.argv[1]))["items"] if i["kind"]=="user"][-1]; sys.exit(0 if u["text"]=="what does it say" and u.get("files",[{}])[0].get("name")=="spec.pdf" else 1)' "$ART/pdf-host.json" \
    && ok "the message shows the typed text and the file (not the attachment line)" || fail "user item $(python3 -c 'import json,sys; print([i for i in json.load(open(sys.argv[1]))["items"] if i["kind"]=="user"][-1])' "$ART/pdf-host.json")"
  shot pdf-2-sent 1
fi

# --- flow: a finished run's changed files, as a tree under its answer; a click opens its diff ------
if want changed; then
  step "changed: a run that edited files ends with their tree under its answer"
  CHAT=$(open_chat_p changed claude files)
  ready
  cmd "type:change the files"
  cmd click:send
  expect '[ "$(phase)" = idle ] && [ "$(d "[r.get(\"changed\") is not None for r in d[\"rows\"]].count(True)")" = 1 ]' "one changed-files card" 15
  CF=$(d '[r["changed"] for r in d["rows"] if r.get("changed")][0]["id"]')
  [ "$(d "[r['changed'] for r in d['rows'] if r.get('changed')][0]['files']")" = '["src/a.ts", "src/b.ts", "docs/notes.md", "README.md"]' ] \
    && ok "the four files, relative to the chat's folder" || fail "files $(d "[r['changed'] for r in d['rows'] if r.get('changed')][0]['files']")"
  [ "$(d "[r['changed'] for r in d['rows'] if r.get('changed')][0]['totals']")" = '{"count": 4, "additions": 9, "deletions": 3}' ] \
    && ok "totals: 4 files +9 -3 (includes Write docs/notes.md +3)" || fail "totals $(d "[r['changed'] for r in d['rows'] if r.get('changed')][0]['totals']")"
  [ "$(d "[r['kind'] for r in d['rows'] if r.get('changed')][0]")" = item ] && ok "the card is part of the answer's row" || fail "card row kind"
  shot changed-1-card 1

  step "changed: Expand all folders opens every folder"
  cmd "toggle:cf-all:$CF"
  expect '[ "$(d "\"cf-all:$CF\" in d[\"expanded\"]")" = true ]' "all folders open" 5
  shot changed-2-open 1

  step "changed: a click on a file opens the run's diff at that file"
  cmd "click:turndiff:$CF:1"
  expect 'overlay_open chat && [[ "$(d "d[\"turnDiffOpen\"][\"focus\"]")" == */src/b.ts ]]' "the diff dialog opens at src/b.ts" 5
  expect '[ "$(dbg turndiff "len(d[\"turndiff\"][\"files\"])")" = 4 ]' "it shows the four files" 5
  shot changed-3-diff 1.2
  cmd "turndiff:mode:split"
  expect '[ "$(dbg turndiff "d[\"turndiff\"][\"mode\"]")" = split ]' "diff viewer switches to split mode" 5
  shot changed-4-split 0.8
  cmd "turndiff:wrap"
  cmd "turndiff:ws"
  cmd "turndiff:collapse:0"
  cmd "turndiff:copy:1"
  expect '[ "$(dbg turndiff "d[\"turndiff\"][\"wrap\"] and d[\"turndiff\"][\"ignoreWs\"] and len(d[\"turndiff\"][\"collapsed\"]) == 1 and d[\"turndiff\"][\"copied\"] == \"src/b.ts\"")" = true ]' "wrap, ignore-ws, per-file collapse, and copy relative path work" 5
  shot changed-5-controls 0.6
  do_ overlay.close
fi

if want tools; then
  step "tools: structured tool results (bash, read, grep, web, generic args)"
  CHAT=$(open_chat tools tools-structured)
  ready
  send_text "run all tools"
  expect '[ "$(phase)" = idle ] && [ "$(count_kind tool)" = 5 ]' "all 5 tools ran and settled" 15
  # Open the finished turn fold and every tool so all structured renderers are drawn.
  for f in $(d "' '.join(r['id'] for r in d['rows'] if r['kind'] in ('fold','group'))"); do cmd "toggle:$f"; done
  sleep 0.3
  for g in $(d "' '.join(r['id'] for r in d['rows'] if r['kind']=='group')"); do cmd "toggle:$g"; done
  sleep 0.3
  for x in $(d "' '.join(i['id'] for i in d['items'] if i['kind']=='tool')"); do cmd "toggle:$x"; done
  expect '[ "$(d "len([i for i in d[\"items\"] if i[\"kind\"]==\"tool\" and i[\"id\"] in d[\"expanded\"]])")" = 5 ]' "all 5 structured tools expanded" 5
  shot tools-1-expanded-bottom 0.5
  cmd scroll:up; cmd scroll:up; cmd scroll:up; cmd scroll:up
  shot tools-2-expanded-top 0.5
  expect no_mod_errors "no mod errors" 3
fi

if want anchor; then
  step "anchor: newly sent turn pins at 24px from top with reading space below"
  CHAT=$(open_chat anchor find)
  ready
  send_text "show deep"
  expect '[ "$(d "bool(d[\"turnAnchor\"])")" = true ]' "new turn activates turnAnchor" 8
  ANCHOR=$(d 'd["turnAnchor"]')
  expect '[ "$(phase)" = idle ]' "anchored turn settles" 10
  expect '[ "$(d "next((r[\"y\"] for r in d[\"rowsAt\"] if r[\"id\"] == \"$ANCHOR\"), -1)")" = 24 ]' "anchored user message sits 24px from top" 5
  shot anchor-1-new-turn 0.5
  cmd scroll:up; cmd scroll:up
  expect '[ "$(d "d[\"turnAnchor\"]")" = null ] && [ "$(d "d[\"sticky\"]")" = false ]' "manual scroll clears turnAnchor and unsticks" 5
  shot anchor-2-scrolled 0.5
  cmd click:latest
  expect '[ "$(d "d[\"sticky\"]")" = true ]' "Scroll to end re-sticks" 5
  expect no_mod_errors "no mod errors" 3
fi

if want related; then
  step "related: subagent preview row and Related threads popover"
  CHAT=$(open_chat_p related claude files)
  ready
  send_text "delegate audit"
  expect '[ "$(phase)" = idle ] && [ "$(d "len(d[\"related\"][\"agents\"])")" = 1 ]' "subagent tracked in related model" 15
  expect '[ "$(d "d[\"related\"][\"agents\"][0][\"model\"]")" = haiku ] && [ "$(d "\"OAuth\" in d[\"related\"][\"agents\"][0][\"preview\"]")" = true ]' "subagent model and result preview captured" 5
  for f in $(d "' '.join(r['id'] for r in d['rows'] if r['kind'] in ('fold','group'))"); do cmd "toggle:$f"; done
  sleep 0.3
  for g in $(d "' '.join(r['id'] for r in d['rows'] if r['kind']=='group')"); do cmd "toggle:$g"; done
  shot related-1-subagent-row 0.5
  cmd click:related
  expect '[ "$(d "d[\"related\"][\"open\"]")" = true ]' "Related threads popover opens" 5
  shot related-2-popover 0.5
  cmd click:related
  expect '[ "$(d "d[\"related\"][\"open\"]")" = false ]' "Related threads popover closes" 5
  expect no_mod_errors "no mod errors" 3
fi

if want userfold; then
  step "userfold: long user messages fold with fade and auto-expand on Find"
  CHAT=$(open_chat userfold)
  ready
  cmd "type:$(python3 -c 'print("\n\n".join([f"Paragraph {i}: details about the architecture, module boundaries, and layout." for i in range(1, 20)] + ["Paragraph 20: final needleAtBottom check."]))')"
  cmd click:send
  expect '[ "$(phase)" = idle ] && [ "$(count_kind user)" = 1 ]' "long user message sent and settled" 15
  U=$(d "[i['id'] for i in d['items'] if i['kind']=='user'][-1]")
  expect '[ "$(d "\"user-fold:$U\" in d[\"expanded\"]")" = false ]' "long user message starts folded" 5
  shot userfold-1-folded 0.5
  FOLD_H=$(d "next((r['h'] for r in d['layoutAt']['rows'] if r['id']=='$U'), 0)")
  cmd "toggle:user-fold:$U"
  expect '[ "$(d "\"user-fold:$U\" in d[\"expanded\"]")" = true ]' "Show full message expands user bubble" 5
  shot userfold-2-expanded 0.5
  EXP_H=$(d "next((r['h'] for r in d['layoutAt']['rows'] if r['id']=='$U'), 0)")
  [ "$(python3 -c "print('yes' if $EXP_H > $FOLD_H + 150 else 'no')")" = yes ] && ok "expanded height ($EXP_H) > folded height ($FOLD_H)" || fail "heights: folded=$FOLD_H expanded=$EXP_H"
  cmd "toggle:user-fold:$U"
  expect '[ "$(d "\"user-fold:$U\" in d[\"expanded\"]")" = false ]' "Show less folds user bubble back" 5
  FIND_KEY=$([ "$PK" = ctrl ] && echo 3:ctrl,shift || echo 3:cmd)
  keys "$FIND_KEY"
  until_ '[ "$(d "d[\"find\"][\"open\"]")" = true ]' 3 || { cmd focus; sleep 0.3; keys 56:shift "$FIND_KEY"; }
  cmd "find:type:needleAtBottom"
  expect '[ "$(d "d[\"find\"][\"label\"]")" = "1/1" ] && [ "$(d "\"user-fold:$U\" in d[\"expanded\"]")" = true ]' "Find auto-expands folded user message to reveal needleAtBottom" 8
  shot userfold-3-find-reveal 0.5
  cmd find:close
  expect no_mod_errors "no mod errors" 3
fi

if want workscroll; then
  step "workscroll: long work group caps height, scrolls, and remembers position across close/reopen"
  CHAT=$(open_chat workscroll long-work)
  ready
  send_text "read all modules"
  expect '[ "$(phase)" = idle ] && [ "$(count_kind tool)" = 28 ]' "28 read tools settled" 15
  for f in $(d "' '.join(r['id'] for r in d['rows'] if r['kind']=='fold')"); do cmd "toggle:$f"; done
  sleep 0.3
  G=$(d "[r['id'] for r in d['rows'] if r['kind']=='group'][0]")
  cmd "toggle:$G"
  expect '[ "$(d "next((r[\"open\"] for r in d[\"rows\"] if r[\"id\"]==\"$G\"), False)")" = true ]' "28-tool work group opened" 5
  shot workscroll-1-top 0.4
  GH=$(d "next((r['h'] for r in d['layoutAt']['rows'] if r['id']=='$G'), 0)")
  [ "$(python3 -c "print('yes' if 200 <= $GH <= 400 else 'no')")" = yes ] && ok "28-tool group height capped cleanly ($GH px)" || fail "group height not capped: $GH"
  cmd "groupscroll:$G:-180"
  expect '[ "$(d "(d[\"workScroll\"].get(\"$G\") or {}).get(\"top\", 0) >= 150")" = true ]' "inner work group scrolled down (top=$(d "(d[\"workScroll\"].get(\"$G\") or {}).get(\"top\")"))" 5
  shot workscroll-2-scrolled 0.4
  # Close and reopen: scroll position must be remembered!
  cmd "toggle:$G"; sleep 0.2; cmd "toggle:$G"
  expect '[ "$(d "(d[\"workScroll\"].get(\"$G\") or {}).get(\"top\", 0) >= 150")" = true ]' "reopening group restores its inner scroll position" 5
  expect no_mod_errors "no mod errors" 3
fi

if want a11y; then
  step "a11y: announcer emits status and completed speaker announcements without replaying history"
  CHAT=$(open_chat a11y)
  ready
  expect '[ "$(d "len(d[\"announcer\"][\"history\"])")" = 0 ]' "no announcements before first turn" 5
  send_text "hello"
  expect '[ "$(phase)" = idle ]' "turn settled" 15
  expect '[ "$(d "\"Pi said:\" in d[\"announcer\"][\"detail\"]")" = true ]' "completed response announced with speaker prefix" 5
  expect '[ "$(d "any(h[\"channel\"] == \"status\" and h[\"text\"] == \"Working\" for h in d[\"announcer\"][\"history\"])")" = true ]' "Working status announced on polite status channel" 5
  expect no_mod_errors "no mod errors" 3
fi
