/**
 * The review of a391ff7, mounted: the player and the family filter, and what a refused storage
 * write says (pairing, Hide adult streams, Allow posting). Posting is unlocked here, as the test
 * build has it, to have "Allow posting"; nothing is posted. The phone's answer is a fake.
 */
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../shared/features.ts', () => ({ CHAT_POSTING: true, ZAPS: false }));
// The phone answers the QR code at once (the real pairing is tested in pairing.test.ts).
vi.mock('../src/lib/nostr/account.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/lib/nostr/account.ts')>();
  return {
    ...real,
    startPairing: () => ({
      uri: 'nostrconnect://test',
      paired: Promise.resolve({ pubkey: phoneOwner, session: { clientSecret: 'e'.repeat(64), bunker: { pubkey: 'f'.repeat(64), relays: ['wss://relay.example.org'] } } }),
      cancel: () => undefined,
    }),
  };
});

import { resetApp, SAVE_FAILED, SIGN_IN_FAILED, type LiveApp } from '../src/lib/app.svelte.ts';
import { ACCOUNT_KEY } from '../src/lib/nostr/account.ts';
import { signedEvent } from '../src/lib/nostr/reader.ts';
import { SETTINGS_KEY } from '../src/lib/settings.ts';
import App from '../src/ui/App.svelte';
import { FakeHls, fakeFactory } from './fake-hls.ts';
import { FakeReader, liveEvent, NOW, person } from './fixtures.ts';

const goat = person(), late = person(), chess = person(), me = person();
const phoneOwner = person().pk;
const SESSION = { clientSecret: 'c'.repeat(64), bunker: { pubkey: 'b'.repeat(64), relays: ['wss://relay.example.org'] } };
const ADULT_URL = 'https://tv.example.org/adult.m3u8';

let app: LiveApp;
let component: Record<string, unknown> | null = null;
let store: Map<string, string>;
let refuseWrites = false;

async function start({ hideAdult, account = null }: { hideAdult?: boolean; account?: object | null } = {}) {
  store = new Map();
  if (hideAdult !== undefined) store.set(SETTINGS_KEY, JSON.stringify({ hideAdult }));
  if (account) store.set(ACCOUNT_KEY, JSON.stringify(account));
  const storage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { if (refuseWrites) throw new Error('QuotaExceededError'); store.set(k, v); },
    removeItem: (k: string) => void store.delete(k),
  };
  app = resetApp({
    reader: new FakeReader([
      liveEvent(goat, { d: 'a', title: 'Goat cam', viewers: 30, streaming: 'https://tv.example.org/a.m3u8' }),
      liveEvent(late, { d: 'x', title: 'Late show', viewers: 25, topics: ['nsfw'], streaming: ADULT_URL }),
      liveEvent(chess, { d: 'b', title: 'Chess', viewers: 20, streaming: 'https://tv.example.org/b.m3u8' }),
    ]),
    storage, now: () => NOW, config: async () => ({ relays: ['wss://relay.example.org'], version: 't' }), hls: fakeFactory, verify: signedEvent,
  });
  component = mount(App, { target: document.body });
  await vi.waitFor(() => expect(document.querySelector('.tile')).toBeTruthy());
}

const $ = (key: string) => document.querySelector<HTMLButtonElement>(`[data-key="${key}"]`);
const click = (el: Element | null) => { expect(el, 'button').toBeTruthy(); (el as HTMLElement).click(); flushSync(); };
const buttonNamed = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((b) => b.textContent?.trim() === text) ?? null;
const dialogText = () => [...document.querySelectorAll('[role="dialog"]')].at(-1)?.textContent ?? '';
const toasts = () => app.toasts.map((t) => t.text);
const screen = () => app.router.current.screen;
const key = (code: string) => { window.dispatchEvent(new KeyboardEvent('keydown', { key: code, bubbles: true, cancelable: true })); flushSync(); };
/** Hide adult streams switched on in another window: its storage event reaches this one. */
function hiddenElsewhere() {
  store.set(SETTINGS_KEY, JSON.stringify({ hideAdult: true }));
  window.dispatchEvent(new StorageEvent('storage', { key: SETTINGS_KEY }));
  flushSync();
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
  refuseWrites = false;
});

afterEach(() => {
  if (component) unmount(component);
  component = null;
  app?.stop();
  FakeHls.made = [];
  document.body.innerHTML = '';
});

describe('the player and the family filter', () => {
  it('turned on while a family stream plays: Channel Up and Down skip the adult stream in the row', async () => {
    await start({ hideAdult: false });
    await openPlayer(`${goat.pk}:a`);
    hiddenElsewhere();
    expect(app.settings.hideAdult).toBe(true);
    key('ArrowDown');
    await vi.waitFor(() => expect(screen()).toMatchObject({ name: 'player', key: `${chess.pk}:b` }));
    key('ArrowUp');
    await vi.waitFor(() => expect(screen()).toMatchObject({ name: 'player', key: `${goat.pk}:a` }));
    key('ArrowUp'); // round the row: Chess again, never the adult one
    await vi.waitFor(() => expect(screen()).toMatchObject({ name: 'player', key: `${chess.pk}:b` }));
    expect(FakeHls.made.map((h) => h.source)).not.toContain(ADULT_URL);
  });

  it('still shown: Channel Down goes to the adult stream, as before', async () => {
    await start({ hideAdult: false });
    await openPlayer(`${goat.pk}:a`);
    key('ArrowDown');
    await vi.waitFor(() => expect(screen()).toMatchObject({ name: 'player', key: `${late.pk}:x` }));
  });

  it('turned on while the adult stream plays: the player leaves it, back to Home, and says why', async () => {
    await start({ hideAdult: false });
    await openPlayer(`${late.pk}:x`);
    hiddenElsewhere();
    await vi.waitFor(() => expect(screen().name).toBe('home'));
    expect(toasts()).toContain('Adult streams are hidden on this TV now');
    expect(document.querySelector(`[data-key="live:${late.pk}:x"]`)).toBeNull();
  });
});

describe('a refused storage write says so, and only that', () => {
  it('the phone answered but the sign-in wasn’t saved: the storage error, not "No answer from a signer app"', async () => {
    await start();
    refuseWrites = true;
    app.router.openDialog({ kind: 'pair' });
    flushSync();
    await vi.waitFor(() => expect($('pair-failed')).toBeTruthy());
    expect(dialogText()).toContain('couldn’t save your sign-in');
    expect(dialogText()).not.toContain('No answer');
    expect(toasts()).toEqual([SIGN_IN_FAILED]);
    expect(app.account).toBeNull();
  });

  it('Hide adult streams that storage won’t take: the switch stays, the error is shown, and focus changes nothing', async () => {
    await start();
    click($('settings'));
    await vi.waitFor(() => expect($('hide-adult')).toBeTruthy());
    refuseWrites = true;
    click($('hide-adult'));
    click(buttonNamed('Show them'));
    await vi.waitFor(() => expect(toasts()).toEqual([SAVE_FAILED]));
    expect(app.settings.hideAdult).toBe(true);
    expect($('hide-adult')!.textContent).toBe('On');
    window.dispatchEvent(new Event('focus'));
    flushSync();
    expect(app.settings.hideAdult).toBe(true);
    expect(app.visible.some((s) => s.adult)).toBe(false);
  });

  it('a refused "Allow posting" write says "Couldn’t save", not that the account changed', async () => {
    await start({ account: { pubkey: me.pk, pairedAt: 1, session: SESSION, approvedAt: null } });
    click($('settings'));
    await vi.waitFor(() => expect($('allow-posting')).toBeTruthy());
    refuseWrites = true;
    click($('allow-posting'));
    click(buttonNamed('Allow posting'));
    await vi.waitFor(() => expect(toasts()).toEqual([SAVE_FAILED]));
    expect(app.approved).toBe(false);
  });
});
