import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join, extname } from "node:path";
import { OS, desktopIconCandidates, desktopRoots } from "./platform.ts";
import { execFileResolved } from "./process.ts";

let desktopIndex: Promise<Map<string, string>> | undefined;

async function indexApps() {
  const index = new Map<string, string>();
  for (const root of desktopRoots()) {
    const dir = join(root, "applications");
    for (const file of await readdir(dir).catch(() => [])) {
      if (!file.endsWith(".desktop")) continue;
      const entry = (await readFile(join(dir, file), "utf8").catch(() => "")).split("[Desktop Action")[0]!;
      const icon = /^Icon=(.+)$/m.exec(entry)?.[1];
      if (!icon || !/^[\w.-]+$/.test(icon)) continue;
      for (const alias of [file.slice(0, -8), /^Name=(.+)$/m.exec(entry)?.[1], /^Exec="?(?:[^\n ]*\/)?([^\s"]+)/m.exec(entry)?.[1]]) {
        if (alias && !index.has(alias.toLowerCase())) index.set(alias.toLowerCase(), icon);
      }
    }
  }
  return index;
}

const macIcons = `
ObjC.import("AppKit")
function run(args) {
  const dir = args.shift(), ws = $.NSWorkspace.sharedWorkspace
  const out = []
  args.forEach((name, i) => {
    const app = ws.absolutePathForAppBundleWithIdentifier(name)
    const path = ObjC.unwrap(app) || ObjC.unwrap(ws.fullPathForApplication(name))
    if (!path) return
    const icon = ws.iconForFile(path)
    icon.size = $.NSMakeSize(40,40)
    const rep = $.NSBitmapImageRep.imageRepWithData(icon.TIFFRepresentation)
    if (rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $({})).writeToFileAtomically(dir + "/" + name + ".png", true)) out.push(i)
  })
  return out.join(",")
}`;

const windowsIcons = String.raw`
Add-Type -AssemblyName System.Drawing
$names = @(ConvertFrom-Json $env:HERDR_ICON_NAMES)
for ($i = 0; $i -lt $names.Count; $i++) {
  $name = $names[$i]
  $exe = if ($name -like '*.exe') { $name } else { $name + '.exe' }
  $path = (Get-Command -CommandType Application -Name $exe -ErrorAction SilentlyContinue | Select-Object -First 1).Source
  if (!$path) {
    foreach ($root in 'HKCU:', 'HKLM:') {
      $key = Get-Item -LiteralPath "$root\Software\Microsoft\Windows\CurrentVersion\App Paths\$exe" -ErrorAction SilentlyContinue
      if ($key) { $path = $key.GetValue(''); break }
    }
  }
  if (!$path -or $path -notmatch '^[A-Za-z]:\\') { continue }
  $icon = $bitmap = $null
  try {
    $icon = [System.Drawing.Icon]::ExtractAssociatedIcon($path)
    $bitmap = $icon.ToBitmap()
    $bitmap.Save((Join-Path $env:HERDR_ICON_DIR ($name + '.png')), [System.Drawing.Imaging.ImageFormat]::Png)
    $i
  } catch {} finally {
    if ($bitmap) { $bitmap.Dispose() }
    if ($icon) { $icon.Dispose() }
  }
}`;

export async function desktopIcons(dir: string, input: unknown[]) {
  const paths: Record<string, string> = {};
  const names = input.slice(0, 48).filter((n): n is string => typeof n === "string" && /^[a-z0-9][a-z0-9_. -]{0,79}$/i.test(n));
  if (!names.length) return paths;
  dir = join(dir, "apps");
  await mkdir(dir, { recursive: true });
  if (OS === "linux") {
    const index = await (desktopIndex ??= indexApps());
    for (const name of names) {
      const id = index.get(name.toLowerCase()) ?? name.toLowerCase();
      for (const src of desktopIconCandidates(id)) {
        const data = await readFile(src).catch(() => null);
        if (!data?.length || data.length > 2_000_000) continue;
        const dest = join(dir, name + extname(src));
        await writeFile(dest, data, { mode: 0o600 });
        paths[name] = dest;
        break;
      }
    }
  } else if (OS === "darwin" || OS === "win32") {
    const mac = OS === "darwin";
    const args = mac ? ["-l", "JavaScript", "-e", macIcons, "--", dir, ...names] : ["-NoProfile", "-NonInteractive", "-Command", windowsIcons];
    const output = await new Promise<string>(resolve => {
      execFileResolved(mac ? "/usr/bin/osascript" : "powershell.exe", args, {
        timeout: 8000, windowsHide: true, env: { ...process.env, HERDR_ICON_DIR: dir, HERDR_ICON_NAMES: JSON.stringify(names) },
      }, (err, stdout) => resolve(err ? "" : stdout));
    });
    for (const i of output.match(/\d+/g) ?? []) {
      const name = names[Number(i)];
      if (name) paths[name] = join(dir, name + ".png");
    }
  }
  return paths;
}
