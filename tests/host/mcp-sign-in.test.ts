// MCP sign-in cards (protocol.md v3.16): a server that needs a sign-in gets a card; the agent runs the OAuth,
// finished by a browser on the agent's machine or by the address pasted back; the card then resolves.
import { test } from "node:test";
import assert from "node:assert/strict";
import { idle } from "./harness.ts";
import { startClaude } from "../fake-claude/host.ts";
import { codexHost } from "../fake-codex/host.ts";

const cards = (c: any) => c.items.filter((i: any) => i.kind === "mcp_sign_in");
const card = (c: any, server: string) => cards(c).find((i: any) => i.server === server);
const redirect = (url: string) => {
  const u = new URL(url);
  return { redirectUri: u.searchParams.get("redirect_uri")!, state: u.searchParams.get("state")! };
};
const rejects = async (p: Promise<unknown>, re: RegExp) => assert.match(await p.then(() => "resolved", (e) => String(e.message)), re);

test("claude: a card per server that needs a sign-in (not claude.ai's connectors), signed in by a pasted address or the CLI's own page", async () => {
  const h = await startClaude({
    name: "claude-mcp-sign-in", speed: 4, env: { HERDR_CHAT_MCP_POLL_MS: "100" },
    scenario: {
      mcpServers: [
        { name: "linear", status: "needs-auth", authUrl: "https://mcp.linear.app/authorize" },
        { name: "claude.ai Gmail", status: "needs-auth", source: "claudeai" },
        { name: "broken", status: "failed" },
        { name: "slow", status: "pending", settlesTo: "needs-auth", settleMs: 300 },
        { name: "notion", status: "needs-auth" },
      ],
    },
  });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    await c.waitFor((x) => cards(x).length === 3, 10_000, "three sign-in cards");
    assert.deepEqual(cards(c).map((i: any) => [i.server, i.state]).sort(), [["linear", "needed"], ["notion", "needed"], ["slow", "needed"]]);
    assert.equal(c.state.capabilities.mcpSignIn, true);
    const notices = c.items.filter((i: any) => i.kind === "notice" && /MCP/.test(i.text));
    assert.deepEqual(notices.map((n: any) => n.text), ["MCP server broken didn't start\nbroken: failed to connect"]);

    // The browser is elsewhere: the address it landed on is pasted back, without its http://.
    assert.deepEqual(c.state.mcpIssues, [{ server: "broken", status: "Failed to connect" }]);
    await c.req("mcp_disable", { server: "broken" });
    await c.waitFor(x => !x.state.mcpIssues?.length, 3000);
    assert.equal(h.controls("mcp_toggle")[0].request.serverName, "broken");
    const { url } = await c.req("mcp_sign_in_start", { item: card(c, "linear").id });
    assert.match(url, /^https:\/\/mcp\.linear\.app\/authorize\?/);
    const { redirectUri, state } = redirect(url);
    const pasted = `${redirectUri.replace(/^http:\/\//, "")}?code=abc&state=${state}`;
    assert.deepEqual(await c.req("mcp_sign_in_complete", { item: card(c, "linear").id, callbackUrl: pasted }), { done: true });
    await c.waitFor((x) => card(x, "linear").state === "done", 5000, "linear signed in");
    assert.equal(h.controls("mcp_oauth_callback_url").at(-1).request.callbackUrl, `http://${pasted}`);
    assert.equal(h.controls("mcp_reconnect").at(-1).request.serverName, "linear", "a pasted address needs a reconnect");

    // The browser is on this machine: the CLI's page finishes it, the card follows without a paste.
    const slow = await c.req("mcp_sign_in_start", { item: card(c, "slow").id });
    const back = redirect(slow.url);
    assert.equal((await fetch(`${back.redirectUri}?code=xyz&state=${back.state}`)).status, 200);
    await c.waitFor((x) => card(x, "slow").state === "done", 5000, "slow signed in by its own page");

    // An address from another sign-in, and text that isn't one: the card stays up.
    await c.req("mcp_sign_in_start", { item: card(c, "notion").id });
    await rejects(c.req("mcp_sign_in_complete", { item: card(c, "notion").id, callbackUrl: `${redirectUri}?code=abc&state=other` }), /didn't accept that address/);
    await rejects(c.req("mcp_sign_in_complete", { item: card(c, "notion").id, callbackUrl: "not an address" }), /isn't an address/);
    assert.deepEqual(await c.req("mcp_sign_in_complete", { item: card(c, "notion").id }), { done: false });
    assert.equal(card(c, "notion").state, "needed");

    // A signed-in server isn't asked again: start answers no page.
    assert.deepEqual(await c.req("mcp_sign_in_start", { item: card(c, "linear").id }), { url: null });

    // The first turn's init repeats the servers: no second card, no second notice.
    await c.req("send", { text: "hi" });
    await c.waitFor((x) => idle(x) && x.items.some((i: any) => i.kind === "assistant" && /ok: hi/.test(i.text)), 5000);
    assert.equal(cards(c).length, 3);
    assert.equal(c.items.filter((i: any) => i.kind === "notice" && /MCP/.test(i.text)).length, 1);
    // The sign-in's addresses stay out of the timeline and the transcript.
    assert.ok(!JSON.stringify(c.items).includes(state), "no state in the items");
    assert.ok(!h.transcript.includes(state), "no state in the transcript");
    assert.match(h.transcript, /Signed in to linear ✓/);
    h.artifact("claude-mcp-sign-in");
  } finally {
    await h.stop();
  }
});

test("codex: a server Codex says to `codex mcp login` gets a card; the pasted address is delivered to Codex's loopback, a local browser finishes it alone", async () => {
  const h = await codexHost({ name: "codex-mcp-sign-in", speed: 4, scenario: { mcpServers: [{ name: "linear", login: true }, { name: "figma", login: true }, { name: "fine" }], default: [{ text: "ok" }] } });
  try {
    const c = h.client;
    await c.waitFor((x) => cards(x).length === 2, 10_000, "two sign-in cards");
    assert.equal(c.state.capabilities.mcpSignIn, true);
    assert.equal(c.items.filter((i: any) => i.kind === "notice" && /MCP/.test(i.text)).length, 0, "a sign-in isn't a failure notice");

    const { url } = await c.req("mcp_sign_in_start", { item: card(c, "linear").id });
    const { redirectUri, state } = redirect(url);
    assert.match(String(h.requests("mcpServer/oauth/login").at(-1).params.threadId), /.+/, "the login names the thread, so Codex reconnects the server there");
    await rejects(c.req("mcp_sign_in_complete", { item: card(c, "linear").id, callbackUrl: `${redirectUri}?code=abc&state=other` }), /isn't from this sign-in/);
    assert.deepEqual(await c.req("mcp_sign_in_complete", { item: card(c, "linear").id, callbackUrl: `${redirectUri}?code=abc&state=${state}` }), { done: true });
    await c.waitFor((x) => card(x, "linear").state === "done", 5000, "linear signed in");

    const figma = redirect((await c.req("mcp_sign_in_start", { item: card(c, "figma").id })).url);
    await fetch(`${figma.redirectUri}?code=xyz&state=${figma.state}`);
    await c.waitFor((x) => card(x, "figma").state === "done", 5000, "figma signed in by a local browser");
    assert.equal(h.requests("mcpServer/oauth/login").length, 2);
    h.artifact("codex-mcp-sign-in");
  } finally {
    await h.stop();
  }
});
