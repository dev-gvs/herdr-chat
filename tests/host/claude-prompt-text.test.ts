// A slash command in Claude's transcript reads back as typed, whatever order its tags come in.
import { test } from "node:test";
import assert from "node:assert/strict";
import { promptText } from "../../host/providers/claude/sessions.ts";

const user = (content: string) => ({ type: "user", message: { role: "user", content } });

test("claude: a slash command record reads back as /name args in either tag order", () => {
  assert.equal(promptText(user("<command-message>task-tracker:task</command-message>\n<command-name>/task-tracker:task</command-name>\n<command-args>none</command-args>")), "/task-tracker:task none");
  assert.equal(promptText(user("<command-name>/context</command-name>\n            <command-message>context</command-message>\n            <command-args></command-args>")), "/context");
  assert.equal(promptText(user("<command-message>hello</command-message>\n<command-name>/hello</command-name>")), "/hello");
  assert.equal(promptText(user("plain <command-name>/x</command-name>")), "plain <command-name>/x</command-name>");
});
