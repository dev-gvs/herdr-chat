import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { deflateSync, crc32 } from "node:zlib";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { startHost, idle, sleep } from "./harness.ts";
import { splitImages } from "../../host/mdimages.ts";
import { imageFormat, imageSize } from "../../host/imagesize.ts";
import { CHAT_INSTRUCTIONS, withAppendedPrompt } from "../../host/providers/instructions.ts";
import { startClaude } from "../fake-claude/host.ts";
import { codexHost } from "../fake-codex/host.ts";

function png(w: number, h: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2; // RGB
  const rows = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) rows.set([(x * 4) & 0xff, (y * 4) & 0xff, 160], y * (w * 3 + 1) + 1 + x * 3);
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

test("markdown images: paragraphs split at their runs of images, code and lists left alone", () => {
  assert.deepEqual(splitImages("Intro\n\n![one](a.png)\n\nAfter"), [
    { type: "markdown", text: "Intro" },
    { type: "images", text: "![one](a.png)", standalone: true, images: [{ src: "a.png", alt: "one" }] },
    { type: "markdown", text: "After" },
  ]);
  const grid = splitImages("![a](1.png) ![b](2.png)\n![c](3.png) ![d](4.png)");
  assert.equal(grid.length, 1);
  assert.equal(grid[0]!.type === "images" && grid[0]!.standalone, false, "four images in a paragraph: a row, not standalone");
  assert.deepEqual(grid[0]!.type === "images" && grid[0]!.images.map((i) => i.src), ["1.png", "2.png", "3.png", "4.png"]);
  assert.deepEqual(splitImages("Here:\n![c](x.png \"T\")").map((b) => b.type), ["markdown", "images"], "text, then the image, from one paragraph");
  assert.deepEqual(splitImages('<p align="center"><img src="https://x.dev/a.png" width="400px" height="200" alt="A"></p>'), [
    { type: "images", text: '<p align="center"><img src="https://x.dev/a.png" width="400px" height="200" alt="A"></p>', standalone: true, images: [{ src: "https://x.dev/a.png", alt: "A", width: 400, height: 200 }] },
  ]);
  assert.deepEqual(splitImages("[![ci](https://b.svg)](https://ci.dev) passing")[0], { type: "images", text: "[![ci](https://b.svg)](https://ci.dev)", standalone: false, images: [{ src: "https://b.svg", alt: "ci", href: "https://ci.dev" }] });
  for (const t of ["text `![no](code.png)` more", "- ![item](l.png)", "> ![quote](q.png)", "    ![indented](i.png)", "\\![escaped](e.png)"]) {
    assert.deepEqual(splitImages(t), [{ type: "markdown", text: t }], t);
  }
});

test("image formats GPUI draws, by their bytes; sizes of BMP and SVG", () => {
  assert.equal(imageFormat(png(3, 2)), "png");
  assert.deepEqual(imageSize(Buffer.from('<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 150"></svg>')), { w: 300, h: 150 });
  assert.deepEqual(imageSize(Buffer.from('<svg width="40" viewBox="0 0 20 10"/>')), { w: 40, h: 20 });
  const bmp = Buffer.alloc(54);
  bmp.write("BM", 0, "latin1");
  bmp.writeInt32LE(7, 18);
  bmp.writeInt32LE(-5, 22); // top-down
  assert.equal(imageFormat(bmp), "bmp");
  assert.deepEqual(imageSize(bmp), { w: 7, h: 5 });
  const avif = Buffer.concat([Buffer.from([0, 0, 0, 0x1c]), Buffer.from("ftypavif", "latin1"), Buffer.alloc(20)]);
  assert.equal(imageFormat(avif), null);
});

test("markdown images: remote, local, missing, data: and a grid resolve to files in the app's cache, once", async () => {
  const counts = new Map<string, number>();
  const server: Server = createServer((req, res) => {
    counts.set(req.url!, (counts.get(req.url!) ?? 0) + 1);
    if (req.headers.cookie || req.headers.authorization) throw new Error("credentials sent");
    const send = (type: string, body: Buffer | string) => {
      res.writeHead(200, { "content-type": type });
      res.end(body);
    };
    if (req.url === "/cover.png") send("image/png", png(640, 360));
    else if (req.url === "/slow.png") setTimeout(() => send("image/png", png(90, 60)), 1200);
    else if (req.url === "/moved") {
      res.writeHead(302, { location: "/g1.png" });
      res.end();
    } else if (/^\/g\d\.png$/.test(req.url!)) send("image/png", png(120, 90));
    else if (req.url === "/page") send("text/html", "<html></html>");
    else {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const answer = [
    "The cover:",
    "",
    `![Cover](${base}/cover.png "The cover")`,
    "",
    "A local one, relative to the chat's folder, and one that isn't there:",
    "",
    "![Local](shots/local.png)",
    "",
    "![Gone](/nonexistent/gone.png)",
    "",
    `![Late](${base}/slow.png)`,
    "",
    `![G1](${base}/moved) ![G2](${base}/g2.png)`,
    `![G3](shots/local.png) ![G4](data:image/png;base64,${png(8, 8).toString("base64")})`,
    "",
    `<img src="${base}/g3.png" width="60" alt="Sized">`,
    "",
    `![Html](${base}/page) and ![Avif](shots/pic.avif) inline.`,
  ].join("\n");
  const scenario = { prompts: [{ match: "show", steps: [{ assistant: { text: answer, chunk: 40, every: 15 } }] }] };
  const h = await startHost({ name: "md-images", scenario, speed: 1 });
  try {
    const { mkdirSync } = await import("node:fs");
    mkdirSync(join(h.cwd, "shots"), { recursive: true });
    writeFileSync(join(h.cwd, "shots", "local.png"), png(200, 100));
    writeFileSync(join(h.cwd, "shots", "pic.avif"), Buffer.concat([Buffer.from([0, 0, 0, 0x1c]), Buffer.from("ftypavif", "latin1"), Buffer.alloc(20)]));
    const c = h.client;
    await c.waitFor(idle, 10_000);
    await c.req("send", { text: "show the pictures" });
    const answerOf = () => c.items.find((i: any) => i.kind === "assistant");
    const all = (it: any) => (it?.blocks ?? []).filter((b: any) => b.type === "images").flatMap((b: any) => b.images);
    await c.waitFor(() => !answerOf()?.streaming && all(answerOf()).length === 11 && all(answerOf()).every((i: any) => i.status !== "loading"), 15_000, "every image settled")
      .catch((e) => { throw new Error(`${e.message}: ${JSON.stringify(answerOf()?.blocks?.map((b: any) => b.images ?? b.type))}`); });

    const it = answerOf()!;
    const blocks = it.blocks.map((b: any) => (b.type === "images" ? `images(${b.images.length}${b.standalone ? ",standalone" : ""})` : b.type));
    assert.deepEqual(blocks, ["markdown", "images(1,standalone)", "markdown", "images(1,standalone)", "images(1,standalone)", "images(1,standalone)", "images(4)", "images(1,standalone)", "images(1)", "markdown", "images(1)", "markdown"]);
    const by = Object.fromEntries(all(it).map((i: any) => [i.alt, i]));
    const media = join(h.stateDir, "media");
    for (const alt of ["Cover", "Local", "Late", "G1", "G2", "G3", "G4", "Sized"]) {
      assert.equal(by[alt].status, "ready", `${alt}: ${JSON.stringify(by[alt])}`);
      assert.ok(by[alt].path.startsWith(media + "/") && existsSync(by[alt].path), `${alt} is a file in the cache`);
    }
    assert.deepEqual(by.Cover.size, { w: 640, h: 360 });
    assert.equal(by.Cover.title, "The cover");
    assert.deepEqual(by.Local.size, { w: 200, h: 100 });
    assert.equal(by.Local.path, by.G3.path, "the same file twice: one copy");
    assert.deepEqual(by.G1.size, { w: 120, h: 90 }, "a redirect is followed");
    assert.deepEqual(by.G4.size, { w: 8, h: 8 }, "a data: URI is decoded");
    assert.equal(by.Sized.width, 60);
    assert.deepEqual([by.Gone.status, by.Gone.error], ["error", "no such file"]);
    assert.deepEqual([by.Html.status, by.Html.error], ["error", "not an image (text/html)"]);
    assert.deepEqual([by.Avif.status, by.Avif.error], ["error", "AVIF isn't supported"]);

    // While it streamed, the slow image was a loading frame first, then the same item turned ready.
    const seen = c.records.filter((r: any) => r.t === "patch").flatMap((r: any) => r.upsert).filter((i: any) => i.id === it.id);
    const late = seen.map((i: any) => all(i).find((x: any) => x.alt === "Late")?.status).filter(Boolean);
    assert.equal(late[0], "loading", `first seen loading: ${late}`);
    assert.equal(late.at(-1), "ready");

    // A reconnect (a mod reload) gets the files without fetching again.
    const before = JSON.stringify([...counts]);
    const c2 = await h.connect();
    await c2.waitFor((x: any) => x.items.some((i: any) => i.kind === "assistant"), 5_000);
    assert.ok(all(c2.items.find((i: any) => i.kind === "assistant")).filter((i: any) => i.status === "ready").length === 8);
    assert.equal(JSON.stringify([...counts]), before, "nothing fetched again");
    assert.equal(counts.get("/cover.png"), 1);
  } finally {
    await h.stop();
  }

  // A host started later on the same state finds the cached files at once: the first snapshot has them ready.
  const h2 = await startHost({ name: "md-images-2", scenario, speed: 1, dir: h.dir });
  try {
    const c = h2.client;
    await c.waitFor((x: any) => x.items.some((i: any) => i.kind === "assistant"), 10_000, "history");
    const first = c.records.find((r: any) => r.t === "snapshot" && r.items?.some((i: any) => i.kind === "assistant")) ?? c.records.find((r: any) => r.t === "patch" && r.upsert?.some((i: any) => i.kind === "assistant"));
    const firstAnswer = (first.items ?? first.upsert).find((i: any) => i.kind === "assistant");
    const cover = firstAnswer.blocks.flatMap((b: any) => b.images ?? []).find((i: any) => i.alt === "Cover");
    assert.equal(cover?.status, "ready", "ready in the first record that has the answer");
    assert.equal(counts.get("/cover.png"), 1, "not fetched again after a restart");
    assert.ok(readdirSync(join(h2.stateDir, "media")).every((f) => /^[0-9a-f]{32}-\d+x\d+\.\w+$/.test(f)), "cache files are <hash>-<w>x<h>.<ext>");
  } finally {
    await h2.stop();
    server.close();
  }
});

test("agents are told the chat draws images: Claude's append keeps the user's own", async () => {
  assert.deepEqual(withAppendedPrompt(["--x"], "ours", () => ""), ["--x", "--append-system-prompt", "ours"]);
  assert.deepEqual(withAppendedPrompt(["--append-system-prompt", "mine", "--y"], "ours", () => ""), ["--y", "--append-system-prompt", "mine\n\nours"]);
  assert.deepEqual(withAppendedPrompt(["--append-system-prompt=mine"], "ours", () => ""), ["--append-system-prompt", "mine\n\nours"]);
  assert.deepEqual(withAppendedPrompt(["--append-system-prompt-file", "f.md"], "ours", (f) => `from ${f}\n`), ["--append-system-prompt", "from f.md\n\nours"]);
  assert.deepEqual(withAppendedPrompt(["--append-system-prompt-file", "f.md"], "ours", () => { throw new Error("ENOENT"); }), ["--append-system-prompt-file", "f.md"]);

  const h = await startClaude({ name: "md-instr-claude", args: ["--append-system-prompt", "Be brief."] });
  try {
    await h.client.waitFor(idle, 10_000);
    await h.client.req("send", { text: "hi" });
    await h.client.waitFor((c: any) => idle(c) && c.items.some((i: any) => i.kind === "assistant"), 10_000);
    const argv: string[] = h.inputs().find((r) => r.type === "_start").argv;
    assert.equal(argv.filter((a) => a === "--append-system-prompt").length, 1);
    assert.equal(argv[argv.indexOf("--append-system-prompt") + 1], `Be brief.\n\n${CHAT_INSTRUCTIONS}`);
  } finally {
    await h.stop();
  }
});

test("agents are told the chat draws images: Codex's developer instructions keep the user's own", async () => {
  const h = await codexHost({ name: "md-instr-codex", scenario: { developerInstructions: "Answer in French." } });
  try {
    await h.client.waitFor(idle, 10_000);
    const start = h.requests("thread/start")[0];
    assert.equal(start.params.developerInstructions, `Answer in French.\n\n${CHAT_INSTRUCTIONS}`);
  } finally {
    await h.stop();
  }
  const bare = await codexHost({ name: "md-instr-codex-2" });
  try {
    await bare.client.waitFor(idle, 10_000);
    assert.equal(bare.requests("thread/start")[0].params.developerInstructions, CHAT_INSTRUCTIONS);
  } finally {
    await bare.stop();
  }
});
