import { test } from "node:test";
import assert from "node:assert/strict";
import { splitBlocks } from "../../host/blocks.ts";

test("blocks: nested same-length fence inside ```text keeps outer block intact (finished and streaming)", () => {
  const msg = [
    "```text",
    "### 1. First",
    "- bullet",
    "  ```kotlin",
    "  if (selection == null) {",
    "      selected.value = null",
    "  }",
    "  ```",
    "",
    "### 2. Second",
    "- more text",
    "```",
  ].join("\n");

  const done = splitBlocks(msg, false);
  assert.equal(done.length, 1);
  assert.deepEqual(done[0], {
    type: "code",
    lang: "text",
    open: false,
    code: msg.split("\n").slice(1, -1).join("\n"),
  });

  // Mid-stream, after the inner ``` closes but before the outer ``` arrives:
  // stay inside the open outer fence instead of flashing broken prose.
  const mid = splitBlocks(msg.slice(0, msg.lastIndexOf("\n```")), true);
  assert.equal(mid.length, 1);
  assert.equal(mid[0]!.type, "code");
  assert.equal(mid[0]!.type === "code" && mid[0]!.open, true);
  assert.equal(mid[0]!.type === "code" && mid[0]!.lang, "text");
});

test("blocks: multiple nested fences, following normal blocks, consecutive nested blocks, and deep nesting", () => {
  const multi = [
    "```markdown",
    "Example 1:",
    "```ts",
    "const a = 1;",
    "```",
    "Example 2:",
    "```py",
    "x = 2",
    "```",
    "```",
    "",
    "Then run:",
    "",
    "```sh",
    "npm test",
    "```",
  ].join("\n");

  assert.deepEqual(
    splitBlocks(multi, false).map((b) => [b.type, b.type === "code" ? b.lang : null]),
    [["code", "markdown"], ["markdown", null], ["code", "sh"]],
  );
  const first = splitBlocks(multi, false)[0]!;
  assert.equal(first.type, "code");
  assert.equal(first.code, multi.split("\n").slice(1, 9).join("\n"));

  const consecutive = [
    "```text",
    "A:",
    "  ```kotlin",
    "  a()",
    "  ```",
    "end A",
    "```",
    "",
    "```text",
    "B:",
    "  ```kotlin",
    "  b()",
    "  ```",
    "end B",
    "```",
  ].join("\n");
  const cBlocks = splitBlocks(consecutive, false);
  assert.equal(cBlocks.length, 2);
  assert.equal(cBlocks[0]!.type === "code" && cBlocks[0]!.code, "A:\n  ```kotlin\n  a()\n  ```\nend A");
  assert.equal(cBlocks[1]!.type === "code" && cBlocks[1]!.code, "B:\n  ```kotlin\n  b()\n  ```\nend B");

  const deep = [
    "```markdown",
    "Outer",
    "  ```text",
    "  Middle",
    "    ```kotlin",
    "    foo()",
    "    ```",
    "  ```",
    "```",
  ].join("\n");
  const dBlocks = splitBlocks(deep, false);
  assert.equal(dBlocks.length, 1);
  assert.equal(dBlocks[0]!.type === "code" && dBlocks[0]!.code, deep.split("\n").slice(1, -1).join("\n"));
});

test("blocks: unclosed literal opener inside a fence falls back to CommonMark", () => {
  const solo = [
    "```markdown",
    "To start a fence write:",
    "```ts",
    "```",
    "",
    "Prose after.",
  ].join("\n");
  assert.deepEqual(splitBlocks(solo, false), [
    { type: "code", lang: "markdown", code: "To start a fence write:\n```ts", open: false },
    { type: "markdown", text: "Prose after." },
  ]);

  const withTagged = [
    "```markdown",
    "To start a fence write:",
    "```ts",
    "```",
    "",
    "Next:",
    "",
    "```markdown",
    "hello",
    "```",
  ].join("\n");
  assert.deepEqual(splitBlocks(withTagged, false), [
    { type: "code", lang: "markdown", code: "To start a fence write:\n```ts", open: false },
    { type: "markdown", text: "Next:" },
    { type: "code", lang: "markdown", code: "hello", open: false },
  ]);

  // Followed by a bare ``` ... ``` block: pairing with the bare opener would strand the last ``` unclosed.
  const withBare = [
    "```markdown",
    "To start a fence write:",
    "```ts",
    "```",
    "",
    "Plain:",
    "",
    "```",
    "hello",
    "```",
  ].join("\n");
  assert.deepEqual(splitBlocks(withBare, false), [
    { type: "code", lang: "markdown", code: "To start a fence write:\n```ts", open: false },
    { type: "markdown", text: "Plain:" },
    { type: "code", lang: null, code: "hello", open: false },
  ]);
});

test("blocks: standard CommonMark fence rules still hold (longer fences, tildes, list indent, 4-space inner)", () => {
  const fourTick = ["````text", "```kotlin", "val x = 1", "```", "````"].join("\n");
  assert.deepEqual(splitBlocks(fourTick, false), [
    { type: "code", lang: "text", code: "```kotlin\nval x = 1\n```", open: false },
  ]);

  const inList = [
    "1. Copy this:",
    "",
    "   ```text",
    "   Fix:",
    "     ```kotlin",
    "     foo()",
    "     ```",
    "   Done.",
    "   ```",
  ].join("\n");
  assert.deepEqual(splitBlocks(inList, false), [
    { type: "markdown", text: "1. Copy this:" },
    { type: "code", lang: "text", code: "Fix:\n  ```kotlin\n  foo()\n  ```\nDone.", open: false },
  ]);

  const indented4 = ["```text", "    ```kotlin", "    x()", "    ```", "```"].join("\n");
  assert.deepEqual(splitBlocks(indented4, false), [
    { type: "code", lang: "text", code: "    ```kotlin\n    x()\n    ```", open: false },
  ]);
});

test("fence metadata separates titles and filenames from language", () => {
  for (const [info, lang, title] of [
    ['ts title="My file"', "ts", "My file"], ["js file='one two'", "js", "one two"],
    ['ts title=" " filename=a.ts', "ts", "a.ts"], ["ts src/app.ts", "ts", "src/app.ts"],
    ["Dockerfile", null, "Dockerfile"], ["title=Example", null, "Example"],
  ]) {
    assert.deepEqual(splitBlocks("~~~" + info + "\nx\n~~~", false)[0], { type: "code", lang, title, code: "x", open: false });
  }
});

test("open fences reuse completed highlights and replace the partial line", async () => {
  const { Renderer, warmRender } = await import("../../host/render.ts");
  await warmRender();
  const renderer = new Renderer(null);
  const item: import("../../host/timeline.ts").AssistantItem = {
    kind: "assistant", id: "a", ts: 0, streaming: true, text: "~~~ts\nconst a = 1;\ncon",
  };
  function lines() {
    renderer.prepare(item);
    const b = item.blocks![0]!;
    assert.ok(b.type === "code" && b.lines);
    return b.lines;
  }
  const first = lines();
  assert.ok(first[0]!.some(s => s.fg));
  item.text += "st b = 2;\n";
  const next = lines();
  assert.equal(next[0], first[0]);
  assert.ok(next[1]!.some(s => s.fg));
  assert.deepEqual(first[1], [{ text: "con" }]);
});

test("fence labels prefer named files to bare dotfiles", () => {
  for (const [meta, title] of [["text .gitignore", ".gitignore"], ["csharp .NET app.cs", "app.cs"],
    ["text .env.local", ".env.local"], ["js ../путь/код.js", "../путь/код.js"], ["text .123", undefined]]) {
    const [block] = splitBlocks("```" + meta + "\nexample\n```", false);
    assert.ok(block?.type === "code");
    assert.equal(block.title, title);
  }
});
