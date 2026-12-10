/**
 * Calls to the app's small local server (server/api.ts): only its config. Fails closed: if the
 * config can't be read, or isn't what the server sends, this throws, and the app contacts no
 * relay at all (it never falls back to built-in relays: the server says which to use).
 */
import { CLIENT_HEADER, MAX_RELAYS, type ServerConfig } from '../../shared/api.ts';
import { relayAllowed } from './nostr/reader.ts';

export class ConfigError extends Error {}

/** The config as the server sends it, or a ConfigError: every relay wss://, at least one, no more than MAX_RELAYS. */
export function parseConfig(body: unknown): ServerConfig {
  const b = body as Partial<ServerConfig> | null;
  if (!b || typeof b !== 'object' || !Array.isArray(b.relays)) throw new ConfigError('No relays in the config');
  const relays = b.relays;
  if (!relays.length || relays.length > MAX_RELAYS || !relays.every((r) => typeof r === 'string' && relayAllowed(r))) throw new ConfigError('The config’s relays are not usable');
  return { relays: [...new Set(relays as string[])], version: typeof b.version === 'string' ? b.version.slice(0, 40) : '' };
}

export async function fetchConfig(): Promise<ServerConfig> {
  const res = await fetch('/api/config', { headers: { [CLIENT_HEADER]: '1' } });
  if (!res.ok) throw new ConfigError(`The server answered ${res.status}`);
  return parseConfig(await res.json());
}
