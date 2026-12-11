/**
 * Follow and Unfollow (FOLLOWING, on in this version): the newest list from every relay, exactly
 * one change with everything else kept, created_at after the old list, the phone's signature
 * checked, and nothing changed when the list can't be read. The relays, phone and publishing are
 * fakes: nothing is posted.
 */
import { finalizeEvent, type Event, type EventTemplate } from 'nostr-tools/pure';
import { afterEach, describe, expect, it } from 'vitest';
import { FollowRefused, LiveApp, NO_FOLLOW_LIST, PairingChanged } from '../src/lib/app.svelte.ts';
import { changedTags, followListTemplate, newestFollowList } from '../src/lib/live/follow-edit.ts';
import { ACCOUNT_KEY, type Account } from '../src/lib/nostr/account.ts';
import { signedEvent, type QueryResult, type RelayReader } from '../src/lib/nostr/reader.ts';
import { fakeFactory } from './fake-hls.ts';
import { NOW, person } from './fixtures.ts';

const me = person(), host = person(), friend = person(), other = person(), stranger = person();
const R = ['wss://a.example.org', 'wss://b.example.org', 'wss://c.example.org'];
const SIGNER_RELAY = 'wss://signer.example.org';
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

describe('the newest list', () => {
  it('by created_at, then the lower id; signed, and theirs only', () => {
    const old = list([['p', friend.pk]], NOW - 100);
    const newer = list([['p', other.pk]], NOW - 50);
    expect(newestFollowList([old, newer], me.pk, signedEvent)).toBe(newer);
    // A forged copy dated later is not taken (its signature fails).
    const forged = { ...list([], NOW - 10), tags: [['p', stranger.pk]] } as Event;
    expect(newestFollowList([old, newer, forged], me.pk, signedEvent)).toBe(newer);
    // Someone else's list, or another kind: not theirs.
    expect(newestFollowList([list([], NOW, '', stranger)], me.pk, signedEvent)).toBeNull();
    expect(newestFollowList([{ ...finalizeEvent({ kind: 10002, created_at: NOW, tags: [], content: '' }, me.sk) }], me.pk, signedEvent)).toBeNull();
    // The same second: the lower id.
    const a = list([['p', friend.pk]], NOW - 5), b = list([['p', other.pk]], NOW - 5);
    expect(newestFollowList([a, b], me.pk, signedEvent)!.id).toBe(a.id < b.id ? a.id : b.id);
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
    const tags = changedTags(rich, friend.pk, 'unfollow')!;
    expect(tags).toEqual(RICH_TAGS.slice(1));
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

/** Relays one by one: each answers with its events (EOSE), or not at all, or never finishes. */
class Relays implements RelayReader {
  by = new Map<string, Event[] | 'down' | 'no-eose'>();
  hold: Promise<void> | null = null;
  asked: string[][] = [];
  async query(relays: string[], filters: { kinds?: number[] }[]): Promise<QueryResult> {
    // Streams, profiles, and the follows row read at sign-in (all relays at once): nothing here.
    if (!filters.some((f) => f.kinds?.includes(3)) || relays.length !== 1) return { events: [], complete: true };
    this.asked.push(relays);
    if (this.hold) await this.hold;
    const what = this.by.get(relays[0]!) ?? [];
    if (what === 'down') throw new Error('No relay answered');
    if (what === 'no-eose') return { events: [], complete: false };
    return { events: what, complete: true };
  }
  subscribe(): () => void { return () => undefined; }
}

const apps: LiveApp[] = [];
afterEach(() => { for (const a of apps.splice(0)) a.stop(); });

function tv({ account = { pubkey: me.pk, pairedAt: 1, session: SESSION, approvedAt: null } as Account | null, phone }: { account?: Account | null; phone?: (t: EventTemplate) => Promise<Event> } = {}) {
  const store = new Map<string, string>(account ? [[ACCOUNT_KEY, JSON.stringify(account)]] : []);
  const relays = new Relays();
  const asked: EventTemplate[] = [];
  const sent: { event: Event; relays: string[] }[] = [];
  let publishOk = true;
  const app = new LiveApp({
    reader: relays, storage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, v), removeItem: (k) => void store.delete(k) },
    now: () => NOW, config: async () => ({ relays: R, version: 't' }), hls: fakeFactory, verify: signedEvent,
    phone: async (_a, template) => { asked.push(structuredClone(template)); return (phone ?? (async (t) => finalizeEvent(structuredClone(t), me.sk)))(template) as never; },
    publish: async (event, to) => { sent.push({ event, relays: to }); return publishOk ? { ok: [to[0]!], failed: to.slice(1) } : { ok: [], failed: to }; },
  });
  apps.push(app);
  return { app, relays, asked, sent, store, failPublish: () => { publishOk = false; } };
}

describe('changeFollow', () => {
  it('reads every configured relay and the signer’s, one by one, and changes the newest list there', async () => {
    const t = tv();
    await t.app.start();
    const older = list([['p', friend.pk]], NOW - 500);
    const newest = list(RICH_TAGS, NOW - 100);
    t.relays.by.set(R[0]!, [older]);
    t.relays.by.set(R[1]!, [newest]);
    t.relays.by.set(R[2]!, []);
    t.relays.by.set(SIGNER_RELAY, [older]);
    expect(await t.app.changeFollow(host.pk, 'follow', t.app.pairing)).toBe('followed');
    expect(t.relays.asked.map((r) => r[0]).sort()).toEqual([...R, SIGNER_RELAY].sort());
    expect(t.asked).toHaveLength(1);
    expect(t.asked[0]).toEqual({ kind: 3, created_at: NOW, tags: [...RICH_TAGS, ['p', host.pk]], content: RELAY_JSON });
    // Sent to the configured relays, and the follows row follows at once.
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0]!.relays).toEqual(R);
    expect([...t.app.follows!].sort()).toEqual([friend.pk, other.pk, host.pk].sort());
  });

  it('Unfollow: the one p tag out, the rest and the content as they were', async () => {
    const t = tv();
    await t.app.start();
    for (const r of R) t.relays.by.set(r, [list(RICH_TAGS, NOW - 100)]);
    expect(await t.app.changeFollow(friend.pk, 'unfollow', t.app.pairing)).toBe('unfollowed');
    expect(t.asked[0]!.tags).toEqual(RICH_TAGS.slice(1));
    expect(t.asked[0]!.content).toBe(RELAY_JSON);
    expect(t.app.follows!.has(friend.pk)).toBe(false);
  });

  it('no list on any relay: refused, and nothing is signed or sent (never a list from nothing)', async () => {
    const t = tv();
    await t.app.start();
    await expect(t.app.changeFollow(host.pk, 'follow', t.app.pairing)).rejects.toThrow(NO_FOLLOW_LIST);
    expect(t.asked).toHaveLength(0);
    expect(t.sent).toHaveLength(0);
  });

  it('fewer than half the relays answering: refused, even with a list; half is enough', async () => {
    const t = tv();
    await t.app.start();
    // Four relays (three configured, one the signer's): one answers.
    t.relays.by.set(R[0]!, [list(RICH_TAGS, NOW - 100)]);
    t.relays.by.set(R[1]!, 'down');
    t.relays.by.set(R[2]!, 'no-eose');
    t.relays.by.set(SIGNER_RELAY, 'down');
    const refused = t.app.changeFollow(host.pk, 'follow', t.app.pairing);
    await expect(refused).rejects.toBeInstanceOf(FollowRefused);
    await expect(refused).rejects.toThrow(NO_FOLLOW_LIST);
    expect(t.asked).toHaveLength(0);
    // Two of four: enough.
    t.relays.by.set(R[2]!, []);
    expect(await t.app.changeFollow(host.pk, 'follow', t.app.pairing)).toBe('followed');
  });

  it('Follow when already following, Unfollow when not: nothing signed or sent', async () => {
    const t = tv();
    await t.app.start();
    for (const r of R) t.relays.by.set(r, [list(RICH_TAGS, NOW - 100)]);
    expect(await t.app.changeFollow(friend.pk, 'follow', t.app.pairing)).toBe('already-following');
    expect(await t.app.changeFollow(host.pk, 'unfollow', t.app.pairing)).toBe('not-following');
    expect(t.asked).toHaveLength(0);
    expect(t.sent).toHaveLength(0);
    // The follows row takes up the list just read.
    expect([...t.app.follows!].sort()).toEqual([friend.pk, other.pk].sort());
  });

  it('created_at after the list it replaces, when this TV’s clock is behind', async () => {
    const t = tv();
    await t.app.start();
    for (const r of R) t.relays.by.set(r, [list([['p', friend.pk]], NOW + 200)]);
    await t.app.changeFollow(host.pk, 'follow', t.app.pairing);
    expect(t.asked[0]!.created_at).toBe(NOW + 201);
  });

  it('the phone signs something else (another tag, another key): nothing is sent', async () => {
    for (const phone of [
      async (tpl: EventTemplate) => finalizeEvent({ ...structuredClone(tpl), tags: [...tpl.tags, ['p', stranger.pk]] }, me.sk),
      async (tpl: EventTemplate) => finalizeEvent(structuredClone(tpl), stranger.sk),
      async (tpl: EventTemplate) => finalizeEvent({ ...structuredClone(tpl), content: '' }, me.sk),
    ]) {
      const t = tv({ phone });
      await t.app.start();
      for (const r of R) t.relays.by.set(r, [list(RICH_TAGS, NOW - 100)]);
      await expect(t.app.changeFollow(host.pk, 'follow', t.app.pairing)).rejects.toBeInstanceOf(FollowRefused);
      expect(t.sent).toHaveLength(0);
    }
  });

  it('no relay takes it: said so, and the follows row is as it was', async () => {
    const t = tv();
    await t.app.start();
    for (const r of R) t.relays.by.set(r, [list(RICH_TAGS, NOW - 100)]);
    await t.app.loadAccountData();
    const before = t.app.follows;
    t.failPublish();
    await expect(t.app.changeFollow(host.pk, 'follow', t.app.pairing)).rejects.toThrow('No relay took the change');
    expect(t.sent).toHaveLength(1);
    expect(t.app.follows).toBe(before);
    expect(t.app.follows?.has(host.pk) ?? false).toBe(false);
  });

  it('follow lists need no "Allow posting": the phone is asked for kind 3 without it', async () => {
    const t = tv({ account: { pubkey: me.pk, pairedAt: 1, session: SESSION, approvedAt: null } });
    await t.app.start();
    expect(t.app.approved).toBe(false);
    for (const r of R) t.relays.by.set(r, [list([], NOW - 100)]);
    expect(await t.app.changeFollow(host.pk, 'follow', t.app.pairing)).toBe('followed');
    expect(t.asked).toHaveLength(1);
  });

  it('signed out while the list is read: cancelled, nothing signed', async () => {
    const t = tv();
    await t.app.start();
    for (const r of R) t.relays.by.set(r, [list([], NOW - 100)]);
    let release!: () => void;
    t.relays.hold = new Promise((r) => { release = r; });
    const pending = t.app.changeFollow(host.pk, 'follow', t.app.pairing);
    t.store.delete(ACCOUNT_KEY); // signed out in another window
    release();
    await expect(pending).rejects.toBeInstanceOf(PairingChanged);
    expect(t.asked).toHaveLength(0);
    expect(t.sent).toHaveLength(0);
  });

  it('cancelled while the list is read (the dialog closed): the phone is never asked', async () => {
    const t = tv();
    await t.app.start();
    for (const r of R) t.relays.by.set(r, [list([], NOW - 100)]);
    let release!: () => void;
    t.relays.hold = new Promise((r) => { release = r; });
    const stop = new AbortController();
    const pending = t.app.changeFollow(host.pk, 'follow', t.app.pairing, stop.signal);
    stop.abort();
    release();
    await expect(pending).rejects.toBeInstanceOf(PairingChanged);
    expect(t.asked).toHaveLength(0);
    expect(t.sent).toHaveLength(0);
  });

  it('another account while the phone is asked: cancelled, nothing sent', async () => {
    let answer!: () => void;
    const t = tv({ phone: (tpl) => new Promise((resolve) => { answer = () => resolve(finalizeEvent(structuredClone(tpl), me.sk)); }) });
    await t.app.start();
    for (const r of R) t.relays.by.set(r, [list([], NOW - 100)]);
    const pending = t.app.changeFollow(host.pk, 'follow', t.app.pairing);
    await new Promise((r) => setTimeout(r, 0));
    expect(t.asked).toHaveLength(1);
    t.store.set(ACCOUNT_KEY, JSON.stringify({ pubkey: stranger.pk, pairedAt: 2, session: { ...SESSION, clientSecret: 'd'.repeat(64) }, approvedAt: null }));
    answer();
    await expect(pending).rejects.toBeInstanceOf(PairingChanged);
    expect(t.sent).toHaveLength(0);
  });

  it('a sign-in kept by an older version (no session): refused, nothing read or signed', async () => {
    const t = tv({ account: { pubkey: me.pk, pairedAt: 1, session: null, approvedAt: null } });
    await t.app.start();
    await expect(t.app.changeFollow(host.pk, 'follow', t.app.pairing)).rejects.toThrow('sign in again');
    expect(t.asked).toHaveLength(0);
  });
});
