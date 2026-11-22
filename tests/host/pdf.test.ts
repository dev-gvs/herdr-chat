// PDF attachments (protocol.md v3.8): a dropped or picked PDF becomes a chip
// (attach_file), and sending it puts T3 Code's attachment line in the text for
// every agent. Claude Code also gets the PDF as a `document` block, while its
// page count can be read and the session's 100 pages and 28 MB allow.
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { idle, startHost } from "./harness.ts";
import { startClaude } from "../fake-claude/host.ts";

/** An uncompressed PDF with `n` pages, whose page tree a reader can count without decoding streams. */
function makePdf(n: number, extra = ""): Buffer {
  const kids = Array.from({ length: n }, (_, i) => `${i + 3} 0 R`).join(" ");
  const pages = Array.from({ length: n }, (_, i) => `${i + 3} 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >> endobj`);
  return Buffer.from([
    "%PDF-1.4",
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
    `2 0 obj << /Type /Pages /Kids [${kids}] /Count ${n} >> endobj`,
    ...pages,
    extra,
    "trailer << /Root 1 0 R >>",
    "%%EOF",
  ].join("\n"), "latin1");
}

const line = (name: string, path: string) => `[Attached file "${name}" is saved at: ${path}]`;
const userRecords = (h: any) => h.inputs().filter((r: any) => r.type === "user");
const docsOf = (rec: any) => (Array.isArray(rec.message.content) ? rec.message.content : []).filter((b: any) => b.type === "document");
const textOf = (rec: any) => (Array.isArray(rec.message.content) ? rec.message.content.filter((b: any) => b.type === "text").map((b: any) => b.text).join("\n") : rec.message.content);

test("pdf: Claude Code gets a document block and the path; the message shows the file, not the line", async () => {
  const h = await startClaude({ name: "pdf-claude", speed: 4 });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    const own = join(h.dir, "spec.pdf");
    writeFileSync(own, makePdf(3));
    const chip = await c.req("attach_file", { path: own });
    assert.equal(dirname(chip.path), join(h.stateDir, "attachments", h.chat), "a copy of the chat's own");
    assert.match(basename(chip.path), /-spec\.pdf$/);
    assert.deepEqual({ name: chip.name, bytes: chip.bytes, pages: chip.pages }, { name: "spec.pdf", bytes: makePdf(3).length, pages: 3 });

    writeFileSync(join(h.dir, "fake.pdf"), "not a pdf");
    await assert.rejects(c.req("attach_file", { path: join(h.dir, "fake.pdf") }), /Not a valid PDF file/);
    await assert.rejects(c.req("attach_file", { path: join(h.dir, "missing.pdf") }), /Could not read file/);

    await c.req("send", { text: "What does section 4 say?", images: [chip.path] });
    await c.waitFor((x) => idle(x) && x.items.some((i) => i.kind === "assistant" && /^ok:/.test(i.text)), 8000, "answered");
    const [rec] = userRecords(h);
    const docs = docsOf(rec);
    assert.equal(docs.length, 1, "one document block");
    assert.deepEqual(docs[0].source, { type: "base64", media_type: "application/pdf", data: makePdf(3).toString("base64") });
    assert.equal(textOf(rec), `What does section 4 say?\n\n${line("spec.pdf", chip.path)}`, "the path goes in the text too, as T3 Code words it");
    const user = c.items.find((i) => i.kind === "user");
    assert.equal(user.text, "What does section 4 say?", "the bubble shows what was typed");
    assert.deepEqual(user.files, [{ path: chip.path, name: "spec.pdf", bytes: makePdf(3).length }]);
    assert.equal(user.images, 0);
  } finally {
    await h.stop();
  }
});

test("pdf: path only when the page count can't be read without decoding, or the session's 100 pages are used", async () => {
  const h = await startClaude({ name: "pdf-budget", speed: 4 });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    const packed = join(h.dir, "packed.pdf");
    writeFileSync(packed, makePdf(2, "5 0 obj << /Type /ObjStm /N 1 >> endobj"));
    assert.equal((await c.req("attach_file", { path: packed })).pages, null, "object streams hide the page tree");
    const big = join(h.dir, "big.pdf");
    writeFileSync(big, makePdf(60));

    let answers = 0;
    const send = async (text: string, path: string) => {
      await c.req("send", { text, images: [path] });
      answers++;
      await c.waitFor((x) => idle(x) && x.items.filter((i) => i.kind === "assistant" && /^ok:/.test(i.text)).length === answers, 8000, text);
      return userRecords(h).at(-1);
    };
    const r1 = await send("packed", packed);
    assert.equal(docsOf(r1).length, 0);
    assert.match(textOf(r1), /\[Attached file "packed\.pdf" is saved at: \/.*packed\.pdf\]$/);
    assert.equal(docsOf(await send("first", big)).length, 1, "60 of the 100 pages");
    const r3 = await send("second", big);
    assert.equal(docsOf(r3).length, 0, "120 pages would be over the session's 100");
    assert.match(textOf(r3), /saved at: .*big\.pdf\]$/);
  } finally {
    await h.stop();
  }
});

test("pdf: Pi gets the attachment line only", async () => {
  const h = await startHost({ name: "pdf-pi", speed: 4 });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    const own = join(h.dir, "notes.pdf");
    writeFileSync(own, makePdf(1));
    const { path } = await c.req("attach_file", { path: own });
    assert.equal(basename(path).endsWith("notes.pdf"), true);
    await c.req("send", { text: "summarize", images: [path] });
    await c.waitFor((x) => idle(x) && x.items.some((i) => i.kind === "assistant" && i.text.includes("saved at")), 8000, "answered");
    const answer = c.items.find((i) => i.kind === "assistant");
    // The fake echoes the start of what it got.
    assert.ok(answer.text.startsWith('ok: summarize\n\n[Attached file "notes.pdf" is saved at: /'), answer.text);
    const user = c.items.find((i) => i.kind === "user");
    assert.equal(user.text, "summarize");
    assert.equal(user.files?.[0]?.name, "notes.pdf");
  } finally {
    await h.stop();
  }
});
