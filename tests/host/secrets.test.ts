// Secret broker (host/secrets.ts) + pasted-secret detector + Bitwarden fuzzy picker tests.
import "./gpui-stub.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SecretBroker } from "../../host/secrets.ts";

const { detectPastedSecrets } = await import("../../herdr-app/mods/chat/pastedsecrets.js");
const { filterBwItems } = await import("../../herdr-app/mods/chat/secretcard.js");

function makeFakeBw(dir: string): string {
  const bin = join(dir, "fake-bw.mjs");
  writeFileSync(
    bin,
    `#!/usr/bin/env node
const args = process.argv.slice(2);
const cmd = args[0];
const session = process.env.BW_SESSION || "";
const items = [
  {
    id: "item-gh-1",
    name: "GitHub Release Token",
    login: { username: "woolf", password: "ghp_SUPER_SECRET_VALUE_1234567890", uris: [{ uri: "https://github.com" }] },
    fields: [{ name: "npm_token", value: "npm_CUSTOM_FIELD_SECRET_999" }],
  },
  {
    id: "item-db-2",
    name: "Staging Postgres",
    login: { username: "postgres", password: "pg_password_XYZ" },
    notes: "host=10.0.0.5",
  },
];
if (cmd === "status") {
  console.log(JSON.stringify({ status: session ? "unlocked" : "locked", serverUrl: "https://vault.gvsx.ru", userEmail: "woolf@example.com" }));
  process.exit(0);
}
if (cmd === "unlock") {
  if (process.env.BW_HOST_PW !== "correct-master-pw") {
    process.stderr.write("Invalid master password.\\n");
    process.exit(1);
  }
  console.log("fake-session-token-abc");
  process.exit(0);
}
if (cmd === "sync") {
  if (session !== "fake-session-token-abc") process.exit(1);
  console.log("Syncing complete.");
  process.exit(0);
}
if (cmd === "list" && args[1] === "items") {
  if (session !== "fake-session-token-abc") process.exit(1);
  console.log(JSON.stringify(items));
  process.exit(0);
}
if (cmd === "get" && args[1] === "item") {
  if (session !== "fake-session-token-abc") process.exit(1);
  const found = items.find((i) => i.id === args[2]);
  if (!found) process.exit(1);
  console.log(JSON.stringify(found));
  process.exit(0);
}
process.stderr.write("unsupported: " + args.join(" ") + "\\n");
process.exit(2);
`,
  );
  chmodSync(bin, 0o755);
  return bin;
}

function sendSocketReq(sockPath: string, payload: Record<string, unknown>): Promise<Record<string, any>> {
  return new Promise((resolve, reject) => {
    const s = createConnection(sockPath);
    let buf = "";
    s.setEncoding("utf8");
    s.on("connect", () => s.write(JSON.stringify(payload) + "\n"));
    s.on("data", (chunk: string) => {
      buf += chunk;
      const nl = buf.indexOf("\n");
      if (nl >= 0) {
        s.end();
        resolve(JSON.parse(buf.slice(0, nl)));
      }
    });
    s.on("error", reject);
  });
}

test("SecretBroker: Bitwarden unlock, metadata-only index, submit, remembered mapping, 15m lease, and lock", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdr-sec-test-"));
  const fakeBw = makeFakeBw(dir);
  const prevBin = process.env.HERDR_CHAT_BW_BIN;
  process.env.HERDR_CHAT_BW_BIN = fakeBw;

  const incoming: { id: string; vars: any[]; leased: boolean }[] = [];
  let seq = 0;
  const broker = new SecretBroker({
    chat: "test-sec-1",
    stateDir: dir,
    log: () => {},
    onIncoming: (_req, vars, leased) => {
      const id = `sec-${++seq}`;
      incoming.push({ id, vars, leased });
      return id;
    },
  });

  try {
    broker.start();
    // Wait briefly for unix socket listen callback.
    await new Promise((r) => setTimeout(r, 30));

    // 1. Locked initially; wrong password rejected; right password unlocks with metadata only (no plaintext).
    const st0 = await broker.bwStatus("personal");
    assert.equal(st0.status, "locked");
    await assert.rejects(() => broker.bwUnlock("personal", "wrong"), /Invalid master password/);
    const unlocked = await broker.bwUnlock("personal", "correct-master-pw");
    assert.equal(unlocked.items.length, 2);
    assert.ok(!JSON.stringify(unlocked.items).includes("ghp_SUPER_SECRET_VALUE_1234567890"), "plaintext must never leave host in item list");

    // 2. Incoming socket request -> submit via Bitwarden with 15m lease.
    const req1P = sendSocketReq(broker.sockPath, {
      token: broker.token,
      id: "r1",
      vault: "personal",
      cwd: "/tmp/proj-a",
      label: "GITHUB_TOKEN",
      reason: "Create release",
      vars: [{ name: "GITHUB_TOKEN" }],
      command: ["gh", "release", "create"],
    });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(incoming.length, 1);
    assert.equal(incoming[0]!.leased, false);
    assert.equal(broker.hasPending(), true);

    const sub = await broker.submit(incoming[0]!.id, {
      GITHUB_TOKEN: { mode: "bw", itemId: "item-gh-1", field: "login.password", itemName: "GitHub Release Token" },
    }, true);
    assert.equal(sub.source, "bitwarden");
    assert.equal(sub.leased, true);
    assert.equal(broker.hasPending(), false);

    const resp1 = await req1P;
    assert.equal(resp1.ok, true);
    assert.equal(resp1.values.GITHUB_TOKEN, "ghp_SUPER_SECRET_VALUE_1234567890");

    // 3. Second request in same (vault, cwd, var) hits active 15m lease immediately + carries remembered mapping.
    const resp2 = await sendSocketReq(broker.sockPath, {
      token: broker.token,
      id: "r2",
      vault: "personal",
      cwd: "/tmp/proj-a",
      label: "GITHUB_TOKEN",
      reason: "Upload asset",
      vars: [{ name: "GITHUB_TOKEN" }],
      command: ["gh", "release", "upload"],
    });
    assert.equal(resp2.ok, true);
    assert.equal(resp2.values.GITHUB_TOKEN, "ghp_SUPER_SECRET_VALUE_1234567890");
    assert.equal(incoming.length, 2);
    assert.equal(incoming[1]!.leased, true);
    assert.equal(incoming[1]!.vars[0].remembered?.itemId, "item-gh-1");

    // 4. Locking revokes session and leases; next request blocks again and can be declined.
    broker.bwLock("personal");
    const req3P = sendSocketReq(broker.sockPath, {
      token: broker.token,
      id: "r3",
      vault: "personal",
      cwd: "/tmp/proj-a",
      label: "GITHUB_TOKEN",
      reason: "After lock",
      vars: [{ name: "GITHUB_TOKEN" }],
      command: ["gh", "auth", "status"],
    });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(incoming.length, 3);
    assert.equal(incoming[2]!.leased, false);
    assert.equal(broker.decline(incoming[2]!.id), true);
    const resp3 = await req3P;
    assert.equal(resp3.ok, false);
    assert.equal(resp3.declined, true);

    // 5. Pasted secret staging writes 0600 files and cleans up on close().
    const staged = broker.stagePasted([{ name: "OPENAI_API_KEY", value: "sk-proj-testvalue1234567890123456" }]);
    assert.equal(staged.refs.length, 1);
    const fp = staged.refs[0]!.path;
    assert.equal(readFileSync(fp, "utf8"), "sk-proj-testvalue1234567890123456");

    broker.close();
    assert.equal(existsSync(fp), false, "staged secret file must be removed on close");
    assert.equal(existsSync(broker.sockPath), false, "unix socket must be removed on close");
  } finally {
    broker.close();
    if (prevBin === undefined) delete process.env.HERDR_CHAT_BW_BIN;
    else process.env.HERDR_CHAT_BW_BIN = prevBin;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("detectPastedSecrets: catches API tokens, .env blocks, and PEM keys without false positives", () => {
  assert.equal(detectPastedSecrets("just a normal sentence about keys"), null);
  assert.equal(detectPastedSecrets("API_KEY=$API_KEY"), null);

  const envBlock = detectPastedSecrets("Please configure:\nGITHUB_TOKEN=ghp_1234567890abcdefghijklmnop\nDB_PASSWORD=supersecretpass\nPORT=8080");
  assert.ok(envBlock);
  assert.deepEqual(envBlock.secrets.map((s) => s.name), ["GITHUB_TOKEN", "DB_PASSWORD"]);
  assert.ok(envBlock.remainder.includes("PORT=8080"));
  assert.ok(!envBlock.remainder.includes("ghp_1234567890"));

  const bare = detectPastedSecrets("use sk-ant-api03-abcdefghijklmnopqrstuvwx1234567890 for tests");
  assert.ok(bare);
  assert.equal(bare.secrets[0]!.name, "ANTHROPIC_API_KEY");
  assert.equal(bare.remainder, "use  for tests");
});

test("filterBwItems: ranks prefix matches ahead of substring/subsequence matches", () => {
  const items = [
    { id: "1", name: "My GitHub Token", username: "a", uris: [], fields: [] },
    { id: "2", name: "GitHub Release", username: "b", uris: [], fields: [] },
    { id: "3", name: "Gitea Home", username: "gh", uris: [], fields: [] },
  ];
  const res = filterBwItems(items, "git");
  assert.deepEqual(res.map((x) => x.id), ["3", "2", "1"]);
});

test("manual secrets validate names and collapse only staged references", async () => {
  const { secretNameError, sentSecrets } = await import("../../herdr-app/mods/chat/pastedsecrets.js");
  assert.ok(secretNameError("1bad", []));
  assert.ok(secretNameError("API_KEY", [{ name: "API_KEY" }]));
  assert.ok(secretNameError("A".repeat(65), []));
  assert.equal(secretNameError("_KEY2", []), "");
  const path = "/run/user/1000/pasted/example-123/0123456789ab-_KEY2";
  const note = "[Secret _KEY2 saved securely to RAM file: " + path + "]";
  assert.deepEqual(sentSecrets("hello\n\n" + note), { text: "hello", refs: [{ name: "_KEY2", path }] });
  assert.deepEqual(sentSecrets("example " + note).refs, []);
  assert.deepEqual(sentSecrets(note.replace("pasted", "other")).refs, []);
});
