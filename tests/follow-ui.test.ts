/**
 * The Follow button in the player, as this version ships it (FOLLOWING on, chat posting and zaps
 * off): a proven host only, signed in only; asked first (the first time, that follow lists are
 * public); a sign-out or another account while asking closes the question. The phone, relays and
 * publishing are fakes: nothing is posted.
 */
import { flushSync, mount, unmount } from 'svelte';
import { finalizeEvent, type EventTemplate } from 'nostr-tools/pure';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { consultedKey, FOLLOW_EXPLAINED_KEY, relayUnreachable, resetApp, toleratedKey, type LiveApp } from '../src/lib/app.svelte.ts';
import { ACCOUNT_KEY, loadAccounts, pairingId, PHONE_SILENT, PhoneSilent, saveAccounts } from '../src/lib/nostr/account.ts';
import { switchTo } from '../src/ui/accounts.ts';
import type { Screen } from '../src/lib/nav/router.svelte.ts';
import { signedEvent } from '../src/lib/nostr/reader.ts';
import App from '../src/ui/App.svelte';
import { FakeHls, fakeFactory } from './fake-hls.ts';
import { FakeLocks } from './fake-locks.ts';
import { FakeReader, followsEvent, liveEvent, NOW, person, profileEvent } from './fixtures.ts';

const host = person(), friend = person(), me = person(), service = person(), other = person();
/** Three people the relays carry notes from: Follow's clock check. */
const clockFolk = [person(), person(), person()];
const SESSION = { clientSecret: 'c'.repeat(64), bunker: { pubkey: 'b'.repeat(64), relays: ['wss://relay.example.org'] } };

let app: LiveApp;
let reader: FakeReader;
let component: Record<string, unknown> | null = null;
let store: Map<string, string>;
const signed: EventTemplate[] = [];
const sent: unknown[] = [];
/** Set to hold the phone until a test lets it answer. */
let phoneHold: Promise<void> | null = null;
/** false: relays take it but none says OK. */
let publishOk = true;
/** Set: the phone gives this instead of signing. */
let phoneFails: Error | null = null;

async function start({ signedIn = true, list = true } = {}) {
  store = new Map(signedIn ? [[ACCOUNT_KEY, JSON.stringify({ pubkey: me.pk, pairedAt: 1, session: SESSION, approvedAt: null })]] : []);
  reader = new FakeReader([
    liveEvent(host, { d: 'a', title: 'Goat cam', viewers: 30, streaming: 'https://tv.example.org/a.m3u8' }),
    // Names the goat farmer as its host, who never agreed (no proof).
    liveEvent(service, { d: 'c', title: 'Claimed', viewers: 5, host: host.pk, streaming: 'https://tv.example.org/c.m3u8' }),
    profileEvent(host, { name: 'Goat Farmer' }),
    ...(list ? [followsEvent(me, [friend.pk])] : []),
    ...clockFolk.map((p) => finalizeEvent({ kind: 1, created_at: NOW, tags: [], content: 'hello' }, p.sk)), // the relays' time (the clock check)
  ]);
  app = resetApp({
    reader, storage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, v), removeItem: (k) => void store.delete(k) },
    now: () => NOW, config: async () => ({ relays: ['wss://relay.example.org'], version: 't' }), hls: fakeFactory, verify: signedEvent,
    phone: async (_account, template) => { signed.push(structuredClone(template)); if (phoneHold) await phoneHold; if (phoneFails) throw phoneFails; return finalizeEvent(structuredClone(template), me.sk); },
    publish: async (event, relays) => { sent.push(event); return publishOk ? { ok: relays, failed: [], sent: relays } : { ok: [], failed: relays, sent: relays }; },
    locks: new FakeLocks() as unknown as LockManager, channel: null,
  });
  component = mount(App, { target: document.body });
  await vi.waitFor(() => expect(document.querySelector('.tile')).toBeTruthy());
  if (signedIn) await vi.waitFor(() => expect(app.follows?.has(friend.pk) ?? false).toBe(list));
}

const $ = (key: string) => document.querySelector<HTMLButtonElement>(`[data-key="${key}"]`);
const click = (el: Element | null) => { expect(el, 'button').toBeTruthy(); (el as HTMLElement).click(); flushSync(); };
const buttonNamed = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((b) => b.textContent?.trim() === text) ?? null;
const dialogText = () => [...document.querySelectorAll('[role="dialog"]')].at(-1)?.textContent ?? '';
/** Follow pressed: the list is read first, then the question. */
async function ask(title: string) {
  click($('follow'));
  await vi.waitFor(() => expect(dialogText()).toContain(title));
}
const toasts = () => app.toasts.map((t) => t.text);
/** Resolves once the next prepareFollow has finished (either way), and a moment after. */
function prepareSettles(): Promise<void> {
  const real = app.prepareFollow.bind(app);
  return new Promise((resolve) => {
    app.prepareFollow = (...args) => { const p = real(...args); p.then(() => undefined, () => undefined).finally(() => setTimeout(resolve, 10)); return p; };
  });
}

async function openPlayer(key: string) {
  click(document.querySelector(`[data-key="live:${key}"]`));
  await vi.waitFor(() => expect($('play')).toBeTruthy());
}

beforeEach(() => {
  const rect = { left: 10, top: 10, right: 110, bottom: 60, width: 100, height: 50, x: 10, y: 10 } as DOMRect;
  Element.prototype.getBoundingClientRect = () => rect;
  Element.prototype.getClientRects = () => [rect] as unknown as DOMRectList;
  Element.prototype.scrollTo = () => undefined;
  HTMLMediaElement.prototype.play = () => Promise.resolve();
  HTMLMediaElement.prototype.pause = () => undefined;
  HTMLMediaElement.prototype.load = () => undefined;
  history.replaceState(null, '');
  signed.length = 0; sent.length = 0; phoneHold = null; publishOk = true; phoneFails = null;
});

afterEach(() => {
  if (component) unmount(component);
  component = null;
  app?.stop();
  FakeHls.made = [];
  document.body.innerHTML = '';
});

describe('the Follow button', () => {
  it('Follow: asked first, the first time also that follow lists are public; then one change, and the button says Unfollow', async () => {
    await start();
    await openPlayer(`${host.pk}:a`);
    expect($('follow')!.textContent!.trim()).toBe('Follow');
    await ask('Follow Goat Farmer?');
    expect(dialogText()).toContain('This updates your public Nostr follow list.');
    // What was read, so a wrong list would show.
    expect(dialogText()).toContain('Your list: 1 person, last changed 16 minutes ago.');
    expect(dialogText()).toContain('Follow lists on Nostr are public');
    expect(signed).toHaveLength(0);
    click(buttonNamed('Follow'));
    await vi.waitFor(() => expect(toasts()).toContain('Following Goat Farmer'));
    expect(signed).toHaveLength(1);
    expect(signed[0]!.tags).toEqual([['p', friend.pk], ['p', host.pk]]);
    expect(sent).toHaveLength(1);
    flushSync();
    expect($('follow')!.textContent!.trim()).toBe('Unfollow');
    // Told once: the next question is the short one.
    expect(store.get(FOLLOW_EXPLAINED_KEY)).toBe('1');
    reader.events.push(finalizeEvent({ kind: 3, created_at: NOW + 1, tags: [['p', friend.pk], ['p', host.pk]], content: '' }, me.sk));
    await ask('Unfollow Goat Farmer?');
    expect(dialogText()).toContain('Your list: 2 people');
    expect(dialogText()).toContain('This updates your public Nostr follow list.');
    expect(dialogText()).not.toContain('Follow lists on Nostr are public');
  });

  it('a relay no current list names can’t be reached: “Skip it when it’s down…” is offered (Close or it), asked first, and runs no Follow; the next question names it as skipped', async () => {
    await start();
    const X = 'wss://x.example.org/', Y = 'wss://y.example.org/';
    store.set(consultedKey(me.pk), JSON.stringify([X, Y]));
    const real = reader.query.bind(reader);
    const asked: string[] = [];
    reader.query = async (relays, filters, options) => {
      asked.push(...relays);
      if (relays.includes(X)) throw new Error('No relay answered');
      return real(relays, filters, options);
    };
    await openPlayer(`${host.pk}:a`);
    click($('follow'));
    await vi.waitFor(() => expect(dialogText()).toContain('Couldn’t reach x.example.org'));
    expect(dialogText()).toContain('Nothing was changed. It isn’t in your current relay list, so you can try again later or skip it when it can’t be reached or read.');
    expect(buttonNamed('Close')).toBeTruthy();
    expect(buttonNamed('Cancel')).toBeNull();
    click(buttonNamed('Skip when down…'));
    await vi.waitFor(() => expect(dialogText()).toContain('Skip x.example.org when it can’t be reached or read?'));
    expect(dialogText()).toContain('It’s not in your current relay list. If your newest follow list is only there, people on it could be dropped the next time you follow or unfollow here while it’s unavailable.');
    expect(buttonNamed('Skip when down')!.classList.contains('danger')).toBe(true);
    expect(document.activeElement?.textContent?.trim()).toBe('Cancel'); // Cancel focused
    expect(store.get(toleratedKey(me.pk))).toBeUndefined(); // nothing yet
    click(buttonNamed('Skip when down'));
    await vi.waitFor(() => expect(toasts()).toContain('x.example.org will be skipped when it can’t be reached or read. Press Follow again.'));
    expect(JSON.parse(store.get(toleratedKey(me.pk))!).map((x: { relay: string }) => x.relay)).toEqual([X]);
    expect(JSON.parse(store.get(consultedKey(me.pk))!)).toContain(X); // still checked
    expect(signed).toHaveLength(0);
    expect(sent).toHaveLength(0);
    asked.length = 0;
    await ask('Follow Goat Farmer?');
    expect(asked).toContain(X); // still asked
    expect(dialogText()).toContain('Skipped x.example.org: it couldn’t be reached and you chose to skip it.');
  });

  it('Settings: relays that may be skipped when down (asked first, checked again when confirmed), and relays skipped when down (Check again); each list only when it has some', async () => {
    await start();
    const X = 'wss://x.example.org/';
    click($('settings'));
    await vi.waitFor(() => expect(document.body.textContent).toContain('Signed in as'));
    expect(document.body.textContent).not.toContain('Relays checked for your follow list');
    expect(document.body.textContent).not.toContain('Relays skipped when down');
    store.set(consultedKey(me.pk), JSON.stringify([X, 'wss://relay.example.org/']));
    app.router.back(); flushSync(); click($('settings'));
    await vi.waitFor(() => expect(document.body.textContent).toContain('Relays checked for your follow list'));
    expect($('skip:wss://relay.example.org/')).toBeNull(); // configured: never offered
    click($(`skip:${X}`));
    await vi.waitFor(() => expect(dialogText()).toContain('Skip x.example.org when it can’t be reached or read?'));
    click(buttonNamed('Skip when down'));
    await vi.waitFor(() => expect($(`always-wait:${X}`)).toBeTruthy());
    expect(document.body.textContent).toContain('Relays skipped when down');
    expect(document.body.textContent).not.toContain('Relays checked for your follow list');
    expect(JSON.parse(store.get(toleratedKey(me.pk))!).map((x: { relay: string }) => x.relay)).toEqual([X]);
    click($(`always-wait:${X}`));
    await vi.waitFor(() => expect($(`skip:${X}`)).toBeTruthy());
    expect(toasts()).toContain('Follow will wait for x.example.org every time');
    expect(JSON.parse(store.get(toleratedKey(me.pk))!).map((x: { relay: string }) => x.relay)).toEqual([]);
    expect(document.body.textContent).not.toContain('Relays skipped when down');
    expect(JSON.parse(store.get(consultedKey(me.pk))!)).toContain(X);
  });

  it('a configured relay can’t be reached: said, and no Stop checking (it must be fixed where it is set)', async () => {
    await start();
    const real = reader.query.bind(reader);
    reader.query = async (relays, filters, options) => {
      if (relays.includes('wss://relay.example.org/') && filters.some((f) => f.kinds?.includes(3) || f.kinds?.includes(10002))) throw new Error('No relay answered');
      return real(relays, filters, options);
    };
    await openPlayer(`${host.pk}:a`);
    click($('follow'));
    await vi.waitFor(() => expect(toasts()).toContain(relayUnreachable('wss://relay.example.org/')));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it('Cancel changes nothing, and asks nothing of the phone', async () => {
    await start();
    await openPlayer(`${host.pk}:a`);
    await ask('Follow Goat Farmer?');
    click(buttonNamed('Cancel'));
    await new Promise((r) => setTimeout(r, 10));
    expect(signed).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });

  it('only for a proven host: a stream naming the host without a proof has no Follow', async () => {
    await start();
    await openPlayer(`${service.pk}:c`);
    expect($('follow')).toBeNull();
  });

  it('only when signed in', async () => {
    await start({ signedIn: false });
    await openPlayer(`${host.pk}:a`);
    expect($('follow')).toBeNull();
  });

  it('another account while asking: the question closes, and nothing is signed or sent', async () => {
    await start();
    await openPlayer(`${host.pk}:a`);
    await ask('Follow Goat Farmer?');
    store.set(ACCOUNT_KEY, JSON.stringify({ pubkey: other.pk, pairedAt: 2, session: { ...SESSION, clientSecret: 'd'.repeat(64) }, approvedAt: null }));
    window.dispatchEvent(new Event('focus'));
    await vi.waitFor(() => expect(dialogText()).not.toContain('Follow Goat Farmer?'));
    expect(toasts()).toContain('Accounts changed on this TV. Try again.');
    expect(signed).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });

  it('no list on the relays, and none known on this TV: says so, and nothing is signed or sent', async () => {
    await start({ list: false });
    await vi.waitFor(() => expect(app.follows).not.toBeNull());
    await openPlayer(`${host.pk}:a`);
    click($('follow'));
    await vi.waitFor(() => expect(toasts()).toContain('Couldn’t load your follow list, so nothing was changed'));
    expect(dialogText()).not.toContain('Follow Goat Farmer?'); // never asked
    expect(signed).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });

  it('already following (by the list just read): says so, asks nothing', async () => {
    await start();
    reader.events.push(finalizeEvent({ kind: 3, created_at: NOW - 10, tags: [['p', friend.pk], ['p', host.pk.toUpperCase()]], content: '' }, me.sk));
    await openPlayer(`${host.pk}:a`);
    click($('follow'));
    await vi.waitFor(() => expect(toasts()).toContain('You already follow Goat Farmer'));
    flushSync();
    expect($('follow')!.textContent!.trim()).toBe('Unfollow');
    expect(signed).toHaveLength(0);
  });

  it('while busy the button keeps the remote’s focus (aria-disabled, not disabled)', async () => {
    await start();
    await openPlayer(`${host.pk}:a`);
    reader.hold = true;
    click($('follow'));
    await vi.waitFor(() => expect(reader.held.length).toBeGreaterThan(0));
    expect($('follow')!.getAttribute('aria-disabled')).toBe('true');
    expect($('follow')!.disabled).toBe(false);
    // Pressed again while busy: nothing more is started.
    const reads = reader.queries.length;
    click($('follow'));
    await new Promise((r) => setTimeout(r, 10));
    expect(reader.queries.length).toBe(reads);
    reader.hold = false;
    while (reader.held.length) { reader.held.shift()!.release(); await new Promise((r) => setTimeout(r, 0)); }
    await vi.waitFor(() => expect(dialogText()).toContain('Follow Goat Farmer?'));
    expect($('follow')!.getAttribute('aria-disabled')).toBe('false');
  });

  it('Back while the list is read: no question opens anywhere, and nothing is said', async () => {
    await start();
    await openPlayer(`${host.pk}:a`);
    reader.hold = true;
    const settled = prepareSettles();
    click($('follow'));
    await vi.waitFor(() => expect(reader.held.length).toBeGreaterThan(0));
    app.router.back();
    flushSync();
    await vi.waitFor(() => expect($('play')).toBeNull());
    expect(reader.held.some((h) => h.aborted)).toBe(true); // the read is stopped, not left to run
    reader.hold = false;
    while (reader.held.length) { reader.held.shift()!.release(); await new Promise((r) => setTimeout(r, 0)); }
    await settled;
    flushSync();
    expect(dialogText()).not.toContain('Follow Goat Farmer?');
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(toasts().filter((t) => /nothing was changed|Cancelled/.test(t))).toEqual([]);
    expect(signed).toHaveLength(0);
  });

  it('switched to another proven host while the list is read: no question about the first', async () => {
    await start();
    reader.events.push(liveEvent(other, { d: 'b', title: 'Sheep cam', viewers: 20, streaming: 'https://tv.example.org/b.m3u8' }), profileEvent(other, { name: 'Shepherd' }));
    await app.refresh();
    await openPlayer(`${host.pk}:a`);
    reader.hold = true;
    const settled = prepareSettles();
    click($('follow'));
    await vi.waitFor(() => expect(reader.held.length).toBeGreaterThan(0));
    app.router.replace({ ...(app.router.current.screen as Extract<Screen, { name: 'player' }>), key: `${other.pk}:b` });
    flushSync();
    await vi.waitFor(() => expect(document.body.textContent).toContain('Sheep cam'));
    reader.hold = false;
    while (reader.held.length) { reader.held.shift()!.release(); await new Promise((r) => setTimeout(r, 0)); }
    await settled;
    flushSync();
    expect(dialogText()).not.toContain('Goat Farmer?');
    expect(signed).toHaveLength(0);
  });

  it('signed out while the phone is asked: stopped, nothing sent, and nothing said for the old account', async () => {
    await start();
    await openPlayer(`${host.pk}:a`);
    await ask('Follow Goat Farmer?');
    let answer!: () => void;
    phoneHold = new Promise((r) => { answer = r; });
    click(buttonNamed('Follow'));
    await vi.waitFor(() => expect(signed).toHaveLength(1));
    store.delete(ACCOUNT_KEY);
    window.dispatchEvent(new Event('focus'));
    answer();
    await new Promise((r) => setTimeout(r, 20));
    expect(sent).toHaveLength(0);
    expect(toasts().filter((t) => /nothing was changed|Following|didn’t sign/.test(t))).toEqual([]);
  });

  it('the phone doesn’t answer: says to pair again (no “so nothing was changed” tacked on), and the account is marked', async () => {
    await start();
    await openPlayer(`${host.pk}:a`);
    await ask('Follow Goat Farmer?');
    phoneFails = new PhoneSilent();
    click(buttonNamed('Follow'));
    await vi.waitFor(() => expect(toasts()).toContain(PHONE_SILENT));
    expect(sent).toHaveLength(0);
    expect(app.accounts[0]!.silent).toBe(true);
    phoneFails = null;
    await ask('Follow Goat Farmer?');
    click(buttonNamed('Follow'));
    await vi.waitFor(() => expect(toasts()).toContain('Following Goat Farmer'));
    expect(app.accounts[0]!.silent).toBe(false);
  });

  it('Follow at the phone; Sign out of C (done at once, the Follow goes on), then B chosen while B’s switch waits for the Follow, then A again: A (the last chosen) is active', async () => {
    await start();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
    const b = { pubkey: other.pk, pairedAt: 2, session: { ...SESSION, clientSecret: 'd'.repeat(64) }, approvedAt: null, usedAt: 2, silent: false };
    const c = { pubkey: service.pk, pairedAt: 3, session: { ...SESSION, clientSecret: 'e'.repeat(64) }, approvedAt: null, usedAt: 3, silent: false };
    saveAccounts(storage, [...loadAccounts(storage), b, c]);
    app.reconcileAccount();
    await openPlayer(`${host.pk}:a`);
    await ask('Follow Goat Farmer?');
    let answer!: () => void;
    phoneHold = new Promise((r) => { answer = r; });
    click(buttonNamed('Follow'));
    await vi.waitFor(() => expect(signed).toHaveLength(1));
    expect(await app.forgetAccount(pairingId(c), app.pairing, app.accountsRev())).toBe('signed-out'); // at once
    expect(loadAccounts(storage).map((x) => x.pubkey)).toEqual([me.pk, other.pk]);
    const toB = switchTo(other.pk); // waits for the Follow (and stops it: a switch does)
    const toA = switchTo(me.pk); // A is still shown as active: asked all the same
    await new Promise((r) => setTimeout(r, 10));
    answer();
    await toB;
    await toA;
    expect(app.account?.pubkey).toBe(me.pk);
    expect(sent).toHaveLength(0);
  });

  it('after a switch, what this TV already knows of the new account’s follows shows at once (Unfollow), before the relays answer; nothing is signed or sent', async () => {
    await start();
    reader.events.push(followsEvent(other, [host.pk]));
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
    saveAccounts(storage, [...loadAccounts(storage), { pubkey: other.pk, pairedAt: 2, session: { ...SESSION, clientSecret: 'd'.repeat(64) }, approvedAt: null, usedAt: 2, silent: false }]);
    app.reconcileAccount();
    await switchTo(other.pk); // the relays answer: B's list is known on this TV
    await vi.waitFor(() => expect(app.follows?.has(host.pk)).toBe(true));
    await switchTo(me.pk);
    await vi.waitFor(() => expect(app.follows?.has(friend.pk)).toBe(true));
    await openPlayer(`${host.pk}:a`);
    expect($('follow')!.textContent?.trim()).toBe('Follow');
    reader.hold = true; // the relays say nothing more until the end
    await switchTo(other.pk);
    flushSync();
    expect(app.follows?.has(host.pk)).toBe(true);
    expect($('follow')!.textContent?.trim()).toBe('Unfollow');
    expect(signed).toHaveLength(0);
    expect(sent).toHaveLength(0);
    reader.hold = false;
    for (const h of reader.held) h.release();
  });

  it('once confirmed, a failure after leaving the player is still said', async () => {
    await start();
    await openPlayer(`${host.pk}:a`);
    await ask('Follow Goat Farmer?');
    let answer!: () => void;
    phoneHold = new Promise((r) => { answer = r; });
    click(buttonNamed('Follow'));
    await vi.waitFor(() => expect(signed).toHaveLength(1));
    app.router.back();
    flushSync();
    await vi.waitFor(() => expect($('play')).toBeNull());
    reader.fail = true; // the read after signing fails
    answer();
    await vi.waitFor(() => expect(toasts().some((t) => /nothing was changed/.test(t))).toBe(true));
    expect(sent).toHaveLength(0);
  });

  it('switched to another stream of the same host while the list is read: no question about the first', async () => {
    await start();
    reader.events.push(liveEvent(host, { d: 'b', title: 'Second goat cam', viewers: 20, streaming: 'https://tv.example.org/b2.m3u8' }));
    await app.refresh();
    await openPlayer(`${host.pk}:a`);
    reader.hold = true;
    const settled = prepareSettles();
    click($('follow'));
    await vi.waitFor(() => expect(reader.held.length).toBeGreaterThan(0));
    app.router.replace({ ...(app.router.current.screen as Extract<Screen, { name: 'player' }>), key: `${host.pk}:b` });
    flushSync();
    await vi.waitFor(() => expect(document.body.textContent).toContain('Second goat cam'));
    reader.hold = false;
    while (reader.held.length) { reader.held.shift()!.release(); await new Promise((r) => setTimeout(r, 0)); }
    await settled;
    flushSync();
    expect(dialogText()).not.toContain('Goat Farmer?');
    expect(signed).toHaveLength(0);
  });

  it('no relay confirmed it; Follow again (even after a refresh) asks to send it again, and sends the same signed list (the phone isn’t asked again)', async () => {
    await start();
    await openPlayer(`${host.pk}:a`);
    await ask('Follow Goat Farmer?');
    publishOk = false;
    click(buttonNamed('Follow'));
    await vi.waitFor(() => expect(toasts().some((t) => t.startsWith('Your change may not have been saved'))).toBe(true));
    // GPT: even after the account is read again, the button offers Follow (to send it again), not Unfollow.
    await app.loadAccountData();
    flushSync();
    expect(app.follows!.has(host.pk)).toBe(true);
    expect($('follow')!.textContent!.trim()).toBe('Follow');
    publishOk = true;
    await ask('Follow Goat Farmer?');
    expect(dialogText()).toContain('No relay has confirmed your last change');
    click(buttonNamed('Follow'));
    await vi.waitFor(() => expect(toasts()).toContain('Following Goat Farmer'));
    expect(signed).toHaveLength(1);
    expect(sent).toHaveLength(2);
    expect((sent[1] as { id: string }).id).toBe((sent[0] as { id: string }).id);
  });

  it('asked to send again, and a relay confirmed it before Follow was pressed: “Already saved”, nothing sent again', async () => {
    await start();
    await openPlayer(`${host.pk}:a`);
    await ask('Follow Goat Farmer?');
    publishOk = false;
    click(buttonNamed('Follow'));
    await vi.waitFor(() => expect(toasts().some((t) => t.startsWith('Your change may not have been saved'))).toBe(true));
    flushSync();
    publishOk = true;
    await ask('Follow Goat Farmer?');
    expect(dialogText()).toContain('No relay has confirmed your last change');
    reader.events.push(sent[0] as never); // a relay has it now
    click(buttonNamed('Follow'));
    await vi.waitFor(() => expect(toasts()).toContain('Already saved'));
    expect(sent).toHaveLength(1);
    flushSync();
    expect($('follow')!.textContent!.trim()).toBe('Unfollow');
  });

  it('leaving the player after confirming still finishes the change', async () => {
    await start();
    await openPlayer(`${host.pk}:a`);
    await ask('Follow Goat Farmer?');
    let answer!: () => void;
    phoneHold = new Promise((r) => { answer = r; });
    click(buttonNamed('Follow'));
    await vi.waitFor(() => expect(signed).toHaveLength(1));
    app.router.back();
    flushSync();
    answer();
    await vi.waitFor(() => expect(toasts()).toContain('Following Goat Farmer'));
    expect(sent).toHaveLength(1);
  });
});
