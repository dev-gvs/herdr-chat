import { register } from "node:module";
import { test } from "node:test";
import assert from "node:assert/strict";

register("data:text/javascript," + encodeURIComponent(`
  export async function resolve(name, context, next) {
    if (name !== "herdr") return next(name, context);
    return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(
      "export const appHome = () => '/tmp', readTextFile = () => null, exec = globalThis.editorExec, hc = globalThis.editorHc;"
    ) };
  }
`));

test("Kate opens a file at the requested line without a terminal, respecting explicit editor overrides", {
  skip: process.platform !== "linux",
}, async () => {
  const path = "/tmp/project with spaces/$HOME.md";
  const options = { path, line: 42, tab: "t", space: "s" };
  let command: string[] = [];
  let visual = "";
  Object.assign(globalThis, {
    async editorExec(bin: string, args: string[]) {
      if (bin === "/bin/sh") {
        const { spawnSync } = await import("node:child_process");
        const script = 'kate() { :; }; kstart() { :; }; xdg-mime() { echo org.kde.kate.desktop; };\n' + args[1];
        const r = spawnSync(bin, ["-c", script], { env: { VISUAL: visual }, encoding: "utf8" });
        return { code: r.status, stdout: r.stdout };
      }
      command = [bin, ...args];
      return { code: 0 };
    },
    async editorHc(args: string[]) {
      command = args.slice(args.indexOf("--") + 1);
      return { code: 0, stdout: '{"address":"test"}' };
    },
  });
  const load = (id: string) => import("../../herdr-app/mods/chat/files.js?" + id);
  assert.equal((await (await load("desktop")).openFile(options)).how, "kate");
  assert.deepEqual(command, ["kstart", "--", "kate", "--line", "42", "--", path]);
  visual = "nvim -R";
  assert.equal((await (await load("override")).openFile(options)).how, "editor");
  assert.deepEqual(command, ["nvim", "-R", "+42", path]);
});
