export function privateLink(text) {
  const input = text.trim();
  const match = /^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){2}ts\.net(?::([1-9]\d{0,4}))?\/?$/i.exec(input);
  if (match && (!match[1] || Number(match[1]) <= 65535)) return new URL(input).href;
  const phone = /^http:\/\/100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.(\d{1,3})\.(\d{1,3}):4891\/?$/i.exec(input);
  if (!phone || Number(phone[2]) > 255 || Number(phone[3]) > 255) return null;
  return new URL(input).href;
}

export function serveLink(config, port) {
  for (const [host, site] of Object.entries(config.Web || {})) {
    const link = privateLink(`https://${host}`);
    if (!link || !config.TCP?.[new URL(link).port || '443']?.HTTPS || config.AllowFunnel?.[host]) continue;
    const proxy = site.Handlers?.['/']?.Proxy?.replace(/\/$/, '');
    if (proxy === `http://127.0.0.1:${port}`) return link;
  }
  return null;
}
