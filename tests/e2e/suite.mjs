#!/usr/bin/env node
// Parallel, shared-Herdr e2e runner prototype with LPT scheduling and --changed impact selection.
// Usage:
//   node tests/e2e/suite.mjs [--jobs N] [--fast] [--art DIR] [--changed REF] [flows...]
import { spawn, execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const E2E_DIR = dirname(fileURLToPath(import.meta.url));
const REPO = join(E2E_DIR, "..", "..");

// Flows that mutate global app/core/config/layout state and should run in their own Herdr instance.
const ISOLATED = new Set([
  "core", "keys", "handoff2", "split", "keymap", "one-host", "sockets", "stall",
  "subagent", "journey", "tui-in-place", "tui-under-command", "update", "update-release",
  "launcher", "stream", "extras", "v3", "claude", "codex",
]);

// Flows that specifically test keyboard typing and should not use E2E_FAST_TYPE.
const TYPING_FLOWS = new Set(["basic", "keys", "keymap", "typingguard", "helddigit", "commands", "pickerkeys", "composer"]);

// Historical relative weights (seconds under E2E_FAST) for Longest-Processing-Time-First scheduling.
const WEIGHTS = {
  "one-host": 40, stall: 45, claude: 30, codex: 28, thumb: 23, mdimages: 22, race: 25,
  core: 20, update: 35, subagent: 25, minimap: 10, limits: 12, skills: 12, commands: 9,
  handoff2: 9, misc: 12, keys: 12, bg: 10, sockets: 12,
};

function discoverFlows() {
  const out = new Set();
  for (const fn of readdirSync(E2E_DIR)) {
    if (fn !== "run.sh" && !(fn.startsWith("flows") && fn.endsWith(".sh"))) continue;
    const txt = readFileSync(join(E2E_DIR, fn), "utf8");
    for (const m of txt.matchAll(/\bwant ([a-z0-9_-]+)/g)) {
      const name = m[1];
      if (!["live", "live-claude", "live-codex", "update-release", "v3"].includes(name)) out.add(name);
    }
  }
  return [...out].sort();
}

// Coarse changed-file -> affected-flows mapping for local inner-loop runs (--changed <ref>).
const IMPACT_RULES = [
  [/^host\/providers\/claude\//, ["claude", "limits", "bg", "minimap", "selection", "htmlpreview", "mdimages", "compact-failure", "compact-send", "launcher"]],
  [/^host\/providers\/codex\//, ["codex", "plan-find", "stop-phase", "launcher"]],
  [/^host\/providers\/pi\//, ["basic", "abort", "commands", "dialogs", "fork", "handoff", "handoff2", "skills", "stream", "tools"]],
  [/^herdr-app\/mods\/chat\/minimap\.js$/, ["minimap"]],
  [/^herdr-app\/mods\/chat\/findbar\.js$/, ["find", "plan-find"]],
  [/^herdr-app\/mods\/chat\/mdimages\.js$/, ["mdimages"]],
  [/^herdr-app\/mods\/chat\/modelpicker\.js$/, ["commands", "effortpick", "v2", "claude", "codex"]],
  [/^herdr-app\/mods\/chat\/shortcuts\.js$|^herdr-app\/mods\/chat\/keymap\.js$/, ["keys", "keymap", "pickerkeys", "helddigit"]],
  [/^herdr-app\/mods\/new-chat\//, ["launcher", "journey", "update", "folderdefault"]],
  [/^herdr-app\/mods\/chat-agents\//, ["subagent", "journey", "split", "childapprovals"]],
];

function flowsForChanged(ref, allFlows) {
  const diff = execFileSync("git", ["-C", REPO, "diff", "--name-only", ref], { encoding: "utf8" }).split("\n").filter(Boolean);
  if (!diff.length) return [];
  const selected = new Set();
  for (const file of diff) {
    let matched = false;
    for (const [re, flows] of IMPACT_RULES) {
      if (re.test(file)) {
        matched = true;
        for (const f of flows) if (allFlows.includes(f)) selected.add(f);
      }
    }
    if (!matched) {
      // Shared host/mod core changed: run everything.
      if (/^(host\/|herdr-app\/mods\/chat\/(main|store|timeline|connection|cards|composer)\.js$)/.test(file)) {
        return allFlows;
      }
    }
  }
  return [...selected].sort();
}

function parseArgs(argv) {
  const opts = { jobs: 2, fast: false, batchSize: 6, art: `/var/tmp/t3gap/e2e-suite-${Date.now()}`, changed: null, flows: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--jobs" || a === "-j") opts.jobs = Math.max(1, Number(argv[++i]));
    else if (a === "--batch-size") opts.batchSize = Math.max(1, Number(argv[++i]));
    else if (a === "--fast") opts.fast = true;
    else if (a === "--art") opts.art = argv[++i];
    else if (a === "--changed") opts.changed = argv[++i];
    else opts.flows.push(a);
  }
  return opts;
}

function runBatch(batch, artDir, envExtra) {
  const t0 = performance.now();
  const name = batch.length === 1 ? batch[0] : `batch-${batch[0]}+${batch.length - 1}`;
  const outDir = join(artDir, name);
  mkdirSync(outDir, { recursive: true });
  return new Promise((resolve) => {
    const proc = spawn("bash", [join(E2E_DIR, "run.sh"), outDir, ...batch], {
      cwd: REPO,
      env: { ...process.env, ...envExtra },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    proc.stdout.on("data", (d) => (out += d.toString("utf8")));
    proc.stderr.on("data", (d) => (out += d.toString("utf8")));
    proc.on("close", (code) => {
      writeFileSync(join(outDir, "stdout.log"), out);
      const sec = (performance.now() - t0) / 1000;
      resolve({ batch, code: code ?? 1, sec, outDir });
    });
  });
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const all = discoverFlows();
  const flows = opts.flows.length ? opts.flows : opts.changed ? flowsForChanged(opts.changed, all) : all;
  if (!flows.length) {
    console.log("No flows selected.");
    return;
  }
  mkdirSync(opts.art, { recursive: true });

  // Build work units: isolated flows run 1-per-unit; clean flows pack into shared-Herdr batches.
  const units = [];
  const cleanTyping = [];
  const cleanOther = [];
  for (const f of flows) {
    if (ISOLATED.has(f)) units.push({ flows: [f], weight: WEIGHTS[f] ?? 10, typing: TYPING_FLOWS.has(f) });
    else if (TYPING_FLOWS.has(f)) cleanTyping.push(f);
    else cleanOther.push(f);
  }
  const pack = (list, typing) => {
    list.sort((a, b) => (WEIGHTS[b] ?? 5) - (WEIGHTS[a] ?? 5));
    for (let i = 0; i < list.length; i += opts.batchSize) {
      const slice = list.slice(i, i + opts.batchSize);
      const w = slice.reduce((s, f) => s + (WEIGHTS[f] ?? 5), 0);
      units.push({ flows: slice, weight: w, typing });
    }
  };
  pack(cleanTyping, true);
  pack(cleanOther, false);
  // Longest-Processing-Time-First (LPT) scheduling minimizes makespan.
  units.sort((a, b) => b.weight - a.weight);

  console.log(`Running ${flows.length} flows in ${units.length} work unit(s) with jobs=${opts.jobs} fast=${opts.fast}`);
  const tStart = performance.now();
  let nextIdx = 0;
  const results = [];

  async function worker() {
    while (nextIdx < units.length) {
      const unit = units[nextIdx++];
      const envExtra = {};
      if (opts.fast) envExtra.E2E_FAST = "1";
      const res = await runBatch(unit.flows, opts.art, envExtra);
      results.push(res);
      const status = res.code === 0 ? "PASS" : "FAIL";
      console.log(`  [${status}] ${res.sec.toFixed(2).padStart(6)}s  (${unit.flows.length}) ${unit.flows.join(" ")}`);
      // If a shared batch fails, rerun its flows individually so a single failure doesn't mask others.
      if (res.code !== 0 && unit.flows.length > 1) {
        for (const f of unit.flows) {
          const solo = await runBatch([f], opts.art, envExtra);
          results.push(solo);
          console.log(`    [RETRY ${solo.code === 0 ? "PASS" : "FAIL"}] ${solo.sec.toFixed(2).padStart(6)}s  ${f}`);
        }
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(opts.jobs, units.length) }, () => worker()));
  const wall = (performance.now() - tStart) / 1000;
  const failed = results.filter((r) => r.code !== 0 && r.batch.length === 1);
  console.log(`\nDone in ${wall.toFixed(2)}s wall (${flows.length} flows, ${(wall / flows.length).toFixed(2)}s/flow wall, ${failed.length} failed). Artifacts: ${opts.art}`);
  if (failed.length) process.exit(1);
}

main();
