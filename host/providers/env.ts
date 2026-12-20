// The environment an agent CLI runs in under the chat host.

let secretEnv: { sock: string; token: string } | null = null;

/** Register the chat host's local secret broker socket so spawned agents inherit it. */
export function setSecretBrokerEnv(sock: string | null, token: string | null): void {
  secretEnv = sock && token ? { sock, token } : null;
}

/**
 * Marked as run by the host (HERDR_CHAT_HOST), without Herdr's hook variables: the
 * agent's own Herdr hook would report this host's pane status beside our OSC 7501.
 */
export function agentEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HERDR_CHAT_HOST: "1",
    ...(secretEnv ? { HERDR_CHAT_SECRET_SOCK: secretEnv.sock, HERDR_CHAT_SECRET_TOKEN: secretEnv.token } : {}),
    ...extra,
  };
  delete env.HERDR_PANE_ID;
  delete env.HERDR_SOCKET_PATH;
  delete env.HERDR_ENV;
  return env;
}
