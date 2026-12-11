/**
 * Follow and Unfollow (FOLLOWING, on in this version). The list is read in full from every relay
 * (configured, the signer's, the person's NIP-65 write relays) before anything is asked; exactly
 * one change is made, with everything else kept; created_at moves on; never a list older than
 * the newest this TV has seen; one change at a time across windows; the list read again before
 * sending; the phone's signature checked; and a sign-out stops it, sending included. The relays,
 * phone and publishing are fakes (or the real reader and publisher over fake sockets): nothing
 * is posted.
 */
import { finalizeEvent, generateSecretKey, getPublicKey, type Event, type EventTemplate } from 'nostr-tools/pure';
import * as nip44 from 'nostr-tools/nip44';
import { bytesToHex } from 'nostr-tools/utils';
import type { Filter } from 'nostr-tools/filter';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BUSY, CHANGED_MEANWHILE, FollowRefused, LiveApp, MAYBE_SAVED, NO_FOLLOW_LIST, NO_RELAY_LIST, NOT_IN_FULL, NOT_SENT, NotAllowed, OLDER_THAN_SEEN, PairingChanged, TOO_BIG } from '../src/lib/app.svelte.ts';
import {
  changedTags, dropLock, fitsPhoneSigning, followLockKey, followListTemplate, followMarkKey, listAge, loadMark, LOCK_S, newestFollowList, olderThanMark, raiseMark, takeLock, writeRelays,
} from '../src/lib/live/follow-edit.ts';
import { ACCOUNT_KEY, pairingPool, PHONE_MESSAGE_CHARS, publishToRelays, signOnPhone, type Account, type PublishOptions, type PublishResult } from '../src/lib/nostr/account.ts';
import { MAX_MESSAGE_CHARS, signedEvent, SocketReader, type QueryResult, type RelayReader } from '../src/lib/nostr/reader.ts';
import { fakeFactory } from './fake-hls.ts';
import { FakeSocket } from './fake-socket.ts';
import { NOW, person } from './fixtures.ts';

const me = person(), host = person(), friend = person(), other = person(), stranger = person();
const R = ['wss://a.example.org', 'wss://b.example.org', 'wss://c.example.org'];
const SIGNER_RELAY = 'wss://signer.example.org';
const ALL = [...R, SIGNER_RELAY];
const SESSION = { clientSecret: 'c'.repeat(64), bunker: { pubkey: 'b'.repeat(64), relays: [R[0]!, SIGNER_RELAY] } };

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
const relayList = (tags: string[][], at = NOW - 100, by = me) => finalizeEvent({ kind: 10002, created_at: at, tags, content: '' }, by.sk);
const manyFollows = (n: number) => Array.from({ length: n }, (_, i) => ['p', i.toString(16).padStart(64, '0')]);
/** The most people a follow list (of plain p tags) may have and still be signed through the phone. */
const LARGEST = (() => {
  let n = 500;
  while (fitsPhoneSigning(followListTemplate({ created_at: NOW - 100, content: '' }, manyFollows(n + 1), NOW), me.pk)) n++;
  return n;
})();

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
  it('write relays (NIP-65): write or unmarked, wss only, once each, from the newest signed list', () => {
    const rl = relayList([['r', 'wss://w.example.org/'], ['r', 'wss://read.example.org', 'read'], ['r', 'wss://both.example.org'], ['r', 'https://web.example.org'], ['r', 'wss://w.example.org'], ['r', 'wss://out.example.org', 'write']]);
    expect(writeRelays([rl], me.pk, signedEvent)).toEqual(['wss://w.example.org/', 'wss://both.example.org', 'wss://out.example.org']);
    const forged = { ...relayList([], NOW), tags: [['r', 'wss://evil.example.org']] } as Event;
    expect(writeRelays([rl, forged], me.pk, signedEvent)).not.toContain('wss://evil.example.org');
    expect(writeRelays([relayList([['r', 'wss://x.example.org']], NOW, stranger)], me.pk, signedEvent)).toEqual([]);
    expect(writeRelays([relayList(Array.from({ length: 30 }, (_, i) => ['r', `wss://r${i}.example.org`]))], me.pk, signedEvent)).toHaveLength(8);
  });

  it('what the phone can sign: up to NIP-44’s limit, about 850 people; one more doesn’t fit', () => {
    expect(LARGEST).toBeGreaterThan(820);
    expect(LARGEST).toBeLessThan(880);
    const fits = (n: number) => fitsPhoneSigning(followListTemplate({ created_at: NOW - 100, content: '' }, manyFollows(n), NOW), me.pk);
    expect(fits(10)).toBe(true);
    expect(fits(LARGEST)).toBe(true);
    expect(fits(LARGEST + 1)).toBe(false);
    expect(fits(1000)).toBe(false);
  });

  it('the high-water mark only rises', () => {
    const store = new Map<string, string>();
    const s = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
    const older = list([], NOW - 100), newer = list([], NOW - 10);
    raiseMark(s, me.pk, newer);
    raiseMark(s, me.pk, older);
    expect(loadMark(s, me.pk)).toEqual({ at: newer.created_at, id: newer.id });
    expect(olderThanMark(s, me.pk, older)).toBe(true);
    expect(olderThanMark(s, me.pk, newer)).toBe(false);
  });

  it('the lock: one owner at a time, until it expires or is let go', () => {
    const store = new Map<string, string>();
    const s = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
    expect(takeLock(s, me.pk, 'one', NOW)).toBe(true);
    expect(takeLock(s, me.pk, 'two', NOW + 10)).toBe(false);
    expect(takeLock(s, me.pk, 'two', NOW + LOCK_S + 1)).toBe(true);
    dropLock(s, me.pk, 'one'); // not one's any more: kept
    expect(takeLock(s, me.pk, 'one', NOW + LOCK_S + 2)).toBe(false);
    dropLock(s, me.pk, 'two');
    expect(store.has(followLockKey(me.pk))).toBe(false);
  });

  it('the lock: another window writing at the same moment wins, and this one knows it hasn’t got it', () => {
    const store = new Map<string, string>();
    // Read back after writing: another window's write lands in between.
    const s = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string) => void store.set(k, JSON.stringify({ owner: 'other', until: NOW + 100 })), removeItem: (k: string) => void store.delete(k) };
    expect(takeLock(s, me.pk, 'one', NOW)).toBe(false);
  });

  it('how long ago', () => {
    expect(listAge(NOW - 10, NOW)).toBe('just now');
    expect(listAge(NOW - 60, NOW)).toBe('1 minute ago');
    expect(listAge(NOW - 3 * 86_400, NOW)).toBe('3 days ago');
  });
});

type Answer = Event[] | 'down' | 'no-eose' | 'dropped';
/** Relays one by one: each answers with its events (EOSE), or not at all, or is cut short, or sent something dropped. */
class Relays implements RelayReader {
  by = new Map<string, Answer>();
  /** Kind 10002 (the person's relay list), from the configured relays. */
  outbox: Event[] = [];
  outboxDown = false;
  outboxCut = false;
  signals: (AbortSignal | undefined)[] = [];
  /** What the sign-in read (all configured relays at once) gets. */
  startup: Event[] = [];
  hold: Promise<void> | null = null;
  asked: string[] = [];
  all(answer: Answer, relays = ALL) { for (const r of relays) this.by.set(r, answer); }
  async query(relays: string[], filters: Filter[], options?: { signal?: AbortSignal }): Promise<QueryResult> {
    const kinds = filters.flatMap((f) => f.kinds ?? []);
    const ok = (events: Event[]) => ({ events, complete: true, eose: relays.length, dropped: 0 });
    if (kinds.includes(10002)) {
      if (this.outboxDown) throw new Error('No relay answered');
      return this.outboxCut ? { events: this.outbox, complete: true, eose: 0, dropped: 0 } : ok(this.outbox);
    }
    if (!kinds.includes(3)) return ok([]);
    if (relays.length !== 1) return ok(this.startup);
    this.signals.push(options?.signal);
    this.asked.push(relays[0]!);
    if (this.hold) await this.hold;
    const what = this.by.get(relays[0]!) ?? [];
    if (what === 'down') throw new Error('No relay answered');
    if (what === 'no-eose') return { events: [], complete: true, eose: 0, dropped: 0 }; // its event budget, or the time limit: not an answer
    if (what === 'dropped') return { events: [], complete: true, eose: 1, dropped: 1 };
    return ok(what);
  }
  subscribe(): () => void { return () => undefined; }
}

const apps: LiveApp[] = [];
afterEach(() => { for (const a of apps.splice(0)) a.stop(); for (const s of FakeSocket.all) s.close(); FakeSocket.all = []; FakeSocket.onSend = null; });

type Publish = (event: Event, to: string[], options?: PublishOptions) => Promise<PublishResult>;

function tv({ account = { pubkey: me.pk, pairedAt: 1, session: SESSION, approvedAt: null } as Account | null, phone, reader, relays: configured = R }: {
  account?: Account | null; phone?: (t: EventTemplate) => Promise<Event>; reader?: RelayReader; relays?: string[];
} = {}) {
  const store = new Map<string, string>(account ? [[ACCOUNT_KEY, JSON.stringify(account)]] : []);
  const relays = new Relays();
  const asked: EventTemplate[] = [];
  const sent: { event: Event; relays: string[]; signal?: AbortSignal }[] = [];
  const t = {
    publish: (async (event, to) => ({ ok: [to[0]!], failed: to.slice(1), sent: to })) as Publish,
  };
  const app = new LiveApp({
    reader: reader ?? relays, storage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, v), removeItem: (k) => void store.delete(k) },
    now: () => NOW, config: async () => ({ relays: configured, version: 't' }), hls: fakeFactory, verify: signedEvent,
    phone: async (_a, template) => { asked.push(structuredClone(template)); return (phone ?? (async (tpl) => finalizeEvent(structuredClone(tpl), me.sk)))(template) as never; },
    publish: (event, to, options) => { sent.push({ event, relays: to, signal: options?.signal }); return t.publish(event, to, options); },
  });
  apps.push(app);
  return Object.assign(t, { app, relays, asked, sent, store });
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
    t.relays.outbox = [relayList([['r', 'wss://mine.example.org'], ['r', 'wss://read-only.example.org', 'read']])];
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
    expect(new Set(t.relays.asked)).toEqual(new Set([...ALL, 'wss://mine.example.org']));
    expect(t.asked).toEqual([{ kind: 3, created_at: NOW, tags: [...RICH_TAGS, ['p', host.pk]], content: RELAY_JSON }]);
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0]!.relays).toEqual([...R, 'wss://mine.example.org']);
    expect([...t.app.follows!].sort()).toEqual([friend.pk, other.pk, host.pk].sort());
    // The change is the newest this TV has seen now.
    expect(loadMark({ getItem: (k) => t.store.get(k) ?? null, setItem: () => undefined, removeItem: () => undefined }, me.pk)!.id).toBe(t.sent[0]!.event.id);
    // The lock is let go.
    expect(t.store.has(followLockKey(me.pk))).toBe(false);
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
    const two = tv({ relays: [R[0]!], account: { pubkey: me.pk, pairedAt: 1, session: SESSION, approvedAt: null } });
    await two.app.start();
    two.relays.all([list(RICH_TAGS, NOW - 100)], [R[0]!, SIGNER_RELAY]);
    two.relays.by.set(SIGNER_RELAY, 'down');
    await expect(two.app.prepareFollow(host.pk, 'follow', two.app.pairing)).rejects.toThrow(NO_FOLLOW_LIST);
    expect(two.asked).toHaveLength(0);
  });

  it('the newest list on the half that doesn’t answer, a stale one on the half that does: refused', async () => {
    const t = tv();
    await t.app.start();
    t.relays.all([list([['p', friend.pk]], NOW - 900)]);
    t.relays.by.set(R[0]!, 'down');
    t.relays.by.set(R[1]!, 'down');
    await expect(t.app.prepareFollow(host.pk, 'follow', t.app.pairing)).rejects.toThrow(NO_FOLLOW_LIST);
    expect(t.asked).toHaveLength(0);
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

  it('the high-water mark: a list newer than the relays now send was seen at sign-in, so the stale one is refused', async () => {
    const t = tv();
    const newest = list([['p', friend.pk], ['p', other.pk]], NOW - 50);
    t.relays.startup = [newest];
    await t.app.start();
    await t.app.loadAccountData();
    // The one relay holding it is down now; the rest (enough to answer) hold an older list.
    t.relays.all([list([['p', friend.pk]], NOW - 900)]);
    t.relays.by.set(R[0]!, 'down');
    await expect(t.app.prepareFollow(host.pk, 'follow', t.app.pairing)).rejects.toThrow(OLDER_THAN_SEEN);
    expect(t.asked).toHaveLength(0);
  });

  it('the last change sent: a later one is never made to the list before it, even if the relays still hold that', async () => {
    const t = tv();
    await t.app.start();
    const before = list([['p', friend.pk]], NOW - 100);
    t.relays.all([before]);
    expect(await change(t, host.pk, 'follow')).toBe('followed');
    // The relays haven't taken it up (or the one that did is away): the old list is all they send.
    await expect(t.app.prepareFollow(other.pk, 'follow', t.app.pairing)).rejects.toThrow(OLDER_THAN_SEEN);
    expect(t.asked).toHaveLength(1);
  });

  it('one change at a time across windows: another window’s lock refuses it, before the phone; an expired one doesn’t', async () => {
    const t = tv();
    await t.app.start();
    t.relays.all([list(RICH_TAGS, NOW - 100)]);
    const plan = await t.app.prepareFollow(host.pk, 'follow', t.app.pairing);
    t.store.set(followLockKey(me.pk), JSON.stringify({ owner: 'another window', until: NOW + 60 }));
    await expect(t.app.commitFollow(plan)).rejects.toThrow(BUSY);
    expect(t.asked).toHaveLength(0);
    expect(JSON.parse(t.store.get(followLockKey(me.pk))!).owner).toBe('another window'); // not taken from it
    t.store.set(followLockKey(me.pk), JSON.stringify({ owner: 'another window', until: NOW - 1 }));
    expect(await t.app.commitFollow(plan)).toBe('followed');
    expect(t.store.has(followLockKey(me.pk))).toBe(false);
  });

  it('another window changed the list after it was read: refused before the phone is asked', async () => {
    const t = tv();
    await t.app.start();
    t.relays.all([list(RICH_TAGS, NOW - 100)]);
    const plan = await t.app.prepareFollow(host.pk, 'follow', t.app.pairing);
    t.store.set(followMarkKey(me.pk), JSON.stringify({ at: NOW - 5, id: 'f'.repeat(64) }));
    await expect(t.app.commitFollow(plan)).rejects.toThrow(CHANGED_MEANWHILE);
    expect(t.asked).toHaveLength(0);
    expect(t.store.has(followLockKey(me.pk))).toBe(false);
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

  it('Follow when already following, Unfollow when not: nothing to confirm, sign or send', async () => {
    const t = tv();
    await t.app.start();
    t.relays.all([list(RICH_TAGS, NOW - 100)]);
    expect((await t.app.prepareFollow(friend.pk, 'follow', t.app.pairing)).tags).toBeNull();
    expect((await t.app.prepareFollow(host.pk, 'unfollow', t.app.pairing)).tags).toBeNull();
    expect(t.asked).toHaveLength(0);
    expect(t.sent).toHaveLength(0);
    // The follows row takes up the list just read.
    expect([...t.app.follows!].sort()).toEqual([friend.pk, other.pk].sort());
  });

  it('created_at after the list it replaces, when this TV’s clock is behind', async () => {
    const t = tv();
    await t.app.start();
    t.relays.all([list([['p', friend.pk]], NOW + 200)]);
    await change(t, host.pk, 'follow');
    expect(t.asked[0]!.created_at).toBe(NOW + 201);
  });

  it('at the limit: a list one short of it, followed, is signed; a list at it, followed, is refused before the phone is asked', async () => {
    const t = tv();
    await t.app.start();
    t.relays.all([list(manyFollows(LARGEST - 1), NOW - 100, '')]);
    expect(await change(t, host.pk, 'follow')).toBe('followed');
    expect(t.asked[0]!.tags).toHaveLength(LARGEST);
    expect(t.sent).toHaveLength(1);
    const u = tv();
    await u.app.start();
    u.relays.all([list(manyFollows(LARGEST), NOW - 100, '')]);
    const plan = await u.app.prepareFollow(host.pk, 'follow', u.app.pairing);
    await expect(u.app.commitFollow(plan)).rejects.toThrow(TOO_BIG);
    expect(u.asked).toHaveLength(0);
  });

  it('a list too big to sign through NIP-46: refused before the phone is asked', async () => {
    const t = tv();
    await t.app.start();
    t.relays.all([list(manyFollows(1000), NOW - 100)]);
    const plan = await t.app.prepareFollow(host.pk, 'follow', t.app.pairing);
    expect(plan.count).toBe(1000);
    await expect(t.app.commitFollow(plan)).rejects.toThrow(TOO_BIG);
    expect(t.asked).toHaveLength(0);
  });

  it('the person’s relay list can’t be read, or no relay finished sending it: refused', async () => {
    const t = tv();
    await t.app.start();
    t.relays.all([list(RICH_TAGS, NOW - 100)]);
    t.relays.outboxDown = true;
    await expect(t.app.prepareFollow(host.pk, 'follow', t.app.pairing)).rejects.toThrow(NO_RELAY_LIST);
    t.relays.outboxDown = false;
    t.relays.outboxCut = true;
    await expect(t.app.prepareFollow(host.pk, 'follow', t.app.pairing)).rejects.toThrow(NO_RELAY_LIST);
    expect(t.relays.asked).toHaveLength(0);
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

  it('sent, but no relay said OK: “may not have been saved”; never sent: “nothing was changed”; the follows row as it was', async () => {
    const t = tv();
    await t.app.start();
    t.relays.all([list(RICH_TAGS, NOW - 100)]);
    await t.app.prepareFollow(friend.pk, 'follow', t.app.pairing); // the row from the list
    const before = t.app.follows;
    t.publish = async (_e, to) => ({ ok: [], failed: to, sent: [to[0]!] });
    await expect(change(t, host.pk, 'follow')).rejects.toThrow(MAYBE_SAVED);
    t.publish = async (_e, to) => ({ ok: [], failed: to, sent: [] });
    await expect(change(t, host.pk, 'follow')).rejects.toThrow(NOT_SENT);
    t.publish = async () => { throw new Error('socket trouble'); };
    await expect(change(t, host.pk, 'follow')).rejects.toThrow(MAYBE_SAVED);
    expect([...t.app.follows!].sort()).toEqual([...before!].sort());
    expect(t.app.follows!.has(host.pk)).toBe(false);
  });

  it('signed out while sending: the sending is stopped, and nothing is taken up', async () => {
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
    t.store.delete(ACCOUNT_KEY); // signed out in another window
    t.app.reconcileAccount();
    expect(t.sent[0]!.signal!.aborted).toBe(true);
    release();
    await expect(pending).rejects.toBeInstanceOf(PairingChanged);
    expect(loadMark({ getItem: (k) => t.store.get(k) ?? null, setItem: () => undefined, removeItem: () => undefined }, me.pk)!.id).not.toBe(t.sent[0]!.event.id);
  });

  it('follow lists need no "Allow posting": the phone is asked for kind 3 without it', async () => {
    const t = tv();
    await t.app.start();
    expect(t.app.approved).toBe(false);
    t.relays.all([list([], NOW - 100)]);
    expect(await change(t, host.pk, 'follow')).toBe('followed');
    expect(t.asked).toHaveLength(1);
  });

  it('sign() refuses a follow list, even with posting allowed: only commitFollow signs one', async () => {
    const t = tv({ account: { pubkey: me.pk, pairedAt: 1, session: SESSION, approvedAt: 5 } });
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
    // The reads under way are stopped, not left to run on.
    expect(t.relays.signals.length).toBeGreaterThan(0);
    expect(t.relays.signals.every((sig) => sig?.aborted)).toBe(true);
    release();
    await expect(pending).rejects.toBeInstanceOf(PairingChanged);
    expect(t.asked).toHaveLength(0);
  });

  it('cancelled while the list is read again: the phone has answered, but nothing is sent', async () => {
    const t = tv();
    await t.app.start();
    t.relays.all([list([], NOW - 100)]);
    const plan = await t.app.prepareFollow(host.pk, 'follow', t.app.pairing);
    let release!: () => void;
    t.relays.hold = new Promise((r) => { release = r; });
    const stop = new AbortController();
    const pending = t.app.commitFollow(plan, stop.signal);
    await vi.waitFor(() => expect(t.asked).toHaveLength(1));
    stop.abort();
    release();
    await expect(pending).rejects.toBeInstanceOf(PairingChanged);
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
    await expect(pending).rejects.toBeInstanceOf(PairingChanged);
    expect(t.sent).toHaveLength(0);
  });

  it('a sign-in kept by an older version (no session): refused, nothing read or signed', async () => {
    const t = tv({ account: { pubkey: me.pk, pairedAt: 1, session: null, approvedAt: null } });
    await t.app.start();
    await expect(t.app.prepareFollow(host.pk, 'follow', t.app.pairing)).rejects.toThrow('sign in again');
    expect(t.relays.asked).toHaveLength(0);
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
  /** Each relay answers a REQ for kind 3 with its script (events, then EOSE unless told otherwise); kind 10002: nothing. */
  function relaysAnswer(script: Record<string, (Event | 'EOSE' | 'CLOSED')[]>) {
    FakeSocket.onSend = (ws, msg) => {
      if (msg[0] !== 'REQ') return;
      const sub = msg[1] as string, filter = msg[2] as Filter;
      const answer = filter.kinds?.includes(3) ? script[ws.url] ?? ['EOSE'] : ['EOSE'];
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
    const plan = await t.app.prepareFollow(host.pk, 'follow', t.app.pairing);
    expect(plan.count).toBe(1000);
    await expect(t.app.commitFollow(plan)).rejects.toThrow(TOO_BIG);
    expect(t.asked).toHaveLength(0);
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

  it('cancelled after it was sent but before any OK: sent, not ok', async () => {
    const stop = new AbortController();
    FakeSocket.onSend = (_ws, msg) => { if (msg[0] === 'EVENT') queueMicrotask(() => stop.abort()); };
    const result = await publishToRelays(event(), [R[0]!], { WS, signal: stop.signal });
    expect(result).toEqual({ ok: [], failed: [R[0]!], sent: [R[0]!] });
    expect(FakeSocket.all.every((s) => s.readyState === 3)).toBe(true);
  });
});
