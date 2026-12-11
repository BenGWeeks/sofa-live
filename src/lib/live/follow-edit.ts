/**
 * Follow and Unfollow (FOLLOWING): one change to the person's own follow list (kind 3, NIP-02),
 * made to the newest list the relays hold, with everything else in it kept exactly as it was.
 * The pieces here are plain functions; LiveApp.prepareFollow and commitFollow use them.
 *
 * - The newest list: by created_at, then the lower id (NIP-01's rule for replaceable events),
 *   theirs, with a good signature. None found: nothing is changed (never a list from nothing).
 * - One change: a `p` tag added at the end (Follow), or the `p` tags for that key taken out
 *   (Unfollow; a list naming someone twice loses both, the one exception to "one tag").
 *   Every other tag stays as it was, in order (other `p` tags with their relay hints and
 *   petnames, `t`, `a`, unknown ones), and the content too (some clients keep relays there).
 *   Keys are compared without regard to case. Following someone already followed, or
 *   unfollowing someone not followed: no change at all.
 * - created_at after the list it replaces, even if this TV's clock is behind.
 * - The newest list this TV has ever seen (its high-water mark) is kept per person, and so is
 *   the newest relay list (NIP-65): an older one is never built on, so a relay that missed the
 *   last change can't undo it. The last list this TV sent is kept too (pending), so a change
 *   whose delivery is uncertain is built on, not lost.
 * - Lists are taken by their signature and date alone, whatever the date (the same rule for the
 *   follows row and for a change).
 */
import type { Event, EventTemplate } from 'nostr-tools/pure';
import { normalizeURL } from 'nostr-tools/utils';
import { isPublicHost } from '../../../shared/hosts.ts';
import { relayAllowed } from '../nostr/reader.ts';

export const FOLLOW_LIST_KIND = 3;
/** NIP-65: the person's own relays, and which they write to. */
export const RELAY_LIST_KIND = 10002;
const HEX64 = /^[0-9a-f]{64}$/i;

export type FollowAction = 'follow' | 'unfollow';

/** Reading a follow (or relay) list in full: one message up to ~2 MB, and as many tags as that can hold. */
export const FOLLOW_READ = { maxMessageChars: 2_000_000, maxTags: 30_000, maxEventsPerRelay: 8, maxChars: 8_500_000 } as const;
/** The most write relays a relay list may name: more, and nothing is changed (none is left out). */
export const MAX_WRITE_RELAYS = 20;

/** Is `a` newer than `b` (created_at, then the lower id)? */
export function isNewerList(a: Pick<Event, 'created_at' | 'id'>, b: Pick<Event, 'created_at' | 'id'>): boolean {
  return a.created_at > b.created_at || (a.created_at === b.created_at && a.id < b.id);
}

const newestFirst = (a: Event, b: Event): number => (isNewerList(a, b) ? -1 : isNewerList(b, a) ? 1 : 0);

/** The person's newest signed event of `kind` among `events`, or null if there is none. */
export function newestSigned(events: Event[], kind: number, user: string, verify: (e: Event) => boolean): Event | null {
  const lists = events
    .filter((e) => e.kind === kind && e.pubkey === user && typeof e.created_at === 'number' && Array.isArray(e.tags) && typeof e.content === 'string')
    .sort(newestFirst);
  for (const e of lists) if (verify(e)) return e;
  return null;
}

/** The person's newest signed follow list among `events`, or null if there is none. */
export const newestFollowList = (events: Event[], user: string, verify: (e: Event) => boolean): Event | null => newestSigned(events, FOLLOW_LIST_KIND, user, verify);

const sameKey = (tag: string[], pubkey: string): boolean => tag[0] === 'p' && typeof tag[1] === 'string' && tag[1].toLowerCase() === pubkey.toLowerCase();

/** Does this list follow `pubkey` (whatever the case of its hex)? */
export const followsIn = (list: Pick<Event, 'tags'>, pubkey: string): boolean => list.tags.some((t) => sameKey(t, pubkey));

/** How many people a list follows (distinct keys). */
export const followCount = (list: Pick<Event, 'tags'>): number =>
  new Set(list.tags.filter((t) => t[0] === 'p' && HEX64.test(t[1] ?? '')).map((t) => t[1]!.toLowerCase())).size;

/**
 * The list's tags with the one change made, or null if there is nothing to change (already
 * following, or not following). The tags kept are the very same arrays, in the same order.
 */
export function changedTags(list: Pick<Event, 'tags'>, pubkey: string, action: FollowAction): string[][] | null {
  if (!/^[0-9a-f]{64}$/.test(pubkey)) throw new Error('Not a public key');
  const following = followsIn(list, pubkey);
  if (action === 'follow') return following ? null : [...list.tags, ['p', pubkey]];
  return following ? list.tags.filter((t) => !sameKey(t, pubkey)) : null;
}

/** The new list to sign: the change, the same content, and dated after the list it replaces. */
export function followListTemplate(list: Pick<Event, 'created_at' | 'content'>, tags: string[][], now: number): EventTemplate {
  return { kind: FOLLOW_LIST_KIND, created_at: Math.max(now, list.created_at + 1), tags, content: list.content };
}

/** The relays, once each (by their normal form), wss only. */
export function uniqueRelays(...lists: string[][]): string[] {
  const out = new Map<string, string>();
  for (const r of lists.flat()) {
    if (!relayAllowed(r)) continue;
    try { const n = normalizeURL(r); if (!out.has(n)) out.set(n, r); } catch { /* not a URL */ }
  }
  return [...out.values()];
}

const publicRelay = (r: string): boolean => { try { return isPublicHost(new URL(r).hostname); } catch { return false; } };

/**
 * The relays a (checked) relay list says the person writes to (NIP-65): write or unmarked,
 * `wss://` on a public host only (never this TV's own network), once each. null if it names more
 * than MAX_WRITE_RELAYS: none may be left out.
 */
export function writeRelays(list: Pick<Event, 'tags'> | null): string[] | null {
  if (!list) return [];
  const writes = list.tags.filter((t) => t[0] === 'r' && typeof t[1] === 'string' && (t[2] === undefined || t[2] === 'write')).map((t) => t[1]!);
  const relays = uniqueRelays(writes).filter(publicRelay);
  return relays.length > MAX_WRITE_RELAYS ? null : relays;
}

/** Does `a` hold every relay in `b` (by their normal form)? */
export function coversRelays(a: string[], b: string[]): boolean {
  const have = new Set(a.map((r) => normalizeURL(r)));
  return b.every((r) => have.has(normalizeURL(r)));
}

const utf8 = (s: string): number => new TextEncoder().encode(s).length;

/**
 * The most bytes a request to the phone, or its answer, may be: NIP-44 carries 65,535, and this
 * leaves room for what a signer adds (about 770 people, about 580 with relay hints).
 * Whether the relays between take an event that big is up to them.
 */
export const SIGN_MAX_BYTES = 60_000;

/**
 * Would asking the phone to sign this, and its answer, fit (SIGN_MAX_BYTES)? The signing
 * connection takes any answer up to NIP-44's limit (PHONE_MESSAGE_CHARS is worked out from it).
 * Checked before the confirmation and again before the phone is asked, so a list too big to
 * sign is refused plainly.
 */
export function fitsPhoneSigning(template: EventTemplate, pubkey: string): boolean {
  const id = 'x'.repeat(64);
  const request = JSON.stringify({ id, method: 'sign_event', params: [JSON.stringify({ ...template, pubkey })] });
  const signed = { ...template, pubkey, id: '0'.repeat(64), sig: '0'.repeat(128) };
  const answer = JSON.stringify({ id, result: JSON.stringify(signed) });
  return utf8(request) <= SIGN_MAX_BYTES && utf8(answer) <= SIGN_MAX_BYTES;
}

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
export interface ListMark { at: number; id: string }

/** Where the newest list of `kind` (3 or 10002) seen for `pubkey` is kept. */
export const markKey = (kind: number, pubkey: string): string => (kind === FOLLOW_LIST_KIND ? 'sofa-live:follow-seen:' : 'sofa-live:relays-seen:') + pubkey;
/** The follow list's mark (another window's change shows here). */
export const followMarkKey = (pubkey: string): string => markKey(FOLLOW_LIST_KIND, pubkey);
/** Where the last follow list this TV sent is kept, until it is known to be superseded. */
export const pendingKey = (pubkey: string): string => `sofa-live:follow-sent:${pubkey}`;

export function loadMark(storage: Store, kind: number, pubkey: string): ListMark | null {
  try {
    const v = JSON.parse(storage.getItem(markKey(kind, pubkey)) ?? 'null') as ListMark | null;
    return v && Number.isSafeInteger(v.at) && typeof v.id === 'string' && /^[0-9a-f]{64}$/.test(v.id) ? { at: v.at, id: v.id } : null;
  } catch { return null; }
}

/**
 * Keep the newer of the mark and `list` as the mark, and check it was kept (read back): false if
 * storage won't keep it. Nothing to keep (no list and no mark) is true.
 */
export function keepMark(storage: Store, kind: number, pubkey: string, list: Pick<Event, 'created_at' | 'id'> | null): boolean {
  const mark = loadMark(storage, kind, pubkey);
  const keep = list && (!mark || isNewerList(list, { created_at: mark.at, id: mark.id })) ? { at: list.created_at, id: list.id } : mark;
  if (!keep) return true;
  try { storage.setItem(markKey(kind, pubkey), JSON.stringify(keep)); } catch { return false; }
  const back = loadMark(storage, kind, pubkey);
  return back?.id === keep.id && back.at === keep.at;
}

/** Is `list` older than the newest of its kind this TV has seen (no list at all, with a mark, is)? */
export function olderThanMark(storage: Store, kind: number, pubkey: string, list: Pick<Event, 'created_at' | 'id'> | null): boolean {
  const mark = loadMark(storage, kind, pubkey);
  if (!mark) return false;
  return !list || isNewerList({ created_at: mark.at, id: mark.id }, list);
}

/** The last follow list this TV sent for `pubkey`, if it is still theirs and signed. */
export function loadPending(storage: Store, pubkey: string, verify: (e: Event) => boolean): Event | null {
  try {
    const e = JSON.parse(storage.getItem(pendingKey(pubkey)) ?? 'null') as Event | null;
    return e && newestFollowList([e], pubkey, verify);
  } catch { return null; }
}

/**
 * A list this TV sent (OK or not): kept as the mark and as pending, so the next change builds on
 * it (or, if storage won't keep it, is refused). False if storage won't keep it.
 */
export function rememberSent(storage: Store, pubkey: string, event: Event): boolean {
  try { storage.setItem(pendingKey(pubkey), JSON.stringify(event)); } catch { return false; }
  return keepMark(storage, FOLLOW_LIST_KIND, pubkey, event);
}

/** "3 days ago" and the like, for when a list was last changed. */
export function listAge(at: number, now: number): string {
  const s = Math.max(0, now - at);
  const say = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'} ago`;
  if (s < 60) return 'just now';
  if (s < 3600) return say(Math.floor(s / 60), 'minute');
  if (s < 86_400) return say(Math.floor(s / 3600), 'hour');
  if (s < 60 * 86_400) return say(Math.floor(s / 86_400), 'day');
  if (s < 730 * 86_400) return say(Math.floor(s / (30 * 86_400)), 'month');
  return say(Math.floor(s / (365 * 86_400)), 'year');
}
