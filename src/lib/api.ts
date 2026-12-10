/** Calls to the app's small local server (server/api.ts): only its config. */
import { CLIENT_HEADER, DEFAULT_RELAYS, type ServerConfig } from '../../shared/api.ts';

export async function fetchConfig(): Promise<ServerConfig> {
  try {
    const res = await fetch('/api/config', { headers: { [CLIENT_HEADER]: '1' } });
    if (!res.ok) throw new Error(String(res.status));
    const body = (await res.json()) as Partial<ServerConfig>;
    const relays = Array.isArray(body.relays) ? body.relays.filter((r): r is string => typeof r === 'string' && r.startsWith('wss://')) : [];
    return { relays: relays.length ? relays : [...DEFAULT_RELAYS], version: typeof body.version === 'string' ? body.version : '' };
  } catch {
    // The page without its server (a file preview): the defaults.
    return { relays: [...DEFAULT_RELAYS], version: '' };
  }
}
