/**
 * The signed-in person's follow list (kind 3, NIP-02): read-only, to put streams from people they
 * follow first. Only their own newest list with a good signature counts.
 */
import type { Filter } from 'nostr-tools/filter';
import type { Event } from 'nostr-tools/pure';

/** The most follows read from one list. */
export const MAX_FOLLOWS = 10_000;
const HEX64 = /^[0-9a-f]{64}$/i;

export const followFilter = (pubkey: string): Filter[] => [{ kinds: [3], authors: [pubkey], limit: 2 }];

/** The keys `user` follows, from their newest signed list; null if there is none. */
export function parseFollows(events: Event[], user: string, _now: number, verify: (e: Event) => boolean): Set<string> | null {
  // One rule with Follow's: the newest signed list, whatever its date (created_at, then the lower id).
  const lists = events.filter((e) => e.kind === 3 && e.pubkey === user).sort((a, b) => b.created_at - a.created_at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const e of lists) {
    if (!verify(e)) continue;
    return followsOf(e);
  }
  return null;
}

/** The keys a (checked) follow list follows. */
export function followsOf(list: Pick<Event, 'tags'>): Set<string> {
  const follows = new Set<string>();
  for (const t of list.tags) {
    if (t[0] === 'p' && HEX64.test(t[1] ?? '')) follows.add(t[1]!.toLowerCase());
    if (follows.size >= MAX_FOLLOWS) break;
  }
  return follows;
}
