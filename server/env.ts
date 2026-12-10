/** Settings from the environment and the project's gitignored .env file. Nothing secret is needed. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_RELAYS, MAX_RELAYS } from '../shared/api.ts';

/** Parse a .env file: KEY=value lines, # comments, optional quotes. No interpolation. */
export function parseDotEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    if (!/^[A-Z_][A-Z0-9_]*$/i.test(key)) continue;
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    out[key] = value;
  }
  return out;
}

export interface Env {
  port: number;
  relays: string[];
}

export const DEFAULT_PORT = 5178;

export class EnvError extends Error {}

/**
 * wss:// relay addresses only, no credentials, without repeats, at most MAX_RELAYS. Not set at
 * all: the built-in public relays. Set, but blank or with no usable relay in it: refused (the
 * server won't start), never quietly swapped for the public ones the owner didn't choose.
 */
export function parseRelays(value: string | undefined): string[] {
  if (value === undefined) return [...DEFAULT_RELAYS];
  if (!value.trim()) throw new EnvError('NOSTR_RELAYS is set but blank: give wss:// relays, or remove the line to use the public ones');
  const list = value.split(',').map((s) => s.trim()).filter((r) => {
    try { const u = new URL(r); return u.protocol === 'wss:' && !u.username && !u.password; } catch { return false; }
  });
  const unique = [...new Set(list)].slice(0, MAX_RELAYS);
  if (!unique.length) throw new EnvError('NOSTR_RELAYS has no usable relay (wss:// addresses, comma-separated)');
  return unique;
}

export function loadEnv(projectDir: string, base: Record<string, string | undefined> = process.env): Env {
  let file: Record<string, string> = {};
  try {
    file = parseDotEnv(readFileSync(join(projectDir, '.env'), 'utf8'));
  } catch (e) {
    // No .env is fine; one that is there but can't be read is not (it may name private relays).
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw new EnvError(`Can't read .env: ${(e as Error).message}`);
  }
  // Real environment variables win over the file.
  const get = (key: string): string | undefined => {
    const v = base[key] ?? file[key];
    return v && v.trim() ? v.trim() : undefined;
  };
  const port = Number(get('PORT') ?? DEFAULT_PORT);
  return {
    port: Number.isInteger(port) && port > 0 && port < 65536 ? port : DEFAULT_PORT,
    // Set (even blank) is not the same as not set.
    relays: parseRelays(base.NOSTR_RELAYS ?? file.NOSTR_RELAYS),
  };
}
