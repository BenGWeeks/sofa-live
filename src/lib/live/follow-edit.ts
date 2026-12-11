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
 * - The newest list this TV has ever seen (its high-water mark) is kept per person: a list
 *   older than that is never the base, so a relay that missed the last change can't undo it.
 * - One change at a time per person, across this TV's windows (a lock in storage, with expiry).
 */
import type { Event, EventTemplate } from 'nostr-tools/pure';
import { v2 as nip44 } from 'nostr-tools/nip44';
import { normalizeURL } from 'nostr-tools/utils';
import { MAX_MESSAGE_CHARS, relayAllowed } from '../nostr/reader.ts';

export const FOLLOW_LIST_KIND = 3;
/** NIP-65: the person's own relays, and which they write to. */
export const RELAY_LIST_KIND = 10002;
const HEX64 = /^[0-9a-f]{64}$/i;

export type FollowAction = 'follow' | 'unfollow';

/** Reading a follow list in full: one message up to ~2 MB, and as many tags as that can hold. */
export const FOLLOW_READ = { maxMessageChars: 2_000_000, maxTags: 30_000, maxEventsPerRelay: 8, maxChars: 8_500_000 } as const;
/** The most of the person's write relays used (theirs are untrusted input like any other). */
export const MAX_WRITE_RELAYS = 8;

/** Is `a` newer than `b` (created_at, then the lower id)? */
export function isNewerList(a: Pick<Event, 'created_at' | 'id'>, b: Pick<Event, 'created_at' | 'id'>): boolean {
  return a.created_at > b.created_at || (a.created_at === b.created_at && a.id < b.id);
}

const newestFirst = (a: Event, b: Event): number => (isNewerList(a, b) ? -1 : isNewerList(b, a) ? 1 : 0);

/** The person's newest signed follow list among `events`, or null if there is none. */
export function newestFollowList(events: Event[], user: string, verify: (e: Event) => boolean): Event | null {
  const lists = events
    .filter((e) => e.kind === FOLLOW_LIST_KIND && e.pubkey === user && typeof e.created_at === 'number' && Array.isArray(e.tags) && typeof e.content === 'string')
    .sort(newestFirst);
  for (const e of lists) if (verify(e)) return e;
  return null;
}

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

/** The relays the person writes to (NIP-65), from their newest signed relay list: wss only, a few. */
export function writeRelays(events: Event[], user: string, verify: (e: Event) => boolean): string[] {
  const list = events.filter((e) => e.kind === RELAY_LIST_KIND && e.pubkey === user).sort(newestFirst).find((e) => verify(e));
  if (!list) return [];
  const writes = list.tags.filter((t) => t[0] === 'r' && typeof t[1] === 'string' && (t[2] === undefined || t[2] === 'write')).map((t) => t[1]!);
  return uniqueRelays(writes).slice(0, MAX_WRITE_RELAYS);
}

/** NIP-44's largest message (in bytes), as signers implement it. */
export const NIP44_MAX_BYTES = 65_535;
const utf8 = (s: string): number => new TextEncoder().encode(s).length;
/** An encrypted NIP-46 message's content: base64 of version, nonce, length, padded text and MAC. */
const encryptedChars = (bytes: number): number => 4 * Math.ceil((1 + 32 + 2 + nip44.utils.calcPaddedLen(bytes) + 32) / 3);
/** A kind 24133 event around that content, inside a relay's ["EVENT", sub, …] message (generous). */
const WRAPPING_CHARS = 600;

/**
 * Would asking the phone to sign this, and its answer, fit what NIP-46 and this TV's signing
 * connection take? The request and the answer must each be within NIP-44's limit, and the answer,
 * as the relay sends it, within the most one message may be (MAX_MESSAGE_CHARS). Checked before
 * the phone is asked, so a list too big to sign is refused plainly.
 */
export function fitsPhoneSigning(template: EventTemplate, pubkey: string): boolean {
  const id = 'x'.repeat(64);
  const request = JSON.stringify({ id, method: 'sign_event', params: [JSON.stringify({ ...template, pubkey })] });
  const signed = { ...template, pubkey, id: '0'.repeat(64), sig: '0'.repeat(128) };
  const answer = JSON.stringify({ id, result: JSON.stringify(signed) });
  const answerBytes = utf8(answer), requestBytes = utf8(request);
  if (requestBytes > NIP44_MAX_BYTES || answerBytes > NIP44_MAX_BYTES) return false;
  return encryptedChars(answerBytes) + WRAPPING_CHARS <= MAX_MESSAGE_CHARS;
}

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
export interface ListMark { at: number; id: string }

/** Where the newest follow list seen for `pubkey` is kept. */
export const followMarkKey = (pubkey: string): string => `sofa-live:follow-seen:${pubkey}`;
/** Where the lock on changing `pubkey`'s follow list is kept. */
export const followLockKey = (pubkey: string): string => `sofa-live:follow-lock:${pubkey}`;

export function loadMark(storage: Store, pubkey: string): ListMark | null {
  try {
    const v = JSON.parse(storage.getItem(followMarkKey(pubkey)) ?? 'null') as ListMark | null;
    return v && Number.isSafeInteger(v.at) && typeof v.id === 'string' && /^[0-9a-f]{64}$/.test(v.id) ? { at: v.at, id: v.id } : null;
  } catch { return null; }
}

/** Raise the mark to `list` if it is newer than the one kept. */
export function raiseMark(storage: Store, pubkey: string, list: Pick<Event, 'created_at' | 'id'>): void {
  const mark = loadMark(storage, pubkey);
  if (mark && !isNewerList(list, { created_at: mark.at, id: mark.id })) return;
  try { storage.setItem(followMarkKey(pubkey), JSON.stringify({ at: list.created_at, id: list.id })); } catch { /* kept next time */ }
}

/** Is `list` older than the newest this TV has seen? */
export function olderThanMark(storage: Store, pubkey: string, list: Pick<Event, 'created_at' | 'id'>): boolean {
  const mark = loadMark(storage, pubkey);
  return !!mark && isNewerList({ created_at: mark.at, id: mark.id }, list);
}

/** How long a lock lasts (s): the phone's time limit, the reads and the send, with room to spare. */
export const LOCK_S = 180;

/**
 * Take the lock for `pubkey` as `owner`: false if another (window) holds it and it hasn't expired,
 * or storage won't keep it. Read back after writing, so two windows can't both think they have it.
 */
export function takeLock(storage: Store, pubkey: string, owner: string, now: number): boolean {
  const key = followLockKey(pubkey);
  const held = (): { owner?: string; until?: number } | null => {
    try { return JSON.parse(storage.getItem(key) ?? 'null') as { owner?: string; until?: number } | null; } catch { return null; }
  };
  const current = held();
  if (current && current.owner !== owner && typeof current.until === 'number' && current.until > now) return false;
  try { storage.setItem(key, JSON.stringify({ owner, until: now + LOCK_S })); } catch { return false; }
  return held()?.owner === owner;
}

/** Let go of the lock, if it is still `owner`'s. */
export function dropLock(storage: Store, pubkey: string, owner: string): void {
  try {
    const v = JSON.parse(storage.getItem(followLockKey(pubkey)) ?? 'null') as { owner?: string } | null;
    if (v?.owner === owner) storage.removeItem(followLockKey(pubkey));
  } catch { /* it expires by itself */ }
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
