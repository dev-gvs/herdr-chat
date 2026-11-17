// A tool call's input streams in as partial JSON; the card shows it as it arrives.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Timeline, partialJson } from "../../host/timeline.ts";
import { CLAUDE_TOOLS } from "../../host/providers/claude/tools.ts";

test("partialJson closes a cut-off object just enough to parse", () => {
  assert.deepEqual(partialJson('{"command": "cat > a.html <<'), { command: "cat > a.html <<" });
  assert.deepEqual(partialJson('{"command": "ls", "description": "Li'), { command: "ls", description: "Li" });
  assert.equal(partialJson('{"command": "a\\'), undefined);
  assert.equal(partialJson("not json"), undefined);
});

test("a streaming Bash call shows its command before the call is complete, then the call's own", () => {
  const tl = new Timeline("/tmp", null, CLAUDE_TOOLS);
  tl.apply({ type: "assistant_start" } as any, 1);
  tl.apply({ type: "tool_call_start", index: 0, callId: "c1", name: "Bash" } as any, 2);
  tl.apply({ type: "tool_call_delta", index: 0, delta: '{"command": "echo he' } as any, 3);
  const card = () => tl.items.find((i: any) => i.kind === "tool") as any;
  assert.match(JSON.stringify(card().detail), /echo he/);
  tl.apply({ type: "tool_call_delta", index: 0, delta: 'llo", "description": "Say hello"}' } as any, 4);
  assert.match(JSON.stringify(card().detail), /echo hello/);
  tl.apply({ type: "tool_call", index: 0, callId: "c1", name: "Bash", args: { command: "echo hello world", description: "Say hello" } } as any, 5);
  assert.match(JSON.stringify(card().detail), /echo hello world/);
  tl.apply({ type: "tool_call_delta", index: 0, delta: "junk" } as any, 6);
  assert.match(JSON.stringify(card().detail), /echo hello world/, "a late delta doesn't override the complete call");
});
