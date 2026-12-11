/**
 * Several accounts on one TV (as in Sofa Podcasts and Sofa Market): up to four phone pairings,
 * one active. Switching is signing out of one and in as another without forgetting anyone, so
 * everything of the old account stops (its signing, its follows) and the new one's is read.
 * The phone not answering marks its account until it signs again; Pair again replaces the
 * session. The phone, relays and storage are fakes: nothing is posted.
 */
import { finalizeEvent, type EventTemplate } from 'nostr-tools/pure';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../shared/features.ts', () => ({ CHAT_POSTING: true, ZAPS: false, FOLLOWING: false }));

import { LiveApp, NotAllowed, PairingChanged } from '../src/lib/app.svelte.ts';
import {
  ACCOUNT_KEY, ACCOUNTS_KEY, ACCOUNTS_REV_KEY, loadAccounts, MAX_ACCOUNTS, pairingId, PHONE_SILENT, PhoneSilent, saveAccounts, signOnPhone, type Account, type PublishOptions, type SavedSession,
} from '../src/lib/nostr/account.ts';
import { signedEvent } from '../src/lib/nostr/reader.ts';
import { fakeFactory } from './fake-hls.ts';
import { FakeLocks } from './fake-locks.ts';
import { FakeSocket } from './fake-socket.ts';
import { FakeReader, followsEvent, NOW, person, type Person } from './fixtures.ts';

const a = person(), b = person(), c = person(), d = person(), e = person();
const friendOfA = person(), friendOfB = person();
const RELAY = 'wss://relay.example.org';
const session = (n: string): SavedSession => ({ clientSecret: n.repeat(64), bunker: { pubkey: 'b'.repeat(64), relays: [RELAY] } });
const ACCOUNT_A: Account = { pubkey: a.pk, pairedAt: 1, session: session('1'), approvedAt: 5 };

/** Storage shared by every window of the app, as localStorage is; writes to `refuse`d keys fail. */
function shared(active: Account | null = ACCOUNT_A) {
  const m = new Map<string, string>(active ? [[ACCOUNT_KEY, JSON.stringify(active)]] : []);
  const refused = new Set<string>(), unreadable = new Set<string>();
  return {
    m, refused, unreadable,
    storage: {
      getItem: (k: string) => { if (unreadable.has(k)) throw new Error('SecurityError'); return m.get(k) ?? null; },
      setItem: (k: string, v: string) => { if (refused.has(k)) throw new Error('QuotaExceededError'); m.set(k, v); },
      removeItem: (k: string) => { if (refused.has(k)) throw new Error('QuotaExceededError'); m.delete(k); },
    },
  };
}

const apps: LiveApp[] = [];
const unwatch: (() => void)[] = [];
afterEach(() => {
  for (const u of unwatch.splice(0)) u();
  for (const x of apps.splice(0)) x.stop();
  for (const s of FakeSocket.all) s.close();
  FakeSocket.all = []; FakeSocket.onSend = null;
});

const people = new Map([a, b, c, d, e].map((p) => [p.pk, p]));

/** A window of the app. Its phone signs as whoever is asked for, unless told to wait or to be silent. */
function windowOf(store: ReturnType<typeof shared>, locks?: FakeLocks) {
  const asked: { pubkey: string; template: EventTemplate }[] = [];
  const phone = { mode: 'answer' as 'answer' | 'wait' | 'silent' };
  const sends: PublishOptions[] = [];
  const holdSends = { on: false };
  const app = new LiveApp({
    reader: new FakeReader([followsEvent(a, [friendOfA.pk]), followsEvent(b, [friendOfB.pk])]),
    storage: store.storage, now: () => NOW, config: async () => ({ relays: [RELAY], version: 't' }), hls: fakeFactory, verify: signedEvent,
    phone: (account, template, { signal }) => new Promise((resolve, reject) => {
      asked.push({ pubkey: account.pubkey, template });
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
      if (phone.mode === 'silent') reject(new PhoneSilent());
      else if (phone.mode === 'answer') resolve(finalizeEvent(template, (people.get(account.pubkey) as Person).sk));
    }),
    publish: (_event, to, options) => {
      sends.push(options ?? {});
      if (!holdSends.on) return Promise.resolve({ ok: to, failed: [], sent: to });
      return new Promise((resolve) => options?.signal?.addEventListener('abort', () => resolve({ ok: [], failed: to, sent: [] }), { once: true }));
    },
    ...(locks ? { locks: locks as unknown as LockManager } : {}),
  });
  apps.push(app);
  return { app, asked, phone, sends, holdSends };
}

const chat = (): EventTemplate => ({ kind: 1311, created_at: NOW, tags: [['a', `30311:${'a'.repeat(64)}:x`, '', 'root']], content: 'hi' });
const paired = (p: Person, n: string) => ({ pubkey: p.pk, session: session(n) });
const stored = (store: ReturnType<typeof shared>) => loadAccounts(store.storage);
const activeKey = (store: ReturnType<typeof shared>) => (JSON.parse(store.m.get(ACCOUNT_KEY) ?? 'null') as Account | null)?.pubkey ?? null;

describe('migration', () => {
  it('one account signed in before there were several: it is account 1, active, and nothing else changes', async () => {
    const store = shared();
    const before = store.m.get(ACCOUNT_KEY);
    const tv = windowOf(store);
    await tv.app.start();
    await vi.waitFor(() => expect(tv.app.follows).toEqual(new Set([friendOfA.pk])));
    expect(tv.app.accounts.map((x) => x.pubkey)).toEqual([a.pk]);
    expect(tv.app.account).toEqual(ACCOUNT_A);
    expect(tv.app.approved).toBe(true);
    expect(store.m.get(ACCOUNT_KEY)).toBe(before); // not even rewritten
    expect(store.m.has(ACCOUNTS_KEY)).toBe(false);
    // The first change of accounts writes the list, with it first.
    expect(await tv.app.signIn(paired(b, '2'))).toBe(true);
    expect(stored(store).map((x) => [x.pubkey, x.approvedAt])).toEqual([[a.pk, 5], [b.pk, null]]);
  });

  it('the list as stored: one entry per person (the first), and a mark on an older pairing of the active one isn’t carried to the new', () => {
    const store = shared({ ...ACCOUNT_A, session: session('9'), pairedAt: 9 });
    store.m.set(ACCOUNTS_KEY, JSON.stringify([
      { ...ACCOUNT_A, usedAt: 1, silent: true },
      { ...ACCOUNT_A, session: session('2'), usedAt: 2, silent: false },
      { pubkey: b.pk, pairedAt: 3, session: session('3'), approvedAt: null, usedAt: 3, silent: true },
      { pubkey: b.pk, pairedAt: 4, session: session('4'), approvedAt: null, usedAt: 4, silent: false },
    ]));
    expect(stored(store).map((x) => [x.pubkey, x.session?.clientSecret, x.silent])).toEqual([[a.pk, '9'.repeat(64), false], [b.pk, '3'.repeat(64), true]]);
  });

  it('a list entry older than the active account (written before an approval): the active one is taken as stored', () => {
    const store = shared({ ...ACCOUNT_A, approvedAt: 9 });
    saveAccounts(store.storage, [{ ...ACCOUNT_A, usedAt: 1, silent: false }]);
    expect(stored(store)[0]!.approvedAt).toBe(9);
  });
});

describe('add, switch and sign out', () => {
  it('Add account: the new one is active, the first is kept (with its approval); switching back needs no phone', async () => {
    const store = shared();
    const tv = windowOf(store);
    await tv.app.start();
    const first = tv.app.pairing;
    expect(await tv.app.signIn(paired(b, '2'))).toBe(true);
    expect(tv.app.account?.pubkey).toBe(b.pk);
    expect(tv.app.approved).toBe(false); // Allow posting is per pairing
    await vi.waitFor(() => expect(tv.app.follows).toEqual(new Set([friendOfB.pk])));
    expect(tv.app.accounts.map((x) => x.pubkey)).toEqual([a.pk, b.pk]);
    expect(await tv.app.switchTo(a.pk)).toBe('switched');
    expect(tv.app.pairing).toBe(first); // the same pairing, as it was
    expect(tv.app.approved).toBe(true);
    await vi.waitFor(() => expect(tv.app.follows).toEqual(new Set([friendOfA.pk])));
    expect(tv.asked).toEqual([]);
    expect(activeKey(store)).toBe(a.pk);
  });

  it('a switch stops signing waiting on the phone for the old account, and a dialog bound to it is refused', async () => {
    const store = shared();
    const tv = windowOf(store);
    await tv.app.start();
    await tv.app.signIn(paired(b, '2'));
    await tv.app.switchTo(a.pk);
    tv.phone.mode = 'wait';
    const pairingOfA = tv.app.pairing;
    const pending = tv.app.sign(chat(), pairingOfA);
    await vi.waitFor(() => expect(tv.asked).toHaveLength(1));
    expect(await tv.app.switchTo(b.pk)).toBe('switched');
    await expect(pending).rejects.toBeInstanceOf(PairingChanged);
    await expect(tv.app.sign(chat(), pairingOfA)).rejects.toBeInstanceOf(PairingChanged);
    expect(tv.app.stillSignedIn(pairingOfA)).toBe(false);
  });

  it('choosing the account already active changes nothing (and stops nothing)', async () => {
    const store = shared();
    const tv = windowOf(store);
    await tv.app.start();
    tv.phone.mode = 'wait';
    const pending = tv.app.sign(chat(), tv.app.pairing);
    await vi.waitFor(() => expect(tv.asked).toHaveLength(1));
    expect(await tv.app.switchTo(a.pk)).toBe('already');
    let settled = false;
    void pending.then(() => { settled = true; }, () => { settled = true; });
    await new Promise((r) => setTimeout(r, 10));
    expect(settled).toBe(false);
  });

  it('an account not paired (or no longer): gone, and nothing changes', async () => {
    const store = shared();
    const tv = windowOf(store);
    await tv.app.start();
    expect(await tv.app.switchTo(c.pk)).toBe('gone');
    expect(tv.app.account?.pubkey).toBe(a.pk);
  });

  it('sign out of the active account: the most recently used of the others is active; of the last: signed out, and nothing kept', async () => {
    const store = shared();
    const tv = windowOf(store);
    await tv.app.start();
    await tv.app.signIn(paired(b, '2'));
    await tv.app.signIn(paired(c, '3'));
    await tv.app.switchTo(a.pk); // used: b, c, then a
    expect(await tv.app.signOut(tv.app.pairing, tv.app.accountsRev())).toBe('signed-out');
    expect(tv.app.account?.pubkey).toBe(c.pk); // c was used after b
    expect(tv.app.accounts.map((x) => x.pubkey)).toEqual([b.pk, c.pk]);
    await vi.waitFor(() => expect(tv.app.follows).toEqual(new Set()));
    expect(await tv.app.signOut(tv.app.pairing, tv.app.accountsRev())).toBe('signed-out');
    expect(tv.app.account?.pubkey).toBe(b.pk);
    expect(await tv.app.signOut(tv.app.pairing, tv.app.accountsRev())).toBe('signed-out');
    expect(tv.app.account).toBeNull();
    expect(tv.app.accounts).toEqual([]);
    expect([...store.m.keys()].filter((k) => k === ACCOUNT_KEY || k === ACCOUNTS_KEY)).toEqual([]);
  });

  it('sign out of another account: only it goes (its pairing and approval); the active one stays and nothing of it stops', async () => {
    const store = shared();
    const tv = windowOf(store);
    await tv.app.start();
    await tv.app.signIn(paired(b, '2'));
    const pairingOfA = pairingId(tv.app.accounts.find((x) => x.pubkey === a.pk)!);
    expect(tv.app.approve(tv.app.pairing)).toBe('approved');
    tv.phone.mode = 'wait';
    const pending = tv.app.sign(chat(), tv.app.pairing).catch((err: unknown) => err);
    expect(await tv.app.forgetAccount(pairingOfA, tv.app.pairing, tv.app.accountsRev())).toBe('signed-out');
    expect(tv.app.account?.pubkey).toBe(b.pk);
    expect(stored(store).map((x) => x.pubkey)).toEqual([b.pk]);
    expect(await tv.app.forgetAccount(pairingOfA, tv.app.pairing, tv.app.accountsRev())).toBe('changed'); // already gone
    expect(await Promise.race([pending, new Promise((r) => setTimeout(() => r('still waiting'), 10))])).toBe('still waiting');
  });

  it('a sign-out waiting its turn while another window switches: changed, and whoever was switched to stays', async () => {
    const store = shared();
    const locks = new FakeLocks();
    const one = windowOf(store, locks), two = windowOf(store, locks);
    await one.app.start();
    await one.app.signIn(paired(b, '2'));
    await one.app.switchTo(a.pk);
    await two.app.start();
    let release!: () => void;
    const held = locks.request(`sofa-live-follow:${a.pk}`, () => new Promise<void>((r) => { release = r; })); // A's change, in a window that can't be told
    const out = two.app.signOut(two.app.pairing, two.app.accountsRev()); // for A
    await new Promise((r) => setTimeout(r, 5));
    store.m.set(ACCOUNT_KEY, JSON.stringify({ pubkey: b.pk, pairedAt: NOW, session: session('2'), approvedAt: null })); // switched elsewhere meanwhile (as the list has B)
    const accounts = store.m.get(ACCOUNTS_KEY);
    release();
    await held;
    expect(await out).toBe('changed');
    expect(activeKey(store)).toBe(b.pk);
    expect(store.m.get(ACCOUNTS_KEY)).toBe(accounts);
  });

  it('“Sign out of B?” (not active) while a follow change of A’s holds the lock: done at once, without the lock; made stale by a switch meanwhile: refused', async () => {
    const store = shared();
    const locks = new FakeLocks();
    const tv = windowOf(store, locks);
    await tv.app.start();
    await tv.app.signIn(paired(b, '2'));
    await tv.app.signIn(paired(c, '3'));
    await tv.app.switchTo(a.pk);
    const opening = tv.app.pairing;
    const ofB = pairingId(tv.app.accounts.find((x) => x.pubkey === b.pk)!), ofC = pairingId(tv.app.accounts.find((x) => x.pubkey === c.pk)!);
    let release!: () => void;
    const held = locks.request(`sofa-live-follow:${a.pk}`, () => new Promise<void>((r) => { release = r; }));
    const asked = locks.asked.length;
    expect(await tv.app.forgetAccount(ofB, opening, tv.app.accountsRev())).toBe('signed-out'); // nothing to wait for
    expect(locks.asked).toHaveLength(asked);
    const rev = tv.app.accountsRev();
    store.m.set(ACCOUNT_KEY, JSON.stringify({ pubkey: c.pk, pairedAt: NOW, session: session('3'), approvedAt: null })); // switched elsewhere
    expect(await tv.app.forgetAccount(ofC, opening, rev)).toBe('changed');
    expect(stored(store).map((x) => x.pubkey)).toEqual([a.pk, c.pk]);
    release();
    await held;
  });

  it('Pair again answered while another window’s change holds the lock, and the account is removed meanwhile: dropped', async () => {
    const store = shared();
    const locks = new FakeLocks();
    const tv = windowOf(store, locks);
    await tv.app.start();
    await tv.app.signIn(paired(b, '2'));
    const bound = { active: tv.app.pairing, rev: tv.app.accountsRev(), target: pairingId(tv.app.accounts.find((x) => x.pubkey === a.pk)!) };
    let release!: () => void;
    const held = locks.request(`sofa-live-follow:${b.pk}`, () => new Promise<void>((r) => { release = r; }));
    const answer = tv.app.signIn(paired(a, '7'), undefined, bound);
    await new Promise((r) => setTimeout(r, 5));
    saveAccounts(store.storage, stored(store).filter((x) => x.pubkey !== a.pk)); // signed out of A in another window
    release();
    await held;
    expect(await answer).toBe('changed');
    expect(stored(store).map((x) => x.pubkey)).toEqual([b.pk]);
  });

  it('an answer dropped as stale stops nothing under way for the active account', async () => {
    const store = shared();
    const tv = windowOf(store);
    await tv.app.start();
    tv.phone.mode = 'wait';
    const pending = tv.app.sign(chat(), tv.app.pairing).catch((err: unknown) => err);
    await vi.waitFor(() => expect(tv.asked).toHaveLength(1));
    expect(await tv.app.signIn(paired(b, '2'), undefined, { active: 'someone-else', rev: tv.app.accountsRev() })).toBe('changed');
    expect(await Promise.race([pending, new Promise((r) => setTimeout(() => r('still waiting'), 10))])).toBe('still waiting');
    expect(tv.app.account?.pubkey).toBe(a.pk);
  });

  it('signing out with nobody active (but accounts still listed): nobody is made active', async () => {
    const store = shared(null);
    saveAccounts(store.storage, [{ ...ACCOUNT_A, usedAt: 1, silent: false }, { pubkey: b.pk, pairedAt: 2, session: session('2'), approvedAt: null, usedAt: 2, silent: false }]);
    const tv = windowOf(store);
    await tv.app.start();
    expect(tv.app.account).toBeNull();
    expect(await tv.app.signOut(tv.app.pairing, tv.app.accountsRev())).toBe('changed'); // nobody to sign out of
    expect(tv.app.account).toBeNull();
    expect(stored(store)).toHaveLength(2);
  });

  it('the confirmation was for a pairing replaced since (Pair again): changed, and the new pairing stays', async () => {
    const store = shared();
    const tv = windowOf(store);
    await tv.app.start();
    await tv.app.signIn(paired(b, '2'));
    const old = pairingId(tv.app.accounts.find((x) => x.pubkey === a.pk)!);
    await tv.app.signIn(paired(a, '4')); // A paired again, active
    await tv.app.switchTo(b.pk);
    expect(await tv.app.forgetAccount(old, tv.app.pairing, tv.app.accountsRev())).toBe('changed');
    expect(stored(store).map((x) => x.pubkey)).toEqual([a.pk, b.pk]);
  });
});

describe('chat (unlocked builds): bound as Follow is', () => {
  it('a post signed for A, still being sent when B is switched to (here or stored by another window): nothing more is sent', async () => {
    const store = shared();
    const tv = windowOf(store);
    await tv.app.start();
    await tv.app.signIn(paired(b, '2'));
    await tv.app.switchTo(a.pk);
    tv.holdSends.on = true;
    const posting = tv.app.postChat(`30311:${a.pk}:x`, 'hi', tv.app.pairing);
    await vi.waitFor(() => expect(tv.sends).toHaveLength(1));
    const sending = tv.sends[0]!;
    expect(sending.mayPublish!()).toBe(true);
    store.m.set(ACCOUNT_KEY, JSON.stringify({ ...loadAccounts(store.storage).find((x) => x.pubkey === b.pk), usedAt: undefined, silent: undefined }));
    expect(sending.mayPublish!()).toBe(false); // stored by another window: refused before the next send
    store.m.set(ACCOUNT_KEY, JSON.stringify(ACCOUNT_A));
    expect(sending.mayPublish!()).toBe(true);
    await tv.app.switchTo(b.pk);
    expect(sending.signal!.aborted).toBe(true);
    expect(sending.mayPublish!()).toBe(false);
    expect((await posting).ok).toEqual([]);
  });
});

describe('four accounts at most', () => {
  it('a fifth is refused (nobody is dropped to make room); Pair again for one of the four is still taken', async () => {
    const store = shared();
    const tv = windowOf(store);
    await tv.app.start();
    for (const [p, n] of [[b, '2'], [c, '3'], [d, '4']] as const) expect(await tv.app.signIn(paired(p, n))).toBe(true);
    expect(tv.app.accounts).toHaveLength(MAX_ACCOUNTS);
    const before = new Map(store.m);
    expect(await tv.app.signIn(paired(e, '5'))).toBe('full');
    expect(store.m).toEqual(before);
    expect(tv.app.account?.pubkey).toBe(d.pk);
    expect(await tv.app.signIn(paired(b, '6'))).toBe(true);
    expect(tv.app.account).toMatchObject({ pubkey: b.pk, session: session('6') });
    expect(tv.app.accounts.map((x) => x.pubkey)).toEqual([a.pk, b.pk, c.pk, d.pk]);
  });
});

describe('storage that won’t take it', () => {
  it('a switch storage refuses: not saved, and nothing changes (the list is put back)', async () => {
    const store = shared();
    const tv = windowOf(store);
    await tv.app.start();
    await tv.app.signIn(paired(b, '2'));
    const before = new Map(store.m);
    store.refused.add(ACCOUNT_KEY);
    expect(await tv.app.switchTo(a.pk)).toBe('not-saved');
    // Only the change count moved (raised first): questions open now ask again, and that's all.
    expect(Number(store.m.get(ACCOUNTS_REV_KEY))).toBe(Number(before.get(ACCOUNTS_REV_KEY)) + 1);
    store.m.set(ACCOUNTS_REV_KEY, before.get(ACCOUNTS_REV_KEY)!);
    expect(store.m).toEqual(before);
    expect(tv.app.account?.pubkey).toBe(b.pk);
  });

  it('a change count that can’t be read: questions are refused (nothing matches it), and nothing can be changed', async () => {
    const store = shared();
    const tv = windowOf(store);
    await tv.app.start();
    await tv.app.signIn(paired(b, '2'));
    const pairingOfA = pairingId(tv.app.accounts.find((x) => x.pubkey === a.pk)!);
    store.unreadable.add(ACCOUNTS_REV_KEY);
    const rev = tv.app.accountsRev();
    expect(rev).toBeNaN();
    expect(await tv.app.forgetAccount(pairingOfA, tv.app.pairing, rev)).toBe('changed');
    expect(await tv.app.signIn(paired(c, '3'), undefined, { active: tv.app.pairing, rev })).toBe('changed');
    expect(await tv.app.switchTo(a.pk)).toBe('not-saved');
    expect(stored(store).map((x) => x.pubkey)).toEqual([a.pk, b.pk]);
  });

  it('a “Phone not answering” mark (set or cleared) isn’t a change of accounts: a Sign out question open meanwhile still goes', async () => {
    const store = shared();
    const tv = windowOf(store);
    await tv.app.start();
    await tv.app.signIn(paired(b, '2'));
    await tv.app.switchTo(a.pk);
    const pairingOfB = pairingId(tv.app.accounts.find((x) => x.pubkey === b.pk)!);
    const opening = tv.app.pairing, rev = tv.app.accountsRev();
    tv.phone.mode = 'silent';
    await expect(tv.app.sign(chat(), tv.app.pairing)).rejects.toBeInstanceOf(PhoneSilent);
    tv.phone.mode = 'answer';
    await tv.app.sign(chat(), tv.app.pairing); // clears it
    expect(tv.app.accountsRev()).toBe(rev);
    expect(await tv.app.forgetAccount(pairingOfB, opening, rev)).toBe('signed-out');
  });

  it('the change count storage refuses: not saved, and nothing else is written', async () => {
    const store = shared();
    const tv = windowOf(store);
    await tv.app.start();
    await vi.waitFor(() => expect(tv.app.follows).not.toBeNull()); // its follow list read (and kept) first
    const before = new Map(store.m);
    store.refused.add(ACCOUNTS_REV_KEY);
    expect(await tv.app.signIn(paired(b, '2'))).toBe(false);
    expect(store.m).toEqual(before);
    expect(tv.app.account?.pubkey).toBe(a.pk);
  });

  it('a list storage refuses: Add account is not saved, and the active account stays', async () => {
    const store = shared();
    const tv = windowOf(store);
    await tv.app.start();
    store.refused.add(ACCOUNTS_KEY);
    expect(await tv.app.signIn(paired(b, '2'))).toBe(false);
    expect(tv.app.account?.pubkey).toBe(a.pk);
    expect(activeKey(store)).toBe(a.pk);
  });

  it('signing out of the last account storage won’t forget: not forgotten, still signed in', async () => {
    const store = shared();
    const tv = windowOf(store);
    await tv.app.start();
    store.refused.add(ACCOUNT_KEY);
    expect(await tv.app.signOut(tv.app.pairing, tv.app.accountsRev())).toBe('not-forgotten');
    expect(tv.app.account?.pubkey).toBe(a.pk);
    expect(stored(store).map((x) => x.pubkey)).toEqual([a.pk]);
  });
});

describe('another window', () => {
  it('follows a switch made in this one (the stored active account is the truth), and sees an account added', async () => {
    const store = shared();
    const one = windowOf(store), two = windowOf(store);
    await one.app.start();
    await two.app.start();
    unwatch.push(two.app.watchAccount(window));
    await one.app.signIn(paired(b, '2'));
    window.dispatchEvent(new StorageEvent('storage', { key: ACCOUNTS_KEY }));
    await vi.waitFor(() => expect(two.app.account?.pubkey).toBe(b.pk));
    expect(two.app.accounts.map((x) => x.pubkey)).toEqual([a.pk, b.pk]);
    await vi.waitFor(() => expect(two.app.follows).toEqual(new Set([friendOfB.pk])));
    await one.app.switchTo(a.pk);
    window.dispatchEvent(new StorageEvent('storage', { key: ACCOUNT_KEY }));
    await vi.waitFor(() => expect(two.app.account?.pubkey).toBe(a.pk));
    await vi.waitFor(() => expect(two.app.follows).toEqual(new Set([friendOfA.pk])));
    expect(two.app.approved).toBe(true);
  });

  it('a switch elsewhere stops this window’s signing for the old account', async () => {
    const store = shared();
    const one = windowOf(store), two = windowOf(store);
    await one.app.start();
    await one.app.signIn(paired(b, '2'));
    await one.app.switchTo(a.pk);
    await two.app.start();
    unwatch.push(two.app.watchAccount(window));
    two.phone.mode = 'wait';
    const pending = two.app.sign(chat(), two.app.pairing);
    await vi.waitFor(() => expect(two.asked).toHaveLength(1));
    await one.app.switchTo(b.pk);
    window.dispatchEvent(new StorageEvent('storage', { key: ACCOUNT_KEY }));
    await expect(pending).rejects.toBeInstanceOf(PairingChanged);
  });
});

describe('the phone stops answering', () => {
  it('a signature that times out marks the account "Phone not answering" (here and in other windows), and says to pair again; the next signature clears it', async () => {
    const store = shared();
    const one = windowOf(store), two = windowOf(store);
    await one.app.start();
    await two.app.start();
    unwatch.push(two.app.watchAccount(window));
    one.phone.mode = 'silent';
    await expect(one.app.sign(chat(), one.app.pairing)).rejects.toThrow(PHONE_SILENT);
    expect(one.app.accounts[0]!.silent).toBe(true);
    expect(stored(store)[0]!.silent).toBe(true);
    window.dispatchEvent(new StorageEvent('storage', { key: ACCOUNTS_KEY }));
    await vi.waitFor(() => expect(two.app.accounts[0]?.silent).toBe(true));
    expect(PHONE_SILENT).toBe('Your phone didn’t answer. If you removed Sofa from your signer, pair again.');
    one.phone.mode = 'answer';
    await one.app.sign(chat(), one.app.pairing);
    expect(one.app.accounts[0]!.silent).toBe(false);
    expect(stored(store)[0]!.silent).toBe(false);
  });

  it('Pair again with the same person: the new session replaces the old, the mark goes, their data stays; a different person is added instead', async () => {
    const store = shared();
    const tv = windowOf(store);
    await tv.app.start();
    store.m.set('sofa-live:follow-known:' + a.pk, 'kept as it is');
    tv.phone.mode = 'silent';
    await expect(tv.app.sign(chat(), tv.app.pairing)).rejects.toBeInstanceOf(PhoneSilent);
    expect(await tv.app.signIn(paired(a, '7'))).toBe(true);
    expect(tv.app.accounts).toHaveLength(1);
    expect(tv.app.accounts[0]).toMatchObject({ pubkey: a.pk, session: session('7'), silent: false, approvedAt: null });
    expect(tv.app.account?.session).toEqual(session('7'));
    expect(store.m.get('sofa-live:follow-known:' + a.pk)).toBe('kept as it is');
    // Silent again; this time someone else scans the code: added, and A keeps its mark.
    await expect(tv.app.sign(chat(), tv.app.pairing)).rejects.toBeInstanceOf(NotAllowed); // a new pairing asks Allow posting again
    expect(tv.app.approve(tv.app.pairing)).toBe('approved');
    await expect(tv.app.sign(chat(), tv.app.pairing)).rejects.toBeInstanceOf(PhoneSilent);
    expect(await tv.app.signIn(paired(b, '8'))).toBe(true);
    expect(tv.app.account?.pubkey).toBe(b.pk);
    expect(tv.app.accounts.map((x) => [x.pubkey, x.silent])).toEqual([[a.pk, true], [b.pk, false]]);
  });

  it('the real signer: no answer in time is PhoneSilent, with the message that says to pair again', async () => {
    FakeSocket.onSend = () => undefined; // the relay takes it; the phone never answers
    const account: Account = { ...ACCOUNT_A, session: { clientSecret: '1'.repeat(64), bunker: { pubkey: person().pk, relays: [RELAY] } } };
    const asked = signOnPhone(account, chat(), { relays: [RELAY], WS: FakeSocket as unknown as typeof WebSocket, timeoutMs: 50 });
    await expect(asked).rejects.toBeInstanceOf(PhoneSilent);
    await expect(asked).rejects.toThrow(PHONE_SILENT);
  });
});
