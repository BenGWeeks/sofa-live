/**
 * The account across windows and after a suspend: what is stored is the truth. Signing out in
 * another window (or signing in there as someone else) stops everything for the old pairing
 * here: its signing, its approval, its follows. And a sign-out this TV's storage won't take is
 * not reported as one. (Posting unlocked here, as the test build has it, to have signing to stop.)
 */
import { finalizeEvent, type EventTemplate } from 'nostr-tools/pure';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../shared/features.ts', () => ({ CHAT_POSTING: true, ZAPS: false }));

import { LiveApp, PairingChanged } from '../src/lib/app.svelte.ts';
import { ACCOUNT_KEY, type Account } from '../src/lib/nostr/account.ts';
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
    publish: async () => ({ ok: [], failed: [] }),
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
    expect(other.app.signOut()).toBe(true);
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
    expect(tv.app.signOut()).toBe(false);
    // Still stored, so still shown as signed in (a restart would be); signing was stopped anyway.
    expect(store.m.has(ACCOUNT_KEY)).toBe(true);
    expect(tv.app.account?.pubkey).toBe(me.pk);
    await expect(pending).rejects.toBeInstanceOf(PairingChanged);
    store.refuseRemove(false);
    expect(tv.app.signOut()).toBe(true);
    expect(store.m.has(ACCOUNT_KEY)).toBe(false);
    expect(tv.app.account).toBeNull();
  });
});
