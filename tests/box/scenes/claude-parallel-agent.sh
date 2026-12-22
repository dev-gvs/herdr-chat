#!/usr/bin/env bash
set -euo pipefail
app() { /opt/box/app.sh "$@"; }
case "$1" in
  setup)
    . /home/box/live/env
    id=$(cat /proc/sys/kernel/random/uuid)
    dir="$BASE/claude-config/projects/$(echo "$PROJ" | sed 's/[^a-zA-Z0-9]/-/g')"
    mkdir -p "$dir/$id/subagents"
    cat > "$dir/$id.jsonl" <<'JSON'
{"type":"user","uuid":"u","message":{"content":"Review the patch"}}
{"type":"assistant","uuid":"a","parentUuid":"u","message":{"id":"m","content":[{"type":"tool_use","name":"Agent","id":"call","input":{"description":"Review"}}]}}
{"type":"assistant","uuid":"b","parentUuid":"a","message":{"id":"m","content":[{"type":"text","text":"Checking now."}]}}
{"type":"user","uuid":"ack","parentUuid":"a","toolUseResult":{"status":"async_launched","agentId":"worker"},"message":{"content":[{"type":"tool_result","tool_use_id":"call","content":"Launched"}]}}
{"type":"user","uuid":"end","parentUuid":"b","origin":{"kind":"task-notification"},"message":{"content":"<task-notification>\n<task-id>worker</task-id>\n<status>completed</status>\n<result>Review complete</result>\n</task-notification>"}}
JSON
    echo '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Read","id":"read","input":{"file_path":"file"}}]}}' > "$dir/$id/subagents/agent-worker.jsonl"
    echo '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"read","content":"ok"}]}}' >> "$dir/$id/subagents/agent-worker.jsonl"
    c="c-$(openssl rand -hex 4)"
    app do tab.new "$(printf '{"name":"replay","space":"%s","mod":"chat","props":{"chat":"%s","provider":"claude","cwd":"%s","session":"%s","hostEnv":{"FAKE_CLAUDE_SCENARIO":"%s/tests/e2e/claude/e2e.json"}}}' "$SPACE" "$c" "$PROJ" "$dir/$id.jsonl" "$REPO")" >/dev/null
    echo "$c" > /home/box/live/chat
    for _ in $(seq 100); do
      if [[ $(app dbg 'len(d["related"]["agents"])') == 1 ]]; then exit 0; fi
      sleep 0.1
    done
    exit 1 ;;
  play)
    app do chat.click:related
    sleep 1 ;;
  check)
    app dbg 'd["related"]'
    [[ $(app dbg 'd["related"]["open"] and d["related"]["agents"][0]["status"] == "done" and d["related"]["agents"][0]["steps"] == 1') == true ]] || { echo "FAIL completed review missing status or steps"; exit 1; } ;;
esac
