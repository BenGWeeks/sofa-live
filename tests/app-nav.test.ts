/**
 * The whole app with the remote: focus and navigation on Home and in the player. Relays and
 * hls.js are fakes; the layout (which jsdom does not do) is a simple grid laid out below.
 */
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetApp, type LiveApp } from '../src/lib/app.svelte.ts';
import { ACCOUNT_KEY } from '../src/lib/nostr/account.ts';
import { signedEvent } from '../src/lib/nostr/reader.ts';
import App from '../src/ui/App.svelte';
import { OVERLAY_MS } from '../src/ui/screens/Player.svelte';
import { chatEvent, FakeReader, followsEvent, liveEvent, NOW, person, profileEvent } from './fixtures.ts';
import { FakeHls, fakeFactory } from './fake-hls.ts';

const host1 = person(), host2 = person(), host3 = person(), radioHost = person(), me = person(), chatter = person();
const fixture = () => [
  liveEvent(host1, { d: 'a', title: 'Goat cam', viewers: 30, streaming: 'https://tv.example.org/a.m3u8' }),
  liveEvent(host2, { d: 'b', title: 'Coding live', viewers: 20, streaming: 'https://tv.example.org/b.m3u8' }),
  liveEvent(host3, { d: 'c', title: 'Chess', viewers: 10, streaming: 'https://tv.example.org/c.m3u8' }),
  liveEvent(radioHost, { d: 'r', title: 'Noderunners Radio', viewers: 5, topics: ['music', 'radio'], streaming: 'https://video.noderunnersradio.com/hls/stream.m3u8' }),
  profileEvent(host1, { name: 'Goat Farmer' }),
  profileEvent(me, { name: 'Ben' }),
  followsEvent(me, [host3.pk]),
];

/** A simple TV layout: header on top, rows of tiles, player buttons along the bottom. */
function rectOf(el: Element): DOMRect | null {
  const r = (left: number, top: number, w: number, h: number) => ({ left, top, right: left + w, bottom: top + h, width: w, height: h, x: left, y: top }) as DOMRect;
  const h = el as HTMLElement;
  const key = h.dataset?.key ?? '';
  if (key === 'account') return r(1640, 20, 180, 60);
  if (key === 'settings') return r(1840, 20, 60, 60);
  if (key === 'sign-in' || key === 'sign-out') return r(1640, 200, 240, 60);
  if (key === 'about') return r(80, 700, 1760, 200);
  if (h.classList?.contains('tile')) {
    const sections = [...document.querySelectorAll('main section')];
    const row = sections.indexOf(h.closest('section')!);
    const col = [...h.parentElement!.children].indexOf(h);
    return r(80 + col * 640, 150 + row * 520, 620, 500);
  }
  if (h.hasAttribute?.('data-focus-row') && h.closest('section')) {
    const row = [...document.querySelectorAll('main section')].indexOf(h.closest('section')!);
    return r(80, 150 + row * 520, 1760, 500);
  }
  if (key === 'play') return r(80, 980, 200, 60);
  if (key === 'chat') return r(300, 980, 200, 60);
  if (h.hasAttribute?.('data-focus-row')) return r(80, 980, 420, 60);
  if (key === 'retry') return r(700, 600, 200, 60);
  if (key === 'leave') return r(920, 600, 200, 60);
  if (h.hasAttribute?.('data-focusable')) return r(800, 500, 200, 60);
  return null;
}

const original = { rect: Element.prototype.getBoundingClientRect, rects: Element.prototype.getClientRects };
let app: LiveApp;
let component: Record<string, unknown> | null = null;
let reader: FakeReader;

function memory(account?: string) {
  const m = new Map<string, string>(account ? [[ACCOUNT_KEY, JSON.stringify({ pubkey: account, pairedAt: 1 })]] : []);
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
}

async function start(account?: string) {
  reader = new FakeReader(fixture());
  app = resetApp({ reader, storage: memory(account), now: () => NOW, config: async () => ({ relays: ['wss://relay.example.org'], version: 't' }), hls: fakeFactory, verify: signedEvent });
  component = mount(App, { target: document.body });
  await vi.waitFor(() => expect(document.activeElement?.classList.contains('tile')).toBe(true));
}

/** A remote key, as the browser would handle it: a button not claimed by the app gets OK as a click. */
function press(key: string): KeyboardEvent {
  const target = document.activeElement ?? document.body;
  const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  target.dispatchEvent(e);
  if (!e.defaultPrevented && key === 'Enter' && target instanceof HTMLButtonElement) target.click();
  flushSync();
  return e;
}

const focused = () => (document.activeElement as HTMLElement | null)?.dataset.key ?? '';
const overlayShown = () => document.querySelector('.overlay')?.classList.contains('shown');

beforeEach(() => {
  Element.prototype.getBoundingClientRect = function () { return rectOf(this) ?? ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 } as DOMRect); };
  Element.prototype.getClientRects = function () { const r = rectOf(this); return (r ? [r] : []) as unknown as DOMRectList; };
  Element.prototype.scrollTo = () => undefined;
  Element.prototype.scrollBy = () => undefined;
  HTMLMediaElement.prototype.play = () => Promise.resolve();
  HTMLMediaElement.prototype.pause = () => undefined;
  HTMLMediaElement.prototype.load = () => undefined;
  history.replaceState(null, '');
});

afterEach(() => {
  vi.useRealTimers();
  if (component) unmount(component);
  component = null;
  app.stop();
  FakeHls.made = [];
  Element.prototype.getBoundingClientRect = original.rect;
  Element.prototype.getClientRects = original.rects;
  document.body.innerHTML = '';
});

describe('Home with the remote', () => {
  it('opens on the first live stream; rows are Live now, then Radio', async () => {
    await start();
    expect([...document.querySelectorAll('main section h2')].map((h) => h.firstChild?.textContent?.trim())).toEqual(['Live now', 'Radio']);
    expect(focused()).toBe(`live:${host1.pk}:a`);
    expect(document.querySelector('.tile')!.textContent).toContain('Goat Farmer');
    expect(document.querySelector('.tile')!.textContent).toContain('30 watching');
  });

  it('Left and Right go along a row and stop at its ends; Up and Down go between rows and to Sign in', async () => {
    await start();
    press('ArrowLeft');
    expect(focused()).toBe(`live:${host1.pk}:a`);
    press('ArrowRight');
    expect(focused()).toBe(`live:${host2.pk}:b`);
    press('ArrowRight'); press('ArrowRight'); press('ArrowRight');
    expect(focused()).toBe(`live:${radioHost.pk}:r`);
    press('ArrowDown');
    expect(focused()).toBe(`radio:${radioHost.pk}:r`);
    press('ArrowDown');
    expect(focused()).toBe(`radio:${radioHost.pk}:r`);
    press('ArrowUp');
    expect(focused()).toMatch(/^live:/);
    press('ArrowUp');
    expect(focused()).toBe('account');
    expect(document.activeElement!.textContent).toContain('Sign in');
    press('ArrowDown');
    expect(focused()).toMatch(/^live:/);
  });

  it('Sign in opens the pairing QR; Back closes it and focus returns to Sign in', async () => {
    await start();
    press('ArrowUp');
    press('Enter');
    await vi.waitFor(() => expect(document.querySelector('[aria-label="Sign in with Nostr"]')).toBeTruthy());
    expect(document.querySelector('svg[aria-label="QR code"]')).toBeTruthy();
    press('Escape');
    await vi.waitFor(() => expect(document.querySelector('[aria-label="Sign in with Nostr"]')).toBeNull());
    await vi.waitFor(() => expect(focused()).toBe('account'));
  });

  it('the header credits KnowAll AI; the gear opens Settings, whose About credits it too; Back returns', async () => {
    await start();
    expect(document.querySelector('header .by')!.textContent!.replace(/\s+/g, ' ').trim()).toBe('by KnowAll AI');
    expect(document.querySelector('header img[src="/icon.svg"]')).toBeTruthy();
    press('ArrowUp');
    press('ArrowRight');
    expect(focused()).toBe('settings');
    press('Enter');
    await vi.waitFor(() => expect(document.querySelector('.settings')).toBeTruthy());
    // Chosen from the header, the focus stays on the gear (as in Sofa Podcasts); Down goes in.
    expect(focused()).toBe('settings');
    press('ArrowDown');
    expect(focused()).toBe('sign-in');
    press('ArrowDown');
    expect(focused()).toBe('about');
    expect(document.querySelector('.settings img[alt="KnowAll AI"]')).toBeTruthy();
    expect(document.querySelector('.settings')!.textContent).toContain('wss://relay.example.org');
    press('Escape');
    await vi.waitFor(() => expect(focused()).toBe('settings'));
    expect(document.querySelector('.tile')).toBeTruthy();
  });

  it('signed in: "From people you follow" comes first, with focus on it, and the account shows their name', async () => {
    await start(me.pk);
    await vi.waitFor(() => expect(document.querySelector('main section h2')!.textContent).toContain('From people you follow'));
    expect(document.querySelector('[data-key="account"]')!.textContent).toContain('Ben');
    const first = document.querySelector('main section .tile') as HTMLElement;
    expect(first.dataset.key).toBe(`following:${host3.pk}:c`);
    // Live now puts the followed first too.
    expect((document.querySelectorAll('main section')[1]!.querySelector('.tile') as HTMLElement).dataset.key).toBe(`live:${host3.pk}:c`);
  });

  it('nothing reachable: a plain message, with Try again focused', async () => {
    reader = new FakeReader([]);
    reader.fail = true;
    app = resetApp({ reader, storage: memory(), now: () => NOW, config: async () => ({ relays: ['wss://relay.example.org'], version: 't' }), hls: fakeFactory, verify: signedEvent });
    component = mount(App, { target: document.body });
    await vi.waitFor(() => expect(focused()).toBe('retry'));
    expect(document.body.textContent).toContain('Couldn’t reach the Nostr relays');
  });

  it('settings that can’t be loaded: "Couldn’t load settings" with Retry, and no relay contacted until they load', async () => {
    reader = new FakeReader(fixture());
    let ok = false;
    app = resetApp({ reader, storage: memory(me.pk), now: () => NOW, config: async () => { if (!ok) throw new Error('500'); return { relays: ['wss://relay.example.org'], version: 't' }; }, hls: fakeFactory, verify: signedEvent });
    component = mount(App, { target: document.body });
    await vi.waitFor(() => expect(focused()).toBe('retry'));
    expect(document.querySelector('[role="alert"]')!.textContent).toContain('Couldn’t load settings');
    expect(reader.queries).toEqual([]);
    ok = true;
    press('Enter');
    await vi.waitFor(() => expect(document.activeElement?.classList.contains('tile')).toBe(true));
    expect(reader.queries.length).toBeGreaterThan(0);
  });

  it('no relay finished the read: it doesn’t claim nobody is live', async () => {
    reader = new FakeReader([]);
    reader.complete = false;
    app = resetApp({ reader, storage: memory(), now: () => NOW, config: async () => ({ relays: ['wss://relay.example.org'], version: 't' }), hls: fakeFactory, verify: signedEvent });
    component = mount(App, { target: document.body });
    await vi.waitFor(() => expect(focused()).toBe('retry'));
    expect(document.body.textContent).toContain('Some relays didn’t answer');
    expect(document.body.textContent).not.toContain('Nobody’s live');
  });
});

describe('Settings → Hide adult streams', () => {
  it('on by default; switching it off asks first, then adult streams show with an 18+ tag', async () => {
    reader = new FakeReader([...fixture(), liveEvent(host1, { d: 'x', title: 'After dark', viewers: 99, extra: [['content-warning', 'nsfw']], streaming: 'https://tv.example.org/x.m3u8' })]);
    app = resetApp({ reader, storage: memory(), now: () => NOW, config: async () => ({ relays: ['wss://relay.example.org'], version: 't' }), hls: fakeFactory, verify: signedEvent });
    component = mount(App, { target: document.body });
    await vi.waitFor(() => expect(document.activeElement?.classList.contains('tile')).toBe(true));
    expect(document.body.textContent).not.toContain('After dark');
    (document.querySelector('[data-key="settings"]') as HTMLElement).click();
    flushSync();
    const toggle = await vi.waitFor(() => { const t = document.querySelector<HTMLElement>('[data-key="hide-adult"]'); expect(t).toBeTruthy(); return t!; });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    toggle.click();
    flushSync();
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain('Show adult streams?');
    [...document.querySelectorAll<HTMLElement>('[role="dialog"] button')].find((b) => b.textContent === 'Show them')!.click();
    await vi.waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'));
    expect(app.settings.hideAdult).toBe(false);
    press('Escape');
    await vi.waitFor(() => expect(document.body.textContent).toContain('After dark'));
    const tile = document.querySelector<HTMLElement>(`[data-key="live:${host1.pk}:x"]`)!;
    expect(tile.querySelector('.adult')!.textContent).toBe('18+');
    expect(document.querySelector<HTMLElement>(`[data-key="live:${host1.pk}:a"] .adult`)).toBeNull();
  });
});

describe('the player with the remote', () => {
  async function openSecond() {
    await start();
    press('ArrowRight');
    press('Enter');
    await vi.waitFor(() => expect(focused()).toBe('play'));
  }

  it('OK on a tile plays that stream full screen, with the overlay and LIVE', async () => {
    await openSecond();
    expect(FakeHls.made.at(-1)!.source).toBe('https://tv.example.org/b.m3u8');
    expect(document.querySelector('header')).toBeNull();
    expect(overlayShown()).toBe(true);
    expect(document.querySelector('.player')!.textContent).toContain('Coding live');
    expect(document.querySelector('.player .live-badge')).toBeTruthy();
    expect(document.querySelector('.player')!.textContent).toContain('20 watching');
  });

  it('Up/Down and Channel go to the previous/next stream of the row, round the ends', async () => {
    await openSecond();
    const source = () => FakeHls.made.at(-1)!.source;
    press('ArrowDown');
    expect(source()).toBe('https://tv.example.org/c.m3u8');
    press('PageDown');
    expect(source()).toBe('https://video.noderunnersradio.com/hls/stream.m3u8');
    press('PageDown');
    expect(source()).toBe('https://tv.example.org/a.m3u8');
    press('ArrowUp');
    expect(source()).toBe('https://video.noderunnersradio.com/hls/stream.m3u8');
    press('PageUp');
    expect(source()).toBe('https://tv.example.org/c.m3u8');
    expect(document.querySelector('.player')!.textContent).toContain('Chess');
    expect(focused()).toBe('play');
  });

  it('OK and Play/Pause pause and play; the overlay hides after 4 s and any key brings it back', async () => {
    await openSecond();
    const video = document.querySelector('video')!;
    video.dispatchEvent(new Event('playing'));
    flushSync();
    expect(app.player.state).toBe('playing');
    vi.useFakeTimers();
    press('MediaPlayPause');
    expect(app.player.state).toBe('paused');
    vi.advanceTimersByTime(OVERLAY_MS + 50);
    flushSync();
    expect(overlayShown()).toBe(false);
    // Overlay hidden: OK is Play/Pause, and shows the overlay.
    expect(press('Enter').defaultPrevented).toBe(true);
    expect(app.player.state).toBe('loading');
    expect(overlayShown()).toBe(true);
    // Overlay shown: OK presses the focused button (Pause).
    video.dispatchEvent(new Event('playing'));
    press('Enter');
    expect(app.player.state).toBe('paused');
    // Seeking keys do nothing on live, but show the overlay.
    vi.advanceTimersByTime(OVERLAY_MS + 50);
    flushSync();
    press('MediaFastForward');
    expect(overlayShown()).toBe(true);
    expect(app.player.state).toBe('paused');
  });

  it('Info, or the Chat button, shows the read-only chat as plain text', async () => {
    await openSecond();
    press('Info');
    const panel = document.querySelector('aside.chat');
    expect(panel).toBeTruthy();
    const sub = reader.subscriptions.at(-1)!;
    const address = `30311:${host2.pk}:b`;
    expect(sub.filters).toEqual([{ kinds: [1311], '#a': [address], limit: 50 }]);
    sub.handlers.onEvent(chatEvent(chatter, address, '<b>gm</b> from the sofa'));
    sub.handlers.onEvent(chatEvent(chatter, `30311:${host1.pk}:a`, 'wrong stream'));
    sub.handlers.onCaughtUp?.();
    flushSync();
    expect(panel!.textContent).toContain('<b>gm</b> from the sofa');
    expect(panel!.querySelector('b')).toBeNull();
    expect(panel!.textContent).not.toContain('wrong stream');
    expect(panel!.textContent).toContain('Read-only');
    // Nothing focusable in it: the remote still controls the stream.
    expect(panel!.querySelector('[data-focusable]')).toBeNull();
    press('Info');
    expect(document.querySelector('aside.chat')).toBeNull();
    expect(sub.closed).toBe(true);
    // The Chat button does the same.
    press('ArrowRight');
    expect(focused()).toBe('chat');
    press('Enter');
    expect(document.querySelector('aside.chat')).toBeTruthy();
  });

  it('Stop leaves to Home, back on the tile that was playing', async () => {
    await openSecond();
    press('MediaStop');
    await vi.waitFor(() => expect(document.querySelector('header')).toBeTruthy());
    await vi.waitFor(() => expect(focused()).toBe(`live:${host2.pk}:b`));
    expect(app.player.state).toBe('idle');
    expect(FakeHls.made.at(-1)!.destroyed).toBe(true);
  });

  it('Sofa’s Play, Pause and Stop arrive as Media Session actions (MPRIS): handled, and let go on leaving', async () => {
    const handlers = new Map<string, (() => void) | null>();
    Object.defineProperty(navigator, 'mediaSession', { value: { setActionHandler: (a: string, h: (() => void) | null) => handlers.set(a, h) }, configurable: true });
    try {
      await openSecond();
      const v = document.querySelector('video')!;
      v.dispatchEvent(new Event('playing'));
      flushSync();
      expect(app.player.state).toBe('playing');
      handlers.get('pause')!();
      expect(app.player.state).toBe('paused');
      handlers.get('play')!();
      expect(app.player.state).toBe('loading');
      handlers.get('stop')!();
      await vi.waitFor(() => expect(focused()).toBe(`live:${host2.pk}:b`));
      expect(app.player.state).toBe('idle');
      expect(handlers.get('stop')).toBeNull();
      expect(handlers.get('play')).toBeNull();
    } finally {
      delete (navigator as unknown as Record<string, unknown>).mediaSession;
    }
  });

  it('Back (Escape) leaves too', async () => {
    await openSecond();
    press('Escape');
    await vi.waitFor(() => expect(focused()).toBe(`live:${host2.pk}:b`));
  });

  it('an error shows a plain message with Retry focused; OK retries', async () => {
    await openSecond();
    FakeHls.made.at(-1)!.emit('hlsError', { fatal: true, type: 'networkError', details: 'manifestLoadError' });
    flushSync();
    await vi.waitFor(() => expect(focused()).toBe('retry'));
    expect(document.querySelector('[role="alert"]')!.textContent).toContain('It may have ended');
    const made = FakeHls.made.length;
    press('Enter');
    expect(FakeHls.made.length).toBe(made + 1);
    expect(app.player.state).toBe('loading');
  });

  it('a stream with pictures shows the video, and the overlay carries title, host, viewers and LIVE', async () => {
    await openSecond();
    const video = document.querySelector('video')!;
    Object.defineProperty(video, 'readyState', { configurable: true, get: () => 4 });
    Object.defineProperty(video, 'videoWidth', { configurable: true, get: () => 1280 });
    Object.defineProperty(video, 'videoHeight', { configurable: true, get: () => 720 });
    video.dispatchEvent(new Event('loadedmetadata'));
    video.dispatchEvent(new Event('playing'));
    flushSync();
    expect(video.classList.contains('visible')).toBe(true);
    expect(document.querySelector('.player')!.classList.contains('radio')).toBe(false);
    const top = document.querySelector('.overlay .top')!;
    expect(top.textContent).toContain('Coding live');
    expect(top.textContent).toContain('20 watching');
    expect(top.querySelector('.live-badge')).toBeTruthy();
  });

  it('radio: sound only shows the picture large with the equaliser, and joins the Radio row', async () => {
    await openSecond();
    FakeHls.made.at(-1)!.emit('hlsManifestParsed', { levels: [{ audioCodec: 'mp4a.40.2' }] });
    document.querySelector('video')!.dispatchEvent(new Event('playing'));
    flushSync();
    expect(document.querySelector('.player')!.classList.contains('radio')).toBe(true);
    expect(document.querySelector('.eq.playing')).toBeTruthy();
    expect(document.querySelector('video')!.classList.contains('visible')).toBe(false);
    expect(app.rows.find((r) => r.id === 'radio')!.streams.map((s) => s.title)).toContain('Coding live');
  });
});
