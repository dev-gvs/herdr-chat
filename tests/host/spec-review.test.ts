// The review of an OpenSpec change behind a marked gate question: what it shows, what counts as an approval,
// and what the agent gets back. The real host against fake-claude, on throwaway repositories.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { idle } from "./harness.ts";
import { startClaude, type ClaudeHost } from "../fake-claude/host.ts";
import { compare, headings } from "../../host/specreview.ts";

const CHANGE = "new-1-cart";
const PROPOSAL = "## Why\n\nNEW-1 replaces the cart.\n\n## What Changes\n\n- A real cart.\n";
const scenario = (name: string, then: string) => `#### Scenario: ${name}\n- **WHEN** the cart opens\n- **THEN** ${then}\n`;
const SPEC = `## ADDED Requirements\n\n### Requirement: Place block\nThe cart SHALL show the place.\n\n${scenario("No place", "it reads «Выбрать клинику»")}\n${scenario("Place chosen", "it shows the address")}`;

type Repo = { root: string; dir: string; put: (path: string, text: string) => void; git: (...a: string[]) => string; done: () => void };

function repo(): Repo {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "hc-spec-")));
  const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@localhost", "-c", "commit.gpgsign=false", ...a], { cwd: root, encoding: "utf8" });
  git("init", "-q", "-b", "feature/NEW-1");
  const dir = join(root, "openspec", "changes", CHANGE);
  const put = (path: string, text: string) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  put(".openspec.yaml", "schema: spec-driven\ncreated: 2026-12-22\n");
  return { root, dir, put, git, done: () => rmSync(root, { recursive: true, force: true }) };
}

const gateQuestion = { question: "Approve the spec?", header: "Gate", options: [{ label: "Approve", description: "Commit it" }, { label: "Request changes", description: "Rework" }], multiSelect: false };
const step = (match: string, source: string | null, more: object[] = []) => ({ match, steps: [{ question: { questions: [gateQuestion, ...more], ...(source ? { metadata: { source } } : {}) } }, { text: "Went on." }] });

const start = (name: string, r: Repo, turns: object[]) => startClaude({ name, cwd: r.root, scenario: { turns, turnStartMs: 40 } });

async function ask(h: ClaudeHost, prompt: string): Promise<any> {
  const c = h.client;
  await c.waitFor(idle, 10_000);
  await c.req("send", { text: prompt });
  await c.waitFor((x) => x.state.dialog?.method === "questions" && x.state.dialog.review?.status !== "loading", 8000, "the question");
  return c.state.dialog;
}
const lastAnswers = (h: ClaudeHost) => h.inputs().filter((x) => x.type === "control_response").at(-1).response.response.updatedInput.answers;
const rows = (review: any, only?: string) => review.files.flatMap((f: any) => f.sections.filter((s: any) => !only || s.change === only).map((s: any) => `${f.path} · ${s.heading}`));
const approve = (d: any, more = {}) => ({ dialog: d.id, review: { action: "approve", revision: d.review.revision }, ...more });

test("spec gate: the real files, comments back with file and heading, then the diff since that review, and no approval of unseen edits", async () => {
  const r = repo();
  r.put("proposal.md", PROPOSAL);
  r.put("specs/shop/cart/spec.md", SPEC);
  r.put("specs/shop/panel/spec.md", `## ADDED Requirements\n\n### Requirement: Panel\nText.\n\n${scenario("Shown", "it shows")}`);
  r.put("design.md", "not part of this gate");
  const h = await start("spec-review-gate1", r, [step("gate", `openspec-review:spec:${r.dir}`)]);
  try {
    const c = h.client;
    let d = await ask(h, "gate one");
    let v = d.review;
    assert.equal(d.title, `Spec review: ${CHANGE}`);
    await h.waitStatus(/^blocked\(Spec review: new-1-cart\)$/);
    assert.deepEqual([v.status, v.gate, v.worktree, v.branch, v.base, v.warnings], ["ready", "spec", r.root, "feature/NEW-1", null, []]);
    assert.deepEqual(v.files.map((f: any) => f.path), ["proposal.md", "specs/shop/cart/spec.md", "specs/shop/panel/spec.md"]);
    const s = v.files[1].sections.find((x: any) => x.heading === "Scenario: No place");
    assert.deepEqual([s.line, s.path, s.body], [6, ["ADDED Requirements", "Requirement: Place block", "Scenario: No place"], "- **WHEN** the cart opens\n- **THEN** it reads «Выбрать клинику»"]);

    await assert.rejects(c.req("dialog_answer", { dialog: d.id, answers: { q0: "Approve" } }), /opens a review/, "the option alone is not an approval");
    await assert.rejects(c.req("dialog_answer", { dialog: d.id, review: { action: "approve", revision: "x" } }), /text the review shows/);
    await assert.rejects(c.req("dialog_answer", { dialog: d.id, review: { action: "changes", comments: [{ file: null, text: "  " }] } }), /Add a comment/);
    await c.req("dialog_answer", { dialog: d.id, review: { action: "changes", comments: [
      { file: "specs/shop/cart/spec.md", heading: s.path.join(" > "), line: s.line, text: "Say \"Choose\"\nnot this" },
      { file: "proposal.md", text: "Cite the epic" }, { file: null, text: "Too long" },
    ] } });
    await c.waitFor(idle, 5000);
    assert.equal(lastAnswers(h)[gateQuestion.question], [
      `Request changes. Not approved. Comments on ${CHANGE} (spec):`,
      "1. specs/shop/cart/spec.md:6 — ADDED Requirements > Requirement: Place block > Scenario: No place\n   Say \"Choose\"\n   not this",
      "2. proposal.md\n   Cite the epic", "3. The whole change\n   Too long",
    ].join("\n\n"));

    r.put("specs/shop/cart/spec.md", SPEC.replace("«Выбрать клинику»", "«Choose»"));
    d = await ask(h, "gate again");
    v = d.review;
    assert.equal(v.base.kind, "snapshot");
    assert.deepEqual(rows(v, "changed"), ["specs/shop/cart/spec.md · Scenario: No place"]);
    assert.equal(rows(v, "new").length + rows(v, "removed").length, 0);
    assert.ok(rows(v).includes("specs/shop/cart/spec.md · Scenario: Place chosen"), "the full text is there too");
    const diff = v.files[1].sections.find((x: any) => x.change === "changed").diff.map((l: any) => `${l.kind} ${l.spans.map((x: any) => x.text).join("")}`);
    assert.ok(diff.includes("del - **THEN** it reads «Выбрать клинику»") && diff.includes("add - **THEN** it reads «Choose»"), diff.join("\n"));

    r.put("proposal.md", PROPOSAL + "\n## Slipped in\n\nMore.\n");
    await assert.rejects(c.req("dialog_answer", approve(d)), /Not approved: proposal\.md changed/);
    await c.waitFor((x) => x.state.dialog?.review.revision !== v.revision, 5000, "the review shows the new text");
    d = c.state.dialog;
    assert.deepEqual(d.review.edited, ["proposal.md"]);
    assert.deepEqual(rows(d.review, "new"), ["proposal.md · Slipped in"]);
    await c.req("dialog_answer", approve(d));
    await c.waitFor(idle, 5000);
    assert.deepEqual(lastAnswers(h), { [gateQuestion.question]: "Approve" });
  } finally {
    await h.stop();
    r.done();
  }
});

test("plan gate: design and tasks, with the decision questions and the parallelism consent answered in the same call", async () => {
  const r = repo();
  r.put("proposal.md", PROPOSAL);
  r.put("design.md", "## Context\n\n```md\n# not a heading\n```\n\n## Decisions\n\nD1.\n");
  r.put("tasks.md", "## 1. Data\n\n- [ ] 1.1 Add it. Verify: tests pass.\n");
  const store = { question: "Which store?", header: "Store", options: [{ label: "Room" }, { label: "Memory" }], multiSelect: false };
  const parallel = { question: "Run groups 1 and 2 in parallel?", header: "Parallel", options: [{ label: "Yes" }, { label: "No" }], multiSelect: false };
  const h = await start("spec-review-gate2", r, [step("gate", `openspec-review:plan:${r.dir}`, [store, parallel])]);
  try {
    const c = h.client;
    let d = await ask(h, "gate two");
    assert.deepEqual(rows(d.review), ["design.md · Context", "design.md · Decisions", "tasks.md · 1. Data"]);
    assert.deepEqual(d.questions.map((q: any) => q.question), ["Approve the spec?", "Which store?", "Run groups 1 and 2 in parallel?"]);
    await assert.rejects(c.req("dialog_answer", approve(d, { answers: { q1: "Room" } })), /decision questions/);
    await c.req("dialog_answer", { dialog: d.id, answers: { q1: "Memory" }, review: { action: "changes", comments: [{ file: "tasks.md", heading: "1. Data", line: 1, text: "Split it" }] } });
    await c.waitFor(idle, 5000);
    assert.equal(lastAnswers(h)["Which store?"], "Memory");
    assert.match(lastAnswers(h)[parallel.question], /Not decided yet/);
    d = await ask(h, "gate two again");
    assert.equal(rows(d.review, "changed").length, 0);
    await c.req("dialog_answer", approve(d, { answers: { q0: "Request changes", q1: "Room", q2: "No" } }));
    await c.waitFor(idle, 5000);
    assert.deepEqual(lastAnswers(h), { "Approve the spec?": "Approve", "Which store?": "Room", [parallel.question]: "No" });
  } finally {
    await h.stop();
    r.done();
  }
});

test("amendment: compared with the approved commit in a linked worktree, however often it was reviewed", async () => {
  const r = repo();
  r.put("proposal.md", PROPOSAL);
  r.put("specs/shop/cart/spec.md", SPEC);
  r.git("add", "-A");
  r.git("commit", "-qm", "NEW-1 Add change proposal [ci skip]");
  const linked = join(r.root, "wt");
  r.git("worktree", "add", "-q", "-b", "feature/NEW-1-b", linked);
  const dir = join(linked, "openspec", "changes", CHANGE);
  writeFileSync(join(dir, "design.md"), "## Context\n");
  r.git("-C", linked, "add", "-A");
  r.git("-C", linked, "commit", "-qm", "NEW-1 Add change plan [ci skip]");
  const removed = SPEC.slice(SPEC.indexOf("#### Scenario: Place chosen"));
  writeFileSync(join(dir, "specs/shop/cart/spec.md"), SPEC.replace(removed, "#### Scenario: Place closed\n- **WHEN** the clinic no longer takes any of the tests\n- **THEN** it says so\n"));
  const h = await start("spec-review-amend", r, [step("gate", `openspec-review:amend:${dir}`), step("epic", `openspec-review:amend:${r.dir}`)]);
  try {
    const c = h.client;
    for (const prompt of ["gate amend", "gate amend again"]) {
      const d = await ask(h, prompt);
      const v = d.review;
      assert.match(v.base.label, /^approved [0-9a-f]+ NEW-1 Add change proposal/);
      assert.deepEqual([v.worktree, v.branch, v.base.kind], [linked, "feature/NEW-1-b", "revision"]);
      assert.ok(v.warnings.some((w: string) => w.includes(`the chat works in ${r.root}`)), "another worktree than the chat's is said");
      assert.deepEqual([rows(v, "removed"), rows(v, "new")], [["specs/shop/cart/spec.md · Scenario: Place chosen"], ["specs/shop/cart/spec.md · Scenario: Place closed"]]);
      await c.req("dialog_answer", { dialog: d.id, review: { action: "changes", comments: [{ file: null, text: "No" }] } });
      await c.waitFor(idle, 5000);
    }
    // Squash-merged, the approval commits are gone.
    r.git("checkout", "-q", "--orphan", "epic");
    r.git("commit", "-qm", "NEW-1 The cart");
    r.put("proposal.md", PROPOSAL.replace("A real cart", "A better cart"));
    const v = (await ask(h, "epic")).review;
    assert.match(v.base.label, /^last committed [0-9a-f]+ NEW-1 The cart$/);
    assert.match(v.warnings.join(), /compared with the last commit/);
    assert.deepEqual(rows(v, "changed"), ["proposal.md · What Changes"]);
  } finally {
    await h.stop();
    r.done();
  }
});

test("skip_specs shows the proposal alone; other questions are untouched; a broken marker can be sent back but not approved", async () => {
  const r = repo();
  r.put("proposal.md", PROPOSAL);
  r.put(".openspec.yaml", "schema: spec-driven\nskip_specs: true\n");
  r.put("specs/shop/cart/spec.md", SPEC);
  const h = await start("spec-review-other", r, [
    step("skip", `openspec-review:spec:${r.dir}`), step("plain", null), step("tagged", "remember"), step("gone", `openspec-review:spec:${r.dir}-gone`),
  ]);
  try {
    const c = h.client;
    let d = await ask(h, "skip");
    assert.deepEqual(d.review.files.map((f: any) => f.path), ["proposal.md"]);
    assert.match(d.review.warnings.join(), /skip_specs is true, but specs\/ has 1 spec\.md/);
    await c.req("dialog_answer", approve(d));
    for (const prompt of ["plain", "tagged"]) {
      d = await ask(h, prompt);
      assert.deepEqual([d.review, d.title], [undefined, "Claude Code has a question"]);
      await c.req("dialog_answer", { dialog: d.id, answers: { q0: "Approve" } });
    }
    d = await ask(h, "gone");
    assert.match(d.review.error, /No such change folder/);
    await assert.rejects(c.req("dialog_answer", { dialog: d.id, review: { action: "approve", revision: undefined } }), /text the review shows/);
    await c.req("dialog_answer", { dialog: d.id, review: { action: "changes", comments: [{ file: null, text: "Wrong folder" }] } });
    await c.waitFor(idle, 5000);
    assert.match(lastAnswers(h)[gateQuestion.question], /^Request changes\. Not approved\.\n\n1\. The whole change\n {3}Wrong folder$/);
  } finally {
    await h.stop();
    r.done();
  }
});

test("a modified requirement is compared with the current spec, or with the active change that adds it", async () => {
  const r = repo();
  const req = (name: string, text: string, ...scenarios: string[]) => `### Requirement: ${name}\n${text}\n\n${scenarios.join("\n")}`;
  const open = scenario("Open", "it opens"), close = scenario("Close", "it closes"), swipe = "#### Scenario: Swipe\n- **WHEN** the user swipes it down\n- **THEN** it hides\n";
  r.put("../../specs/shop/panel/spec.md", `## Purpose\n\nThe panel.\n\n## Requirements\n\n${req("Panel", "It SHALL show the sum.", open, close)}\n${req("Old name", "It SHALL stay.", open)}`);
  const other = (name: string, created: string, text: string) => {
    r.put(`../${name}/.openspec.yaml`, `schema: spec-driven\ncreated: ${created}\n`);
    r.put(`../${name}/specs/shop/panel/spec.md`, text);
  };
  other("new-0-base", "2026-12-01", `## ADDED Requirements\n\n${req("Badge", "It SHALL count items.", open)}\n## MODIFIED Requirements\n\n${req("Panel", "It SHALL show two sums.", open, close)}`);
  other("new-2-later", "2026-12-30", `## MODIFIED Requirements\n\n${req("Badge", "Written on top of this change.", open)}`);
  r.put("proposal.md", PROPOSAL);
  r.put("specs/shop/panel/spec.md", ["## RENAMED Requirements\n\n- FROM: `### Requirement: Old name`\n- TO: `### Requirement: New name`\n\n## MODIFIED Requirements\n",
    req("Panel", "It SHALL show the total.", open, swipe), req("Badge", "It SHALL count clinics.", open), req("New name", "It SHALL stay.", open), req("Typo", "Nobody has it.", open)].join("\n"));
  const h = await start("spec-review-modified", r, [step("gate", `openspec-review:spec:${r.dir}`)]);
  try {
    const d = await ask(h, "gate");
    const sections = d.review.files[1].sections;
    const of = (name: string) => sections.find((s: any) => s.heading === `Requirement: ${name}`).replaces;
    const seen = (name: string) => of(name).sections.map((s: any) => `${s.heading.replace(/^\w+: /, "")}:${s.change}`);
    assert.deepEqual([of("Panel").from, of("Panel").also], [{ kind: "spec" }, ["new-0-base"]]);
    assert.deepEqual(seen("Panel"), ["Panel:changed", "Open:same", "Close:removed", "Swipe:new"]);
    const swiped = sections.find((s: any) => s.heading === "Scenario: Swipe");
    assert.deepEqual([of("Panel").sections[3].line, of("Panel").sections[3].key], [swiped.line, swiped.key], "a comment on the difference is on the file's own line");
    assert.deepEqual([of("Badge").from, of("Badge").also, seen("Badge")], [{ kind: "change", name: "new-0-base" }, [], ["Badge:changed", "Open:same"]]);
    assert.deepEqual([of("New name").from, seen("New name")], [{ kind: "spec" }, ["New name:changed", "Open:same"]]);
    assert.deepEqual(of("Typo"), { from: null, also: [], sections: [] });
    await h.client.req("dialog_answer", approve(d));
  } finally {
    await h.stop();
    r.done();
  }
});

test("sections: headings in fences don't count, a renamed scenario is one change, a new or deleted file is whole", async () => {
  assert.deepEqual(headings("# A\n~~~\n## no\n```\n~~~\n## B ##\n").map((h) => [h.heading, h.line]), [["A", 1], ["B", 6]]);
  const of = (d: Awaited<ReturnType<typeof compare>>) => d.sections.map((s) => `${s.heading}:${s.change}`);
  assert.deepEqual(of(await compare("a.md", "## A\n\nx\n\n## B\n\ny\n", "## A\n\nx\n\n## C\n\ny\n")), ["A:same", "C:changed"]);
  assert.deepEqual(of(await compare("a.md", "## A\n\nx\n", "## A\n\nx\n\n## B\n\ny\n")), ["A:same", "B:new"]);
  assert.deepEqual(of(await compare("a.md", "## A\n\nx", "## A\n\nx\n\n## B\n\ny")), ["A:same", "B:new"], "a missing last line break is no change");
  assert.deepEqual(of(await compare("a.md", "", "## A\n\nx\n")), ["A:new"]);
  assert.deepEqual(of(await compare("a.md", "## A\n\nx\n\n## B\n\ny", null)), ["A:removed", "B:removed"]);
  assert.deepEqual(of(await compare("a.md", "intro\n\n## A\n", "intro!\n\n## A\n")), [":changed", "A:same"]);
});
