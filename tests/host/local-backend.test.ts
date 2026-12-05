import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { chatConfig } from "../../host/settings.ts";
import { acquireBackend, runBackendReaper } from "../../host/backend.ts";

test("chatConfig parses local.models with harness, env, unsetEnv, and backend", () => {
  const cfg = chatConfig(
    { host: "/bin/host", claude: "/bin/claude" },
    {
      local: {
        models: [
          {
            id: "qwen4-35b-a3b",
            name: "Qwen4 35B A3B",
            harness: "claude",
            model: "qwen4-35b-a3b",
            env: { ANTHROPIC_BASE_URL: "http://127.0.0.1:8080" },
            unsetEnv: ["ANTHROPIC_API_KEY"],
            envCommand: false,
            backend: {
              id: "qwen4-35b-a3b",
              start: ["/data/Ninfer/qwen4-35b.sh"],
              container: "ninfer-managed",
              healthUrl: "http://127.0.0.1:8080/v1/models",
              graceSec: 30,
            },
          },
        ],
      },
    },
  );
  assert.equal(cfg.local.models.length, 1);
  const m = cfg.local.models[0]!;
  assert.equal(m.id, "qwen4-35b-a3b");
  assert.equal(m.harness, "claude");
  assert.equal(m.envCommand, false);
  assert.deepEqual(m.unsetEnv, ["ANTHROPIC_API_KEY"]);
  assert.equal(m.backend?.container, "ninfer-managed");
  assert.equal(m.backend?.graceSec, 30);
});

test("acquireBackend autostarts, shares leases across two chats, rejects conflicting model, and stops after grace", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdr-backend-test-"));
  const stopFlag = join(dir, "stopped.txt");
  let serverPidFile = join(dir, "server.pid");
  const serverScript = join(dir, "fake-server.mjs");

  // Pick a free ephemeral port first.
  const probeSrv = createServer();
  await new Promise<void>((r) => probeSrv.listen(0, "127.0.0.1", () => r()));
  const port = (probeSrv.address() as { port: number }).port;
  await new Promise<void>((r) => probeSrv.close(() => r()));

  writeFileSync(
    serverScript,
    `import { createServer } from "node:http";
import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(serverPidFile)}, String(process.pid));
const srv = createServer((req, res) => {
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ data: [{ id: "qwen4-35b-a3b" }] }));
});
srv.listen(${port}, "127.0.0.1");
setInterval(() => {}, 1000);
`,
  );

  const stopScript = join(dir, "fake-stop.mjs");
  writeFileSync(
    stopScript,
    `import { readFileSync, writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(stopFlag)}, "stopped");
try { process.kill(Number(readFileSync(${JSON.stringify(serverPidFile)}, "utf8").trim()), "SIGTERM"); } catch {}
`,
  );

  const healthUrl = `http://127.0.0.1:${port}/v1/models`;
  const spec = {
    id: "qwen4-35b-a3b",
    group: "test-gpu",
    start: [process.execPath, serverScript],
    stop: [process.execPath, stopScript],
    healthUrl,
    modelId: "qwen4-35b-a3b",
    graceSec: 0,
    startTimeoutMs: 10_000,
  };

  try {
    const statuses: (string | null)[] = [];
    const lease1 = await acquireBackend({ stateDir: dir, chat: "chat-1", spec, onStatus: (s) => statuses.push(s) });
    assert.equal(lease1.alreadyRunning, false);
    assert.equal(lease1.managed, true);
    assert.ok(statuses.some((s) => s?.includes("Starting")));
    assert.equal(statuses.at(-1), null);

    // Second chat reuses the running backend without restarting.
    const lease2 = await acquireBackend({ stateDir: dir, chat: "chat-2", spec });
    assert.equal(lease2.alreadyRunning, true);
    assert.equal(lease2.managed, true);

    // Different model in the same group is rejected while chat-1/chat-2 are open.
    await assert.rejects(
      () => acquireBackend({ stateDir: dir, chat: "chat-3", spec: { ...spec, id: "inkling-2-mini-ortho", modelId: "inkling-2-mini-ortho" } }),
      /in use by another open chat/,
    );

    // Releasing chat-1 keeps backend alive because chat-2 still holds a lease.
    await lease1.release();
    assert.equal(existsSync(stopFlag), false);

    // Releasing chat-2 stops the backend (graceSec=0).
    await lease2.release();
    assert.equal(existsSync(stopFlag), true);
  } finally {
    try { process.kill(Number(readFileSync(serverPidFile, "utf8").trim()), "SIGKILL"); } catch {}
    rmSync(dir, { recursive: true, force: true });
  }
});

test("runBackendReaper stops backend only after grace period when no live leases remain", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdr-reaper-test-"));
  const stopFlag = join(dir, "reaped.txt");
  const stopScript = join(dir, "stop.mjs");
  writeFileSync(stopScript, `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(stopFlag)}, "ok");`);
  try {
    // Write a matching reaper token record.
    const backends = join(dir, "backends");
    execFileSync("mkdir", ["-p", backends]);
    writeFileSync(join(backends, "reaper-g1.json"), JSON.stringify({ pid: process.pid, stamp: null, token: "tok1", scheduledAt: Date.now() }));
    await runBackendReaper({ stateDir: dir, group: "g1", token: "tok1", graceSec: 0.05, stop: [process.execPath, stopScript] });
    assert.equal(existsSync(stopFlag), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("acquireBackend router mode loads unloaded/sleeping models and shares router across different models", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdr-router-test-"));
  const loaded: string[] = [];
  const states: Record<string, string> = { "qwen4-35b-a3b": "unloaded", "qwen4-35b-a3b-looped": "sleeping" };
  const srv = createServer((req, res) => {
    if (req.method === "GET" && req.url === "/models") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: Object.entries(states).map(([id, value]) => ({ id, status: { value } })) }));
      return;
    }
    if (req.method === "POST" && req.url === "/models/load") {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        const body = JSON.parse(raw) as { model: string };
        loaded.push(body.model);
        for (const k of Object.keys(states)) states[k] = k === body.model ? "loaded" : "sleeping";
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ success: true }));
      });
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
  const port = (srv.address() as { port: number }).port;
  const healthUrl = `http://127.0.0.1:${port}/models`;

  try {
    const s1: (string | null)[] = [];
    const l1 = await acquireBackend({
      stateDir: dir,
      chat: "c1",
      spec: { id: "ninfer-router", label: "Qwen4", group: "gpu", start: ["/bin/true"], healthUrl, modelId: "qwen4-35b-a3b", router: true, graceSec: 30 },
      onStatus: (s) => s1.push(s),
    });
    assert.deepEqual(loaded, ["qwen4-35b-a3b"]);
    assert.ok(s1.includes("Loading Qwen4…"));
    assert.equal(s1.at(-1), null);

    // Second chat using a different model on the SAME router succeeds without conflict and wakes the sleeping model.
    const s2: (string | null)[] = [];
    const l2 = await acquireBackend({
      stateDir: dir,
      chat: "c2",
      spec: { id: "ninfer-router", label: "Qwen4 Looped", group: "gpu", start: ["/bin/true"], healthUrl, modelId: "qwen4-35b-a3b-looped", router: true, graceSec: 30 },
      onStatus: (s) => s2.push(s),
    });
    assert.deepEqual(loaded, ["qwen4-35b-a3b", "qwen4-35b-a3b-looped"]);
    assert.ok(s2.includes("Waking Qwen4 Looped…"));
    assert.equal(s2.at(-1), null);

    await l1.release();
    await l2.release();
  } finally {
    await new Promise<void>((r) => srv.close(() => r()));
    rmSync(dir, { recursive: true, force: true });
  }
});
