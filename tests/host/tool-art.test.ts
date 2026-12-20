import { test } from "node:test";
import assert from "node:assert/strict";
import { CodexMapper } from "../../host/providers/codex/map.ts";
import { CODEX_TOOLS } from "../../host/providers/codex/tools.ts";
import { Timeline, toWire } from "../../host/timeline.ts";
import { Renderer } from "../../host/render.ts";
import { iconSources, toolArt } from "../../host/tool-art.ts";
import type { MediaCache } from "../../host/media.ts";

test("MCP metadata reaches live and replayed tool icons and responds to theme changes", () => {
  const timeline = new Timeline("/tmp", null, CODEX_TOOLS);
  const mapper = new CodexMapper();
  const item = { id: "t", type: "mcpToolCall", server: "demo", tool: "list", arguments: {},
    result: { content: [], _meta: { source: { logoUrl: "https://demo.org/light.png", logoUrlDark: "https://demo.org/dark.png" } } } };
  for (const ev of mapper.item("main", "completed", item)) timeline.apply(ev);
  const tool = timeline.items.find(it => it.kind === "tool")!;
  const media = { lookup(url: string) { return { status: "ready", path: "/tmp" + new URL(url).pathname }; } };
  const renderer = new Renderer(null, undefined, undefined, media as unknown as MediaCache);
  for (const dark of [true, false]) {
    renderer.setTheme({}, dark);
    renderer.prepare(tool);
    assert.equal(tool.iconPath, dark ? "/tmp/dark.png" : "/tmp/light.png");
    assert.doesNotMatch(JSON.stringify(toWire(tool)), /demo\.org/);
  }
});

test("browser metadata, native apps and public web links select distinct sources", () => {
  const surface = (data: object) => toolArt({ result: { _meta: { "codex/toolSurface": data } } }).art;
  assert.equal(surface({ kind: "computerUse", app: { kind: "appId", appId: "org.kde.kate" } })?.app, "org.kde.kate");
  const page = surface({ kind: "browserUse", openTabs: [{ url: "https://github.com/org/repo" }] });
  const sources = iconSources(page, { type: "generic", tool: "browser" }, true);
  assert.ok(sources.includes("https://github.githubassets.com/favicons/favicon-dark.svg"));
  const web = (url: string) => iconSources(undefined, { type: "web", tool: "fetch", url }, false).filter(Boolean);
  assert.equal(web("https://www.rust-lang.org/path?query")[0], "https://www.rust-lang.org/favicon.ico");
  for (const url of ["file:///etc/hosts", "https://localhost", "http://192.168.0.1", "https://foo.internal"])
    assert.deepEqual(web(url), []);
});

test("Claude matches MCP icon metadata by tool id", async () => {
  const { ClaudeMapper } = await import("../../host/providers/claude/mapper.ts");
  const events = new ClaudeMapper().map({
    type: "assistant", message: { content: [{ type: "tool_use", id: "second", name: "mcp__demo__list", input: {} }] },
    tool_use_meta: [{ id: "first", icon_url: "https://other.org/a.png" }, { id: "second", icon_url: "https://demo.org/b.png" }],
  });
  const started = events.find(e => e.type === "tool_started");
  assert.equal(started?.art?.logo, "https://demo.org/b.png");
});
