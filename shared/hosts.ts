/** Which hosts are public: shared by the page and the server. No secrets, no zap strings (the locked build has this). */
/** A host that is somebody's own network (or a name that spells out any address): never named. */
export function isPublicHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/\.$/, '');
  if (!h.includes('.') || h.startsWith('[') || /^[\d.]+$/.test(h) || /^0x/.test(h)) return false;
  if (/(^|\.)((nip|sslip|xip)\.io|(localtest|lvh)\.me|localhost)$/.test(h)) return false;
  return !/\.(local|localhost|lan|home|internal|intranet|private|corp|arpa|test|invalid|onion|example)$/.test(h);
}

/**
 * A relay a zap request may name for its receipt: `wss://host[:port]` on a public host, nothing
 * else (no path, query, fragment or credentials, which could carry a private relay's token).
 * Its plain form, or null.
 */
export function receiptRelay(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 300) return null;
  try {
    const u = new URL(value.trim());
    if (u.protocol !== 'wss:' || u.username || u.password || u.search || u.hash || (u.pathname !== '/' && u.pathname !== '')) return null;
    if (!isPublicHost(u.hostname)) return null;
    return `wss://${u.host}`;
  } catch {
    return null;
  }
}
