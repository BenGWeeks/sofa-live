/**
 * Live streams from NIP-53 "live event" announcements (kind 30311): the same events that
 * zap.stream and other Nostr live clients show. Pure functions, no I/O: the relays are read in
 * live.svelte.ts.
 *
 * Every event is untrusted. The rules, in order:
 *  1. Kind 30311, with a d tag. One stream is one address (its author's pubkey plus its d tag):
 *     the newest event for an address wins, and only one whose signature is good. Dedupe comes
 *     before the status check, so a newer "ended" replaces an older "live".
 *  2. status = live.
 *  3. Fresh: updated (created_at) in the last 2 hours; or a long-running 24/7 stream (its
 *     `starts` at least 12 hours before that announcement was made: the event's own word, not
 *     the clock moving on) that is still being updated (in the last 24 hours).
 *     Never from the future (beyond a few minutes of clock difference).
 *  4. A `streaming` URL that is https, on a public host, and an HLS playlist (.m3u8).
 *  5. Not marked for adults (a content-warning tag, an nsfw tag, or 🔞 in the title): this is a
 *     family TV. Every tag counts (as many as an event may carry), not only the few shown.
 *     Settings → "Hide adult streams" (on unless switched off) is what decides; when it is off,
 *     such a stream is kept, with `adult` set, and shown with an "18+" tag.
 * One address is one stream: two addresses that give the same playlist are both shown (which
 * arrived first must not decide who the host is, or whose chat it is).
 * What is shown is cut down to plain short text; a picture only from a public https address.
 */
import { schnorr } from '@noble/curves/secp256k1.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { hexToBytes } from '@noble/hashes/utils.js';
import { getEventHash, type Event } from 'nostr-tools/pure';
import { isPublicHost, plainLine, publicHttpsUrl } from '../nostr/text.ts';

export const LIVE_KIND = 30311;
/** Updated within this long: live. */
export const FRESH_S = 2 * 60 * 60;
/** A stream announced at least this long after it started is a long-running (24/7) one... */
export const LONG_RUNNING_S = 12 * 60 * 60;
/** ...and stays listed while it is updated at least this often. */
export const LONG_RUNNING_FRESH_S = 24 * 60 * 60;
/** Clock difference allowed for an event dated in the future. */
export const FUTURE_SLACK_S = 5 * 60;
/** The most streams kept (the most-watched first). */
export const MAX_STREAMS = 80;
/** Topic tags shown on a tile. */
export const SHOWN_TOPICS = 3;
const MAX_TOPICS = 12;
const MAX_TITLE = 90;
const MAX_SUMMARY = 280;
const MAX_D = 200;

export interface LiveStream {
  /** `<pubkey>:<d>`: the stream's identity. */
  key: string;
  /** `30311:<pubkey>:<d>`: what chat messages point at (their `a` tag). */
  address: string;
  /** Who signed the announcement (often a streaming service's key). */
  pubkey: string;
  /** The host: the `p` tag with the Host role, else the author. */
  host: string;
  /**
   * The host is the author, or proved they host it (NIP-53's proof: their signature over the
   * stream's address). Anyone can name anyone as host; only a proved host counts as "someone you
   * follow".
   */
  hostProven: boolean;
  title: string;
  summary: string;
  /** Public https only; '' for none (a generated gradient is shown instead). */
  image: string;
  /** The event's `thumb` (zap.stream's own snapshot), public https only, '' for none: shown if `image` is missing or won't load. */
  thumb: string;
  /** Public https HLS playlist. */
  streamUrl: string;
  /** current_participants, if the event says. */
  viewers: number | null;
  /** Normalised topic tags, for showing (at most 12). */
  topics: string[];
  /** Tagged music or radio (any of its tags, not only those shown). */
  radioTagged: boolean;
  /** `starts`, in seconds, if given. */
  starts: number | null;
  /** The event's created_at: when it was last updated. */
  updatedAt: number;
  /** Marked for adults (markedAdult): left out unless "Hide adult streams" is off, then tagged 18+. */
  adult: boolean;
}

export interface CollectOptions {
  /** Leave out streams marked for adults (the default: Settings → Hide adult streams). */
  hideAdult?: boolean;
}

const HEX64 = /^[0-9a-f]{64}$/;

/** The first value of a tag, or undefined. */
export const tagValue = (event: Pick<Event, 'tags'>, name: string): string | undefined => event.tags.find((t) => t[0] === name && typeof t[1] === 'string')?.[1];

/**
 * The stream's playable address: the first `streaming` tag that is an https HLS playlist on a
 * public host. Other kinds of address (moq://, rtmp://, http://, a page) are left out.
 */
export function streamUrlOf(tags: string[][]): string {
  for (const t of tags) {
    if (t[0] !== 'streaming') continue;
    const url = publicHttpsUrl(t[1]);
    if (url && /\.m3u8$/i.test(new URL(url).pathname)) return url;
  }
  return '';
}

/**
 * Topic tags, made fit to show: lower case, without zap.stream's category prefixes
 * ("internal:music", "igdb:internal:gaming" become "music", "gaming"); anything else with a colon,
 * or that is not a short word (letters, digits, - and _), is left out. No repeats.
 */
export function topicTags(tags: string[][]): string[] {
  const out: string[] = [];
  for (const t of tags) {
    if (t[0] !== 't' || typeof t[1] !== 'string') continue;
    const v = t[1].trim().toLowerCase().replace(/^#/, '').replace(/^(?:igdb:)?internal:/, '');
    if (!/^[\p{L}\p{N}][\p{L}\p{N}_-]{0,23}$/u.test(v) || out.includes(v)) continue;
    out.push(v);
    if (out.length >= MAX_TOPICS) break;
  }
  return out;
}

const ADULT_TOPICS = new Set(['nsfw', 'adult', 'porn', 'xxx', '18plus', '18+', 'onlyfans']);
const RADIO_TOPICS = new Set(['music', 'radio']);

/**
 * Every topic tag, normalised the way topicTags does but with nothing left out: what a stream is
 * classed by (adults, radio). An event carries at most 2000 tags (eventShaped), so this is bounded.
 */
export function allTopics(tags: string[][]): Set<string> {
  const out = new Set<string>();
  for (const t of tags) {
    if (t[0] !== 't' || typeof t[1] !== 'string') continue;
    out.add(t[1].trim().toLowerCase().replace(/^#/, '').replace(/^(?:igdb:)?internal:/, ''));
  }
  return out;
}

/** Marked for adults: a content-warning tag (NIP-36), an adult topic (any of them), or 🔞 in the title. */
export function markedAdult(event: Pick<Event, 'tags'>): boolean {
  if (event.tags.some((t) => t[0] === 'content-warning' || (t[0] === 'L' && t[1] === 'content-warning'))) return true;
  for (const t of allTopics(event.tags)) if (ADULT_TOPICS.has(t)) return true;
  return /🔞/u.test(tagValue(event, 'title') ?? '');
}

/** Tagged music or radio, in any of its topic tags. */
export function radioTagged(event: Pick<Event, 'tags'>): boolean {
  for (const t of allTopics(event.tags)) if (RADIO_TOPICS.has(t)) return true;
  return false;
}

const hostTag = (event: Pick<Event, 'tags'>) => event.tags.find((t) => t[0] === 'p' && HEX64.test(t[1] ?? '') && (t[3] ?? '').toLowerCase() === 'host');

/** The host: a `p` tag whose role is Host (any case), else the author. */
export function hostOf(event: Pick<Event, 'tags' | 'pubkey'>): string {
  return hostTag(event)?.[1] ?? event.pubkey;
}

/**
 * NIP-53's host proof: the `p` tag's fifth field, the host's signature over the SHA-256 of the
 * stream's whole address (`30311:<author>:<d>`). Without it, the named host never agreed.
 */
export function hostProofValid(hostPubkey: string, address: string, proof: string | undefined): boolean {
  if (!proof || !/^[0-9a-f]{128}$/.test(proof) || !HEX64.test(hostPubkey)) return false;
  try { return schnorr.verify(hexToBytes(proof), sha256(new TextEncoder().encode(address)), hexToBytes(hostPubkey)); } catch { return false; }
}

/** Is the host the author, or a named host who proved it? */
export function hostProven(event: Pick<Event, 'tags' | 'pubkey'>, address: string): boolean {
  const tag = hostTag(event);
  if (!tag || tag[1] === event.pubkey) return true;
  return hostProofValid(tag[1]!, address, tag[4]);
}

function count(value: string | undefined): number | null {
  if (!value || !/^\d{1,9}$/.test(value.trim())) return null;
  return Number(value.trim());
}

function seconds(value: string | undefined): number | null {
  if (!value || !/^\d{1,12}$/.test(value.trim())) return null;
  return Number(value.trim());
}

/**
 * Is it still live by the clock? Updated recently, or a long-running stream still updated
 * now and then. Long-running is the announcement's own say (it had been running 12 hours when
 * it was made), never the clock moving on: so each announcement is fresh for one unbroken
 * stretch, and a stream that has aged out stays out until a new announcement comes.
 */
export function isFresh(updatedAt: number, starts: number | null, now: number): boolean {
  if (updatedAt > now + FUTURE_SLACK_S) return false;
  if (updatedAt >= now - FRESH_S) return true;
  const longRunning = starts !== null && starts <= updatedAt - LONG_RUNNING_S;
  return longRunning && updatedAt >= now - LONG_RUNNING_FRESH_S;
}

/** An announcement's own facts, whatever the clock or this TV's settings. */
export interface Described {
  /** Live and playable by its own say (status live, a usable playlist), not yet checked against the clock. */
  stream: LiveStream | null;
  /** Marked for adults, even when it has no playable URL or is not live. */
  adult: boolean;
  /** Its status says it has ended. */
  ended: boolean;
  /** When it was made (created_at) and its id: which of two for an address is newer (see isNewer). */
  at: number;
  id: string;
}

/**
 * What an announcement says, apart from the clock: worked out once per announcement (its host
 * proof is a signature check), so callers can keep it (see the app's kept announcements).
 */
export function describeLiveEvent(event: Event): Described {
  const adult = markedAdult(event);
  const status = (tagValue(event, 'status') ?? '').trim().toLowerCase();
  const none = { stream: null, adult, ended: status === 'ended', at: event.created_at, id: event.id };
  if (event.kind !== LIVE_KIND || !HEX64.test(event.pubkey)) return none;
  const d = tagValue(event, 'd');
  if (d === undefined || d.length > MAX_D) return none;
  if (status !== 'live') return none;
  const streamUrl = streamUrlOf(event.tags);
  if (!streamUrl) return none;
  const title = plainLine(tagValue(event, 'title'), MAX_TITLE) || 'Live now';
  const address = `${LIVE_KIND}:${event.pubkey}:${d}`;
  const proven = hostProven(event, address);
  return {
    ...none,
    stream: {
      key: `${event.pubkey}:${d}`,
      address,
      pubkey: event.pubkey,
      // A host who never agreed (no valid proof) is not shown as the host: the author is.
      host: proven ? hostOf(event) : event.pubkey,
      hostProven: proven,
      title,
      summary: plainLine(tagValue(event, 'summary'), MAX_SUMMARY),
      image: publicHttpsUrl(tagValue(event, 'image')),
      thumb: publicHttpsUrl(tagValue(event, 'thumb')),
      streamUrl,
      viewers: count(tagValue(event, 'current_participants')),
      topics: topicTags(event.tags),
      radioTagged: radioTagged(event),
      starts: seconds(tagValue(event, 'starts')),
      updatedAt: event.created_at,
      adult,
    },
  };
}

/** A described announcement as a stream to show now, or null: fresh by the clock, and not hidden. */
export function liveAt(described: Described, now: number, { hideAdult = true }: CollectOptions = {}): LiveStream | null {
  const s = described.stream;
  if (!s || !isFresh(s.updatedAt, s.starts, now)) return null;
  return s.adult && hideAdult ? null : s;
}

/**
 * One announcement as a stream to show, or null if it is not one (see the rules above; the
 * signature and the dedupe are collectLiveStreams').
 */
export function parseLiveEvent(event: Event, now: number, options: CollectOptions = {}): LiveStream | null {
  return liveAt(describeLiveEvent(event), now, options);
}

/** Newer first; on a tie, the lower id (as NIP-01 says for replaceable events). */
const newestFirst = (a: Pick<Event, 'created_at' | 'id'>, b: Pick<Event, 'created_at' | 'id'>): number => b.created_at - a.created_at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** Is `a` newer than `b`, as the kept announcements decide it (created_at, then the lower id; NIP-01's rule for replaceable events)? */
export const isNewer = (a: { at: number; id: string }, b: { at: number; id: string }): boolean =>
  newestFirst({ created_at: a.at, id: a.id }, { created_at: b.at, id: b.id }) < 0;

/** The address an announcement is for (`pubkey:d`), or null if it has no d tag. */
export function addressKey(e: Event): string | null {
  const d = tagValue(e, 'd');
  return d === undefined ? null : `${e.pubkey}:${d}`;
}

/**
 * The newest event with a good signature for each address (pubkey + d tag). A forged "newer"
 * event cannot hide a stream: it fails its signature and the next one counts. A forged copy with
 * the same id as a good one (only its signature differs) can't hide it either: copies are told
 * apart by id and signature, and each one is checked before it is put aside. One is put aside by
 * its id and signature only if its body matches its id (then that pair fails whatever it comes
 * with); a damaged body is just skipped, so it can't stand in for the intact copy.
 */
export function newestByAddress(events: Event[], verify: (e: Event) => boolean): Event[] {
  const groups = new Map<string, Event[]>();
  for (const e of events) {
    if (e.kind !== LIVE_KIND) continue;
    const d = tagValue(e, 'd');
    if (d === undefined) continue;
    const key = `${e.pubkey}:${d}`;
    const list = groups.get(key);
    if (list) list.push(e); else groups.set(key, [e]);
  }
  const out: Event[] = [];
  for (const list of groups.values()) {
    const failed = new Set<string>();
    for (const e of list.sort(newestFirst)) {
      const copy = `${e.id}:${e.sig}`;
      if (failed.has(copy)) continue;
      if (verify(e)) { out.push(e); break; }
      let bodyMatches = false;
      try { bodyMatches = getEventHash(e) === e.id; } catch { /* not an event's shape */ }
      if (bodyMatches) failed.add(copy);
    }
  }
  return out;
}

/** Most viewers first; then the most recently updated. */
export const byViewers = (a: LiveStream, b: LiveStream): number => (b.viewers ?? -1) - (a.viewers ?? -1) || b.updatedAt - a.updatedAt;

/**
 * What the relays sent, as the streams to show: one per address, signed, live, fresh, playable.
 * Two addresses with the same playlist are two streams (each with its own host and chat).
 */
export function collectLiveStreams(events: Event[], now: number, verify: (e: Event) => boolean, options: CollectOptions = {}): LiveStream[] {
  // Dated too far ahead: not one to count (it can't stand over a correctly dated one either).
  return streamsOf(newestByAddress(events.filter((e) => e.created_at <= now + FUTURE_SLACK_S), verify), now, options);
}

/**
 * Streams from announcements already checked (one per address): the ones to show, best first.
 * Hidden ones (marked for adults, when hiding them) are left out before the MAX_STREAMS cut, so
 * they never take a family stream's place.
 */
export function streamsOf(latest: Iterable<Event>, now: number, options: CollectOptions = {}, describe: (e: Event) => Described = describeLiveEvent): LiveStream[] {
  const streams: LiveStream[] = [];
  for (const e of latest) {
    const s = liveAt(describe(e), now, options);
    if (s) streams.push(s);
  }
  return streams.sort(byViewers).slice(0, MAX_STREAMS);
}

/** Addresses remembered between reads, at most. */
export const MAX_KNOWN = 2000;

/**
 * The newest signed announcement for each address, kept from read to read: every kind of one
 * (live, ended, marked for adults), since a newer "ended" or a newer adult mark must win over an
 * older copy a later read brings back. A read updates it: an address's newer announcement
 * replaces the one kept, never an older one. A read that doesn't bring an address (complete or
 * not) forgets nothing: one relay finishing its read is enough to call it complete, and another
 * may still send the older copy. Kept until too old to be live; announcements dated further in
 * the future than the clock allows never enter it, so they can't stand over a correct one.
 *
 * `pinned` addresses (the one playing) are kept whatever their age, and first.
 *
 * At most MAX_KNOWN addresses, and a whole address goes, never just its newest announcement:
 * past the limit, the streams Home shows now (with this TV's "Hide adult streams" setting) are
 * kept first, then the rest by their newest announcement, newest first. So a new announcement
 * (an "ended", say) for an address is never dropped for older ones, and the streams on screen
 * are never pushed out by a flood of hidden ones.
 */
export function updateLatest(known: ReadonlyMap<string, Event>, events: Event[], verify: (e: Event) => boolean, { now, hideAdult, describe = describeLiveEvent, pinned = new Set() }: { now: number; hideAdult: boolean; describe?: (e: Event) => Described; pinned?: ReadonlySet<string> }): Map<string, Event> {
  const next = new Map<string, Event>(known);
  const inTime = events.filter((e) => typeof e.created_at === 'number' && e.created_at <= now + FUTURE_SLACK_S);
  for (const e of newestByAddress(inTime, verify)) {
    const key = addressKey(e)!;
    const kept = next.get(key);
    next.set(key, kept && newestFirst(kept, e) < 0 ? kept : e);
  }
  const oldest = now - Math.max(FRESH_S, LONG_RUNNING_FRESH_S) - 3600;
  for (const [key, e] of next) if (!pinned.has(key) && (e.created_at < oldest || e.created_at > now + FUTURE_SLACK_S)) next.delete(key);
  if (next.size <= MAX_KNOWN) return next;
  const onHome = new Set(streamsOf(next.values(), now, { hideAdult }, describe).map((s) => s.key));
  const ranked = [...next].map(([key, e]) => ({ key, e, onHome: onHome.has(key), pinned: pinned.has(key) }))
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || Number(b.onHome) - Number(a.onHome) || newestFirst(a.e, b.e));
  return new Map(ranked.slice(0, MAX_KNOWN).map(({ key, e }) => [key, e]));
}

/** Still live by the clock (a list kept from an earlier read is checked again with this). */
export const stillFresh = (s: LiveStream, now: number): boolean => isFresh(s.updatedAt, s.starts, now);

/**
 * Streams found to carry sound only, by key: the playlist address it was found on. A stream whose
 * address has changed since is not known to be sound only any more.
 */
export type AudioOnly = ReadonlyMap<string, string>;

/** Radio: tagged music or radio, or found to carry sound only when its current playlist played. */
export const isRadio = (s: LiveStream, audioOnly: AudioOnly): boolean => audioOnly.get(s.key) === s.streamUrl || s.radioTagged;

export interface Row {
  id: 'following' | 'live' | 'radio';
  title: string;
  streams: LiveStream[];
}

/** By someone followed: they signed the announcement, or they are its host and proved it. */
export const byFollowed = (s: LiveStream, follows: ReadonlySet<string>): boolean => follows.has(s.pubkey) || (s.hostProven && follows.has(s.host));

/**
 * Home's rows. "From people you follow" first, only when signed in and someone followed is live;
 * then "Live now" (everything, the followed first); then "Radio".
 */
export function buildRows(streams: LiveStream[], { follows, audioOnly = new Map() }: { follows?: ReadonlySet<string> | null; audioOnly?: AudioOnly } = {}): Row[] {
  const followed = (s: LiveStream) => !!follows && byFollowed(s, follows);
  const rows: Row[] = [];
  const fromFollows = streams.filter(followed);
  if (follows && fromFollows.length) rows.push({ id: 'following', title: 'From people you follow', streams: fromFollows });
  const all = follows ? [...fromFollows, ...streams.filter((s) => !followed(s))] : streams;
  if (all.length) rows.push({ id: 'live', title: 'Live now', streams: all });
  const radio = streams.filter((s) => isRadio(s, audioOnly));
  if (radio.length) rows.push({ id: 'radio', title: 'Radio', streams: radio });
  return rows;
}

/** Is this an address a stream's picture or playlist may come from? (Exported for the player's loader.) */
export const allowedMediaUrl = (url: string): boolean => {
  try { const u = new URL(url); return u.protocol === 'https:' && !u.username && !u.password && isPublicHost(u.hostname); } catch { return false; }
};

/**
 * A stream with no picture: a quiet charcoal gradient with a hint of colour of its own (so two
 * tiles are told apart), always the same for the same stream.
 */
export function fallbackGradient(key: string): string {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619);
  const hue = (h >>> 0) % 360;
  return `linear-gradient(135deg, hsl(${hue} 22% 26%), hsl(${(hue + 40) % 360} 18% 14%))`;
}

/** "1 watching", "1.2k watching". */
export function viewersLabel(n: number | null): string {
  if (n === null) return '';
  const short = n >= 1000 ? `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1).replace(/\.0$/, '')}k` : String(n);
  return `${short} watching`;
}
