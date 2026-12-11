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
 * - The newest list this TV has ever been sent (its high-water mark, the evidence) is kept per
 *   person, and so is the newest relay list (NIP-65): only ever raised, never lowered, and an
 *   older one is never built on, so a relay that missed the last change can't undo it. A mark
 *   not seen again for 30 days lapses (a list the relays have all lost can't block Follow for
 *   ever). The list this TV signed is kept too (pending), before it is sent, so a change whose
 *   delivery is uncertain is built on (or sent again), not lost.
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

/** A relay this TV will use: `wss://` on a public host (no IP address, no local name), no credentials. */
export function usableRelay(r: string): boolean {
  try { const u = new URL(r); return u.protocol === 'wss:' && !u.username && !u.password && isPublicHost(u.hostname); } catch { return false; }
}

export interface WriteRelays {
  /** Each relay the list says the person writes to, once. */
  relays: string[];
  /** The first one this TV won't use (ws://, an IP address, a local name, credentials, not a URL): then none are. */
  refused: string | null;
  /** It names more than MAX_WRITE_RELAYS. */
  tooMany: boolean;
}

/**
 * The relays a (checked) relay list says the person writes to (NIP-65): write or unmarked, once
 * each. None may be left out: one this TV won't use, or more than MAX_WRITE_RELAYS, and the
 * caller refuses.
 */
export function writeRelays(list: Pick<Event, 'tags'> | null): WriteRelays {
  const out = new Map<string, string>();
  for (const t of list?.tags ?? []) {
    if (t[0] !== 'r' || typeof t[1] !== 'string' || (t[2] !== undefined && t[2] !== 'write')) continue;
    const r = t[1].trim();
    if (!usableRelay(r)) return { relays: [], refused: r, tooMany: false };
    const n = normalizeURL(r);
    if (!out.has(n)) out.set(n, r);
  }
  return out.size > MAX_WRITE_RELAYS ? { relays: [], refused: null, tooMany: true } : { relays: [...out.values()], refused: null, tooMany: false };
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
/** A mark: the newest list of a kind seen (its date and id), and when this TV last saw it. */
export interface ListMark { at: number; id: string; seen: number }
/** A mark not seen again for this long lapses (s): see recovering from a stranded mark in the README. */
export const MARK_LAPSES_S = 30 * 86_400;

/** Where the newest list of `kind` (3 or 10002) seen for `pubkey` is kept. */
export const markKey = (kind: number, pubkey: string): string => (kind === FOLLOW_LIST_KIND ? 'sofa-live:follow-seen:' : 'sofa-live:relays-seen:') + pubkey;
/** The follow list's mark (another window's change shows here). */
export const followMarkKey = (pubkey: string): string => markKey(FOLLOW_LIST_KIND, pubkey);
/** Where the follow list this TV signed is kept, from before it is sent. */
export const pendingKey = (pubkey: string): string => `sofa-live:follow-sent:${pubkey}`;

/** The mark, unless it has lapsed by `now`. */
export function loadMark(storage: Store, kind: number, pubkey: string, now: number): ListMark | null {
  try {
    const v = JSON.parse(storage.getItem(markKey(kind, pubkey)) ?? 'null') as ListMark | null;
    if (!v || !Number.isSafeInteger(v.at) || typeof v.id !== 'string' || !/^[0-9a-f]{64}$/.test(v.id) || !Number.isSafeInteger(v.seen)) return null;
    return v.seen + MARK_LAPSES_S < now ? null : { at: v.at, id: v.id, seen: v.seen };
  } catch { return null; }
}

const asList = (m: ListMark): Pick<Event, 'created_at' | 'id'> => ({ created_at: m.at, id: m.id });

/**
 * Record `list` (a checked list of `kind` this TV was sent): the mark becomes the newer of the two
 * (seen again: its time is renewed), never lower, in one synchronous step, then read back. False
 * if storage won't keep it. Run it under the mark's lock (FollowEditor.record) so windows don't
 * interleave.
 */
export function keepMark(storage: Store, kind: number, pubkey: string, list: Pick<Event, 'created_at' | 'id'> | null, now: number): boolean {
  if (!list) return true;
  const mark = loadMark(storage, kind, pubkey, now);
  if (mark && mark.id !== list.id && !isNewerList(list, asList(mark))) return true; // older: the mark stays as it is
  const keep: ListMark = { at: list.created_at, id: list.id, seen: now };
  try { storage.setItem(markKey(kind, pubkey), JSON.stringify(keep)); } catch { return false; }
  const back = loadMark(storage, kind, pubkey, now);
  return !!back && (back.id === keep.id || isNewerList(asList(back), list));
}

/** Is `list` older than the newest of its kind this TV has seen (no list at all, with a mark, is)? */
export function olderThanMark(storage: Store, kind: number, pubkey: string, list: Pick<Event, 'created_at' | 'id'> | null, now: number): boolean {
  const mark = loadMark(storage, kind, pubkey, now);
  if (!mark) return false;
  return !list || isNewerList(asList(mark), list);
}

/** Is there a mark newer than `base` other than `ours`? (Something changed the list since it was read.) */
export function newerThan(storage: Store, pubkey: string, base: Pick<Event, 'created_at' | 'id'>, ours: string, now: number): boolean {
  const mark = loadMark(storage, FOLLOW_LIST_KIND, pubkey, now);
  return !!mark && mark.id !== ours && isNewerList(asList(mark), base);
}

interface Pending { event: Event; after: { at: number; id: string } }

function readPending(raw: string | null): Pending | null {
  try {
    const p = JSON.parse(raw ?? 'null') as Pending | null;
    return p && typeof p.event === 'object' && p.after && Number.isSafeInteger(p.after.at) && typeof p.after.id === 'string' ? p : null;
  } catch { return null; }
}

/**
 * The follow list this TV signed for `pubkey`, if it is still theirs and signed, and nothing
 * newer than the list it was made from has been seen since (else it would undo that: it is
 * not used).
 */
export function loadPending(storage: Store, pubkey: string, verify: (e: Event) => boolean, now: number): Event | null {
  const p = readPending(storage.getItem(pendingKey(pubkey)));
  if (!p || newerThan(storage, pubkey, { created_at: p.after.at, id: p.after.id }, p.event.id, now)) return null;
  return newestFollowList([p.event], pubkey, verify);
}

/** Keep `event` (made from `after`) as pending, and check it was kept (read back): false if storage won't. */
export function savePending(storage: Store, pubkey: string, event: Event, after: Pick<Event, 'created_at' | 'id'>, verify: (e: Event) => boolean, now: number): boolean {
  try { storage.setItem(pendingKey(pubkey), JSON.stringify({ event, after: { at: after.created_at, id: after.id } })); } catch { return false; }
  return loadPending(storage, pubkey, verify, now)?.id === event.id;
}

/** Forget pending, if it is still `id` (it was refused, or never sent). */
export function dropPending(storage: Store, pubkey: string, id: string): void {
  const p = readPending(storage.getItem(pendingKey(pubkey)));
  if (p?.event?.id === id) { try { storage.removeItem(pendingKey(pubkey)); } catch { /* nothing to forget */ } }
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
