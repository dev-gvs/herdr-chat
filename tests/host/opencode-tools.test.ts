import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { OPENCODE_TOOLS } from "../../host/providers/opencode/tools.ts";
import { AgyMapper } from "../../host/providers/agy/mapper.ts";

const rel = (p: string) => p;

describe("OPENCODE_TOOLS", () => {
  it("maps and presents v2.x shell tool calls alongside bash", () => {
    assert.equal(OPENCODE_TOOLS.names.shell, "bash");
    assert.equal(OPENCODE_TOOLS.names.bash, "bash");

    const withCmd = OPENCODE_TOOLS.present?.("shell", { command: "git status\necho ok" }, rel);
    assert.deepEqual(withCmd, {
      title: "$ git status …",
      detail: { type: "bash", command: "git status\necho ok" },
    });

    const pending = OPENCODE_TOOLS.present?.("shell", { cwd: "/tmp" }, rel);
    assert.deepEqual(pending, {
      title: "Shell",
      detail: { type: "bash", command: "" },
    });
  });

  it("maps and presents web-search MCP tool calls", () => {
    assert.equal(OPENCODE_TOOLS.names["web-search_web_search"], "web_search");
    const p = OPENCODE_TOOLS.present?.("web-search_web_search", { query: "exllamav3" }, rel);
    assert.deepEqual(p, {
      title: "Search the web for exllamav3",
      detail: { type: "web", tool: "search", query: "exllamav3" },
    });
  });

  it("extracts exit codes from OpenCode v2.x metadata.exit", () => {
    assert.equal(OPENCODE_TOOLS.exitCode?.({ metadata: { status: "completed", exit: 0 } }, false, ""), 0);
    assert.equal(OPENCODE_TOOLS.exitCode?.({ metadata: { status: "completed", exit: 2 } }, true, ""), 2);
    assert.equal(OPENCODE_TOOLS.exitCode?.({ exit: 1 }, true, ""), 1);

    const mapper = new AgyMapper();
    mapper.onUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "c1",
      name: "shell",
      title: "shell",
      rawInput: { command: "false" },
    });
    const evs = mapper.onUpdate({
      sessionUpdate: "tool_call_update",
      toolCallId: "c1",
      status: "completed",
      rawOutput: { metadata: { status: "completed", exit: 1 } },
    });
    const ended = evs.find((e) => e.type === "tool_ended");
    assert.ok(ended && ended.type === "tool_ended");
    assert.equal(ended.isError, true);
  });
});
