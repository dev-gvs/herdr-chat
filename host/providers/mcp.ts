// MCP servers an agent starts with, whatever the provider: one notice for those that failed, and the
// address a sign-in's browser was sent back to (protocol.md v3.16).

export type McpFailure = { name: string; detail?: string | null };

/**
 * `3 MCP servers didn't start: a, b, c`, then one `name: detail` line per server. A server that only needs a
 * sign-in isn't one of them: it gets a sign-in card (`mcp_sign_in`).
 */
export function mcpFailureNotice(failures: McpFailure[]): string {
  const names = failures.map((f) => f.name);
  const head = failures.length === 1 ? `MCP server ${names[0]} didn't start` : `${failures.length} MCP servers didn't start: ${names.join(", ")}`;
  const lines = failures.filter((f) => f.detail).map((f) => `${f.name}: ${String(f.detail).trim()}`);
  return [head, ...lines].join("\n");
}

/** An address copied from a browser's address bar, which can hide its `http://`. Throws if it isn't one. */
export function pastedUrl(value: string, protocol = "http:"): URL {
  const pasted = value.trim();
  return new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(pasted) ? pasted : `${protocol}//${pasted}`);
}

export const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

/**
 * The pasted address, if it answers this sign-in: the redirect's own address, its one `state`, and one `code` or
 * one `error` (T3 Code's oauthCallbackUrl). Throws otherwise.
 */
export function oauthCallbackUrl(value: string, redirectUri: string, state: string): URL {
  const expected = new URL(redirectUri);
  const callback = pastedUrl(value, expected.protocol);
  const states = callback.searchParams.getAll("state");
  const codes = callback.searchParams.getAll("code");
  const errors = callback.searchParams.getAll("error");
  const answers = (codes.length === 1 && Boolean(codes[0]) && !errors.length) || (errors.length === 1 && Boolean(errors[0]) && !codes.length);
  if (value.length > 16_384 || callback.origin !== expected.origin || callback.pathname !== expected.pathname
    || callback.username || callback.password || callback.hash || states.length !== 1 || states[0] !== state || !answers) {
    throw new Error("This address isn't from the current sign-in.");
  }
  return callback;
}
