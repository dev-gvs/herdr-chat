type RecordLike = Record<string, any>;
export type ToolArt = { logo?: string; dark?: string; page?: string; app?: string; kind?: "browser" | "computer" };

function logo(value: unknown) {
  if (typeof value === "string" && value.length < 65536 && /^data:image\/(?:png|gif|jpeg|webp|svg\+xml);/i.test(value)) return value;
  return web(value)?.href;
}

function web(value: unknown): URL | undefined {
  if (typeof value !== "string" || value.length > 2048) return;
  try {
    const u = new URL(value);
    if (!/^https?:$/.test(u.protocol) || u.username || u.password) return;
    if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(u.hostname) || /\.(local|internal|localhost|test|invalid|example|lan|home|arpa)$/.test(u.hostname)) return;
    return u;
  } catch { return; }
}

const knownServices = new Map([
  ["github", "github.com"], ["gitlab", "gitlab.com"], ["slack", "slack.com"], ["notion", "notion.so"],
  ["figma", "figma.com"], ["context7", "context7.com"], ["linear", "linear.app"], ["jira", "atlassian.com"],
]);

export function iconSources(art: ToolArt | undefined, detail: import("./timeline.ts").ToolDetail, dark: boolean) {
  const server = detail.type === "generic" && detail.server?.toLowerCase().replace(/^chatgpt_apps[_-]/, "");
  const service = server && knownServices.get(server);
  const page = web(art?.page ?? (detail.type === "web" ? detail.url : service ? "https://" + service : undefined));
  const github = page?.hostname === "github.com" && `https://github.githubassets.com/favicons/favicon${dark ? "-dark" : ""}.svg`;
  return [
    dark && art?.dark, dark && art?.page && github, art?.logo, github,
    page && page.origin + "/favicon.ico",
    page && `https://www.google.com/s2/favicons?domain=${page.hostname}&sz=32`,
  ];
}

export function toolArt(item: RecordLike): { art?: ToolArt } {
  const meta = item.result?._meta ?? item.rawOutput?._meta ?? item._meta;
  const surface = meta?.["codex/toolSurface"];
  const art: ToolArt = {};
  if (surface?.kind === "browserUse") {
    art.kind = "browser";
    const tabs = Array.isArray(surface.openTabs) ? surface.openTabs.slice(-100).reverse() : [];
    const page = [surface.screenshot, meta.browser_use, ...tabs].find(p => web(p?.pageUrl ?? p?.url));
    const site = web(page?.pageUrl ?? page?.url);
    if (site) art.page = site.origin;
    art.logo = logo(page?.faviconUrl ?? page?.favIconUrl);
    art.dark = logo(page?.faviconUrlDark ?? page?.favIconUrlDark);
  } else {
    if (surface?.kind === "computerUse") art.kind = "computer";
    const app = surface?.app?.appId ?? surface?.app?.displayName;
    if (typeof app === "string" && /^[\w][\w. -]{0,79}$/.test(app)) art.app = app;
    for (const src of [surface, meta?.source, item.appContext, item]) {
      const url = logo(src?.logoUrl ?? src?.iconUrl);
      if (!url) continue;
      art.logo = url;
      art.dark = logo(src.logoUrlDark ?? src.logoDarkUrl ?? src.iconUrlDark);
      break;
    }
  }
  return Object.keys(art).length ? { art } : {};
}
