# Folder defaults and effort picks, sourced by run.sh: flows `folderdefault`, `effortpick`.
# settings.json `folders`: a new chat in a matching folder starts on its agent, model and effort without asking.
# The picker's effort column: a level clicked on a model the chat isn't on picks that model at that level.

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
  step "effort column: a level clicked on a model the undecided chat isn't on starts that model at that level"
  CHAT=$(open_undecided effort-pick "$PROJ")
  expect '[ "$(d "d[\"connection\"][\"status\"]")" = undecided ]' "the chat asks for a model" 10
  cmd "shortcut:model"
  expect '[ "$(d "d[\"picker\"][\"kind\"]")" = model ]' "the model picker opens" 8
  expect '[ "$(d "\"Claude Code\" in d[\"picker\"][\"scopeLabels\"]")" = true ]' "the rail lists Claude Code" 15
  cmd "click:picker:scope:$(d "d['picker']['scopeLabels'].index('Claude Code')")"
  expect '[ "$(d "d[\"picker\"][\"tab\"]")" = claude ]' "its Claude Code tab is open" 8
  expect '[ "$(d "d[\"picker\"][\"agents\"][d[\"picker\"][\"sel\"]]")" = claude ] && [ "$(d "d[\"picker\"][\"types\"][d[\"picker\"][\"sel\"]]")" = model ]' "a Claude Code model is highlighted" 15
  TARGET=$(d "d['picker']['items'][d['picker']['sel']]")
  LEVELS=$(d "d['picker']['effort']")
  [ "$(d "'low' in d['picker']['effort']")" = true ] && ok "its levels are listed before it runs: $LEVELS" || fail "levels: $LEVELS"
  L=$(d "d['picker']['effort'].index('low')")
  cmd "click:picker:effort:$L"
  expect '[ "$(reg "$CHAT" provider)" = claude ]' "the click started Claude Code" 20
  expect '[ "$(phase)" = idle ]' "fake-claude is up (idle)" 20
  expect '[ "$(d "d[\"model\"]")" = "$TARGET" ]' "on the highlighted model, $TARGET" 10
  expect '[ "$(d "d[\"thinking\"]")" = low ]' "at the clicked level, low" 10
fi
