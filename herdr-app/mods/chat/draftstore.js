// Unsent text, one file per key in herdr-chat's data folder, so a reload of the mods or a restart of Herdr finds it
// again. Not localStorage: Herdr keeps one per set of props, and a chat's props change with its tab.
import * as herdr from "herdr";
import * as fs from "fs/promises";
import { stateDir } from "./connection.js";

const writes = new Map(); // path → its last write, so that writes land in order

const parse = (text, key) => {
  try {
    const x = JSON.parse(text ?? "null");
    return x?.key === key && x.draft && typeof x.draft === "object" ? x.draft : null;
  } catch {
    return null;
  }
};

export class DraftStore {
  constructor(kind) {
    this.kind = kind;
  }

  path(key) {
    // Two 32-bit FNV-1a hashes: a folder's path is too long for a file name. The file names its key.
    let a = 0x811c9dc5, b = 0x01000193;
    for (let i = 0; i < key.length; i++) {
      a = Math.imul(a ^ key.charCodeAt(i), 0x01000193) >>> 0;
      b = Math.imul(b ^ key.charCodeAt(key.length - 1 - i), 0x01000193) >>> 0;
    }
    return `${stateDir()}/drafts/${this.kind}-${a.toString(16)}${b.toString(16)}.json`;
  }

  async get(key) {
    const path = this.path(key);
    await writes.get(path);
    return parse(await herdr.readTextFile(path).catch(() => null), key);
  }

  // `draft` null: nothing left to keep.
  put(key, draft) {
    const path = this.path(key);
    const text = draft && JSON.stringify({ key, draft });
    const write = (writes.get(path) ?? Promise.resolve()).then(async () => {
      const now = await herdr.readTextFile(path);
      if (now === text) return;
      if (!text) return fs.unlink(path);
      await fs.mkdir(`${stateDir()}/drafts`, { recursive: true });
      await herdr.writeTextFile(path, text, now);
    }).catch((e) => console.warn(`draft not saved: ${e}`));
    writes.set(path, write);
    write.then(() => { if (writes.get(path) === write) writes.delete(path); });
    return write;
  }
}
