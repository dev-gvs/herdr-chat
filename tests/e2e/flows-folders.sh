# Folder defaults, effort picks and recent sessions, sourced by run.sh: flows `folderdefault`, `effortpick`, `recent`.
# settings.json `folders`: a new chat in a matching folder starts on its agent, model and effort without asking.
# The picker's effort column: picking a model updates Effort immediately (even while starting) so clicking a level applies to it.

# A chat with no agent named, in folder $2: prints its id.
open_undecided() {
  local chat="c-$(openssl rand -hex 4)"
  do_ pane.focus --terminal "$SHELL_T"; keys 56:shift
  "$APP" do tab.new "{\"name\":\"$1\",\"space\":\"$SPACE\",\"mod\":\"chat\",\"props\":{\"chat\":\"$chat\",\"cwd\":\"$2\"}}" >>"$LOG" 2>&1 || fail "tab.new $1"
  echo "$chat"
}
if want folderdefault; then
  step "folders: a new chat in work-app-x starts Claude Code on opus, effort high; one elsewhere still asks"
  WORK="$BASE/work-app-x"; mkdir -p "$WORK/sub"; WORK="$(cd "$WORK" && pwd -P)"
  cp "$STATE/settings.json" "$BASE/settings.before.json"
  python3 - "$STATE/settings.json" "$BASE/work-app*" <<'EOF'
import json, sys
p = sys.argv[1]; s = json.load(open(p))
s["folders"] = [{"path": sys.argv[2], "agent": "claude", "model": "anthropic/opus", "effort": "high"}]
json.dump(s, open(p, "w"), indent=1)
EOF
  CHAT=$(open_undecided folder-default "$WORK/sub")
  expect '[ "$(reg "$CHAT" provider)" = claude ]' "the host runs it as provider claude, nothing picked" 20
  expect '[ "$(phase)" = idle ]' "fake-claude is up (idle)" 20
  expect '[ "$(d "d[\"model\"]")" = anthropic/opus ]' "on opus ($(d 'd["model"]'))" 10
  expect '[ "$(d "d[\"thinking\"]")" = high ]' "at effort high" 10
  [ "$(d "d['connection']['status']")" = connected ] && ok "it never asked for a model" || fail "status $(d "d['connection']['status']")"

  CHAT=$(open_undecided no-default "$PROJ")
  expect '[ "$(d "d[\"connection\"][\"status\"]")" = undecided ]' "a chat in another folder still asks for a model" 10
  cp "$BASE/settings.before.json" "$STATE/settings.json"
fi

if want effortpick; then
  step "effort column: picking a Claude model on an undecided chat shows its levels immediately so a clicked level applies to it"
  CHAT=$(open_undecided effort-pick "$PROJ")
  expect '[ "$(d "d[\"connection\"][\"status\"]")" = undecided ]' "the chat asks for a model" 10
  cmd "shortcut:model"
  expect '[ "$(d "d[\"picker\"][\"kind\"]")" = model ]' "the model picker opens" 8
  expect '[ "$(d "\"Claude Code\" in d[\"picker\"][\"scopeLabels\"]")" = true ]' "the rail lists Claude Code" 15
  cmd "click:picker:scope:$(d "d['picker']['scopeLabels'].index('Claude Code')")"
  expect '[ "$(d "d[\"picker\"][\"tab\"]")" = claude ]' "its Claude Code tab is open" 8
  expect '[ "$(d "d[\"picker\"][\"agents\"][d[\"picker\"][\"sel\"]]")" = claude ] && [ "$(d "d[\"picker\"][\"types\"][d[\"picker\"][\"sel\"]]")" = model ]' "a Claude Code model is highlighted" 15
  SEL=$(d "d['picker']['sel']")
  TARGET=$(d "d['picker']['items'][d['picker']['sel']]")
  cmd "click:picker:$SEL"
  expect '[ "$(d "d[\"picker\"] is not None and \"low\" in d[\"picker\"][\"effort\"]")" = true ]' "picking the model keeps the picker open and lists its effort levels" 10
  L=$(d "d['picker']['effort'].index('low')")
  cmd "click:picker:effort:$L"
  expect '[ "$(reg "$CHAT" provider)" = claude ]' "the pick started Claude Code" 20
  expect '[ "$(phase)" = idle ]' "fake-claude is up (idle)" 20
  expect '[ "$(d "d[\"model\"]")" = "$TARGET" ]' "on the picked model, $TARGET" 10
  expect '[ "$(d "d[\"thinking\"]")" = low ]' "at the clicked level, low" 10
fi

if want recent; then
  step "recent: an empty chat lists this folder's newest sessions under the composer; a click resumes one"
  REC="$BASE/recent-proj"; mkdir -p "$REC"; REC="$(cd "$REC" && pwd -P)"
  REC_DIR="$PI_CODING_AGENT_DIR/sessions/--$(printf %s "$REC" | sed 's#^/##; s#[/:]#-#g')--"
  mkdir -p "$REC_DIR"
  python3 - "$REC_DIR" "$REC" <<'PY'
import json, os, sys
d, cwd = sys.argv[1], sys.argv[2]
for i in range(7):
    p = f"{d}/2026-01-0{i + 1}T00-00-00-000Z_e2e-rec{i}.jsonl"
    rows = [{"type": "session", "version": 3, "id": f"e2e-rec{i}", "timestamp": f"2026-01-0{i + 1}T00:00:00.000Z", "cwd": cwd},
            {"type": "message", "id": "u1", "parentId": None, "timestamp": f"2026-01-0{i + 1}T00:00:01.000Z", "message": {"role": "user", "content": [{"type": "text", "text": f"Recent task {i}"}], "timestamp": 1}},
            {"type": "message", "id": "a1", "parentId": "u1", "timestamp": f"2026-01-0{i + 1}T00:00:02.000Z", "message": {"role": "assistant", "content": [{"type": "text", "text": "Done."}], "timestamp": 2}}]
    open(p, "w").write("".join(json.dumps(r) + "\n" for r in rows))
    os.utime(p, (1767225600 + i * 86400,) * 2)
PY
  CHAT="c-$(openssl rand -hex 4)"
  do_ pane.focus --terminal "$SHELL_T"; keys 56:shift
  "$APP" do tab.new "{\"name\":\"recent\",\"space\":\"$SPACE\",\"mod\":\"chat\",\"props\":{\"chat\":\"$CHAT\",\"provider\":\"pi\",\"cwd\":\"$REC\"}}" >>"$LOG" 2>&1 || fail "tab.new recent"
  expect '[ "$(phase)" = idle ]' "Pi is up (idle)" 20
  expect '[ "$(d "len(d[\"recent\"] or [])")" = 5 ]' "5 recent sessions listed ($(d 'd["recent"]'))" 10
  [ "$(d "d['recent'][0].endswith('e2e-rec6.jsonl') and d['recent'][4].endswith('e2e-rec2.jsonl')")" = true ] \
    && ok "newest first: rec6 … rec2" || fail "order: $(d 'd["recent"]')"
  shot recent-1-list 0.4
  PICK=$(d "d['recent'][1]")
  cmd "click:recent:1"
  expect '[ "$(d "d[\"sessionFile\"]")" = "$PICK" ] && [ "$(phase)" = idle ]' "the click switched this chat to that session" 15
  expect '[ "$(d "d[\"recent\"]")" = null ]' "with messages in it, the chat shows no list" 8
fi
