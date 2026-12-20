export function program(command) {
  return String(command ?? "").trim().split(/\s+/).find(word => !/^\w+=/.test(word))?.split(/[\\/]/).pop();
}

export function appName(item) {
  const d = item.detail;
  return item.art?.app || d?.app || d?.server || program(d?.command);
}

const domainIcons = { github: "github.com", gitlab: "gitlab.com", slack: "slack.com", notion: "notion.so", figma: "figma.com" };

export function artwork(item, c) {
  const d = item.detail ?? {};
  const site = /https?:\/\/([\w.-]+)/i.exec(d.url || item.title)?.[1]?.toLowerCase();
  const server = d.server?.toLowerCase();
  const domain = site || (server && (domainIcons[server] || (server.includes(".") ? server : server + ".com")));
  const native = c.desktopIcons?.get(appName(item));
  const logo = item.iconPath || c.siteIcons?.get(domain);
  const path = item.art?.app ? native || logo : logo || native;
  return path && { path, size: path === native ? 20 : 16 };
}
