// A finished run's changed files (T3 Code's ChangedFilesTree, turnDiffTree.ts),
// built from the run's edit and write cards: herdr-chat has no checkpoints, so
// what the agent's own tools changed is the run's diff. Pure: rows.js calls it
// on every render, and nothing here draws.

const EDITS = new Set(["edit", "write"]);

// tools: the run's tool items, its sub-agents' too. cwd: the chat's folder; a
// path under it is shown relative to it. → {files: [{path, abs, stat, edits}], totals}
// or null when the run changed nothing. `stat`: null when no card counted lines (a write).
export function changedFiles(tools, cwd) {
  const byPath = new Map();
  for (const it of tools) {
    const d = it.detail;
    if (!d || !EDITS.has(d.type) || !d.path || it.status !== "done") continue;
    const abs = d.path.startsWith("/") || !cwd ? d.path : `${cwd}/${d.path}`;
    let f = byPath.get(abs);
    if (!f) byPath.set(abs, (f = { path: relPath(abs, cwd), abs, stat: null, edits: [] }));
    f.edits.push(it.id);
    if (d.added != null || d.removed != null) {
      f.stat ??= { additions: 0, deletions: 0 };
      f.stat.additions += d.added ?? 0;
      f.stat.deletions += d.removed ?? 0;
    }
  }
  if (!byPath.size) return null;
  const files = [...byPath.values()];
  const totals = { count: files.length, additions: 0, deletions: 0 };
  for (const f of files) {
    totals.additions += f.stat?.additions ?? 0;
    totals.deletions += f.stat?.deletions ?? 0;
  }
  return { files, totals };
}

function relPath(abs, cwd) {
  const root = cwd?.replace(/\/$/, "");
  return root && abs.startsWith(root + "/") ? abs.slice(root.length + 1) : abs;
}

// Intl.Collator's numeric, case-insensitive order (the mod's runtime has no Intl): "file2" before "file10".
function byName(a, b) {
  const x = a.name.toLowerCase().match(/\d+|\D+/g) ?? [], y = b.name.toLowerCase().match(/\d+|\D+/g) ?? [];
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    if (x[i] === y[i]) continue;
    const n = /^\d/.test(x[i]) && /^\d/.test(y[i]) ? Number(x[i]) - Number(y[i]) : 0;
    return n || (x[i] < y[i] ? -1 : 1);
  }
  return x.length - y.length;
}

// toLocaleString's grouping, without Intl.
export const grouped = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

// turnDiffTree.ts buildTurnDiffTree: folders first, then files, each sorted by
// name; a folder whose only child is a folder is one row ("src/lib").
export function buildTree(files) {
  const root = { name: "", path: "", stat: { additions: 0, deletions: 0 }, dirs: new Map(), files: [] };
  for (const file of files) {
    const segments = file.path.split("/").filter(Boolean);
    if (!segments.length) continue;
    const ancestors = [root];
    let dir = root;
    for (const seg of segments.slice(0, -1)) {
      let next = dir.dirs.get(seg);
      if (!next) dir.dirs.set(seg, (next = { name: seg, path: dir.path ? `${dir.path}/${seg}` : seg, stat: { additions: 0, deletions: 0 }, dirs: new Map(), files: [] }));
      dir = next;
      ancestors.push(dir);
    }
    dir.files.push({ kind: "file", name: segments.at(-1), path: segments.join("/"), abs: file.abs, stat: file.stat });
    if (file.stat) for (const a of ancestors) { a.stat.additions += file.stat.additions; a.stat.deletions += file.stat.deletions; }
  }
  return nodes(root);
}

function nodes(dir) {
  const dirs = [...dir.dirs.values()].sort(byName).map((d) => compact({ kind: "directory", name: d.name, path: d.path, stat: { ...d.stat }, children: nodes(d) }));
  return [...dirs, ...[...dir.files].sort(byName)];
}

function compact(node) {
  let n = node;
  while (n.children.length === 1 && n.children[0].kind === "directory") {
    const only = n.children[0];
    n = { kind: "directory", name: `${n.name}/${only.name}`, path: only.path, stat: only.stat, children: only.children };
  }
  return n;
}

// The rows on screen: a folder's children follow it while it's open.
// `open(path)`: whether that folder is open.
export function treeRows(tree, open, depth = 0, rows = []) {
  for (const node of tree) {
    rows.push({ node, depth });
    if (node.kind === "directory" && open(node.path)) treeRows(node.children, open, depth + 1, rows);
  }
  return rows;
}

export function folderPaths(tree) {
  return tree.flatMap((n) => (n.kind === "directory" ? [n.path, ...folderPaths(n.children)] : []));
}

// DiffStatLabel.tsx formatCompactDiffCount: 1.2k, 34k, 1.5m.
export function compactCount(value) {
  if (value < 1000) return String(value);
  const unit = (v, s) => `${(v < 10 ? Math.round(v * 10) / 10 : Math.round(v)).toLocaleString()}${s}`;
  if (value < 999_500) return unit(value / 1000, "k");
  if (value < 999_500_000) return unit(value / 1_000_000, "m");
  return unit(value / 1_000_000_000, "b");
}
