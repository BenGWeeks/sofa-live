/**
 * The review of a391ff7, mounted: the player and the family filter, and what a refused storage
 * write says (pairing, Hide adult streams, Allow posting). Posting is unlocked here, as the test
 * build has it, to have "Allow posting"; nothing is posted. The phone's answer is a fake.
 */
import { flushSync, mount, unmount } from 'svelte';
import type { Event } from 'nostr-tools/pure';
import { schnorr } from '@noble/curves/secp256k1.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../shared/features.ts', () => ({ CHAT_POSTING: true, ZAPS: false, FOLLOWING: true }));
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
import { CLOCK_MS } from '../src/ui/screens/Player.svelte';
import { FRESH_S } from '../src/lib/live/streams.ts';
import { FakeHls, fakeFactory } from './fake-hls.ts';
import { FakeReader, liveEvent, NOW, person } from './fixtures.ts';

const goat = person(), late = person(), chess = person(), me = person();
const phoneOwner = person().pk;
const SESSION = { clientSecret: 'c'.repeat(64), bunker: { pubkey: 'b'.repeat(64), relays: ['wss://relay.example.org'] } };
const ADULT_URL = 'https://tv.example.org/adult.m3u8';
const CHESS_URL = 'https://tv.example.org/b.m3u8';
const GOAT_URL = 'https://tv.example.org/a.m3u8';

let app: LiveApp;
let reader: FakeReader;
let component: Record<string, unknown> | null = null;
let store: Map<string, string>;
let refuseWrites = false;

let clockNow = NOW;
let sofaCalls = 0;

async function start({ hideAdult, account = null, chessAt = NOW - 60, events, verify = signedEvent }: { hideAdult?: boolean; account?: object | null; chessAt?: number; events?: Event[]; verify?: (e: Event) => boolean } = {}) {
  store = new Map();
  if (hideAdult !== undefined) store.set(SETTINGS_KEY, JSON.stringify({ hideAdult }));
  if (account) store.set(ACCOUNT_KEY, JSON.stringify(account));
  const storage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { if (refuseWrites) throw new Error('QuotaExceededError'); store.set(k, v); },
    removeItem: (k: string) => void store.delete(k),
  };
  app = resetApp({
    reader: reader = new FakeReader(events ?? [
      liveEvent(goat, { d: 'a', title: 'Goat cam', viewers: 30, streaming: GOAT_URL }),
      liveEvent(late, { d: 'x', title: 'Late show', viewers: 25, topics: ['nsfw'], streaming: ADULT_URL }),
      liveEvent(chess, { d: 'b', title: 'Chess', viewers: 20, streaming: CHESS_URL, at: chessAt }),
    ]),
    storage, now: () => clockNow, config: async () => ({ relays: ['wss://relay.example.org'], version: 't' }), hls: fakeFactory, verify,
  });
  // Counted on this router (the window title is shared with earlier tests' routers and their timers).
  sofaCalls = 0;
  const ask = app.router.askSofaForHome.bind(app.router);
  app.router.askSofaForHome = () => { sofaCalls++; ask(); };
  component = mount(App, { target: document.body });
  await vi.waitFor(() => expect(document.querySelector('.tile')).toBeTruthy());
}
/** Has this test's router asked Sofa for its home screen? */
const sofaAsked = () => sofaCalls > 0;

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
  clockNow = NOW;
  document.title = 'Sofa Live';
});

afterEach(() => {
  vi.useRealTimers();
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

describe('review of c7f63ab: the player goes by the newest announcements', () => {
  const hint = () => document.querySelector('.hint');

  it('the reviewer’s held refresh: Chess newly marked nsfw while Goat cam plays; Channel Down stays, and the hint goes', async () => {
    await start(); // hiding on: the row is Goat cam, Chess
    reader.hold = true;
    const refreshed = app.refresh();
    await openPlayer(`${goat.pk}:a`);
    expect(hint()).toBeTruthy();
    // The held read completes with Chess's newer announcement, marked for adults.
    reader.events = [...reader.events, liveEvent(chess, { d: 'b', title: 'Chess', viewers: 20, topics: ['nsfw'], streaming: CHESS_URL, at: NOW - 30 })];
    reader.hold = false;
    for (const h of reader.held) h.release();
    await refreshed;
    flushSync();
    expect(app.visible.map((s) => s.key)).toEqual([`${goat.pk}:a`]);
    key('ArrowDown');
    key('ArrowUp');
    await new Promise((r) => setTimeout(r, 0));
    expect(screen()).toMatchObject({ name: 'player', key: `${goat.pk}:a` });
    expect(FakeHls.made.map((h) => h.source)).not.toContain(CHESS_URL);
    expect(hint()).toBeNull();
  });

  it('the stream playing newly marked for adults by a refresh, with hiding on: the player leaves it', async () => {
    await start();
    await openPlayer(`${goat.pk}:a`);
    reader.events = [...reader.events, liveEvent(goat, { d: 'a', title: 'Goat cam', viewers: 30, topics: ['nsfw'], streaming: 'https://tv.example.org/a.m3u8', at: NOW - 30 })];
    await app.refresh();
    flushSync();
    expect(screen().name).toBe('home');
    expect(toasts()).toContain('Adult streams are hidden on this TV now');
  });

  it('an ended stream in the row is skipped too', async () => {
    await start();
    reader.events = [...reader.events, liveEvent(chess, { d: 'b', status: 'ended', at: NOW - 30 })];
    await openPlayer(`${goat.pk}:a`);
    await app.refresh();
    flushSync();
    key('ArrowDown');
    await new Promise((r) => setTimeout(r, 0));
    expect(screen()).toMatchObject({ name: 'player', key: `${goat.pk}:a` });
    expect(hint()).toBeNull();
  });

  it('with "Allow posting" open over an adult stream, hiding turned on closes the dialog, stops the stream and goes Home, in one step', async () => {
    await start({ hideAdult: false, account: { pubkey: me.pk, pairedAt: 1, session: SESSION, approvedAt: null } });
    await openPlayer(`${late.pk}:x`);
    click($('chat'));
    click($('say'));
    expect(dialogText()).toContain('Allow posting to Nostr?');
    hiddenElsewhere();
    expect(screen().name).toBe('home');
    expect(app.router.dialogs).toHaveLength(0);
    const adult = FakeHls.made.filter((h) => h.source === ADULT_URL);
    expect(adult.length).toBeGreaterThan(0);
    expect(adult.every((h) => h.destroyed)).toBe(true);
    // History catches up (one popstate) and changes nothing: still Home, nothing playing.
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
    flushSync();
    expect(screen().name).toBe('home');
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect($('play')).toBeNull();
    expect(toasts()).toContain('Adult streams are hidden on this TV now');
    // History is back at Home's own entry: one Back from Home asks Sofa for its home screen.
    history.back();
    await vi.waitFor(() => expect(sofaAsked()).toBe(true));
  });
});

describe('review of 1db9949: one source of truth for the player', () => {
  const hint = () => document.querySelector('.hint');
  const sources = () => FakeHls.made.map((h) => h.source);
  const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); flushSync(); };

  it('the reverse URL case: Late show re-announced family-safe on a new playlist; Channel Down plays the new URL, never the old adult one', async () => {
    await start({ hideAdult: false });
    await openPlayer(`${goat.pk}:a`);
    hiddenElsewhere();
    const SAFE_URL = 'https://tv.example.org/late-safe.m3u8';
    reader.events = [...reader.events, liveEvent(late, { d: 'x', title: 'Late show', viewers: 25, streaming: SAFE_URL, at: NOW - 30 })];
    await app.refresh();
    flushSync();
    key('ArrowDown');
    await vi.waitFor(() => expect(screen()).toMatchObject({ name: 'player', key: `${late.pk}:x` }));
    await vi.waitFor(() => expect(sources()).toContain(SAFE_URL));
    expect(sources()).not.toContain(ADULT_URL);
  });

  it('the playing stream re-announced on a new playlist: playback moves to it, and a refresh with the same URL doesn’t restart it', async () => {
    await start();
    await openPlayer(`${goat.pk}:a`);
    expect(sources()).toEqual([GOAT_URL]);
    await app.refresh();
    flushSync();
    expect(sources()).toEqual([GOAT_URL]);
    const MOVED = 'https://tv.example.org/a2.m3u8';
    reader.events = [...reader.events, liveEvent(goat, { d: 'a', title: 'Goat cam', viewers: 30, streaming: MOVED, at: NOW - 30 })];
    await app.refresh();
    flushSync();
    expect(sources()).toEqual([GOAT_URL, MOVED]);
  });

  it('the RTMP + nsfw case: the playing stream re-announced for adults with no playable URL; with hiding on, the player stops it and leaves', async () => {
    await start();
    await openPlayer(`${goat.pk}:a`);
    reader.events = [...reader.events, liveEvent(goat, { d: 'a', title: 'Goat cam', topics: ['nsfw'], streaming: 'rtmp://tv.example.org/live/a', at: NOW - 30 })];
    await app.refresh();
    flushSync();
    expect(screen().name).toBe('home');
    expect(toasts()).toContain('Adult streams are hidden on this TV now');
    expect(FakeHls.made.every((h) => h.destroyed)).toBe(true);
  });

  it('the playing stream ended: the player says so and leaves', async () => {
    await start();
    await openPlayer(`${goat.pk}:a`);
    reader.events = [...reader.events, liveEvent(goat, { d: 'a', status: 'ended', at: NOW - 30 })];
    await app.refresh();
    flushSync();
    expect(screen().name).toBe('home');
    expect(toasts()).toContain('This stream has ended');
  });

  it('the age-out hint: Chess ages out by one second while Goat cam plays; the hint goes with the next tick, and the keys agree', async () => {
    await start({ chessAt: NOW - FRESH_S + 10 });
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    await openPlayer(`${goat.pk}:a`);
    expect(hint()).toBeTruthy();
    clockNow = NOW + 11;
    vi.advanceTimersByTime(CLOCK_MS);
    flushSync();
    expect(hint()).toBeNull();
    key('ArrowDown');
    await settle();
    expect(screen()).toMatchObject({ name: 'player', key: `${goat.pk}:a` });
    expect(sources()).not.toContain(CHESS_URL);
  });

  it('aged out between ticks: a key press reads the clock afresh, so it stays put and the hint goes with it', async () => {
    await start({ chessAt: NOW - FRESH_S + 10 });
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    await openPlayer(`${goat.pk}:a`);
    clockNow = NOW + 11; // no tick yet
    key('ArrowDown');
    await settle();
    expect(screen()).toMatchObject({ name: 'player', key: `${goat.pk}:a` });
    expect(hint()).toBeNull();
  });

  it('Channel Down stays quick with 80 proven hosts: no signature is checked on a key press', async () => {
    const svc = person();
    const proof = (host: ReturnType<typeof person>, address: string) => bytesToHex(schnorr.sign(sha256(new TextEncoder().encode(address)), host.sk));
    const hosts = Array.from({ length: 80 }, () => person());
    await start({ events: hosts.map((h, i) => liveEvent(svc, { d: `s${i}`, title: `Stream ${i}`, viewers: 1000 - i, streaming: `https://tv.example.org/s${i}.m3u8`, extra: [['p', h.pk, '', 'Host', proof(h, `30311:${svc.pk}:s${i}`)]] })) });
    await openPlayer(`${svc.pk}:s0`);
    const times: number[] = [];
    for (let i = 1; i <= 5; i++) {
      const t = performance.now();
      key('ArrowDown');
      flushSync();
      times.push(performance.now() - t);
      expect(screen()).toMatchObject({ key: `${svc.pk}:s${i}` });
    }
    // Generous: checking 80 host proofs per press took 400 ms and more.
    expect(Math.max(...times)).toBeLessThan(150);
  });
});

describe('review of 1db9949: navigation while the player’s step Home is on its way', () => {
  async function leaveAdult() {
    await start({ hideAdult: false });
    await openPlayer(`${late.pk}:x`);
    hiddenElsewhere();
    expect(screen().name).toBe('home');
  }

  it('Back pressed in the gap: waits for the step, then one Back asks Sofa for its home screen', async () => {
    await leaveAdult();
    key('Escape');
    await vi.waitFor(() => expect(sofaAsked()).toBe(true));
    expect(screen().name).toBe('home');
  });

  it('Settings opened in the gap: it opens once the step lands, and one Back returns Home', async () => {
    await leaveAdult();
    click($('settings'));
    await vi.waitFor(() => expect(screen().name).toBe('settings'));
    key('Escape');
    await vi.waitFor(() => expect(screen().name).toBe('home'));
    expect(sofaAsked()).toBe(false);
  });
});

describe('review of 7ba9498: history, read entry by entry', () => {
  async function leaveAdult(account: object | null = null) {
    await start({ hideAdult: false, account });
    await openPlayer(`${late.pk}:x`);
  }
  const settle = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0)); flushSync(); };

  it('the browser’s own Back (Alt+Left) right after leaving: one Back reaches Sofa', async () => {
    await leaveAdult();
    hiddenElsewhere();
    expect(screen().name).toBe('home');
    history.back();
    await vi.waitFor(() => expect(sofaAsked()).toBe(true));
    expect(screen().name).toBe('home');
  });

  it('Settings pressed twice right after leaving: one Settings, and one Back returns Home, the next reaches Sofa', async () => {
    await leaveAdult();
    hiddenElsewhere();
    click($('settings'));
    click($('settings'));
    await settle();
    expect(app.router.stack.map((e) => e.screen.name)).toEqual(['home', 'settings']);
    key('Escape');
    await vi.waitFor(() => expect(screen().name).toBe('home'));
    await settle();
    expect(sofaAsked()).toBe(false);
    key('Escape');
    await vi.waitFor(() => expect(sofaAsked()).toBe(true));
  });

  it('a dialog’s Back already on its way when the player leaves: it lands Home, and one more Back reaches Sofa', async () => {
    await leaveAdult({ pubkey: me.pk, pairedAt: 1, session: SESSION, approvedAt: null });
    click($('chat'));
    click($('say'));
    expect(dialogText()).toContain('Allow posting to Nostr?');
    key('Escape'); // the dialog's Back, not landed yet
    hiddenElsewhere();
    await settle();
    expect(screen().name).toBe('home');
    expect(app.router.dialogs).toHaveLength(0);
    expect(sofaAsked()).toBe(false);
    key('Escape');
    await vi.waitFor(() => expect(sofaAsked()).toBe(true));
    expect(screen().name).toBe('home');
  });
});

describe('review of 7ba9498: a playing session and the cache', () => {
  const goatHls = () => FakeHls.made.filter((h) => h.source === GOAT_URL);

  it('plays on once its announcement is too old to keep, and through a family-setting re-rank', async () => {
    await start();
    await openPlayer(`${goat.pk}:a`);
    clockNow = NOW + 26 * 3600; // past the 25 h the cache keeps it
    expect(app.setHideAdult(false)).toBe(true); // ranks the cache again
    flushSync();
    // Pinned while it plays: still kept, and still playing.
    expect(app.current(`${goat.pk}:a`).at).not.toBeNull();
    expect(screen()).toMatchObject({ name: 'player', key: `${goat.pk}:a` });
    expect(goatHls().every((h) => !h.destroyed)).toBe(true);
    expect(toasts()).toEqual([]);
    // Left: unpinned, and the next ranking forgets it.
    key('MediaStop');
    expect(screen().name).toBe('home');
    expect(app.setHideAdult(true)).toBe(true);
    expect(app.current(`${goat.pk}:a`).at).toBeNull();
  });

  it('plays on when 2,000 newer, more-watched announcements would push it out of the cache', async () => {
    const base = liveEvent(chess, { d: 'm', viewers: 100, at: NOW - 10, streaming: CHESS_URL });
    const crowd = Array.from({ length: 2000 }, (_, i) => ({ ...base, id: `c${i}`.padStart(64, '0'), tags: base.tags.map((t) => (t[0] === 'd' ? ['d', `m${i}`] : t)) }));
    // Copies, not re-signed: this check takes any, to stay quick.
    await start({ verify: () => true });
    await openPlayer(`${goat.pk}:a`);
    reader.events = [...reader.events, ...crowd];
    await app.refresh();
    flushSync();
    expect(app.current(`${goat.pk}:a`).at).not.toBeNull(); // pinned: kept past the limit
    expect(screen()).toMatchObject({ name: 'player', key: `${goat.pk}:a` });
    expect(goatHls().every((h) => !h.destroyed)).toBe(true);
  });

  it('a tile from before Chess aged out can’t start it: refused with "This stream has ended", and the tile goes', async () => {
    await start({ chessAt: NOW - FRESH_S + 10 });
    clockNow = NOW + 11;
    click(document.querySelector(`[data-key="live:${chess.pk}:b"]`));
    await new Promise((r) => setTimeout(r, 0));
    flushSync();
    expect(screen().name).toBe('home');
    expect(toasts()).toEqual(['This stream has ended']);
    expect(FakeHls.made.map((h) => h.source)).not.toContain(CHESS_URL);
    expect(document.querySelector(`[data-key="live:${chess.pk}:b"]`)).toBeNull();
  });

  it('paused, then re-announced on a new playlist: it loads paused, and plays only when Play is pressed', async () => {
    const plays = vi.spyOn(HTMLMediaElement.prototype, 'play');
    await start();
    await openPlayer(`${goat.pk}:a`);
    key('MediaPause');
    expect(app.player.state).toBe('paused');
    const MOVED = 'https://tv.example.org/a2.m3u8';
    reader.events = [...reader.events, liveEvent(goat, { d: 'a', title: 'Goat cam', viewers: 30, streaming: MOVED, at: NOW - 30 })];
    await app.refresh();
    flushSync();
    expect(FakeHls.made.at(-1)!.source).toBe(MOVED);
    plays.mockClear();
    FakeHls.made.at(-1)!.emit('hlsManifestParsed', { levels: [] });
    expect(plays).not.toHaveBeenCalled();
    expect(app.player.state).toBe('paused');
    key('MediaPlay');
    expect(plays).toHaveBeenCalled();
    plays.mockRestore();
  });
});

describe('review of 3a7095f: the sentinel router (screens in memory, two history entries)', () => {
  const settle = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0)); flushSync(); };

  it('Back pressed just before an ended update: Back leaves the player, the update finds nothing to leave, and Sofa is not asked', async () => {
    await start();
    await openPlayer(`${goat.pk}:a`);
    reader.hold = true;
    const refreshed = app.refresh();
    key('Escape');
    expect(screen().name).toBe('home');
    reader.events = [...reader.events, liveEvent(goat, { d: 'a', status: 'ended', at: NOW - 30 })];
    reader.hold = false;
    for (const h of reader.held) h.release();
    await refreshed;
    await settle();
    expect(screen().name).toBe('home');
    expect(sofaAsked()).toBe(false);
    key('Escape');
    expect(sofaAsked()).toBe(true);
  });

  it('Stop, then the browser’s own Back: Home, then Sofa, one press each', async () => {
    await start();
    await openPlayer(`${goat.pk}:a`);
    key('MediaStop');
    expect(screen().name).toBe('home');
    expect(sofaAsked()).toBe(false);
    history.back();
    await vi.waitFor(() => expect(sofaAsked()).toBe(true));
    expect(screen().name).toBe('home');
  });

  it('two Stops together: Home once; Back and Settings still work after the next tune and automatic return', async () => {
    await start({ hideAdult: false });
    await openPlayer(`${goat.pk}:a`);
    key('MediaStop');
    key('MediaStop');
    await settle();
    expect(screen().name).toBe('home');
    expect(sofaAsked()).toBe(false);
    await openPlayer(`${late.pk}:x`);
    hiddenElsewhere(); // the automatic return
    expect(screen().name).toBe('home');
    click($('settings'));
    expect(screen().name).toBe('settings');
    key('Escape');
    expect(screen().name).toBe('home');
    key('Escape');
    expect(sofaAsked()).toBe(true);
  });

  it('two Backs from the browser at once (one popstate): one Back, and history stays two entries', async () => {
    await start();
    const length = history.length;
    click($('settings'));
    history.back();
    history.back();
    await settle();
    expect(screen().name).toBe('home');
    expect(history.length).toBe(length);
  });

  it('49 tune → automatic Home cycles: history never grows, and one Back still reaches Sofa', async () => {
    await start({ hideAdult: false });
    const length = history.length;
    for (let i = 0; i < 49; i++) {
      await openPlayer(`${late.pk}:x`);
      hiddenElsewhere();
      expect(screen().name).toBe('home');
      store.set(SETTINGS_KEY, JSON.stringify({ hideAdult: false }));
      window.dispatchEvent(new StorageEvent('storage', { key: SETTINGS_KEY }));
      flushSync();
    }
    expect(history.length).toBe(length);
    history.back();
    await vi.waitFor(() => expect(sofaAsked()).toBe(true));
  });

  it('browser Backs one after another: the sentinel is put back each time, so Settings → Home → Sofa', async () => {
    await start();
    click($('settings'));
    const onSentinel = () => Object.keys((history.state ?? {}) as object).includes('sofa-live:sentinel');
    expect(onSentinel()).toBe(true);
    history.back();
    await vi.waitFor(() => expect(screen().name).toBe('home'));
    expect(onSentinel()).toBe(true);
    expect(sofaAsked()).toBe(false);
    history.back();
    await vi.waitFor(() => expect(sofaAsked()).toBe(true));
    expect(onSentinel()).toBe(true);
    history.back();
    await vi.waitFor(() => expect(sofaCalls).toBe(2));
    expect(onSentinel()).toBe(true);
  });

  it('forward does nothing: there is no entry ahead to reopen', async () => {
    await start();
    click($('settings'));
    history.back();
    await vi.waitFor(() => expect(screen().name).toBe('home'));
    history.forward();
    await settle();
    expect(app.router.stack.map((e) => e.screen.name)).toEqual(['home']);
    expect(sofaAsked()).toBe(false);
  });
});

describe('review of 3a7095f: the session follows the cache’s own order', () => {
  it('a same-second announcement with a lower id marking it nsfw wins, as in the cache: with hiding on, the player leaves', async () => {
    await start();
    const original = reader.events.find((e) => e.pubkey === goat.pk)!;
    let lower: Event | null = null;
    for (let i = 0; !lower; i++) {
      const e = liveEvent(goat, { d: 'a', title: `Goat cam ${i}`, viewers: 30, topics: ['nsfw'], streaming: GOAT_URL, at: original.created_at });
      if (e.id < original.id) lower = e;
    }
    await openPlayer(`${goat.pk}:a`);
    reader.events = [...reader.events, lower];
    await app.refresh();
    flushSync();
    expect(app.current(`${goat.pk}:a`).id).toBe(lower.id);
    expect(screen().name).toBe('home');
    expect(toasts()).toContain('Adult streams are hidden on this TV now');
    expect(FakeHls.made.every((h) => h.destroyed)).toBe(true);
  });

  it('a newer adult mark in the same refresh that would prune it: pinned, so the player sees it and leaves', async () => {
    const base = liveEvent(chess, { d: 'm', viewers: 100, at: NOW - 10, streaming: CHESS_URL });
    const crowd = Array.from({ length: 2000 }, (_, i) => ({ ...base, id: `c${i}`.padStart(64, '0'), tags: base.tags.map((t) => (t[0] === 'd' ? ['d', `m${i}`] : t)) }));
    await start({ verify: () => true });
    await openPlayer(`${goat.pk}:a`);
    reader.events = [...reader.events, liveEvent(goat, { d: 'a', title: 'Goat cam', topics: ['nsfw'], streaming: GOAT_URL, at: NOW - 30 }), ...crowd];
    await app.refresh();
    flushSync();
    expect(screen().name).toBe('home');
    expect(toasts()).toContain('Adult streams are hidden on this TV now');
    expect(FakeHls.made.every((h) => h.destroyed)).toBe(true);
  });
});
