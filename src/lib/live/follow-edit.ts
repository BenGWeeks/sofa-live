/**
 * Follow and Unfollow (FOLLOWING): one change to the person's own follow list (kind 3, NIP-02),
 * made to the newest list the relays hold, with everything else in it kept exactly as it was.
 *
 * - The newest list: by created_at, then the lower id (NIP-01's rule for replaceable events),
 *   theirs, with a good signature. None found: nothing is changed (never a list from nothing).
 * - One change: a `p` tag added at the end (Follow), or the `p` tags for that key taken out
 *   (Unfollow). Every other tag stays as it was, in order (other `p` tags with their relay hints
 *   and petnames, `t`, `a`, unknown ones), and the content too (some clients keep relays there).
 *   Following someone already followed, or unfollowing someone not followed: no change at all.
 * - created_at after the list it replaces, even if this TV's clock is behind.
 */
import type { Event, EventTemplate } from 'nostr-tools/pure';

export const FOLLOW_LIST_KIND = 3;
const HEX64 = /^[0-9a-f]{64}$/;

export type FollowAction = 'follow' | 'unfollow';

/** The person's newest signed follow list among `events`, or null if there is none. */
export function newestFollowList(events: Event[], user: string, verify: (e: Event) => boolean): Event | null {
  const lists = events
    .filter((e) => e.kind === FOLLOW_LIST_KIND && e.pubkey === user && typeof e.created_at === 'number' && Array.isArray(e.tags) && typeof e.content === 'string')
    .sort((a, b) => b.created_at - a.created_at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const e of lists) if (verify(e)) return e;
  return null;
}

/** Does this list follow `pubkey`? */
export const followsIn = (list: Pick<Event, 'tags'>, pubkey: string): boolean => list.tags.some((t) => t[0] === 'p' && t[1] === pubkey);

/**
 * The list's tags with the one change made, or null if there is nothing to change (already
 * following, or not following). The tags kept are the very same arrays, in the same order.
 */
export function changedTags(list: Pick<Event, 'tags'>, pubkey: string, action: FollowAction): string[][] | null {
  if (!HEX64.test(pubkey)) throw new Error('Not a public key');
  const following = followsIn(list, pubkey);
  if (action === 'follow') return following ? null : [...list.tags, ['p', pubkey]];
  return following ? list.tags.filter((t) => !(t[0] === 'p' && t[1] === pubkey)) : null;
}

/** The new list to sign: the change, the same content, and dated after the list it replaces. */
export function followListTemplate(list: Pick<Event, 'created_at' | 'content'>, tags: string[][], now: number): EventTemplate {
  return { kind: FOLLOW_LIST_KIND, created_at: Math.max(now, list.created_at + 1), tags, content: list.content };
}
