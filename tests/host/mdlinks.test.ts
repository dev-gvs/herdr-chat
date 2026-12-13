import { test } from "node:test";
import assert from "node:assert/strict";
import {
  encodeFileHref,
  isExternalUrl,
  isInlineCodeFilePath,
  isLocalFileHref,
  linkifyMarkdownFiles,
  parseFileTarget,
} from "../../herdr-app/mods/chat/mdlinks.js";

test("mdlinks: detects bare inline-code file paths and rejects non-paths", () => {
  assert.equal(isInlineCodeFilePath("src/app.ts"), true);
  assert.equal(isInlineCodeFilePath("src/app.ts:42"), true);
  assert.equal(isInlineCodeFilePath("src/app.ts:12-20"), true);
  assert.equal(isInlineCodeFilePath("README.md:10"), true);
  assert.equal(isInlineCodeFilePath("host/Makefile"), true);
  assert.equal(isInlineCodeFilePath("./local.js"), true);
  assert.equal(isInlineCodeFilePath("/home/user/project/file.ts:5"), true);
  assert.equal(isInlineCodeFilePath("~/notes.md"), true);

  assert.equal(isInlineCodeFilePath("console.log"), false);
  assert.equal(isInlineCodeFilePath("1.2.3"), false);
  assert.equal(isInlineCodeFilePath("example.com/path"), false);
  assert.equal(isInlineCodeFilePath("https://example.com/a.ts"), false);
  assert.equal(isInlineCodeFilePath("src/.../app.ts"), false);
  assert.equal(isInlineCodeFilePath("npm test"), false);
});

test("mdlinks: linkifyMarkdownFiles rewrites file links and bare code paths, preserving fences and web URLs", () => {
  const input = [
    "Check `src/foo.ts:12` and [the host](host/chat.ts:99) plus [docs](https://example.com).",
    "Skip `console.log` and ![pic](img.png).",
    "```ts",
    "const x = `src/inside-fence.ts:1`;",
    "```",
    'With mark: <mark color="#eea52b">`src/bar.ts:7`</mark>.',
  ].join("\n");

  const out = linkifyMarkdownFiles(input);
  assert.ok(out.includes(`[\`src/foo.ts:12\`](${encodeFileHref("src/foo.ts:12")})`));
  assert.ok(out.includes(`[the host](${encodeFileHref("host/chat.ts:99")})`));
  assert.ok(out.includes("[docs](https://example.com)"));
  assert.ok(out.includes("Skip `console.log` and ![pic](img.png)."));
  assert.ok(out.includes("const x = `src/inside-fence.ts:1`;"));
  assert.ok(out.includes(`<mark color="#eea52b">[\`src/bar.ts:7\`](${encodeFileHref("src/bar.ts:7")})</mark>`));
});

test("mdlinks: parseFileTarget resolves relative paths, line numbers and file URLs", () => {
  const rel = parseFileTarget(encodeFileHref("src/foo.ts:42:3"), "/repo");
  assert.deepEqual(rel, { path: "src/foo.ts", abs: "/repo/src/foo.ts", rel: "src/foo.ts", line: 42, col: 3, endLine: null });

  const hash = parseFileTarget("herdr-file://host%2Ffind.ts%23L15-L20", "/repo");
  assert.equal(hash?.abs, "/repo/host/find.ts");
  assert.equal(hash?.line, 15);
  assert.equal(hash?.endLine, 20);

  const fileUrl = parseFileTarget("file:///repo/README.md#L4", "/repo");
  assert.equal(fileUrl?.abs, "/repo/README.md");
  assert.equal(fileUrl?.rel, "README.md");
  assert.equal(fileUrl?.line, 4);

  assert.equal(isExternalUrl("https://herdr.dev"), true);
  assert.equal(isExternalUrl("herdr-file://src%2Fa.ts"), false);
  assert.equal(isLocalFileHref("https://herdr.dev"), false);
  assert.equal(isLocalFileHref("src/a.ts:10"), true);
});
