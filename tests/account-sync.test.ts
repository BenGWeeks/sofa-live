/**
 * The account across windows and after a suspend: what is stored is the truth. Signing out in
 * another window (or signing in there as someone else) stops everything for the old pairing
 * here: its signing, its approval, its follows. And a sign-out this TV's storage won't take is
 * not reported as one. (Posting unlocked here, as the test build has it, to have signing to stop.)
 */
import { finalizeEvent, type EventTemplate } from 'nostr-tools/pure';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../shared/features.ts', () => ({ CHAT_POSTING: true, ZAPS: false, FOLLOWING: false }));

import { LiveApp, PairingChanged } from '../src/lib/app.svelte.ts';
import { ACCOUNT_KEY, pairingId, type Account } from '../src/lib/nostr/account.ts';
import { SETTINGS_KEY } from '../src/lib/settings.ts';
import { MAX_KNOWN } from '../src/lib/live/streams.ts';
import { liveEvent } from './fixtures.ts';
import { signedEvent } from '../src/lib/nostr/reader.ts';
import { fakeFactory } from './fake-hls.ts';
import { FakeReader, followsEvent, NOW, person } from './fixtures.ts';

const me = person(), other = person(), friend = person(), pal = person();
const SESSION = { clientSecret: 'c'.repeat(64), bunker: { pubkey: 'b'.repeat(64), relays: ['wss://relay.example.org'] } };
const mine: Account = { pubkey: me.pk, pairedAt: 1, session: SESSION, approvedAt: 5 };
const theirs: Account = { pubkey: other.pk, pairedAt: 2, session: { ...SESSION, clientSecret: 'd'.repeat(64) }, approvedAt: null };

/** Storage shared by every window of the app, as localStorage is. */
function shared(account: Account | null) {
  const m = new Map<string, string>(account ? [[ACCOUNT_KEY, JSON.stringify(account)]] : []);
  let refuseRemove = false;
  return {
    m,
    refuseRemove: (v: boolean) => { refuseRemove = v; },
    storage: {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, v),
      removeItem: (k: string) => { if (refuseRemove) throw new Error('QuotaExceededError'); m.delete(k); },
    },
  };
}

const apps: LiveApp[] = [];
const unwatch: (() => void)[] = [];
afterEach(() => { for (const u of unwatch.splice(0)) u(); for (const a of apps.splice(0)) a.stop(); });

/** A window of the app; its phone never answers until told to (`answer`). */
function windowOf(store: ReturnType<typeof shared>) {
  const asked: EventTemplate[] = [];
  let answer: (() => void) | null = null;
  const app = new LiveApp({
    reader: new FakeReader([followsEvent(me, [friend.pk]), followsEvent(other, [pal.pk])]),
    storage: store.storage, now: () => NOW, config: async () => ({ relays: ['wss://relay.example.org'], version: 't' }), hls: fakeFactory, verify: signedEvent,
    phone: (_account, template, { signal }) => new Promise((resolve, reject) => {
      asked.push(template);
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
      answer = () => resolve(finalizeEvent(template, me.sk));
    }),
    publish: async () => ({ ok: [], failed: [], sent: [] }),
  });
  apps.push(app);
  return { app, asked, answer: () => answer?.() };
}

const chat = (): EventTemplate => ({ kind: 1311, created_at: NOW, tags: [['a', `30311:${'a'.repeat(64)}:x`, '', 'root']], content: 'hi' });

describe('the account across windows', () => {
  it('signed out in another window: here, the session, approval and follows go, and signing waiting on the phone stops', async () => {
    const store = shared(mine);
    const tv = windowOf(store), other = windowOf(store);
    await tv.app.start();
    await other.app.start();
    unwatch.push(tv.app.watchAccount(window));
    await vi.waitFor(() => expect(tv.app.follows).toEqual(new Set([friend.pk])));
    expect(tv.app.approved).toBe(true);
    const pending = tv.app.sign(chat(), tv.app.pairing);
    await vi.waitFor(() => expect(tv.asked).toHaveLength(1));
    // The other window signs out; this one hears of it.
    expect(await other.app.signOut(other.app.pairing, other.app.accountsRev())).toBe('signed-out');
    window.dispatchEvent(new StorageEvent('storage', { key: ACCOUNT_KEY }));
    await expect(pending).rejects.toBeInstanceOf(PairingChanged);
    expect(tv.app.account).toBeNull();
    expect(tv.app.approved).toBe(false);
    expect(tv.app.follows).toBeNull();
    tv.answer(); // the phone answers late: nothing comes of it
    await expect(tv.app.sign(chat(), `${me.pk}:1`)).rejects.toThrow(/changed/);
  });

  it('coming back from a suspend (shown again): the same, with no storage event', async () => {
    const store = shared(mine);
    const tv = windowOf(store);
    await tv.app.start();
    unwatch.push(tv.app.watchAccount(window));
    store.m.delete(ACCOUNT_KEY); // signed out elsewhere while this one slept; no event reached it
    expect(tv.app.approved).toBe(true);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(tv.app.account).toBeNull();
    // Signed in again elsewhere, as someone else: taken up here, with their follows, not approved.
    store.m.set(ACCOUNT_KEY, JSON.stringify(theirs));
    window.dispatchEvent(new Event('pageshow'));
    expect(tv.app.account?.pubkey).toBe(other.pk);
    expect(tv.app.approved).toBe(false);
    await vi.waitFor(() => expect(tv.app.follows).toEqual(new Set([pal.pk])));
  });

  it('the same pairing: only its approval is taken from storage, and nothing is stopped', async () => {
    const store = shared({ ...mine, approvedAt: null });
    const tv = windowOf(store);
    await tv.app.start();
    expect(tv.app.approved).toBe(false);
    store.m.set(ACCOUNT_KEY, JSON.stringify(mine)); // "Allow posting" in another window
    tv.app.reconcileAccount();
    expect(tv.app.approved).toBe(true);
    await vi.waitFor(() => expect(tv.app.follows).toEqual(new Set([friend.pk])));
    const pending = tv.app.sign(chat(), tv.app.pairing);
    await vi.waitFor(() => expect(tv.asked).toHaveLength(1));
    tv.app.reconcileAccount();
    tv.answer();
    await expect(pending).resolves.toMatchObject({ kind: 1311, pubkey: me.pk });
  });

  it('a pairing stored as another (a new client key) is another pairing', async () => {
    const store = shared(mine);
    const tv = windowOf(store);
    await tv.app.start();
    store.m.set(ACCOUNT_KEY, JSON.stringify({ ...mine, session: { ...SESSION, clientSecret: 'e'.repeat(64) } }));
    tv.app.reconcileAccount();
    expect(tv.app.account?.session?.clientSecret).toBe('e'.repeat(64));
    expect(tv.app.approved).toBe(true); // as stored for it
    expect(tv.app.follows).toBeNull(); // read again for it
  });
});

describe('only what this build can post', () => {
  it('chat unlocked, zaps not: a zap request (or any other kind) never reaches the phone', async () => {
    const tv = windowOf(shared(mine));
    await tv.app.start();
    for (const kind of [9734, 1, 3]) {
      await expect(tv.app.sign({ ...chat(), kind }, tv.app.pairing)).rejects.toThrow(/can’t post that/);
    }
    expect(tv.asked).toEqual([]);
  });
});

describe('signing out', () => {
  it('if this TV’s storage won’t forget the sign-in, it isn’t called signed out', async () => {
    const store = shared(mine);
    const tv = windowOf(store);
    await tv.app.start();
    const pending = tv.app.sign(chat(), tv.app.pairing);
    await vi.waitFor(() => expect(tv.asked).toHaveLength(1));
    store.refuseRemove(true);
    expect(await tv.app.signOut(tv.app.pairing, tv.app.accountsRev())).toBe('not-forgotten');
    // Still stored, so still shown as signed in (a restart would be); signing was stopped anyway.
    expect(store.m.has(ACCOUNT_KEY)).toBe(true);
    expect(tv.app.account?.pubkey).toBe(me.pk);
    await expect(pending).rejects.toBeInstanceOf(PairingChanged);
    store.refuseRemove(false);
    expect(await tv.app.signOut(tv.app.pairing, tv.app.accountsRev())).toBe('signed-out');
    expect(store.m.has(ACCOUNT_KEY)).toBe(false);
    expect(tv.app.account).toBeNull();
  });
});

describe('review of d5ab9af: stale writes never undo a sign-out', () => {
  it('the reviewer’s replay: B confirms an "Allow posting" left open after A signed out; nothing is written back', async () => {
    const store = shared({ ...mine, approvedAt: null });
    const a = windowOf(store), b = windowOf(store);
    await a.app.start();
    await b.app.start();
    const pairing = b.app.pairing; // B's "Allow posting" was opened for this
    expect(await a.app.signOut(a.app.pairing, a.app.accountsRev())).toBe('signed-out');
    // B hasn't heard yet (no storage event), and the person confirms.
    expect(b.app.approve(pairing)).toBe('changed');
    expect(store.m.has(ACCOUNT_KEY)).toBe(false);
    expect(b.app.account).toBeNull();
    a.app.reconcileAccount();
    expect(a.app.account).toBeNull();
    expect(a.app.approved).toBe(false);
  });

  it('approval writes only the approval, into what is stored now', async () => {
    const store = shared({ ...mine, approvedAt: null });
    const b = windowOf(store);
    await b.app.start();
    const pairing = b.app.pairing;
    // Another pairing stored meanwhile (signed in as someone else elsewhere): refused, left alone.
    store.m.set(ACCOUNT_KEY, JSON.stringify(theirs));
    expect(b.app.approve(pairing)).toBe('changed');
    expect(JSON.parse(store.m.get(ACCOUNT_KEY)!)).toEqual(theirs);
    // The same pairing: only approvedAt changes in what is stored.
    store.m.set(ACCOUNT_KEY, JSON.stringify({ ...mine, approvedAt: null }));
    b.app.reconcileAccount();
    expect(b.app.approve(b.app.pairing)).toBe('approved');
    expect(JSON.parse(store.m.get(ACCOUNT_KEY)!)).toEqual({ ...mine, approvedAt: NOW });
  });

  it('approval changes nothing else in what is stored, even if this window holds an older copy of it', async () => {
    const store = shared({ ...mine, approvedAt: null });
    const b = windowOf(store);
    await b.app.start();
    // The same pairing, stored again elsewhere with other relays; this window still has the old copy.
    const newer = { ...mine, approvedAt: null, session: { ...SESSION, bunker: { ...SESSION.bunker, relays: ['wss://relay2.example.org'] } } };
    store.m.set(ACCOUNT_KEY, JSON.stringify(newer));
    expect(b.app.approve(b.app.pairing)).toBe('approved');
    expect(JSON.parse(store.m.get(ACCOUNT_KEY)!)).toEqual({ ...newer, approvedAt: NOW });
  });

  it('signing reads what is stored before and after the phone: a sign-out elsewhere (with no event) stops it', async () => {
    const store = shared(mine);
    const b = windowOf(store);
    await b.app.start();
    const pairing = b.app.pairing;
    store.m.delete(ACCOUNT_KEY); // signed out elsewhere; B has heard nothing
    await expect(b.app.sign(chat(), pairing)).rejects.toBeInstanceOf(PairingChanged);
    expect(b.asked).toEqual([]);
    // Signed in again (same pairing) and asked; signed out while the phone is answering.
    store.m.set(ACCOUNT_KEY, JSON.stringify(mine));
    b.app.reconcileAccount();
    const pending = b.app.sign(chat(), b.app.pairing);
    await vi.waitFor(() => expect(b.asked).toHaveLength(1));
    store.m.delete(ACCOUNT_KEY);
    b.answer();
    await expect(pending).rejects.toBeInstanceOf(PairingChanged);
  });

  it('a sign-out confirmed for one pairing does nothing once another is stored', async () => {
    const store = shared(mine);
    const tv = windowOf(store);
    await tv.app.start();
    const pairing = tv.app.pairing;
    store.m.set(ACCOUNT_KEY, JSON.stringify(theirs));
    expect(await tv.app.signOut(pairing, tv.app.accountsRev())).toBe('changed');
    expect(JSON.parse(store.m.get(ACCOUNT_KEY)!)).toEqual(theirs);
    expect(tv.app.account?.pubkey).toBe(other.pk);
  });

  it('a sign-in this TV can’t save is not shown: whoever is stored stays', async () => {
    const store = shared(mine);
    const tv = windowOf(store);
    await tv.app.start();
    store.storage.setItem = () => { throw new Error('QuotaExceededError'); };
    expect(await tv.app.signIn({ pubkey: other.pk, session: theirs.session! })).toBe(false);
    expect(tv.app.account?.pubkey).toBe(me.pk);
    expect(JSON.parse(store.m.get(ACCOUNT_KEY)!).pubkey).toBe(me.pk);
  });

  it('each pairing has its own id: the same person, paired again in the same second, is another pairing', () => {
    const again: Account = { ...mine, session: { ...SESSION, clientSecret: 'e'.repeat(64) } };
    expect(pairingId(mine)).not.toBe(pairingId(again));
    expect(pairingId({ ...mine })).toBe(pairingId(mine));
    expect(pairingId(mine).startsWith(`${me.pk}:`)).toBe(true);
  });
});

describe('review of d5ab9af: Hide adult streams across windows', () => {
  it('switched on in one window: the other follows on the storage event, and on coming back', async () => {
    const store = shared(null);
    store.m.set(SETTINGS_KEY, JSON.stringify({ hideAdult: false }));
    const reader = new FakeReader([liveEvent(friend, { d: 'x', topics: ['nsfw'], streaming: 'https://tv.example.org/x.m3u8' })]);
    const make = () => { const w = new LiveApp({ reader, storage: store.storage, now: () => NOW, config: async () => ({ relays: ['wss://relay.example.org'], version: 't' }), hls: fakeFactory, verify: signedEvent }); apps.push(w); return w; };
    const one = make(), two = make();
    await one.start();
    await two.start();
    unwatch.push(two.watchAccount(window));
    expect(two.visible).toHaveLength(1);
    one.setHideAdult(true);
    window.dispatchEvent(new StorageEvent('storage', { key: SETTINGS_KEY }));
    expect(two.settings.hideAdult).toBe(true);
    expect(two.visible).toHaveLength(0);
    // Off again in the first, missed by the second until it is shown again.
    one.setHideAdult(false);
    window.dispatchEvent(new Event('focus'));
    expect(two.visible).toHaveLength(1);
  });
});

describe('review of a391ff7: what a refused write says, and does', () => {
  it('a refused approval write is "not-saved", not "changed": nothing changes, here or in storage', async () => {
    const store = shared({ ...mine, approvedAt: null });
    const tv = windowOf(store);
    await tv.app.start();
    store.storage.setItem = () => { throw new Error('QuotaExceededError'); };
    expect(tv.app.approve(tv.app.pairing)).toBe('not-saved');
    expect(tv.app.approved).toBe(false);
    expect(JSON.parse(store.m.get(ACCOUNT_KEY)!)).toEqual({ ...mine, approvedAt: null });
  });

  it('Hide adult streams that storage won’t take is not switched: no tile goes, and focus has nothing to undo', async () => {
    const store = shared(null);
    store.m.set(SETTINGS_KEY, JSON.stringify({ hideAdult: false }));
    const reader = new FakeReader([liveEvent(friend, { d: 'x', topics: ['nsfw'], streaming: 'https://tv.example.org/x.m3u8' })]);
    const tv = new LiveApp({ reader, storage: store.storage, now: () => NOW, config: async () => ({ relays: ['wss://relay.example.org'], version: 't' }), hls: fakeFactory, verify: signedEvent });
    apps.push(tv);
    await tv.start();
    unwatch.push(tv.watchAccount(window));
    expect(tv.visible).toHaveLength(1);
    store.storage.setItem = () => { throw new Error('QuotaExceededError'); };
    expect(tv.setHideAdult(true)).toBe(false);
    expect(tv.settings.hideAdult).toBe(false);
    expect(tv.visible).toHaveLength(1);
    window.dispatchEvent(new Event('focus'));
    expect(tv.settings.hideAdult).toBe(false);
    expect(tv.visible).toHaveLength(1);
  });
});

describe('review of a391ff7: the cap ranks with this TV’s setting', () => {
  it('with Hide adult streams off, the playable adult stream outlives 2,000 newer ended ones, read after read', async () => {
    const store = shared(null);
    store.m.set(SETTINGS_KEY, JSON.stringify({ hideAdult: false }));
    const adult = liveEvent(friend, { d: 'adult', at: NOW - 600, topics: ['nsfw'], streaming: 'https://tv.example.org/x.m3u8' });
    const base = liveEvent(pal, { at: NOW - 60, status: 'ended' });
    const ended = Array.from({ length: MAX_KNOWN }, (_, i) => ({ ...base, id: `e${i}`.padStart(64, '0'), tags: base.tags.map((t) => (t[0] === 'd' ? ['d', `e${i}`] : t)) }));
    const reader = new FakeReader([adult, ...ended]);
    // Copies, not re-signed: this check takes any, to stay quick.
    const tv = new LiveApp({ reader, storage: store.storage, now: () => NOW, config: async () => ({ relays: ['wss://relay.example.org'], version: 't' }), hls: fakeFactory, verify: () => true });
    apps.push(tv);
    await tv.start();
    expect(tv.visible.map((s) => s.key)).toEqual([`${friend.pk}:adult`]);
  });
});
