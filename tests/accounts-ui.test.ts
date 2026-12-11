/**
 * The account menu, as this version ships it (FOLLOWING on, chat posting and zaps off): every
 * paired account with its picture and name, the active one tagged; choosing one switches at
 * once; Add account (up to four); Sign out of one (asked first); "Phone not answering" with
 * Pair again. A dialog acting for an account closes when the account changes. Pairing is faked
 * (the real one is tested in pairing.test.ts): nothing is posted.
 */
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeLocks } from './fake-locks.ts';
import { FakeReader, followsEvent, NOW, person, profileEvent } from './fixtures.ts';

const alice = person(), bob = person(), carol = person(), dan = person(), erin = person();
/** What the next QR code scan gives: the person who scans it. */
let scannedBy = erin.pk;
/** Set: the phone's answer waits until `deliver` is called. */
let holdScan = false;
let deliver: (() => void) | null = null;
/** QR codes made so far, and cancelled. */
let codes = 0;
let cancels = 0;

vi.mock('../shared/features.ts', () => ({ CHAT_POSTING: false, ZAPS: false, FOLLOWING: true }));
vi.mock('../src/lib/nostr/account.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/lib/nostr/account.ts')>();
  return {
    ...real,
    startPairing: () => {
      codes++;
      const paired = new Promise((resolve) => {
        const go = () => resolve({ pubkey: scannedBy, session: { clientSecret: '9'.repeat(64), bunker: { pubkey: 'f'.repeat(64), relays: ['wss://relay.example.org'] } } });
        if (holdScan) deliver = go; else go();
      });
      return { uri: `nostrconnect://test-${codes}`, paired, cancel: () => { cancels++; } };
    },
  };
});

import { ACCOUNTS_FULL, resetApp, SIGN_IN_FAILED, SLOW_ACCOUNT_MS, SWITCH_FAILED, type LiveApp } from '../src/lib/app.svelte.ts';
import { ACCOUNT_KEY, ACCOUNTS_KEY, ACCOUNTS_REV_KEY, bumpAccountsRev, loadAccounts, saveAccounts, type PairedAccount } from '../src/lib/nostr/account.ts';
import { signedEvent } from '../src/lib/nostr/reader.ts';
import App from '../src/ui/App.svelte';
import { fakeFactory } from './fake-hls.ts';

const session = (n: string) => ({ clientSecret: n.repeat(64), bunker: { pubkey: 'b'.repeat(64), relays: ['wss://relay.example.org'] } });
const entry = (pk: string, n: string, more: Partial<PairedAccount> = {}): PairedAccount => ({ pubkey: pk, pairedAt: Number(n), session: session(n), approvedAt: null, usedAt: Number(n), silent: false, ...more });

let app: LiveApp;
let locks: FakeLocks;
let store: Map<string, string>;
let component: Record<string, unknown> | null = null;
/** Writes to this key fail (storage full). */
let refuseKey: string | null = null;
const storage = () => ({
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { if (k === refuseKey) throw new Error('QuotaExceededError'); store.set(k, v); },
  removeItem: (k: string) => void store.delete(k),
});

/** The TV, with these accounts paired (the first active). */
async function start(accounts: PairedAccount[]) {
  store = new Map([[ACCOUNTS_REV_KEY, '5']]); // changed before: a question records the count it opens at, not 0
  saveAccounts(storage(), accounts);
  store.set(ACCOUNT_KEY, JSON.stringify({ pubkey: accounts[0]!.pubkey, pairedAt: accounts[0]!.pairedAt, session: accounts[0]!.session, approvedAt: null }));
  app = resetApp({
    reader: new FakeReader([
      profileEvent(alice, { name: 'Alice' }), profileEvent(bob, { name: 'Bob' }), profileEvent(carol, { name: 'Carol' }), profileEvent(dan, { name: 'Dan' }), profileEvent(erin, { name: 'Erin' }),
      followsEvent(alice, []), followsEvent(bob, []),
    ]),
    storage: storage(), now: () => NOW, config: async () => ({ relays: ['wss://relay.example.org'], version: 't' }), hls: fakeFactory, verify: signedEvent,
    phone: async () => { throw new Error('nothing is signed here'); },
    publish: async () => { throw new Error('nothing is sent here'); },
    locks: (locks = new FakeLocks()) as unknown as LockManager, channel: null,
  });
  component = mount(App, { target: document.body });
  await vi.waitFor(() => expect(app.follows).not.toBeNull());
}

beforeEach(() => {
  // jsdom lays nothing out: everything is on screen, so the focus rules can place focus.
  const rect = { left: 10, top: 10, right: 110, bottom: 60, width: 100, height: 50, x: 10, y: 10 } as DOMRect;
  Element.prototype.getBoundingClientRect = () => rect;
  Element.prototype.getClientRects = () => [rect] as unknown as DOMRectList;
  Element.prototype.scrollTo = () => undefined;
  HTMLMediaElement.prototype.pause = () => undefined;
  HTMLMediaElement.prototype.load = () => undefined;
});

afterEach(() => {
  if (component) unmount(component);
  component = null;
  app?.stop();
  document.body.innerHTML = '';
  scannedBy = erin.pk; holdScan = false; deliver = null; codes = 0; cancels = 0; refuseKey = null;
});

const $ = (key: string) => document.querySelector<HTMLButtonElement>(`[data-key="${key}"]`);
const click = (el: Element | null) => { expect(el, 'button').toBeTruthy(); (el as HTMLElement).click(); flushSync(); };
const buttonNamed = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((b) => b.textContent?.trim() === text) ?? null;
const dialogText = () => [...document.querySelectorAll('[role="dialog"]')].at(-1)?.textContent ?? '';
const toasts = () => app.toasts.map((t) => t.text);
async function openMenu() {
  click($('account'));
  await vi.waitFor(() => expect($('account-0')).toBeTruthy());
}

describe('the account menu', () => {
  it('lists every paired account by name, the active one tagged; choosing another switches at once and says so', async () => {
    await start([entry(alice.pk, '1'), entry(bob.pk, '2')]);
    await openMenu();
    await vi.waitFor(() => expect($('account-1')!.textContent).toContain('Bob'));
    expect($('account-0')!.textContent).toContain('Alice');
    expect($('account-0')!.textContent).toContain('Signed in');
    expect($('account-1')!.textContent).not.toContain('Signed in');
    await vi.waitFor(() => expect(document.activeElement).toBe($('account-0'))); // the active one has focus
    click($('account-1'));
    await vi.waitFor(() => expect(app.account?.pubkey).toBe(bob.pk));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await vi.waitFor(() => expect(toasts()).toContain('Signed in as Bob'));
    await vi.waitFor(() => expect($('account')!.textContent).toContain('Bob'));
  });

  it('a dialog acting for the account closes when it changes: switched here, or in another window', async () => {
    await start([entry(alice.pk, '1'), entry(bob.pk, '2')]);
    app.router.openDialog({ kind: 'confirm', title: 'For Alice', body: '', confirmLabel: 'Go', onConfirm: () => undefined, pairing: app.pairing });
    flushSync();
    expect(dialogText()).toContain('For Alice');
    expect(await app.switchTo(bob.pk)).toBe('switched');
    flushSync();
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
    expect(toasts()).toContain('Accounts changed on this TV. Try again.');
    // Another window switches back to Alice: Bob's question closes here.
    app.router.openDialog({ kind: 'confirm', title: 'For Bob', body: '', confirmLabel: 'Go', onConfirm: () => undefined, pairing: app.pairing });
    flushSync();
    const list = loadAccounts(storage());
    store.set(ACCOUNT_KEY, JSON.stringify({ ...list[0], usedAt: undefined, silent: undefined }));
    window.dispatchEvent(new StorageEvent('storage', { key: ACCOUNT_KEY }));
    flushSync();
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
    expect(app.account?.pubkey).toBe(alice.pk);
  });

  it('Sign out of another account: asked first, by name; only it goes, and who is signed in stays', async () => {
    await start([entry(alice.pk, '1'), entry(bob.pk, '2')]);
    await openMenu();
    await vi.waitFor(() => expect($('account-1')!.textContent).toContain('Bob'));
    click($('account-sign-out-1'));
    await vi.waitFor(() => expect(dialogText()).toContain('Sign out of Bob?'));
    click(buttonNamed('Sign out'));
    await vi.waitFor(() => expect(toasts()).toContain('Signed out of Bob'));
    expect(app.account?.pubkey).toBe(alice.pk);
    expect(loadAccounts(storage()).map((a) => a.pubkey)).toEqual([alice.pk]);
  });

  it('Sign out of the active account: the one used before it is signed in', async () => {
    await start([entry(alice.pk, '1'), entry(bob.pk, '2'), entry(carol.pk, '3')]);
    await openMenu();
    click($('account-sign-out'));
    await vi.waitFor(() => expect(dialogText()).toContain('switches to the one you used before it'));
    click(buttonNamed('Sign out'));
    await vi.waitFor(() => expect(app.account?.pubkey).toBe(carol.pk));
    expect(loadAccounts(storage()).map((a) => a.pubkey)).toEqual([bob.pk, carol.pk]);
    await vi.waitFor(() => expect(toasts()).toContain('Signed out of Alice. Signed in as Carol'));
  });

  it('Sign out of the last account: only “Signed out of” is said', async () => {
    await start([entry(alice.pk, '1')]);
    await openMenu();
    click($('account-sign-out'));
    await vi.waitFor(() => expect(dialogText()).toContain('Sign out of Alice?'));
    click(buttonNamed('Sign out'));
    await vi.waitFor(() => expect(toasts()).toContain('Signed out of Alice'));
    expect(app.account).toBeNull();
  });

  it('Add account pairs another and makes it active; with four paired it says so instead (no one is dropped)', async () => {
    await start([entry(alice.pk, '1'), entry(bob.pk, '2'), entry(carol.pk, '3')]);
    await openMenu();
    click($('account-add'));
    await vi.waitFor(() => expect(app.account?.pubkey).toBe(erin.pk));
    expect(toasts()).toContain('Signed in as Erin');
    expect(loadAccounts(storage()).map((a) => a.pubkey)).toEqual([alice.pk, bob.pk, carol.pk, erin.pk]);
    await openMenu();
    expect($('account-add')).toBeNull();
    expect($('accounts-full')!.textContent).toBe(ACCOUNTS_FULL);
    expect(ACCOUNTS_FULL).toBe('This TV keeps 4 accounts at most. Sign out of one to add another.');
  });

  it('Phone not answering: tagged in the menu, with Pair again; the same person pairing again clears it', async () => {
    await start([entry(alice.pk, '1', { silent: true }), entry(bob.pk, '2')]);
    await openMenu();
    expect($('account-0')!.textContent).toContain('Phone not answering');
    expect($('account-pair-again-1')).toBeNull();
    scannedBy = alice.pk;
    click($('account-pair-again-0'));
    await vi.waitFor(() => expect(toasts()).toContain('Paired again'));
    expect(loadAccounts(storage())[0]).toMatchObject({ pubkey: alice.pk, silent: false, session: { clientSecret: '9'.repeat(64) } });
    expect(store.has(ACCOUNTS_KEY)).toBe(true);
  });

  it('Pair again scanned by someone else with four paired: they aren’t added, it says why, the spent code goes, and Try again gives a fresh one for the same account', async () => {
    await start([entry(alice.pk, '1', { silent: true }), entry(bob.pk, '2'), entry(carol.pk, '3'), entry(dan.pk, '4')]);
    await openMenu();
    click($('account-pair-again-0'));
    await vi.waitFor(() => expect($('pair-failed')?.textContent).toBe(ACCOUNTS_FULL));
    expect(toasts()).toContain(ACCOUNTS_FULL);
    expect(app.account?.pubkey).toBe(alice.pk);
    expect(loadAccounts(storage())).toHaveLength(4);
    expect(document.querySelector('[aria-label="QR code"]')).toBeNull(); // the spent code is gone
    expect(codes).toBe(1);
    scannedBy = alice.pk;
    click($('pair-try-again'));
    await vi.waitFor(() => expect(toasts()).toContain('Paired again'));
    expect(codes).toBe(2);
    expect(loadAccounts(storage())[0]).toMatchObject({ pubkey: alice.pk, silent: false, session: { clientSecret: '9'.repeat(64) } });
  });

  it('Pair again for Alice, another window switches to Bob, then Alice’s phone answers: dropped, the dialog closes, Bob stays', async () => {
    await start([entry(alice.pk, '1', { silent: true }), entry(bob.pk, '2')]);
    await openMenu();
    holdScan = true;
    scannedBy = alice.pk;
    click($('account-pair-again-0'));
    await vi.waitFor(() => expect(deliver).not.toBeNull());
    store.set(ACCOUNT_KEY, JSON.stringify({ pubkey: bob.pk, pairedAt: 2, session: session('2'), approvedAt: null }));
    window.dispatchEvent(new StorageEvent('storage', { key: ACCOUNT_KEY }));
    await vi.waitFor(() => expect(app.account?.pubkey).toBe(bob.pk));
    deliver!();
    await vi.waitFor(() => expect(toasts()).toContain('Accounts changed on this TV. Try again.'));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(app.account?.pubkey).toBe(bob.pk);
    expect(loadAccounts(storage())[0]).toMatchObject({ pubkey: alice.pk, session: session('1'), silent: true });
  });

  it('Pair again for Alice (not active), Alice is signed out of in another window, then her phone answers: she isn’t added back', async () => {
    await start([entry(bob.pk, '2'), entry(alice.pk, '1', { silent: true })]);
    await openMenu();
    holdScan = true;
    scannedBy = alice.pk;
    click($('account-pair-again-1'));
    await vi.waitFor(() => expect(deliver).not.toBeNull());
    saveAccounts(storage(), loadAccounts(storage()).filter((a) => a.pubkey !== alice.pk));
    window.dispatchEvent(new StorageEvent('storage', { key: ACCOUNTS_KEY }));
    deliver!();
    await vi.waitFor(() => expect(toasts()).toContain('Accounts changed on this TV. Try again.'));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(app.account?.pubkey).toBe(bob.pk);
    expect(loadAccounts(storage()).map((a) => a.pubkey)).toEqual([bob.pk]);
  });

  it('Pair again for Bob under Alice, another window switches Alice → Bob → Alice: the first switch closes it and cancels the code; Bob’s late answer changes nothing', async () => {
    await start([entry(alice.pk, '1'), entry(bob.pk, '2', { silent: true })]);
    await openMenu();
    holdScan = true;
    scannedBy = bob.pk;
    click($('account-pair-again-1'));
    await vi.waitFor(() => expect(deliver).not.toBeNull());
    const asStored = (pk: string, n: string) => JSON.stringify({ pubkey: pk, pairedAt: Number(n), session: session(n), approvedAt: null });
    store.set(ACCOUNT_KEY, asStored(bob.pk, '2'));
    window.dispatchEvent(new StorageEvent('storage', { key: ACCOUNT_KEY }));
    flushSync();
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
    expect(cancels).toBeGreaterThan(0);
    expect(toasts()).toContain('Accounts changed on this TV. Try again.');
    store.set(ACCOUNT_KEY, asStored(alice.pk, '1'));
    window.dispatchEvent(new StorageEvent('storage', { key: ACCOUNT_KEY }));
    await vi.waitFor(() => expect(app.account?.pubkey).toBe(alice.pk));
    deliver!();
    await new Promise((r) => setTimeout(r, 20));
    expect(app.account?.pubkey).toBe(alice.pk);
    expect(loadAccounts(storage()).find((a) => a.pubkey === bob.pk)).toMatchObject({ session: session('2'), silent: true });
  });

  it('Add account under Alice, another window switches to Bob and signs Bob out (back to Alice): closed at the first change; Bob’s late answer doesn’t bring him back', async () => {
    await start([entry(alice.pk, '1'), entry(bob.pk, '2')]);
    await openMenu();
    holdScan = true;
    scannedBy = bob.pk;
    click($('account-add'));
    await vi.waitFor(() => expect(deliver).not.toBeNull());
    store.set(ACCOUNT_KEY, JSON.stringify({ pubkey: bob.pk, pairedAt: 2, session: session('2'), approvedAt: null }));
    window.dispatchEvent(new StorageEvent('storage', { key: ACCOUNT_KEY }));
    flushSync();
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
    expect(cancels).toBeGreaterThan(0);
    saveAccounts(storage(), loadAccounts(storage()).filter((a) => a.pubkey !== bob.pk));
    store.set(ACCOUNT_KEY, JSON.stringify({ pubkey: alice.pk, pairedAt: 1, session: session('1'), approvedAt: null }));
    window.dispatchEvent(new StorageEvent('storage', { key: null }));
    await vi.waitFor(() => expect(app.account?.pubkey).toBe(alice.pk));
    deliver!();
    await new Promise((r) => setTimeout(r, 20));
    expect(app.account?.pubkey).toBe(alice.pk);
    expect(loadAccounts(storage()).map((a) => a.pubkey)).toEqual([alice.pk]);
  });

  it('signing out of the active account while its follow change holds the lock: “Signing out…”, then “Signed out of Alice. Signed in as Bob”', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await start([entry(alice.pk, '1'), entry(bob.pk, '2')]);
      let release!: () => void;
      const held = locks.request(`sofa-live-follow:${alice.pk}`, () => new Promise<void>((r) => { release = r; }));
      await openMenu();
      await vi.waitFor(() => expect($('account-1')!.textContent).toContain('Bob'));
      click($('account-sign-out'));
      await vi.waitFor(() => expect(dialogText()).toContain('Sign out of Alice?'));
      click(buttonNamed('Sign out'));
      await vi.advanceTimersByTimeAsync(SLOW_ACCOUNT_MS + 10);
      expect(toasts()).toContain('Signing out…');
      expect(app.account?.pubkey).toBe(alice.pk);
      release();
      await held;
      await vi.waitFor(() => expect(toasts()).toContain('Signed out of Alice. Signed in as Bob'));
    } finally {
      vi.useRealTimers();
    }
  });

  it('signing out of another account while the active one’s follow change holds the lock: done at once, and only that is said', async () => {
    await start([entry(alice.pk, '1'), entry(bob.pk, '2')]);
    const held = locks.request(`sofa-live-follow:${alice.pk}`, () => new Promise<void>(() => undefined));
    void held;
    await openMenu();
    await vi.waitFor(() => expect($('account-1')!.textContent).toContain('Bob'));
    click($('account-sign-out-1'));
    await vi.waitFor(() => expect(dialogText()).toContain('Sign out of Bob?'));
    click(buttonNamed('Sign out'));
    await vi.waitFor(() => expect(toasts()).toContain('Signed out of Bob'));
    await new Promise((r) => setTimeout(r, SLOW_ACCOUNT_MS + 20));
    expect(toasts()).toEqual(['Signed out of Bob']);
    expect(app.account?.pubkey).toBe(alice.pk);
  });

  it('a switch waiting its turn (the active account’s follow change holds the lock): “Switching…”, then done; at once: no “Switching…”', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await start([entry(alice.pk, '1'), entry(bob.pk, '2')]);
      let release!: () => void;
      const held = locks.request(`sofa-live-follow:${alice.pk}`, () => new Promise<void>((r) => { release = r; }));
      await openMenu();
      click($('account-1'));
      await vi.advanceTimersByTimeAsync(SLOW_ACCOUNT_MS + 10);
      expect(toasts()).toContain('Switching…');
      expect(app.account?.pubkey).toBe(alice.pk);
      release();
      await held;
      await vi.waitFor(() => expect(toasts()).toContain('Signed in as Bob'));
    } finally {
      vi.useRealTimers();
    }
    app.toasts.splice(0);
    await openMenu();
    click($('account-0'));
    await vi.waitFor(() => expect(toasts()).toContain('Signed in as Alice'));
    await new Promise((r) => setTimeout(r, SLOW_ACCOUNT_MS + 20));
    expect(toasts()).not.toContain('Switching…');
  });

  it('choosing the account already active (nothing waiting): the menu just closes, nothing said', async () => {
    await start([entry(alice.pk, '1'), entry(bob.pk, '2')]);
    await openMenu();
    click($('account-0'));
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
    await new Promise((r) => setTimeout(r, SLOW_ACCOUNT_MS + 20));
    expect(toasts()).toEqual([]);
    expect(app.account?.pubkey).toBe(alice.pk);
  });

  it('a sign-out with nothing to wait for says only that it is done', async () => {
    await start([entry(alice.pk, '1'), entry(bob.pk, '2')]);
    await openMenu();
    click($('account-sign-out-1'));
    await vi.waitFor(() => expect(dialogText()).toContain('Sign out of Bob?'));
    click(buttonNamed('Sign out'));
    await vi.waitFor(() => expect(toasts()).toContain('Signed out of Bob'));
    await new Promise((r) => setTimeout(r, SLOW_ACCOUNT_MS + 20));
    expect(toasts()).not.toContain('Signing out…');
  });

  /** Another window's change of accounts, as #changeAccounts writes it: the count raised, then the accounts. */
  function elsewhere(active: PairedAccount | null, list?: PairedAccount[], tell = true) {
    bumpAccountsRev(storage());
    if (list) saveAccounts(storage(), list);
    if (active) store.set(ACCOUNT_KEY, JSON.stringify({ pubkey: active.pubkey, pairedAt: active.pairedAt, session: active.session, approvedAt: active.approvedAt }));
    else store.delete(ACCOUNT_KEY);
    if (tell) window.dispatchEvent(new StorageEvent('storage', { key: null }));
    flushSync();
  }

  /** The phone answers at once, but the save waits: a follow change (another window's) holds the active account's lock. */
  async function answeredWhileLocked(pk: string, open: () => void) {
    let release!: () => void;
    const held = locks.request(`sofa-live-follow:${pk}`, () => new Promise<void>((r) => { release = r; }));
    open();
    await vi.waitFor(() => expect(locks.asked.filter((n) => n === `sofa-live-follow:${pk}`).length).toBeGreaterThan(1)); // the save is waiting its turn
    return async () => { release(); await held; };
  }

  it('Pair again for Bob, the phone answers while the save waits, and another window goes Alice → Bob → Alice: the answer is dropped', async () => {
    const A = entry(alice.pk, '1'), B = entry(bob.pk, '2', { silent: true });
    await start([A, B]);
    await openMenu();
    scannedBy = bob.pk;
    const release = await answeredWhileLocked(alice.pk, () => click($('account-pair-again-1')));
    elsewhere(B);
    elsewhere(A);
    await vi.waitFor(() => expect(app.account?.pubkey).toBe(alice.pk));
    await release();
    await vi.waitFor(() => expect(toasts()).toContain('Accounts changed on this TV. Try again.'));
    expect(app.account?.pubkey).toBe(alice.pk);
    expect(loadAccounts(storage()).find((a) => a.pubkey === bob.pk)).toMatchObject({ session: session('2'), silent: true });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it('Add account, Bob’s phone answers while the save waits, and another window switches to Bob then signs Bob out: Bob isn’t brought back', async () => {
    const A = entry(alice.pk, '1'), B = entry(bob.pk, '2');
    await start([A, B]);
    await openMenu();
    scannedBy = bob.pk;
    const release = await answeredWhileLocked(alice.pk, () => click($('account-add')));
    elsewhere(B);
    elsewhere(A, [A]);
    await vi.waitFor(() => expect(app.account?.pubkey).toBe(alice.pk));
    await release();
    await vi.waitFor(() => expect(toasts()).toContain('Accounts changed on this TV. Try again.'));
    expect(app.account?.pubkey).toBe(alice.pk);
    expect(loadAccounts(storage()).map((a) => a.pubkey)).toEqual([alice.pk]);
  });

  it('Pair again for an account that isn’t active: it is signed in, and the toast says so', async () => {
    await start([entry(alice.pk, '1'), entry(bob.pk, '2', { silent: true })]);
    await openMenu();
    await vi.waitFor(() => expect($('account-1')!.textContent).toContain('Bob'));
    scannedBy = bob.pk;
    click($('account-pair-again-1'));
    await vi.waitFor(() => expect(toasts()).toContain('Paired again. Signed in as Bob'));
    expect(app.account?.pubkey).toBe(bob.pk);
    expect(toasts()).not.toContain('Paired again');
  });

  it('a switch that throws is said as not saved, never left unhandled', async () => {
    await start([entry(alice.pk, '1'), entry(bob.pk, '2')]);
    app.switchTo = () => Promise.reject(new Error('storage went away'));
    await openMenu();
    await vi.waitFor(() => expect($('account-1')!.textContent).toContain('Bob'));
    click($('account-1'));
    await vi.waitFor(() => expect(toasts()).toContain(SWITCH_FAILED));
    expect(app.account?.pubkey).toBe(alice.pk);
  });

  it('a sign-in that throws is said as not saved: the spent code goes, and Try again gives a fresh one', async () => {
    await start([entry(alice.pk, '1')]);
    const real = app.signIn.bind(app);
    app.signIn = () => Promise.reject(new Error('storage went away'));
    await openMenu();
    click($('account-add'));
    await vi.waitFor(() => expect(toasts()).toContain(SIGN_IN_FAILED));
    expect($('pair-failed')?.textContent).toContain('couldn’t save');
    expect(document.querySelector('[aria-label="QR code"]')).toBeNull(); // the spent code is gone
    expect(app.account?.pubkey).toBe(alice.pk);
    app.signIn = real;
    click($('pair-try-again'));
    await vi.waitFor(() => expect(toasts()).toContain('Signed in as Erin'));
    expect(codes).toBe(2);
  });

  it('a save storage refused (after the change count moved): Try again is still for the same accounts, and works', async () => {
    await start([entry(alice.pk, '1'), entry(bob.pk, '2')]);
    await openMenu();
    refuseKey = ACCOUNTS_KEY;
    click($('account-add'));
    await vi.waitFor(() => expect($('pair-failed')?.textContent).toContain('couldn’t save'));
    refuseKey = null;
    click($('pair-try-again'));
    await vi.waitFor(() => expect(toasts()).toContain('Signed in as Erin'));
    expect(toasts()).not.toContain('Accounts changed on this TV. Try again.');
  });

  it('our own save, waiting for the lock with nothing changed meanwhile, is kept and says so', async () => {
    await start([entry(alice.pk, '1'), entry(bob.pk, '2')]);
    await openMenu();
    const release = await answeredWhileLocked(alice.pk, () => click($('account-add')));
    await release();
    await vi.waitFor(() => expect(toasts()).toContain('Signed in as Erin'));
    expect(app.account?.pubkey).toBe(erin.pk);
    expect(toasts()).not.toContain('Accounts changed on this TV. Try again.');
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it('“Sign out of Bob?” made stale by a round trip in another window (Alice → Bob → Alice, not yet heard here): refused, Bob stays', async () => {
    const A = entry(alice.pk, '1'), B = entry(bob.pk, '2');
    await start([A, B]);
    await openMenu();
    await vi.waitFor(() => expect($('account-1')!.textContent).toContain('Bob'));
    click($('account-sign-out-1'));
    await vi.waitFor(() => expect(dialogText()).toContain('Sign out of Bob?'));
    elsewhere(B, undefined, false);
    elsewhere(A, undefined, false);
    click(buttonNamed('Sign out'));
    await vi.waitFor(() => expect(toasts()).toContain('Accounts changed on this TV. Try again.'));
    expect(loadAccounts(storage()).map((a) => a.pubkey)).toEqual([alice.pk, bob.pk]);
  });

  it('“Sign out of Alice?” (the active one) made stale the same way: refused, Alice stays', async () => {
    const A = entry(alice.pk, '1'), B = entry(bob.pk, '2');
    await start([A, B]);
    await openMenu();
    click($('account-sign-out'));
    await vi.waitFor(() => expect(dialogText()).toContain('Sign out of Alice?'));
    elsewhere(B, undefined, false);
    elsewhere(A, undefined, false);
    click(buttonNamed('Sign out'));
    await vi.waitFor(() => expect(toasts()).toContain('Accounts changed on this TV. Try again.'));
    expect(app.account?.pubkey).toBe(alice.pk);
    expect(loadAccounts(storage()).map((a) => a.pubkey)).toEqual([alice.pk, bob.pk]);
  });

  it('“Sign out of Bob?” asked while Alice was active, and Bob is switched to before it is confirmed: nothing is done', async () => {
    await start([entry(alice.pk, '1'), entry(bob.pk, '2')]);
    await openMenu();
    await vi.waitFor(() => expect($('account-1')!.textContent).toContain('Bob'));
    click($('account-sign-out-1'));
    await vi.waitFor(() => expect(dialogText()).toContain('Sign out of Bob?'));
    // Another window switches to Bob; this one hasn't heard yet when Sign out is pressed.
    store.set(ACCOUNT_KEY, JSON.stringify({ pubkey: bob.pk, pairedAt: 2, session: session('2'), approvedAt: null }));
    click(buttonNamed('Sign out'));
    await vi.waitFor(() => expect(toasts()).toContain('Accounts changed on this TV. Try again.'));
    expect(app.account?.pubkey).toBe(bob.pk);
    expect(loadAccounts(storage()).map((a) => a.pubkey)).toEqual([alice.pk, bob.pk]);
  });

  it('the same question when this window hears of the switch first: it closes (bound to the active pairing it was asked under)', async () => {
    await start([entry(alice.pk, '1'), entry(bob.pk, '2')]);
    await openMenu();
    click($('account-sign-out-1'));
    await vi.waitFor(() => expect(dialogText()).toContain('Sign out of Bob?'));
    store.set(ACCOUNT_KEY, JSON.stringify({ pubkey: bob.pk, pairedAt: 2, session: session('2'), approvedAt: null }));
    window.dispatchEvent(new StorageEvent('storage', { key: ACCOUNT_KEY }));
    flushSync();
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
    expect(loadAccounts(storage()).map((a) => a.pubkey)).toEqual([alice.pk, bob.pk]);
  });

  it('Sign in with four paired (none active): it says so at once, and no code is made', async () => {
    await start([entry(alice.pk, '1'), entry(bob.pk, '2'), entry(carol.pk, '3'), entry(dan.pk, '4')]);
    store.delete(ACCOUNT_KEY);
    window.dispatchEvent(new Event('focus'));
    await vi.waitFor(() => expect(app.account).toBeNull());
    app.router.openDialog({ kind: 'pair' });
    flushSync();
    await vi.waitFor(() => expect($('pair-failed')?.textContent).toBe(ACCOUNTS_FULL));
    expect(codes).toBe(0);
    expect($('pair-try-again')).toBeNull();
  });

  it('signed out, with accounts still paired: the account button opens the menu to choose one', async () => {
    await start([entry(alice.pk, '1'), entry(bob.pk, '2')]);
    store.delete(ACCOUNT_KEY);
    window.dispatchEvent(new Event('focus'));
    await vi.waitFor(() => expect(app.account).toBeNull());
    flushSync();
    expect($('account')!.textContent!.trim()).toBe('Sign in');
    await openMenu();
    click($('account-1'));
    await vi.waitFor(() => expect(app.account?.pubkey).toBe(bob.pk));
  });

  it('Pair again scanned by someone else: they are added (and the silent account keeps its mark)', async () => {
    await start([entry(alice.pk, '1', { silent: true }), entry(bob.pk, '2')]);
    await openMenu();
    click($('account-pair-again-0'));
    await vi.waitFor(() => expect(app.account?.pubkey).toBe(erin.pk));
    expect(loadAccounts(storage()).map((a) => [a.pubkey, a.silent])).toEqual([[alice.pk, true], [bob.pk, false], [erin.pk, false]]);
  });
});
