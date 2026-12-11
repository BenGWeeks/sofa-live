/**
 * Follow and Unfollow (FOLLOWING, on in this version). The rules, each tested here, many as the
 * reviewers' replayed scenarios: the relay list and follow list read relay by relay, in full;
 * the base is the newest signed list seen anywhere in the read (or the last this TV sent), and
 * never older than the newest ever seen (kept, even when refused); one change at a time across
 * windows (Web Locks), with sign-out and sign-in waiting their turn; the change worked out from
 * what was read, never from the caller; read again before sending; the account checked before
 * each send. The relays, phone, locks and publishing are fakes (or the real reader and publisher
 * over fake sockets): nothing is posted.
 */
import { finalizeEvent, generateSecretKey, getPublicKey, type Event, type EventTemplate } from 'nostr-tools/pure';
import * as nip44 from 'nostr-tools/nip44';
import { bytesToHex } from 'nostr-tools/utils';
import type { Filter } from 'nostr-tools/filter';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BUSY, CHANGED_BEFORE, CHANGED_MEANWHILE, CLOCK_AHEAD, FollowCancelled, FollowRefused, LiveApp, MAYBE_SAVED, NO_FOLLOW_LIST, NO_LOCKS, NO_RELAY_LIST, NO_STORAGE, NOT_IN_FULL, NOT_SENT,
  NotAllowed, NOTHING_TO_CHANGE, OLDER_THAN_SEEN, RELAY_LIST_NOT_IN_FULL, RELAY_LIST_OLDER, RELAYS_CHANGED, TOO_BIG, TOO_MANY_WRITE_RELAYS,
} from '../src/lib/app.svelte.ts';
import {
  changedTags, coversRelays, fitsPhoneSigning, followListTemplate, followMarkKey, keepMark, listAge, loadMark, loadPending, MAX_WRITE_RELAYS, markKey, newestFollowList, olderThanMark, pendingKey, rememberSent, SIGN_MAX_BYTES, writeRelays,
} from '../src/lib/live/follow-edit.ts';
import { ACCOUNT_KEY, pairingPool, PHONE_MESSAGE_CHARS, publishToRelays, signOnPhone, type Account, type PublishOptions, type PublishResult } from '../src/lib/nostr/account.ts';
import { MAX_MESSAGE_CHARS, signedEvent, SocketReader, type QueryResult, type RelayReader } from '../src/lib/nostr/reader.ts';
import { fakeFactory } from './fake-hls.ts';
import { FakeBus, FakeLocks } from './fake-locks.ts';
import { FakeSocket } from './fake-socket.ts';
import { liveEvent, NOW, person } from './fixtures.ts';

const me = person(), host = person(), friend = person(), other = person(), stranger = person();
const A = person(), B = person(), C = person(), D = person();
const R = ['wss://a.example.org', 'wss://b.example.org', 'wss://c.example.org'];
const SIGNER_RELAY = 'wss://signer.example.org';
const ALL = [...R, SIGNER_RELAY];
const SESSION = { clientSecret: 'c'.repeat(64), bunker: { pubkey: 'b'.repeat(64), relays: [R[0]!, SIGNER_RELAY] } };
const ME: Account = { pubkey: me.pk, pairedAt: 1, session: SESSION, approvedAt: null };

/** A follow list as other clients write them: relay hints, petnames, t and a tags, unknown ones, relay JSON in content. */
const RICH_TAGS = [
  ['p', friend.pk, 'wss://friend.example.org', 'Friendly'],
  ['t', 'music'],
  ['p', other.pk],
  ['a', `30311:${other.pk}:show`, 'wss://x.example.org'],
  ['whatever', 'x', '', 'y'],
];
const RELAY_JSON = '{"wss://a.example.org":{"read":true,"write":true}}';
const list = (tags: string[][], at: number, content = RELAY_JSON, by = me) => finalizeEvent({ kind: 3, created_at: at, tags, content }, by.sk);
const follows = (people: { pk: string }[], at: number) => list(people.map((p) => ['p', p.pk]), at, '');
const relayList = (tags: string[][], at = NOW - 100, by = me) => finalizeEvent({ kind: 10002, created_at: at, tags, content: '' }, by.sk);
const manyFollows = (n: number) => Array.from({ length: n }, (_, i) => ['p', i.toString(16).padStart(64, '0')]);
const pks = (tags: string[][]) => tags.filter((t) => t[0] === 'p').map((t) => t[1]);
/** The most people a follow list (of plain p tags) may have and still be signed through the phone. */
const LARGEST = (() => {
  let n = 500;
  while (fitsPhoneSigning(followListTemplate({ created_at: NOW - 100, content: '' }, manyFollows(n + 1), NOW), me.pk)) n++;
  return n;
})();
const memory = (store = new Map<string, string>()) => ({ getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });

describe('the newest list', () => {
  it('by created_at, then the lower id; signed, and theirs only', () => {
    const old = list([['p', friend.pk]], NOW - 100);
    const newer = list([['p', other.pk]], NOW - 50);
    expect(newestFollowList([old, newer], me.pk, signedEvent)).toBe(newer);
    // A forged copy dated later is not taken (its signature fails).
    const forged = { ...list([], NOW - 10), tags: [['p', stranger.pk]] } as Event;
    expect(newestFollowList([old, newer, forged], me.pk, signedEvent)).toBe(newer);
    expect(newestFollowList([list([], NOW, '', stranger)], me.pk, signedEvent)).toBeNull();
    expect(newestFollowList([finalizeEvent({ kind: 10002, created_at: NOW, tags: [], content: '' }, me.sk)], me.pk, signedEvent)).toBeNull();
    const a = list([['p', friend.pk]], NOW - 5), b = list([['p', other.pk]], NOW - 5);
    expect(newestFollowList([a, b], me.pk, signedEvent)!.id).toBe(a.id < b.id ? a.id : b.id);
    expect(newestFollowList([b, a], me.pk, signedEvent)!.id).toBe(a.id < b.id ? a.id : b.id);
    expect(newestFollowList([], me.pk, signedEvent)).toBeNull();
  });
});

describe('one change, everything else kept', () => {
  const rich = list(RICH_TAGS, NOW - 100);

  it('Follow adds one p tag at the end; every other tag is the same, in order', () => {
    const tags = changedTags(rich, host.pk, 'follow')!;
    expect(tags).toEqual([...RICH_TAGS, ['p', host.pk]]);
    expect(JSON.stringify(tags.slice(0, -1))).toBe(JSON.stringify(rich.tags));
  });

  it('Unfollow takes out only that p tag (its relay hint and petname with it); the rest is the same, in order', () => {
    expect(changedTags(rich, friend.pk, 'unfollow')).toEqual(RICH_TAGS.slice(1));
  });

  it('Unfollow of someone named twice takes out both (the documented exception), nothing else', () => {
    const twice = list([['p', friend.pk, 'wss://one.example.org'], ['t', 'x'], ['p', friend.pk, '', 'Pal'], ['p', other.pk]], NOW - 100);
    expect(changedTags(twice, friend.pk, 'unfollow')).toEqual([['t', 'x'], ['p', other.pk]]);
  });

  it('keys in upper case: the same person (already followed; Unfollow takes them out)', () => {
    const upper = list([['p', host.pk.toUpperCase()], ['p', other.pk]], NOW - 100);
    expect(changedTags(upper, host.pk, 'follow')).toBeNull();
    expect(changedTags(upper, host.pk, 'unfollow')).toEqual([['p', other.pk]]);
  });

  it('Follow when following, or Unfollow when not: no change', () => {
    expect(changedTags(rich, friend.pk, 'follow')).toBeNull();
    expect(changedTags(rich, host.pk, 'unfollow')).toBeNull();
  });

  it('the content stays exactly as it was, and created_at is after the old list even if the clock is behind', () => {
    expect(followListTemplate(rich, [], NOW).content).toBe(RELAY_JSON);
    expect(followListTemplate(rich, [], NOW).created_at).toBe(NOW);
    expect(followListTemplate(rich, [], NOW - 1000).created_at).toBe(NOW - 99);
    expect(followListTemplate(list([], NOW + 500), [], NOW).created_at).toBe(NOW + 501);
  });
});

describe('the pieces', () => {
  it('write relays (NIP-65): write or unmarked, wss on a public host only, once each', () => {
    const rl = relayList([
      ['r', 'wss://w.example.org/'], ['r', 'wss://read.example.org', 'read'], ['r', 'wss://both.example.org'], ['r', 'https://web.example.org'], ['r', 'wss://w.example.org'], ['r', 'wss://out.example.org', 'write'],
      ['r', 'wss://localhost:7777'], ['r', 'wss://192.168.1.5'], ['r', 'wss://relay.local'], ['r', 'wss://box.lan'], ['r', 'ws://plain.example.org'],
    ]);
    expect(writeRelays(rl)).toEqual(['wss://w.example.org/', 'wss://both.example.org', 'wss://out.example.org']);
    expect(writeRelays(null)).toEqual([]);
  });

  it('write relays: up to 20, every one of them; more, and none (never some left out)', () => {
    const named = (n: number) => relayList(Array.from({ length: n }, (_, i) => ['r', `wss://r${i}.example.org`]));
    expect(MAX_WRITE_RELAYS).toBe(20);
    expect(writeRelays(named(9))).toHaveLength(9);
    expect(writeRelays(named(20))).toHaveLength(20);
    expect(writeRelays(named(21))).toBeNull();
  });

  it('one set of relays covers another by their normal form', () => {
    expect(coversRelays(['wss://a.example.org/', 'wss://b.example.org'], ['wss://a.example.org'])).toBe(true);
    expect(coversRelays(['wss://a.example.org'], ['wss://a.example.org', 'wss://b.example.org'])).toBe(false);
  });

  it('what the phone can sign: within 60,000 bytes each way (NIP-44 carries 65,535), about 770 people; one more doesn’t fit', () => {
    expect(SIGN_MAX_BYTES).toBe(60_000);
    expect(LARGEST).toBeGreaterThan(730);
    expect(LARGEST).toBeLessThan(800);
    const fits = (n: number) => fitsPhoneSigning(followListTemplate({ created_at: NOW - 100, content: '' }, manyFollows(n), NOW), me.pk);
    expect(fits(10)).toBe(true);
    expect(fits(LARGEST)).toBe(true);
    expect(fits(LARGEST + 1)).toBe(false);
  });

  it('the marks only rise, one per kind; storage that won’t keep one says so', () => {
    const s = memory();
    const older = list([], NOW - 100), newer = list([], NOW - 10);
    expect(keepMark(s, 3, me.pk, newer)).toBe(true);
    expect(keepMark(s, 3, me.pk, older)).toBe(true);
    expect(loadMark(s, 3, me.pk)).toEqual({ at: newer.created_at, id: newer.id });
    expect(olderThanMark(s, 3, me.pk, older)).toBe(true);
    expect(olderThanMark(s, 3, me.pk, newer)).toBe(false);
    expect(olderThanMark(s, 3, me.pk, null)).toBe(true); // a list was seen: none now is older
    expect(loadMark(s, 10002, me.pk)).toBeNull();
    expect(markKey(10002, me.pk)).not.toBe(followMarkKey(me.pk));
    expect(keepMark(s, 3, me.pk, null)).toBe(true);
    expect(keepMark(memory(), 3, me.pk, null)).toBe(true); // nothing to keep
    expect(keepMark({ ...s, setItem: () => { throw new Error('full'); } }, 3, me.pk, newer)).toBe(false);
    expect(keepMark({ ...s, setItem: () => undefined, getItem: () => null }, 3, me.pk, newer)).toBe(false); // not kept (read back)
  });

  it('a list this TV sent is kept as pending and as the mark; a forged or someone else’s pending is not taken', () => {
    const store = new Map<string, string>();
    const s = memory(store);
    const mine = list([['p', host.pk]], NOW - 5);
    expect(rememberSent(s, me.pk, mine)).toBe(true);
    expect(loadPending(s, me.pk, signedEvent)!.id).toBe(mine.id);
    expect(loadMark(s, 3, me.pk)!.id).toBe(mine.id);
    store.set(pendingKey(me.pk), JSON.stringify({ ...mine, tags: [] }));
    expect(loadPending(s, me.pk, signedEvent)).toBeNull();
    store.set(pendingKey(me.pk), JSON.stringify(list([], NOW, '', stranger)));
    expect(loadPending(s, me.pk, signedEvent)).toBeNull();
    store.set(pendingKey(me.pk), '{nope');
    expect(loadPending(s, me.pk, signedEvent)).toBeNull();
    expect(rememberSent({ ...s, setItem: () => { throw new Error('full'); } }, me.pk, mine)).toBe(false);
  });

  it('how long ago', () => {
    expect(listAge(NOW - 10, NOW)).toBe('just now');
    expect(listAge(NOW - 60, NOW)).toBe('1 minute ago');
    expect(listAge(NOW - 3 * 86_400, NOW)).toBe('3 days ago');
  });
});

/** A relay's answer: its events then EOSE; nothing (down); cut short (no EOSE), with or without events first; or something dropped. */
type Answer = Event[] | 'down' | 'no-eose' | 'dropped' | { cut: Event[] };
/** Relays one by one, for follow lists (kind 3) and relay lists (10002). */
class Relays implements RelayReader {
  by = new Map<string, Answer>();
  outbox = new Map<string, Answer>();
  signals: (AbortSignal | undefined)[] = [];
  /** What the sign-in read (all configured relays at once) gets. */
  startup: Event[] = [];
  /** Live announcements (for the clock check). */
  live: Event[] = [];
  /** Holds kind 3 reads until let go. */
  hold: Promise<void> | null = null;
  asked: string[] = [];
  outboxAsked: string[] = [];
  all(answer: Answer, relays = ALL) { for (const r of relays) this.by.set(r, answer); }
  allOutbox(answer: Answer, relays = ALL) { for (const r of relays) this.outbox.set(r, answer); }
  async query(relays: string[], filters: Filter[], options?: { signal?: AbortSignal; maxMessageChars?: number }): Promise<QueryResult> {
    const kinds = filters.flatMap((f) => f.kinds ?? []);
    const ok = (events: Event[]) => ({ events, complete: true, eose: relays.length, dropped: 0 });
    const follow = kinds.includes(3), outbox = kinds.includes(10002);
    if (!follow && !outbox) return ok(kinds.includes(30311) ? this.live : []);
    if (!options?.signal) return ok(follow ? this.startup : []); // the sign-in read: all at once
    this.signals.push(options.signal);
    (follow ? this.asked : this.outboxAsked).push(relays[0]!);
    if (follow && this.hold) await this.hold;
    const what = (follow ? this.by : this.outbox).get(relays[0]!) ?? [];
    if (what === 'down') throw new Error('No relay answered');
    if (what === 'no-eose') return { events: [], complete: true, eose: 0, dropped: 0 };
    if (what === 'dropped') return { events: [], complete: true, eose: 1, dropped: 1 };
    if ('cut' in what) return { events: what.cut, complete: true, eose: 0, dropped: 0 };
    return ok(what);
  }
  subscribe(): () => void { return () => undefined; }
}

const apps: LiveApp[] = [];
afterEach(() => { for (const a of apps.splice(0)) a.stop(); for (const s of FakeSocket.all) s.close(); FakeSocket.all = []; FakeSocket.onSend = null; });

type Publish = (event: Event, to: string[], options?: PublishOptions) => Promise<PublishResult>;

/** A TV window. Two windows: the same `store`, `locks`, `net` and `bus`. */
function tv({ account = ME as Account | null, phone, reader, relays: configured = R, locks = new FakeLocks() as FakeLocks | null, store = new Map<string, string>(), net = new Relays(), bus = null as FakeBus | null, now = NOW }: {
  account?: Account | null; phone?: (t: EventTemplate) => Promise<Event>; reader?: RelayReader; relays?: string[]; locks?: FakeLocks | null;
  store?: Map<string, string>; net?: Relays; bus?: FakeBus | null; now?: number;
} = {}) {
  if (account && !store.has(ACCOUNT_KEY)) store.set(ACCOUNT_KEY, JSON.stringify(account));
  const asked: EventTemplate[] = [];
  const sent: { event: Event; relays: string[]; signal?: AbortSignal; mayPublish?: () => boolean }[] = [];
  const t = {
    publish: (async (_event, to) => ({ ok: [to[0]!], failed: to.slice(1), sent: to })) as Publish,
    /** Storage writes to these keys fail (full, or private mode). */
    refuse: (_key: string) => false,
  };
  const app = new LiveApp({
    reader: reader ?? net,
    storage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => { if (t.refuse(k)) throw new Error('QuotaExceededError'); store.set(k, v); }, removeItem: (k) => void store.delete(k) },
    now: () => now, config: async () => ({ relays: configured, version: 't' }), hls: fakeFactory, verify: signedEvent,
    phone: async (_a, template) => { asked.push(structuredClone(template)); return (phone ?? (async (tpl) => finalizeEvent(structuredClone(tpl), me.sk)))(template) as never; },
    publish: (event, to, options) => { sent.push({ event, relays: to, signal: options?.signal, mayPublish: options?.mayPublish }); return t.publish(event, to, options); },
    locks: locks as unknown as LockManager | null,
    channel: bus ? bus.channel() : null,
  });
  apps.push(app);
  return Object.assign(t, { app, relays: net, asked, sent, store, locks, mark: () => loadMark(memory(store), 3, me.pk) });
}

/** Read, then (as if confirmed) commit. */
async function change(t: ReturnType<typeof tv>, pubkey: string, action: 'follow' | 'unfollow') {
  const plan = await t.app.prepareFollow(pubkey, action, t.app.pairing);
  return t.app.commitFollow(plan);
}

describe('Follow and Unfollow', () => {
  it('reads every relay (configured, the signer’s, the person’s write relays) one by one, and sends to the configured and write relays', async () => {
    const t = tv();
    await t.app.start();
    t.relays.allOutbox([relayList([['r', 'wss://mine.example.org'], ['r', 'wss://read-only.example.org', 'read']])]);
    const older = list([['p', friend.pk]], NOW - 500);
    const newest = list(RICH_TAGS, NOW - 100);
    t.relays.all([older]);
    t.relays.by.set(R[1]!, [newest]);
    t.relays.by.set('wss://mine.example.org', [newest]);
    const plan = await t.app.prepareFollow(host.pk, 'follow', t.app.pairing);
    expect(plan.count).toBe(2);
    expect(plan.base.id).toBe(newest.id);
    expect(t.asked).toHaveLength(0); // nothing asked before the confirmation
    expect(await t.app.commitFollow(plan)).toBe('followed');
    expect(new Set(t.relays.outboxAsked)).toEqual(new Set(ALL));
    expect(new Set(t.relays.asked)).toEqual(new Set([...ALL, 'wss://mine.example.org']));
    expect(t.asked).toEqual([{ kind: 3, created_at: NOW, tags: [...RICH_TAGS, ['p', host.pk]], content: RELAY_JSON }]);
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0]!.relays).toEqual([...R, 'wss://mine.example.org']);
    expect([...t.app.follows!].sort()).toEqual([friend.pk, other.pk, host.pk].sort());
    // The change is the newest this TV has seen now, and the lock is let go.
    expect(t.mark()!.id).toBe(t.sent[0]!.event.id);
    expect(t.locks!.held.size).toBe(0);
  });

  it('Unfollow: the one p tag out, the rest and the content as they were', async () => {
    const t = tv();
    await t.app.start();
    t.relays.all([list(RICH_TAGS, NOW - 100)]);
    expect(await change(t, friend.pk, 'unfollow')).toBe('unfollowed');
    expect(t.asked[0]!.tags).toEqual(RICH_TAGS.slice(1));
    expect(t.asked[0]!.content).toBe(RELAY_JSON);
    expect(t.app.follows!.has(friend.pk)).toBe(false);
  });

  it('no list on any relay: refused, nothing signed or sent (never a list from nothing)', async () => {
    const t = tv();
    await t.app.start();
    await expect(t.app.prepareFollow(host.pk, 'follow', t.app.pairing)).rejects.toThrow(NO_FOLLOW_LIST);
    expect(t.asked).toHaveLength(0);
    expect(t.sent).toHaveLength(0);
  });

  it('every relay must answer, all but one when there are three or more; cut short (no EOSE) is no answer', async () => {
    const t = tv();
    await t.app.start();
    t.relays.all([list(RICH_TAGS, NOW - 100)]);
    t.relays.by.set(R[2]!, 'down');
    expect((await t.app.prepareFollow(host.pk, 'follow', t.app.pairing)).tags).not.toBeNull(); // three of four
    t.relays.by.set(SIGNER_RELAY, 'no-eose');
    await expect(t.app.prepareFollow(host.pk, 'follow', t.app.pairing)).rejects.toThrow(NO_FOLLOW_LIST);
    // Two relays: both must answer.
    const two = tv({ relays: [R[0]!] });
    await two.app.start();
    two.relays.all([list(RICH_TAGS, NOW - 100)], [R[0]!, SIGNER_RELAY]);
    two.relays.by.set(SIGNER_RELAY, 'down');
    await expect(two.app.prepareFollow(host.pk, 'follow', two.app.pairing)).rejects.toThrow(NO_FOLLOW_LIST);
    expect(two.asked).toHaveLength(0);
  });

  it('most relays that answer must hold a list', async () => {
    const t = tv();
    await t.app.start();
    t.relays.all([]);
    t.relays.by.set(R[0]!, [list(RICH_TAGS, NOW - 100)]);
    t.relays.by.set(R[1]!, [list(RICH_TAGS, NOW - 100)]);
    await expect(t.app.prepareFollow(host.pk, 'follow', t.app.pairing)).rejects.toThrow(NO_FOLLOW_LIST); // two of four
    t.relays.by.set(R[2]!, [list(RICH_TAGS, NOW - 100)]);
    expect((await t.app.prepareFollow(host.pk, 'follow', t.app.pairing)).count).toBe(2); // three of four
  });

  it('anything dropped by any relay (too big, say): refused, as not read in full', async () => {
    const t = tv();
    await t.app.start();
    t.relays.all([list(RICH_TAGS, NOW - 100)]);
    t.relays.by.set(SIGNER_RELAY, 'dropped');
    await expect(t.app.prepareFollow(host.pk, 'follow', t.app.pairing)).rejects.toThrow(NOT_IN_FULL);
  });

  it('GPT: a newer list from a relay that then closed (no EOSE) is the base: Follow C keeps B', async () => {
    const t = tv();
    await t.app.start();
    t.relays.all([follows([A], NOW - 500)]);
    t.relays.by.set(R[2]!, { cut: [follows([A, B], NOW - 100)] });
    expect(await change(t, C.pk, 'follow')).toBe('followed');
    expect(pks(t.asked[0]!.tags)).toEqual([A.pk, B.pk, C.pk]);
  });

  it('GPT: Unfollow D, with the newer list only on a relay cut short: B is kept', async () => {
    const t = tv();
    await t.app.start();
    t.relays.all([follows([A, D], NOW - 500)]);
    t.relays.by.set(SIGNER_RELAY, { cut: [follows([A, B, D], NOW - 100)] });
    expect(await change(t, D.pk, 'unfollow')).toBe('unfollowed');
    expect(pks(t.asked[0]!.tags)).toEqual([A.pk, B.pk]);
  });

  it('GPT: a read that fails its quorum still keeps the newest list it saw as the mark; a later stale read is refused', async () => {
    const t = tv();
    await t.app.start();
    const newer = follows([A, B], NOW - 100);
    t.relays.all('down');
    t.relays.by.set(R[0]!, { cut: [newer] });
    await expect(t.app.prepareFollow(C.pk, 'follow', t.app.pairing)).rejects.toThrow(NO_FOLLOW_LIST);
    expect(t.mark()!.id).toBe(newer.id);
    t.relays.all([follows([A], NOW - 500)]);
    await expect(t.app.prepareFollow(C.pk, 'follow', t.app.pairing)).rejects.toThrow(OLDER_THAN_SEEN);
    expect(t.asked).toHaveLength(0);
  });

  it('the high-water mark: a list newer than the relays now send was seen at sign-in, so the stale one is refused', async () => {
    const t = tv();
    t.relays.startup = [list([['p', friend.pk], ['p', other.pk]], NOW - 50)];
    await t.app.start();
    await t.app.loadAccountData();
    t.relays.all([list([['p', friend.pk]], NOW - 900)]);
    t.relays.by.set(R[0]!, 'down');
    await expect(t.app.prepareFollow(host.pk, 'follow', t.app.pairing)).rejects.toThrow(OLDER_THAN_SEEN);
    expect(t.asked).toHaveLength(0);
  });

  it('GPT: sent with no OK, then the next change: it builds on the list sent (pending), never the one before', async () => {
    const t = tv();
    await t.app.start();
    t.relays.all([follows([A], NOW - 100)]);
    t.publish = async (_e, to) => ({ ok: [], failed: to, sent: to });
    await expect(change(t, B.pk, 'follow')).rejects.toThrow(MAYBE_SAVED);
    const first = t.sent[0]!.event;
    expect(t.mark()!.id).toBe(first.id);
    // The relays still send only [A].
    t.publish = async (_e, to) => ({ ok: to, failed: [], sent: to });
    expect(await change(t, C.pk, 'follow')).toBe('followed');
    expect(pks(t.asked[1]!.tags)).toEqual([A.pk, B.pk, C.pk]);
    expect(t.asked[1]!.created_at).toBe(first.created_at + 1);
  });

  it('the last change sent and confirmed: the next builds on it, even while the relays still hold the one before', async () => {
    const t = tv();
    await t.app.start();
    t.relays.all([follows([A], NOW - 100)]);
    expect(await change(t, B.pk, 'follow')).toBe('followed');
    expect(await change(t, C.pk, 'follow')).toBe('followed');
    expect(pks(t.asked[1]!.tags)).toEqual([A.pk, B.pk, C.pk]);
  });

  it('GPT: storage that won’t keep the mark: refused before the phone is asked, every time', async () => {
    const t = tv();
    await t.app.start();
    t.relays.all([follows([A], NOW - 100)]);
    t.refuse = (k) => k === followMarkKey(me.pk);
    await expect(change(t, B.pk, 'follow')).rejects.toThrow(NO_STORAGE);
    await expect(change(t, C.pk, 'follow')).rejects.toThrow(NO_STORAGE);
    expect(t.asked).toHaveLength(0);
    expect(t.sent).toHaveLength(0);
    // The relay list's mark too.
    const u = tv();
    await u.app.start();
    u.relays.all([follows([A], NOW - 100)]);
    u.relays.allOutbox([relayList([['r', R[0]!]])]);
    u.refuse = (k) => k === markKey(10002, me.pk);
    await expect(change(u, B.pk, 'follow')).rejects.toThrow(NO_STORAGE);
    expect(u.asked).toHaveLength(0);
  });

  it('GPT: the plan is only who and what: tampered tags or count are not what is signed; another base is refused', async () => {
    const t = tv();
    await t.app.start();
    t.relays.all([follows([A, B], NOW - 100)]);
    const plan = await t.app.prepareFollow(C.pk, 'follow', t.app.pairing);
    plan.tags = [];
    plan.count = 0;
    expect(await t.app.commitFollow(plan)).toBe('followed');
    expect(pks(t.asked[0]!.tags)).toEqual([A.pk, B.pk, C.pk]);
    const u = tv();
    await u.app.start();
    u.relays.all([follows([A, B], NOW - 100)]);
    const forged = await u.app.prepareFollow(C.pk, 'follow', u.app.pairing);
    forged.base = follows([], NOW - 50);
    await expect(u.app.commitFollow(forged)).rejects.toThrow(CHANGED_BEFORE);
    expect(u.asked).toHaveLength(0);
  });

  it('nothing left to change by the time it is confirmed: nothing signed', async () => {
    const t = tv();
    await t.app.start();
    t.relays.all([follows([A], NOW - 100)]);
    const plan = await t.app.prepareFollow(B.pk, 'follow', t.app.pairing);
    t.relays.all([follows([A, B], NOW - 50)]);
    await expect(t.app.commitFollow(plan)).rejects.toThrow(CHANGED_BEFORE);
    const again = await t.app.prepareFollow(B.pk, 'follow', t.app.pairing);
    expect(again.tags).toBeNull();
    await expect(t.app.commitFollow(again)).rejects.toThrow(NOTHING_TO_CHANGE);
    expect(t.asked).toHaveLength(0);
  });

  it('one change at a time across windows: a lock held elsewhere refuses it, before the phone', async () => {
    const t = tv();
    await t.app.start();
    t.relays.all([list(RICH_TAGS, NOW - 100)]);
    const plan = await t.app.prepareFollow(host.pk, 'follow', t.app.pairing);
    let release!: () => void;
    const held = t.locks!.request(`sofa-live-follow:${me.pk}`, { mode: 'exclusive' }, () => new Promise<void>((r) => { release = r; }));
    await expect(t.app.commitFollow(plan)).rejects.toThrow(BUSY);
    expect(t.asked).toHaveLength(0);
    release();
    await held;
    expect(await t.app.commitFollow(plan)).toBe('followed');
  });

  it('no Web Locks: no Follow (nothing read)', async () => {
    const t = tv({ locks: null });
    await t.app.start();
    t.relays.all([list(RICH_TAGS, NOW - 100)]);
    await expect(t.app.prepareFollow(host.pk, 'follow', t.app.pairing)).rejects.toThrow(NO_LOCKS);
    expect(t.relays.asked).toHaveLength(0);
  });

  it('GPT: two windows at once: the second is refused while the first holds the lock; after, its old plan is refused, and a new one builds on the first’s change', async () => {
    const store = new Map<string, string>(), locks = new FakeLocks(), net = new Relays(), bus = new FakeBus();
    let answer!: () => void;
    const one = tv({ store, locks, net, bus, phone: (tpl) => new Promise((resolve) => { answer = () => resolve(finalizeEvent(structuredClone(tpl), me.sk)); }) });
    const two = tv({ store, locks, net, bus });
    await one.app.start();
    await two.app.start();
    net.all([follows([A], NOW - 100)]);
    const planOne = await one.app.prepareFollow(B.pk, 'follow', one.app.pairing);
    const planTwo = await two.app.prepareFollow(C.pk, 'follow', two.app.pairing);
    const first = one.app.commitFollow(planOne);
    await vi.waitFor(() => expect(one.asked).toHaveLength(1));
    await expect(two.app.commitFollow(planTwo)).rejects.toThrow(BUSY);
    answer();
    expect(await first).toBe('followed');
    await expect(two.app.commitFollow(planTwo)).rejects.toThrow(CHANGED_BEFORE);
    expect(two.asked).toHaveLength(0);
    expect(await change(two, C.pk, 'follow')).toBe('followed');
    expect(pks(two.asked[0]!.tags)).toEqual([A.pk, B.pk, C.pk]);
  });

  it('read again just before sending: a newer list appeared while the phone was asked, so nothing is sent', async () => {
    const newer = list([['p', stranger.pk]], NOW - 20);
    let t!: ReturnType<typeof tv>;
    t = tv({ phone: async (tpl) => { t.relays.all([newer]); return finalizeEvent(structuredClone(tpl), me.sk); } });
    await t.app.start();
    t.relays.all([list(RICH_TAGS, NOW - 100)]);
    await expect(change(t, host.pk, 'follow')).rejects.toThrow(CHANGED_MEANWHILE);
    expect(t.asked).toHaveLength(1);
    expect(t.sent).toHaveLength(0);
  });

  it('the relays changed between the reads (one of the first read’s is gone): refused, before the phone or before sending', async () => {
    const t = tv();
    await t.app.start();
    t.relays.all([follows([A], NOW - 100)]);
    t.relays.allOutbox([relayList([['r', 'wss://w1.example.org'], ['r', 'wss://w2.example.org']], NOW - 100)]);
    t.relays.by.set('wss://w1.example.org', [follows([A], NOW - 100)]);
    t.relays.by.set('wss://w2.example.org', [follows([A], NOW - 100)]);
    const plan = await t.app.prepareFollow(B.pk, 'follow', t.app.pairing);
    t.relays.allOutbox([relayList([['r', 'wss://w1.example.org']], NOW - 50)]);
    await expect(t.app.commitFollow(plan)).rejects.toThrow(RELAYS_CHANGED);
    expect(t.asked).toHaveLength(0);
    // While the phone is asked.
    let u!: ReturnType<typeof tv>;
    u = tv({ phone: async (tpl) => { u.relays.allOutbox([relayList([['r', 'wss://w1.example.org']], NOW - 40)]); return finalizeEvent(structuredClone(tpl), me.sk); } });
    await u.app.start();
    u.relays.all([follows([A], NOW - 100)]);
    u.relays.allOutbox([relayList([['r', 'wss://w1.example.org'], ['r', 'wss://w2.example.org']], NOW - 100)]);
    await expect(change(u, B.pk, 'follow')).rejects.toThrow(RELAYS_CHANGED);
    expect(u.asked).toHaveLength(1);
    expect(u.sent).toHaveLength(0);
  });

  it('Follow when already following, Unfollow when not: nothing to confirm, sign or send', async () => {
    const t = tv();
    await t.app.start();
    t.relays.all([list(RICH_TAGS, NOW - 100)]);
    expect((await t.app.prepareFollow(friend.pk, 'follow', t.app.pairing)).tags).toBeNull();
    expect((await t.app.prepareFollow(host.pk, 'unfollow', t.app.pairing)).tags).toBeNull();
    expect(t.asked).toHaveLength(0);
    expect(t.sent).toHaveLength(0);
    expect([...t.app.follows!].sort()).toEqual([friend.pk, other.pk].sort());
  });

  it('created_at after the list it replaces, when this TV’s clock is behind', async () => {
    const t = tv();
    await t.app.start();
    t.relays.all([list([['p', friend.pk]], NOW + 200)]);
    await change(t, host.pk, 'follow');
    expect(t.asked[0]!.created_at).toBe(NOW + 201);
  });

  it('this TV’s clock far ahead of everything it has seen: refused before the phone; announcements a day old are fine', async () => {
    const t = tv();
    await t.app.start();
    t.relays.all([follows([A], NOW - 3 * 86_400)]);
    await expect(change(t, B.pk, 'follow')).rejects.toThrow(CLOCK_AHEAD);
    expect(t.asked).toHaveLength(0);
    const u = tv();
    u.relays.live = [liveEvent(host, { at: NOW - 86_400 })];
    await u.app.start();
    u.relays.all([follows([A], NOW - 300 * 86_400)]);
    expect(await change(u, B.pk, 'follow')).toBe('followed');
  });

  it('at the limit: one short of it, followed, is signed; at it, refused before the question (prepare), nothing asked', async () => {
    const t = tv();
    await t.app.start();
    t.relays.all([list(manyFollows(LARGEST - 1), NOW - 100, '')]);
    expect(await change(t, host.pk, 'follow')).toBe('followed');
    expect(t.asked[0]!.tags).toHaveLength(LARGEST);
    const u = tv();
    await u.app.start();
    u.relays.all([list(manyFollows(LARGEST), NOW - 100, '')]);
    await expect(u.app.prepareFollow(host.pk, 'follow', u.app.pairing)).rejects.toThrow(TOO_BIG);
    // Unfollow makes it smaller: fine.
    expect((await u.app.prepareFollow(manyFollows(1)[0]![1]!, 'unfollow', u.app.pairing)).tags).toHaveLength(LARGEST - 1);
    expect(u.asked).toHaveLength(0);
  });

  it('the person’s relay list can’t be read: refused (too few answer, or anything dropped); nothing of the follow list read', async () => {
    const t = tv();
    await t.app.start();
    t.relays.all([list(RICH_TAGS, NOW - 100)]);
    t.relays.allOutbox('down');
    await expect(t.app.prepareFollow(host.pk, 'follow', t.app.pairing)).rejects.toThrow(NO_RELAY_LIST);
    t.relays.allOutbox([]);
    t.relays.outbox.set(R[0]!, 'no-eose');
    t.relays.outbox.set(R[1]!, 'no-eose');
    await expect(t.app.prepareFollow(host.pk, 'follow', t.app.pairing)).rejects.toThrow(NO_RELAY_LIST);
    t.relays.allOutbox([]);
    t.relays.outbox.set(R[2]!, 'dropped');
    await expect(t.app.prepareFollow(host.pk, 'follow', t.app.pairing)).rejects.toThrow(RELAY_LIST_NOT_IN_FULL);
    expect(t.relays.asked).toHaveLength(0);
  });

  it('Fable: a relay list from a relay cut short is still the one used, and every write relay it names must answer', async () => {
    const t = tv();
    await t.app.start();
    t.relays.all([follows([A], NOW - 500)]);
    t.relays.outbox.set(R[2]!, { cut: [relayList([['r', 'wss://w.example.org']])] });
    t.relays.by.set('wss://w.example.org', 'no-eose');
    await expect(t.app.prepareFollow(B.pk, 'follow', t.app.pairing)).rejects.toThrow(NO_FOLLOW_LIST);
    // It answers, with the newest list: that is the base.
    t.relays.by.set('wss://w.example.org', [follows([A, C], NOW - 100)]);
    expect(await change(t, B.pk, 'follow')).toBe('followed');
    expect(pks(t.asked[0]!.tags)).toEqual([A.pk, C.pk, B.pk]);
    expect(t.sent[0]!.relays).toContain('wss://w.example.org');
  });

  it('a write relay must answer even where one of the others may be missing', async () => {
    const t = tv();
    await t.app.start();
    t.relays.all([follows([A], NOW - 100)]);
    t.relays.allOutbox([relayList([['r', 'wss://w.example.org']])]);
    t.relays.by.set('wss://w.example.org', 'down');
    await expect(t.app.prepareFollow(B.pk, 'follow', t.app.pairing)).rejects.toThrow(NO_FOLLOW_LIST);
    t.relays.by.set('wss://w.example.org', [follows([A], NOW - 100)]);
    t.relays.by.set(R[2]!, 'down');
    expect((await t.app.prepareFollow(B.pk, 'follow', t.app.pairing)).tags).not.toBeNull();
  });

  it('a relay list seen before and missing now (or older): refused', async () => {
    const t = tv();
    await t.app.start();
    t.relays.all([follows([A], NOW - 100)]);
    t.relays.allOutbox([relayList([['r', 'wss://w.example.org']], NOW - 100)]);
    t.relays.by.set('wss://w.example.org', [follows([A], NOW - 100)]);
    await t.app.prepareFollow(B.pk, 'follow', t.app.pairing);
    t.relays.allOutbox([]);
    await expect(t.app.prepareFollow(B.pk, 'follow', t.app.pairing)).rejects.toThrow(RELAY_LIST_OLDER);
    t.relays.allOutbox([relayList([], NOW - 900)]);
    await expect(t.app.prepareFollow(B.pk, 'follow', t.app.pairing)).rejects.toThrow(RELAY_LIST_OLDER);
    expect(t.asked).toHaveLength(0);
  });

  it('GPT: nine write relays, all read and sent to; more than twenty, refused; local ones never contacted', async () => {
    const t = tv();
    await t.app.start();
    const nine = Array.from({ length: 9 }, (_, i) => `wss://w${i}.example.org`);
    t.relays.all([follows([A], NOW - 500)]);
    t.relays.allOutbox([relayList([...nine.map((r) => ['r', r]), ['r', 'wss://localhost:4869'], ['r', 'wss://10.0.0.2'], ['r', 'wss://nas.local']])]);
    t.relays.all([follows([A], NOW - 500)], nine);
    t.relays.by.set(nine[8]!, [follows([A, C], NOW - 100)]);
    expect(await change(t, B.pk, 'follow')).toBe('followed');
    expect(pks(t.asked[0]!.tags)).toEqual([A.pk, C.pk, B.pk]);
    for (const r of nine) expect(t.sent[0]!.relays).toContain(r);
    for (const local of ['wss://localhost:4869', 'wss://10.0.0.2', 'wss://nas.local']) {
      expect(t.relays.asked).not.toContain(local);
      expect(t.sent[0]!.relays).not.toContain(local);
    }
    t.relays.allOutbox([relayList(Array.from({ length: 21 }, (_, i) => ['r', `wss://x${i}.example.org`]), NOW - 50)]);
    await expect(t.app.prepareFollow(D.pk, 'follow', t.app.pairing)).rejects.toThrow(TOO_MANY_WRITE_RELAYS);
  });

  it('the phone signs something else (another tag, another key, other content): nothing is sent', async () => {
    for (const phone of [
      async (tpl: EventTemplate) => finalizeEvent({ ...structuredClone(tpl), tags: [...tpl.tags, ['p', stranger.pk]] }, me.sk),
      async (tpl: EventTemplate) => finalizeEvent(structuredClone(tpl), stranger.sk),
      async (tpl: EventTemplate) => finalizeEvent({ ...structuredClone(tpl), content: '' }, me.sk),
    ]) {
      const t = tv({ phone });
      await t.app.start();
      t.relays.all([list(RICH_TAGS, NOW - 100)]);
      await expect(change(t, host.pk, 'follow')).rejects.toBeInstanceOf(FollowRefused);
      expect(t.sent).toHaveLength(0);
    }
  });

  it('the phone fails in some other way: “didn’t sign”, nothing sent', async () => {
    const t = tv({ phone: async () => { throw new Error('bunker trouble'); } });
    await t.app.start();
    t.relays.all([list(RICH_TAGS, NOW - 100)]);
    await expect(change(t, host.pk, 'follow')).rejects.toThrow('Your phone didn’t sign it');
    expect(t.sent).toHaveLength(0);
  });

  it('sent, but no relay said OK: “may not have been saved”; never sent: “nothing was changed”; the follows row as it was', async () => {
    const t = tv();
    await t.app.start();
    t.relays.all([follows([A], NOW - 100)]);
    await t.app.prepareFollow(A.pk, 'follow', t.app.pairing); // the row from the list
    t.publish = async (_e, to) => ({ ok: [], failed: to, sent: [to[0]!] });
    await expect(change(t, B.pk, 'follow')).rejects.toThrow(MAYBE_SAVED);
    expect(loadPending(memory(t.store), me.pk, signedEvent)!.id).toBe(t.sent[0]!.event.id);
    t.publish = async (_e, to) => ({ ok: [], failed: to, sent: [] });
    await expect(change(t, C.pk, 'follow')).rejects.toThrow(NOT_SENT);
    expect(loadPending(memory(t.store), me.pk, signedEvent)!.id).toBe(t.sent[0]!.event.id); // nothing sent: nothing kept
    t.publish = async () => { throw new Error('socket trouble'); };
    await expect(change(t, D.pk, 'follow')).rejects.toThrow(MAYBE_SAVED);
    expect(loadPending(memory(t.store), me.pk, signedEvent)!.id).toBe(t.sent[2]!.event.id);
    expect(t.app.follows!.has(C.pk)).toBe(false);
  });

  it('Fable: stopped after it was sent but before any OK: “may not have been saved”, and the list sent is kept', async () => {
    const t = tv();
    await t.app.start();
    t.relays.all([follows([A], NOW - 100)]);
    const plan = await t.app.prepareFollow(B.pk, 'follow', t.app.pairing);
    const stop = new AbortController();
    t.publish = (_e, to, options) => new Promise((resolve) => {
      options?.signal?.addEventListener('abort', () => resolve({ ok: [], failed: to, sent: [to[0]!] }), { once: true });
      queueMicrotask(() => stop.abort());
    });
    await expect(t.app.commitFollow(plan, stop.signal)).rejects.toThrow(MAYBE_SAVED);
    expect(t.mark()!.id).toBe(t.sent[0]!.event.id);
  });

  it('confirmed by a relay but storage then won’t keep it: still done (the next change is refused when it reads)', async () => {
    const t = tv();
    await t.app.start();
    t.relays.all([follows([A], NOW - 100)]);
    const plan = await t.app.prepareFollow(B.pk, 'follow', t.app.pairing);
    t.publish = async (_e, to) => { t.refuse = () => true; return { ok: to, failed: [], sent: to }; };
    expect(await t.app.commitFollow(plan)).toBe('followed');
    await expect(change(t, C.pk, 'follow')).rejects.toThrow(NO_STORAGE);
  });

  it('signed out in another window while sending: each send checks the account; the sending is stopped', async () => {
    const t = tv();
    await t.app.start();
    t.relays.all([list(RICH_TAGS, NOW - 100)]);
    let release!: () => void;
    t.publish = (_e, to, options) => new Promise((resolve) => {
      release = () => resolve({ ok: [to[0]!], failed: [], sent: to });
      options?.signal?.addEventListener('abort', () => resolve({ ok: [], failed: to, sent: [] }), { once: true });
    });
    const pending = change(t, host.pk, 'follow');
    await vi.waitFor(() => expect(t.sent).toHaveLength(1));
    expect(t.sent[0]!.mayPublish!()).toBe(true);
    t.store.delete(ACCOUNT_KEY); // signed out in another window
    expect(t.sent[0]!.mayPublish!()).toBe(false);
    t.app.reconcileAccount();
    expect(t.sent[0]!.signal!.aborted).toBe(true);
    release();
    await expect(pending).rejects.toBeInstanceOf(FollowCancelled);
    expect(t.mark()?.id).not.toBe(t.sent[0]!.event.id);
  });

  it('GPT: sign-out in another window while this one’s publisher connects: it is told to stop, and waits for it; nothing reaches a socket', async () => {
    const store = new Map<string, string>(), locks = new FakeLocks(), net = new Relays(), bus = new FakeBus();
    class Slow extends FakeSocket { constructor(url: string | URL) { super(url); this.readyState = 5; } }
    const WS = Slow as unknown as typeof WebSocket;
    const one = tv({ store, locks, net, bus });
    const two = tv({ store, locks, net, bus });
    one.publish = (e, to, options) => publishToRelays(e as Parameters<typeof publishToRelays>[0], to, { ...options, WS });
    await one.app.start();
    await two.app.start();
    net.all([follows([A], NOW - 100)]);
    const pending = change(one, B.pk, 'follow');
    await vi.waitFor(() => expect(Slow.all.length).toBeGreaterThan(0));
    expect(await two.app.signOut(two.app.pairing)).toBe('signed-out');
    await expect(pending).rejects.toBeInstanceOf(FollowCancelled);
    for (const s of Slow.all) { s.readyState = 1; s.dispatchEvent(new Event('open')); }
    await new Promise((r) => setTimeout(r, 20));
    expect(FakeSocket.all.flatMap((s) => s.sent).filter((m) => m[0] === 'EVENT')).toEqual([]);
    expect(store.has(ACCOUNT_KEY)).toBe(false);
  });

  it('a window that can’t be told to stop: sign-out waits until its change has finished, then signs out', async () => {
    const store = new Map<string, string>(), locks = new FakeLocks(), net = new Relays();
    const one = tv({ store, locks, net });
    const two = tv({ store, locks, net });
    await one.app.start();
    await two.app.start();
    net.all([follows([A], NOW - 100)]);
    let release!: () => void;
    one.publish = (_e, to) => new Promise((resolve) => { release = () => resolve({ ok: to, failed: [], sent: to }); });
    const pending = change(one, B.pk, 'follow');
    await vi.waitFor(() => expect(one.sent).toHaveLength(1));
    const out = two.app.signOut(two.app.pairing);
    await new Promise((r) => setTimeout(r, 10));
    expect(store.has(ACCOUNT_KEY)).toBe(true); // waiting its turn
    expect(one.sent[0]!.mayPublish!()).toBe(true);
    release();
    expect(await pending).toBe('followed');
    expect(await out).toBe('signed-out');
    expect(store.has(ACCOUNT_KEY)).toBe(false);
  });

  it('sign-out (and signing in as someone else) wait for this window’s change to stop', async () => {
    let answer!: () => void;
    const t = tv({ phone: (tpl) => new Promise((resolve) => { answer = () => resolve(finalizeEvent(structuredClone(tpl), me.sk)); }) });
    await t.app.start();
    t.relays.all([follows([A], NOW - 100)]);
    const pending = change(t, B.pk, 'follow');
    await vi.waitFor(() => expect(t.asked).toHaveLength(1));
    const out = t.app.signOut(t.app.pairing);
    await new Promise((r) => setTimeout(r, 10));
    expect(t.store.has(ACCOUNT_KEY)).toBe(true); // the phone hasn't answered yet: waiting
    answer();
    await expect(pending).rejects.toBeInstanceOf(FollowCancelled);
    expect(await out).toBe('signed-out');
    expect(t.sent).toHaveLength(0);
    expect(t.locks!.asked.filter((n) => n === `sofa-live-follow:${me.pk}`).length).toBeGreaterThanOrEqual(2);
    // Signing in as someone else takes the old account's lock first.
    const u = tv();
    await u.app.start();
    const before = u.locks!.asked.length;
    expect(await u.app.signIn({ pubkey: stranger.pk, session: SESSION })).toBe(true);
    expect(u.locks!.asked.slice(before)).toEqual([`sofa-live-follow:${me.pk}`]);
    expect(u.app.account!.pubkey).toBe(stranger.pk);
  });

  it('follow lists need no "Allow posting": the phone is asked for kind 3 without it', async () => {
    const t = tv();
    await t.app.start();
    expect(t.app.approved).toBe(false);
    t.relays.all([list([], NOW - 100)]);
    expect(await change(t, host.pk, 'follow')).toBe('followed');
    expect(t.asked).toHaveLength(1);
  });

  it('sign() refuses a follow list, even with posting allowed: only Follow signs one', async () => {
    const t = tv({ account: { ...ME, approvedAt: 5 } });
    await t.app.start();
    await expect(t.app.sign({ kind: 3, created_at: NOW, tags: [], content: '' }, t.app.pairing)).rejects.toBeInstanceOf(NotAllowed);
    expect(t.asked).toHaveLength(0);
  });

  it('signed out while the list is read: cancelled, nothing signed', async () => {
    const t = tv();
    await t.app.start();
    t.relays.all([list([], NOW - 100)]);
    let release!: () => void;
    t.relays.hold = new Promise((r) => { release = r; });
    const pending = t.app.prepareFollow(host.pk, 'follow', t.app.pairing);
    await vi.waitFor(() => expect(t.relays.asked.length).toBeGreaterThan(0));
    t.store.delete(ACCOUNT_KEY);
    t.app.reconcileAccount();
    expect(t.relays.signals.length).toBeGreaterThan(0);
    expect(t.relays.signals.every((sig) => sig?.aborted)).toBe(true);
    release();
    await expect(pending).rejects.toBeInstanceOf(FollowCancelled);
    expect(t.asked).toHaveLength(0);
  });

  it('another account stored (another window, not yet noticed here) while the list is read: cancelled, the row not taken up', async () => {
    const t = tv();
    await t.app.start();
    t.relays.all([follows([A, B], NOW - 100)]);
    let release!: () => void;
    t.relays.hold = new Promise((r) => { release = r; });
    const pending = t.app.prepareFollow(C.pk, 'follow', t.app.pairing);
    await vi.waitFor(() => expect(t.relays.asked.length).toBeGreaterThan(0));
    t.store.set(ACCOUNT_KEY, JSON.stringify({ pubkey: stranger.pk, pairedAt: 2, session: { ...SESSION, clientSecret: 'd'.repeat(64) }, approvedAt: null }));
    release();
    await expect(pending).rejects.toBeInstanceOf(FollowCancelled);
    expect(t.app.follows?.has(B.pk) ?? false).toBe(false);
  });

  it('stopped by its caller during the first read (Back): cancelled, no plan', async () => {
    const t = tv();
    await t.app.start();
    t.relays.all([list([], NOW - 100)]);
    let release!: () => void;
    t.relays.hold = new Promise((r) => { release = r; });
    const stop = new AbortController();
    const pending = t.app.prepareFollow(host.pk, 'follow', t.app.pairing, stop.signal);
    await vi.waitFor(() => expect(t.relays.asked.length).toBeGreaterThan(0));
    stop.abort();
    release();
    await expect(pending).rejects.toBeInstanceOf(FollowCancelled);
  });

  it('cancelled while the list is read again: the phone has answered, but nothing is sent', async () => {
    let t!: ReturnType<typeof tv>;
    let release!: () => void;
    t = tv({ phone: async (tpl) => { t.relays.hold = new Promise((r) => { release = r; }); return finalizeEvent(structuredClone(tpl), me.sk); } });
    await t.app.start();
    t.relays.all([list([], NOW - 100)]);
    const plan = await t.app.prepareFollow(host.pk, 'follow', t.app.pairing);
    const stop = new AbortController();
    const pending = t.app.commitFollow(plan, stop.signal);
    await vi.waitFor(() => expect(t.asked).toHaveLength(1));
    stop.abort();
    release();
    await expect(pending).rejects.toBeInstanceOf(FollowCancelled);
    expect(t.sent).toHaveLength(0);
  });

  it('another account while the phone is asked: cancelled, nothing sent', async () => {
    let answer!: () => void;
    const t = tv({ phone: (tpl) => new Promise((resolve) => { answer = () => resolve(finalizeEvent(structuredClone(tpl), me.sk)); }) });
    await t.app.start();
    t.relays.all([list([], NOW - 100)]);
    const pending = change(t, host.pk, 'follow');
    await vi.waitFor(() => expect(t.asked).toHaveLength(1));
    t.store.set(ACCOUNT_KEY, JSON.stringify({ pubkey: stranger.pk, pairedAt: 2, session: { ...SESSION, clientSecret: 'd'.repeat(64) }, approvedAt: null }));
    answer();
    await expect(pending).rejects.toBeInstanceOf(FollowCancelled);
    expect(t.sent).toHaveLength(0);
  });

  it('a sign-in kept by an older version (no session): refused, nothing read or signed', async () => {
    const t = tv({ account: { ...ME, session: null } });
    await t.app.start();
    await expect(t.app.prepareFollow(host.pk, 'follow', t.app.pairing)).rejects.toThrow('sign in again');
    expect(t.relays.asked).toHaveLength(0);
  });
});

describe('the follows row', () => {
  it('GPT: after a change, an older list from a slower read never takes the row back', async () => {
    const t = tv();
    t.relays.startup = [follows([A], NOW - 100)];
    await t.app.start();
    await t.app.loadAccountData();
    t.relays.all([follows([A], NOW - 100)]);
    expect(await change(t, B.pk, 'follow')).toBe('followed');
    await t.app.loadAccountData(); // the relays still send [A]
    expect([...t.app.follows!].sort()).toEqual([A.pk, B.pk].sort());
  });

  it('a slower read sending an older list than one already seen: the row stays as it is', async () => {
    const t = tv();
    t.relays.startup = [follows([A, B], NOW - 100)];
    await t.app.start();
    await t.app.loadAccountData();
    t.relays.startup = [follows([A], NOW - 500)];
    await t.app.loadAccountData();
    expect([...t.app.follows!].sort()).toEqual([A.pk, B.pk].sort());
  });

  it('a window opened after a change sent with no OK shows that change (the list sent), not the relays’ older one', async () => {
    const store = new Map<string, string>(), net = new Relays();
    const one = tv({ store, net });
    await one.app.start();
    net.all([follows([A], NOW - 100)]);
    net.startup = [follows([A], NOW - 100)];
    one.publish = async (_e, to) => ({ ok: [], failed: to, sent: to });
    await expect(change(one, B.pk, 'follow')).rejects.toThrow(MAYBE_SAVED);
    const two = tv({ store, net });
    await two.app.start();
    await two.app.loadAccountData();
    expect([...two.app.follows!].sort()).toEqual([A.pk, B.pk].sort());
  });

  it('one rule with Follow’s: the newest signed list, whatever its date', async () => {
    const t = tv();
    t.relays.startup = [follows([A], NOW - 100), follows([A, B], NOW + 3600)];
    await t.app.start();
    await t.app.loadAccountData();
    expect([...t.app.follows!].sort()).toEqual([A.pk, B.pk].sort());
  });
});

describe('across windows', () => {
  it('another window sends a change: this one’s follows row reads the list again', async () => {
    const t = tv();
    await t.app.start();
    const stop = t.app.watchAccount(window);
    t.relays.startup = [list([['p', friend.pk], ['p', host.pk]], NOW - 5)];
    window.dispatchEvent(new StorageEvent('storage', { key: followMarkKey(me.pk) }));
    await vi.waitFor(() => expect(t.app.follows?.has(host.pk)).toBe(true));
    stop();
  });
});

describe('the real reader, over fake sockets', () => {
  /** Each relay answers a REQ for kind 3 with its script (events, then EOSE unless told otherwise); kind 10002 with `outbox`'s (else nothing). */
  function relaysAnswer(script: Record<string, (Event | 'EOSE' | 'CLOSED')[]>, outbox: Record<string, (Event | 'EOSE' | 'CLOSED')[]> = {}) {
    FakeSocket.onSend = (ws, msg) => {
      if (msg[0] === 'EVENT') { const e = msg[1] as Event; queueMicrotask(() => ws.receive(['OK', e.id, true, ''])); return; }
      if (msg[0] !== 'REQ') return;
      const sub = msg[1] as string, filter = msg[2] as Filter;
      const answer = filter.kinds?.includes(3) ? script[ws.url] ?? ['EOSE'] : filter.kinds?.includes(10002) ? outbox[ws.url] ?? ['EOSE'] : ['EOSE'];
      queueMicrotask(() => {
        for (const m of answer) ws.receive(m === 'EOSE' ? ['EOSE', sub] : m === 'CLOSED' ? ['CLOSED', sub, 'error'] : ['EVENT', sub, m]);
      });
    };
  }
  const reader = () => new SocketReader(FakeSocket as unknown as typeof WebSocket);

  it('a big newest list (over the cap) on one relay and a small stale one elsewhere: refused, nothing signed', async () => {
    const stale = list([['p', friend.pk]], NOW - 900);
    const big = list(manyFollows(29_000), NOW - 10); // ~2.1 MB: more than one message may be
    relaysAnswer({ [R[0]!]: [big, 'EOSE'], [R[1]!]: [stale, 'EOSE'], [R[2]!]: [stale, 'EOSE'], [SIGNER_RELAY]: [stale, 'EOSE'] });
    const t = tv({ reader: reader() });
    await t.app.start();
    await expect(t.app.prepareFollow(host.pk, 'follow', t.app.pairing)).rejects.toThrow(NOT_IN_FULL);
    expect(t.asked).toHaveLength(0);
    expect(t.sent).toHaveLength(0);
  });

  it('a 1,000-person list (beyond the old 64 KB message cap) is read in full, then refused as too big to sign', async () => {
    const big = list(manyFollows(1000), NOW - 10);
    relaysAnswer(Object.fromEntries(ALL.map((r) => [r, [big, 'EOSE']])));
    const t = tv({ reader: reader() });
    await t.app.start();
    await expect(t.app.prepareFollow(host.pk, 'follow', t.app.pairing)).rejects.toThrow(TOO_BIG);
    expect(t.app.follows!.size).toBe(1000); // read in full: the row has it all
    expect(t.asked).toHaveLength(0);
  });

  it('GPT: two relays send [A] and EOSE, a third the newer [A, B] and then CLOSED: Follow C sends [A, B, C]', async () => {
    const a = follows([A], NOW - 500), ab = follows([A, B], NOW - 100);
    relaysAnswer({ [R[0]!]: [a, 'EOSE'], [R[1]!]: [a, 'EOSE'], [R[2]!]: [ab, 'CLOSED'], [SIGNER_RELAY]: [a, 'EOSE'] });
    const t = tv({ reader: reader() });
    await t.app.start();
    expect(await change(t, C.pk, 'follow')).toBe('followed');
    expect(pks(t.sent[0]!.event.tags)).toEqual([A.pk, B.pk, C.pk]);
  });

  it('GPT: a 65,386-character relay list is read in full, and the write relay it names (holding the newest list) is read', async () => {
    const padding = Array.from({ length: 1600 }, (_, i) => ['r', `wss://read${i}.example.org`, 'read']);
    const rl = relayList([...padding, ['r', 'wss://w.example.org']]);
    expect(JSON.stringify(rl).length).toBeGreaterThan(65_000);
    const a = follows([A], NOW - 500), ab = follows([A, B], NOW - 100);
    relaysAnswer({ ...Object.fromEntries(ALL.map((r) => [r, [a, 'EOSE']])), 'wss://w.example.org': [ab, 'EOSE'] }, Object.fromEntries(ALL.map((r) => [r, [rl, 'EOSE']])));
    const t = tv({ reader: reader() });
    await t.app.start();
    expect(await change(t, C.pk, 'follow')).toBe('followed');
    expect(pks(t.sent[0]!.event.tags)).toEqual([A.pk, B.pk, C.pk]);
    expect(t.sent[0]!.relays).toContain('wss://w.example.org');
  });

  it('a relay list over the cap on any relay: dropped, so refused', async () => {
    const huge = relayList(Array.from({ length: 29_000 }, (_, i) => ['r', `wss://relay-number-${i}.a-rather-long-name.example.org`, 'read']));
    relaysAnswer(Object.fromEntries(ALL.map((r) => [r, [follows([A], NOW - 100), 'EOSE']])), { [R[1]!]: [huge, 'EOSE'] });
    const t = tv({ reader: reader() });
    await t.app.start();
    await expect(t.app.prepareFollow(B.pk, 'follow', t.app.pairing)).rejects.toThrow(RELAY_LIST_NOT_IN_FULL);
  });

  it('relays that close the question without EOSE haven’t answered', async () => {
    const l = list(RICH_TAGS, NOW - 10);
    relaysAnswer({ [R[0]!]: [l, 'EOSE'], [R[1]!]: [l, 'EOSE'], [R[2]!]: [l, 'CLOSED'], [SIGNER_RELAY]: [l, 'CLOSED'] });
    const t = tv({ reader: reader() });
    await t.app.start();
    await expect(t.app.prepareFollow(host.pk, 'follow', t.app.pairing)).rejects.toThrow(NO_FOLLOW_LIST);
  });
});

describe('the real phone signing, over fake sockets', () => {
  it('the signing connection takes one message up to the largest NIP-44 answer (88,472 characters), not one more; other pools keep 64,000', async () => {
    expect(PHONE_MESSAGE_CHARS).toBe(88_472);
    const WS = FakeSocket as unknown as typeof WebSocket;
    const over = async (size: number, maxMessageChars?: number) => {
      let overBudget = false;
      const { pool, close } = pairingPool([R[0]!], () => { overBudget = true; }, WS, { maxMessageChars });
      await pool.ensureRelay(R[0]!);
      const ws = FakeSocket.all.at(-1)!;
      ws.receive('x'.repeat(size));
      close();
      return overBudget;
    };
    expect(await over(PHONE_MESSAGE_CHARS, PHONE_MESSAGE_CHARS)).toBe(false);
    expect(await over(PHONE_MESSAGE_CHARS + 1, PHONE_MESSAGE_CHARS)).toBe(true);
    expect(await over(MAX_MESSAGE_CHARS)).toBe(false);
    expect(await over(MAX_MESSAGE_CHARS + 1)).toBe(true);
  });

  it('the phone’s answer for a list at the limit is taken (bigger than any other reader takes)', async () => {
    const phoneSk = generateSecretKey(), phonePk = getPublicKey(phoneSk);
    const clientSk = generateSecretKey(), clientPk = getPublicKey(clientSk);
    const key = nip44.getConversationKey(phoneSk, clientPk);
    const account: Account = { pubkey: me.pk, pairedAt: 1, approvedAt: null, session: { clientSecret: bytesToHex(clientSk), bunker: { pubkey: phonePk, relays: [R[0]!] } } };
    let answerChars = 0;
    // The phone: signs what it is asked to, as the person.
    FakeSocket.onSend = (ws, msg) => {
      if (msg[0] !== 'EVENT') return;
      const ev = msg[1] as Event;
      ws.receive(['OK', ev.id, true, '']);
      const req = JSON.parse(nip44.decrypt(ev.content, key)) as { id: string; method: string; params: string[] };
      const result = req.method === 'sign_event' ? JSON.stringify(finalizeEvent(JSON.parse(req.params[0]!) as EventTemplate, me.sk)) : 'ack';
      const sub = ws.openSubs.at(-1)!;
      const answer = ['EVENT', sub, finalizeEvent({ kind: 24133, created_at: NOW, tags: [['p', clientPk]], content: nip44.encrypt(JSON.stringify({ id: req.id, result }), key) }, phoneSk)];
      answerChars = JSON.stringify(answer).length;
      setTimeout(() => ws.receive(answer), 0);
    };
    const template = followListTemplate({ created_at: NOW - 100, content: '' }, manyFollows(LARGEST), NOW);
    const signed = await signOnPhone(account, template, { relays: [R[0]!], WS: FakeSocket as unknown as typeof WebSocket, timeoutMs: 5000 });
    expect(signed.tags).toHaveLength(LARGEST);
    expect(answerChars).toBeGreaterThan(MAX_MESSAGE_CHARS);
  });
});

describe('the real publisher, over fake sockets', () => {
  const WS = FakeSocket as unknown as typeof WebSocket;
  const event = () => list([['p', friend.pk]], NOW) as Parameters<typeof publishToRelays>[0];
  const eventsSent = () => FakeSocket.all.flatMap((s) => s.sent).filter((m) => m[0] === 'EVENT');

  it('OK from a relay: ok and sent', async () => {
    const e = event();
    FakeSocket.onSend = (ws, msg) => { if (msg[0] === 'EVENT') queueMicrotask(() => ws.receive(['OK', e.id, true, ''])); };
    expect(await publishToRelays(e, [R[0]!], { WS })).toEqual({ ok: [R[0]!], failed: [], sent: [R[0]!] });
  });

  it('already cancelled: no connection is even made', async () => {
    const stop = new AbortController();
    stop.abort();
    expect(await publishToRelays(event(), [R[0]!], { WS, signal: stop.signal })).toEqual({ ok: [], failed: [R[0]!], sent: [] });
    expect(FakeSocket.all).toEqual([]);
  });

  it('cancelled while a relay is still connecting: back at once, not after the connection’s time limit', async () => {
    class NeverOpens extends FakeSocket { constructor(url: string | URL) { super(url); this.readyState = 5; } }
    const stop = new AbortController();
    const started = Date.now();
    const pending = publishToRelays(event(), [R[0]!], { WS: NeverOpens as unknown as typeof WebSocket, signal: stop.signal });
    setTimeout(() => stop.abort(), 20);
    expect(await pending).toEqual({ ok: [], failed: [R[0]!], sent: [] });
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('cancelled before it is sent: nothing is ever sent', async () => {
    const stop = new AbortController();
    const pending = publishToRelays(event(), [R[0]!, R[1]!], { WS, signal: stop.signal });
    stop.abort(); // before the sockets open
    expect(await pending).toEqual({ ok: [], failed: [R[0]!, R[1]!], sent: [] });
    await new Promise((r) => setTimeout(r, 20));
    expect(eventsSent()).toEqual([]);
  });

  it('the account changed before the sockets opened (asked right before each send): nothing is sent, back at once', async () => {
    let signedIn = true;
    const pending = publishToRelays(event(), [R[0]!, R[1]!], { WS, mayPublish: () => signedIn });
    signedIn = false; // before the sockets open
    expect(await pending).toEqual({ ok: [], failed: [R[0]!, R[1]!], sent: [] });
    await new Promise((r) => setTimeout(r, 20));
    expect(eventsSent()).toEqual([]);
    FakeSocket.all = [];
    expect(await publishToRelays(event(), [R[0]!], { WS, mayPublish: () => false })).toEqual({ ok: [], failed: [R[0]!], sent: [] });
    expect(FakeSocket.all).toEqual([]); // not even a connection
  });

  it('cancelled after it was sent but before any OK: sent, not ok', async () => {
    const stop = new AbortController();
    FakeSocket.onSend = (_ws, msg) => { if (msg[0] === 'EVENT') queueMicrotask(() => stop.abort()); };
    const result = await publishToRelays(event(), [R[0]!], { WS, signal: stop.signal });
    expect(result).toEqual({ ok: [], failed: [R[0]!], sent: [R[0]!] });
    expect(FakeSocket.all.every((s) => s.readyState === 3)).toBe(true);
  });
});
