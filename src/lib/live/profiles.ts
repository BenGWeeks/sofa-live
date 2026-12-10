/**
 * Names and pictures from kind 0 profiles: of stream hosts, chat authors and the signed-in
 * person. Each is the owner's own say-so, so it is cleaned: a short plain name, and a picture
 * only from a public https address. Only the newest profile with a good signature counts.
 */
import type { Filter } from 'nostr-tools/filter';
import type { Event } from 'nostr-tools/pure';
import { lightningAddress } from '../../../shared/zaps.ts';
import { plainName, publicHttpsUrl, shortNpub } from '../nostr/text.ts';

export interface Profile {
  /** display_name, else name; '' if neither. */
  name: string;
  /** Public https only; '' when there is none. */
  picture: string;
  /** Their Lightning address (lud16), for zaps; '' when there is none. */
  lud16: string;
  at: number;
}

/** The longest profile (its content) looked at. */
export const MAX_PROFILE_CHARS = 64_000;
/** Authors asked about in one filter. */
export const AUTHORS_PER_FILTER = 100;

/** A profile from a kind 0 event's content, or null. */
export function parseProfile(event: Event): Profile | null {
  if (event.kind !== 0 || typeof event.content !== 'string' || event.content.length > MAX_PROFILE_CHARS) return null;
  let raw: unknown;
  try { raw = JSON.parse(event.content); } catch { return null; }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const m = raw as Record<string, unknown>;
  return { name: plainName(m.display_name) || plainName(m.displayName) || plainName(m.name), picture: publicHttpsUrl(m.picture), lud16: lightningAddress(m.lud16), at: event.created_at };
}

export function profileFilters(pubkeys: string[]): Filter[] {
  const unique = [...new Set(pubkeys)];
  const filters: Filter[] = [];
  for (let i = 0; i < unique.length; i += AUTHORS_PER_FILTER) {
    const authors = unique.slice(i, i + AUTHORS_PER_FILTER);
    filters.push({ kinds: [0], authors, limit: authors.length * 2 });
  }
  return filters;
}

/**
 * The newest good profile for each of `wanted` among `events`. Events about anyone else, from the
 * future, or with a bad signature are ignored.
 */
export function newestProfiles(events: Event[], wanted: ReadonlySet<string>, now: number, verify: (e: Event) => boolean): Map<string, Profile> {
  const out = new Map<string, Profile>();
  const sorted = events.filter((e) => e.kind === 0 && wanted.has(e.pubkey) && e.created_at <= now + 300).sort((a, b) => b.created_at - a.created_at);
  for (const e of sorted) {
    if (out.has(e.pubkey) || !verify(e)) continue;
    const p = parseProfile(e);
    if (p) out.set(e.pubkey, p);
  }
  return out;
}

/** Their name, else their key, shortened. */
export const displayName = (pubkey: string, profile: Profile | null | undefined): string => profile?.name || shortNpub(pubkey);
