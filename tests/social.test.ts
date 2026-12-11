/**
 * Chat posting and zaps as the unlocked test build has them (the flags are mocked on here; this
 * version ships with both off, see features-lock.test.ts). The phone signer, the relays and the
 * local server are fakes: nothing is posted or paid.
 */
import { flushSync, mount, unmount } from 'svelte';
import { finalizeEvent, type EventTemplate } from 'nostr-tools/pure';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../shared/features.ts', () => ({ CHAT_POSTING: true, ZAPS: true, FOLLOWING: false }));

import { resetApp, type LiveApp } from '../src/lib/app.svelte.ts';
import { ACCOUNT_KEY, PERMISSIONS } from '../src/lib/nostr/account.ts';
import { signedEvent } from '../src/lib/nostr/reader.ts';
import { ZAP_REQUEST_KIND } from '../src/lib/zaps.ts';
import App from '../src/ui/App.svelte';
import { OVERLAY_MS } from '../src/ui/screens/Player.svelte';
import { FakeHls, fakeFactory } from './fake-hls.ts';
import { FakeReader, liveEvent, NOW, person, profileEvent } from './fixtures.ts';
import { sha256, signedInvoice } from './invoice-fixtures.ts';

const host = person(), noZaps = person(), me = person(), fan = person(), lnServer = person(), service = person();
const LUD16 = 'host@pay.example.org';
const SESSION = { clientSecret: 'c'.repeat(64), bunker: { pubkey: 'b'.repeat(64), relays: ['wss://relay.example.org'] } };

let app: LiveApp;
let reader: FakeReader;
let component: Record<string, unknown> | null = null;
let store: Map<string, string>;
const signed: EventTemplate[] = [];
const sent: unknown[] = [];
let fetches: { url: string; body?: unknown }[] = [];
let lastInvoice = '';
let invoiceFor: (request: { sats: number; zapRequest: { content: string } }) => string;

function storage(approvedAt: number | null) {
  store = new Map([[ACCOUNT_KEY, JSON.stringify({ pubkey: me.pk, pairedAt: 1, session: SESSION, approvedAt })]]);
  return { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
}

async function start(approvedAt: number | null = null) {
  reader = new FakeReader([
    liveEvent(host, { d: 'a', title: 'Goat cam', viewers: 30, streaming: 'https://tv.example.org/a.m3u8' }),
    liveEvent(noZaps, { d: 'b', title: 'Chess', viewers: 20, streaming: 'https://tv.example.org/b.m3u8' }),
    // Names the goat farmer as its host, who never agreed (no proof).
    liveEvent(service, { d: 'c', title: 'Claimed', viewers: 5, host: host.pk, streaming: 'https://tv.example.org/c.m3u8' }),
    profileEvent(host, { name: 'Goat Farmer', lud16: LUD16 }),
    profileEvent(noZaps, { name: 'Chess Club' }),
    profileEvent(me, { name: 'Ben' }),
    profileEvent(fan, { name: 'Fan' }),
  ]);
  app = resetApp({
    reader, storage: storage(approvedAt), now: () => NOW, config: async () => ({ relays: ['wss://relay.example.org'], version: 't' }), hls: fakeFactory, verify: signedEvent,
    // The phone: signs what it is shown, as the signed-in person.
    phone: async (_account, template) => { signed.push(structuredClone(template)); return finalizeEvent(structuredClone(template), me.sk); },
    publish: async (event, relays) => { sent.push(event); return { ok: relays, failed: [], sent: relays }; },
  });
  component = mount(App, { target: document.body });
  await vi.waitFor(() => expect(document.querySelector('.tile')).toBeTruthy());
  await vi.waitFor(() => expect(app.profiles.get(host.pk)?.lud16).toBe(LUD16));
}

const $ = (key: string) => document.querySelector<HTMLButtonElement>(`[data-key="${key}"]`);
const click = (el: Element | null) => { expect(el, 'button').toBeTruthy(); (el as HTMLElement).click(); flushSync(); };
const buttonNamed = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((b) => b.textContent?.trim() === text) ?? null;
const dialogText = () => [...document.querySelectorAll('[role="dialog"]')].at(-1)?.textContent ?? '';

async function openPlayer(key: string) {
  click(document.querySelector(`[data-key="live:${key}"]`));
  await vi.waitFor(() => expect($('play')).toBeTruthy());
}
function type(text: string) {
  for (const ch of text) window.dispatchEvent(new KeyboardEvent('keydown', { key: ch, bubbles: true, cancelable: true }));
  flushSync();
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
  signed.length = 0; sent.length = 0; fetches = [];
  invoiceFor = ({ sats, zapRequest }) => signedInvoice({ amount: { 21: '210n', 100: '1u', 500: '5u', 1000: '10u' }[sats]!, timestamp: Math.floor(Date.now() / 1000), expiry: 600, descriptionHash: sha256(JSON.stringify(zapRequest)) }).invoice;
  // The local server's zap routes.
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    fetches.push({ url, body });
    const json = (status: number, b: unknown) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
    if (url.startsWith('/api/zap/info')) {
      return new URL(url, 'http://x').searchParams.get('address') === LUD16 ? json(200, { address: LUD16, nostrPubkey: lnServer.pk, minSats: 1, maxSats: 10_000 }) : json(422, { error: 'This streamer can’t receive zaps' });
    }
    if (url === '/api/zap/invoice') {
      lastInvoice = invoiceFor(body);
      return json(200, { id: 'z1', invoice: lastInvoice, sats: body.sats, nostrPubkey: lnServer.pk, expiresAt: Date.now() + 600_000, expiresInMs: 600_000, showForMs: 600_000 });
    }
    return json(404, { error: 'Unknown' });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  if (component) unmount(component);
  component = null;
  app?.stop();
  FakeHls.made = [];
  document.body.innerHTML = '';
});

describe('posting to chat (unlocked build)', () => {
  it('asks the signer for exactly what it may post', () => {
    expect(PERMISSIONS).toEqual(['get_public_key', 'sign_event:1311', 'sign_event:9734']);
  });

  it('"Say something": Allow posting once, type, see the exact text, and Cancel posts nothing', async () => {
    await start();
    await openPlayer(`${host.pk}:a`);
    expect($('say')).toBeNull(); // only with the chat open
    click($('chat'));
    click($('say'));
    expect(dialogText()).toContain('Allow posting to Nostr?');
    click(buttonNamed('Allow posting'));
    await vi.waitFor(() => expect(dialogText()).toContain('Say something'));
    expect(JSON.parse(store.get(ACCOUNT_KEY)!).approvedAt).toBe(NOW);
    type('gm   from the sofa  ');
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    flushSync();
    await vi.waitFor(() => expect(dialogText()).toContain('Post to chat?'));
    expect($('post-text')!.textContent).toBe('gm from the sofa');
    click($('post-cancel'));
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
    expect(signed).toEqual([]);
    expect(sent).toEqual([]);
  });

  it('nothing is signed before "Allow posting", whatever asks', async () => {
    await start(null);
    expect(app.approved).toBe(false);
    await expect(app.sign({ kind: 1311, created_at: NOW, tags: [], content: 'x' }, app.pairing)).rejects.toThrow(/allowed/);
    await expect(app.postChat(`30311:${host.pk}:a`, 'x', app.pairing)).rejects.toThrow(/allowed/);
    expect(signed).toEqual([]);
    expect(sent).toEqual([]);
    // Allowed for another pairing: still nothing.
    app.approve(`${me.pk}:999`);
    expect(app.approved).toBe(false);
  });

  it('Post: the phone signs exactly the previewed message (kind 1311, the stream’s a tag), then it is sent', async () => {
    await start(5);
    await openPlayer(`${host.pk}:a`);
    click($('chat'));
    click($('say'));
    await vi.waitFor(() => expect(dialogText()).toContain('Say something'));
    type('Hello');
    click($('dlg-submit'));
    await vi.waitFor(() => expect($('post-send')).toBeTruthy());
    click($('post-send'));
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(signed).toEqual([{ kind: 1311, created_at: NOW, content: 'Hello', tags: [['a', `30311:${host.pk}:a`, '', 'root']] }]);
    expect(document.body.textContent).toContain('Posted to chat');
  });

  it('a dialog acting for the account closes if it signs out; sign out forgets the session and approval', async () => {
    await start(5);
    await openPlayer(`${host.pk}:a`);
    click($('chat'));
    click($('say'));
    await vi.waitFor(() => expect(dialogText()).toContain('Say something'));
    await app.signOut(app.pairing, app.accountsRev());
    flushSync();
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
    expect(document.body.textContent).toContain('Accounts changed on this TV. Try again.');
    expect(store.has(ACCOUNT_KEY)).toBe(false);
    await expect(app.sign({ kind: 1311, created_at: NOW, tags: [], content: 'x' }, `${me.pk}:1`)).rejects.toThrow(/changed/);
    expect(signed).toEqual([]);
  });
});

describe('review of d5ab9af (UI)', () => {
  it('the account menu’s sign-out confirmation closes when another account is stored, and that account stays', async () => {
    await start(5);
    click($('account'));
    await vi.waitFor(() => expect($('account-sign-out')).toBeTruthy());
    click($('account-sign-out'));
    await vi.waitFor(() => expect(dialogText()).toContain('Sign out of'));
    const other = { pubkey: fan.pk, pairedAt: 2, session: { ...SESSION, clientSecret: 'd'.repeat(64) }, approvedAt: null };
    store.set(ACCOUNT_KEY, JSON.stringify(other));
    window.dispatchEvent(new StorageEvent('storage', { key: ACCOUNT_KEY }));
    flushSync();
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
    expect(JSON.parse(store.get(ACCOUNT_KEY)!)).toEqual(other);
    expect(app.account?.pubkey).toBe(fan.pk);
  });

  it('a stream whose named host never confirmed it says who announced it, not who hosts it', async () => {
    await start(5);
    const tile = (key: string) => document.querySelector(`[data-key="live:${key}"]`)!;
    expect(tile(`${service.pk}:c`).textContent).toContain('Announced by');
    expect(tile(`${service.pk}:c`).getAttribute('aria-label')).toContain('Announced by');
    expect(tile(`${host.pk}:a`).textContent).not.toContain('Announced by');
    await openPlayer(`${service.pk}:c`);
    expect(document.querySelector('.player')!.textContent).toContain('Announced by');
  });

  it('closing the chat stops a zapper’s name lookup under way', async () => {
    await start(5);
    await openPlayer(`${host.pk}:a`);
    click($('zap'));
    await vi.waitFor(() => expect($('zap-send')).toBeTruthy());
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    flushSync();
    click($('chat'));
    const address = `30311:${host.pk}:a`;
    const sub = await vi.waitFor(() => { const x = reader.subscriptions.find((y) => y.filters.some((f) => f.kinds?.includes(9735) && f['#a'])); expect(x).toBeTruthy(); return x!; });
    const stranger = person();
    const request = finalizeEvent({ kind: 9734, created_at: NOW, content: '', tags: [['relays', 'wss://relay.example.org'], ['amount', '100000'], ['p', host.pk], ['a', address]] }, stranger.sk);
    const bolt11 = signedInvoice({ amount: '1u', timestamp: NOW, descriptionHash: sha256(JSON.stringify(request)) }).invoice;
    reader.hold = true;
    sub.handlers.onEvent(finalizeEvent({ kind: 9735, created_at: NOW, content: '', tags: [['p', host.pk], ['a', address], ['bolt11', bolt11], ['description', JSON.stringify(request)]] }, lnServer.sk));
    flushSync();
    const lookup = await vi.waitFor(() => { const h = reader.held.find((x) => x.filters.some((f) => f.authors?.includes(stranger.pk))); expect(h).toBeTruthy(); return h!; });
    click($('chat')); // Hide chat
    await vi.waitFor(() => expect(lookup.aborted).toBe(true));
    expect(sub.closed).toBe(true);
    reader.hold = false;
  });
});

describe('zaps (unlocked build)', () => {
  it('a streamer whose address can’t take zaps: said plainly, nothing else offered', async () => {
    await start(5);
    await openPlayer(`${noZaps.pk}:b`);
    click($('zap'));
    await vi.waitFor(() => expect($('zap-cant')).toBeTruthy());
    expect(dialogText()).toContain('This streamer can’t receive zaps');
    expect($('zap-send')).toBeNull();
    expect(fetches.some((f) => f.url.includes('/api/zap/invoice'))).toBe(false);
  });

  it('amounts, then the phone signs the zap request, the QR shows, and the receipt says Zapped', async () => {
    await start(5);
    await openPlayer(`${host.pk}:a`);
    click($('zap'));
    await vi.waitFor(() => expect($('zap-send')).toBeTruthy());
    expect(['zap-amt-21', 'zap-amt-100', 'zap-amt-500', 'zap-amt-1000', 'zap-amt-other'].every((k) => $(k))).toBe(true);
    click($('zap-amt-500'));
    expect($('zap-send')!.textContent).toContain('Zap 500 sats');
    click($('zap-send'));
    await vi.waitFor(() => expect($('zap-hide')).toBeTruthy());
    // The zap request as the phone signed it, and as the server was given it.
    expect(signed).toHaveLength(1);
    expect(signed[0]).toMatchObject({ kind: ZAP_REQUEST_KIND, content: '', tags: [['relays', 'wss://relay.example.org'], ['amount', '500000'], ['p', host.pk], ['a', `30311:${host.pk}:a`]] });
    const call = fetches.find((f) => f.url === '/api/zap/invoice')!;
    expect(call.body).toMatchObject({ address: LUD16, sats: 500, zapRequest: { kind: 9734, pubkey: me.pk } });
    expect(document.querySelector('.qr, svg, canvas, img')).toBeTruthy();
    // A receipt for some other invoice does nothing; ours (signed by the address's key) says Zapped.
    const request = JSON.stringify(call.body && (call.body as { zapRequest: unknown }).zapRequest);
    const sub = reader.subscriptions.find((s) => s.filters.some((f) => f.kinds?.includes(9735) && f['#p']))!;
    const receipt = (bolt11: string) => finalizeEvent({ kind: 9735, created_at: NOW, content: '', tags: [['p', host.pk], ['bolt11', bolt11], ['description', request]] }, lnServer.sk);
    sub.handlers.onEvent(receipt(signedInvoice({ amount: '5u', timestamp: NOW }).invoice));
    flushSync();
    expect(dialogText()).not.toContain('Zapped');
    expect($('zap-hide')).toBeTruthy();
    // Signed by any other key: not ours either.
    sub.handlers.onEvent(finalizeEvent({ kind: 9735, created_at: NOW, content: '', tags: [['p', host.pk], ['bolt11', lastInvoice], ['description', request]] }, fan.sk));
    flushSync();
    expect(dialogText()).not.toContain('Zapped');
    sub.handlers.onEvent(receipt(lastInvoice));
    flushSync();
    await vi.waitFor(() => expect(dialogText()).toContain('Zapped ⚡'));
    expect(sub.closed).toBe(true);
  });

  it('the player’s overlay timer leaves a dialog’s focus alone (the remote stays in the dialog)', async () => {
    await start(5);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await openPlayer(`${host.pk}:a`);
    click($('zap'));
    await vi.waitFor(() => expect($('zap-send')).toBeTruthy());
    const inDialog = document.activeElement;
    expect(inDialog?.closest('[role="dialog"]')).toBeTruthy();
    vi.advanceTimersByTime(OVERLAY_MS * 3);
    flushSync();
    expect(document.activeElement).toBe(inDialog);
    expect(document.querySelector('.overlay.shown')).toBeTruthy();
  });

  it('with the remote: Down goes amount → comment → Zap, never past the comment to Cancel', async () => {
    await start(5);
    await openPlayer(`${host.pk}:a`);
    click($('zap'));
    await vi.waitFor(() => expect($('zap-send')).toBeTruthy());
    // Where things are at 1080p (measured from the real dialog).
    const box = (left: number, top: number, right: number, bottom: number) => ({ left, top, right, bottom, width: right - left, height: bottom - top, x: left, y: top }) as DOMRect;
    const at: Record<string, DOMRect> = {
      'zap-amt-21': box(257, 392, 430, 475), 'zap-amt-100': box(450, 392, 621, 475), 'zap-amt-500': box(641, 392, 813, 475),
      'zap-amt-1000': box(833, 392, 1005, 475), 'zap-amt-other': box(1025, 392, 1197, 475),
      'zap-comment': box(257, 511, 566, 594), 'zap-send': box(257, 630, 521, 713),
    };
    const place = (el: Element): DOMRect | null => {
      const key = (el as HTMLElement).dataset?.key;
      if (key && at[key]) return at[key];
      if (el.closest('[role="dialog"]') && el instanceof HTMLButtonElement && el.textContent?.trim() === 'Cancel') return box(549, 630, 723, 713);
      if ((el as HTMLElement).hasAttribute?.('data-focus-row')) {
        const kids = [...el.querySelectorAll('[data-focusable]')].map(place).filter((r): r is DOMRect => !!r);
        return box(257, Math.min(...kids.map((r) => r.top)), 1663, Math.max(...kids.map((r) => r.bottom)));
      }
      return null;
    };
    Element.prototype.getBoundingClientRect = function () { return place(this) ?? box(0, 0, 0, 0); };
    Element.prototype.getClientRects = function () { const r = place(this); return (r ? [r] : []) as unknown as DOMRectList; };
    const remote = (key: string) => { (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); flushSync(); };
    const focusedKey = () => (document.activeElement as HTMLElement | null)?.dataset.key;
    expect(focusedKey()).toBe('zap-amt-100');
    remote('ArrowRight');
    expect(focusedKey()).toBe('zap-amt-500');
    remote('ArrowDown');
    expect(focusedKey()).toBe('zap-comment');
    remote('ArrowDown');
    expect(focusedKey()).toBe('zap-send');
  });

  it('a host who never proved it: no Zap button, "Can’t confirm who’s streaming", and nothing is asked', async () => {
    await start(5);
    await openPlayer(`${service.pk}:c`);
    expect($('zap')).toBeNull();
    expect($('zap-unproven')!.textContent).toBe('Can’t confirm who’s streaming');
    // Even if the dialog is opened some other way: it refuses before asking anything.
    const stream = app.streams.find((s) => s.key === `${service.pk}:c`)!;
    expect(stream.hostProven).toBe(false);
    app.router.openDialog({ kind: 'zap', stream: { ...stream, host: host.pk }, pairing: app.pairing ?? undefined });
    flushSync();
    await vi.waitFor(() => expect($('zap-unproven')).toBeTruthy());
    expect(dialogText()).toContain('Can’t confirm who’s streaming');
    expect($('zap-send')).toBeNull();
    expect(fetches).toEqual([]);
    expect(signed).toEqual([]);
  });

  it('a playback error doesn’t take the focus from an open dialog; Retry gets it once the dialog closes', async () => {
    await start(5);
    await openPlayer(`${host.pk}:a`);
    click($('zap'));
    await vi.waitFor(() => expect($('zap-send')).toBeTruthy());
    const inDialog = document.activeElement;
    expect(inDialog?.closest('[role="dialog"]')).toBeTruthy();
    FakeHls.made.at(-1)!.emit('hlsError', { fatal: true, type: 'networkError', details: 'manifestLoadError' });
    flushSync();
    await vi.waitFor(() => expect($('retry')).toBeTruthy());
    await new Promise((r) => setTimeout(r, 20));
    expect(document.activeElement).toBe(inDialog);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    flushSync();
    await vi.waitFor(() => expect((document.activeElement as HTMLElement | null)?.dataset.key).toBe('retry'));
  });

  it('the account menu doesn’t say it never posts, in a build that can', async () => {
    await start(5);
    click($('account'));
    await vi.waitFor(() => expect($('account-sign-out')).toBeTruthy());
    const text = document.querySelector('[aria-label="Your accounts"]')!.textContent!;
    expect(text).not.toContain('never posts');
    expect(text).toContain('your phone approves each one');
  });

  it('Hide code: the code goes, and it says to check the phone', async () => {
    await start(5);
    await openPlayer(`${host.pk}:a`);
    click($('zap'));
    await vi.waitFor(() => expect($('zap-send')).toBeTruthy());
    click($('zap-send'));
    await vi.waitFor(() => expect($('zap-hide')).toBeTruthy());
    click($('zap-hide'));
    expect($('zap-hide')).toBeNull();
    expect($('zap-phone')!.textContent).toContain('check your phone before making a new code');
  });

  it('zaps show in chat, only when signed by the key the host’s address names (known once Zap was pressed)', async () => {
    await start(5);
    await openPlayer(`${host.pk}:a`);
    click($('chat'));
    const address = `30311:${host.pk}:a`;
    // Opening the chat asks nothing of the host's Lightning address, and shows no zaps yet.
    await new Promise((r) => setTimeout(r, 50));
    expect(fetches).toEqual([]);
    expect(reader.subscriptions.some((x) => x.filters.some((f) => f.kinds?.includes(9735)))).toBe(false);
    // Zap pressed (then closed): the address is asked, and from then on the chat shows zaps.
    click($('zap'));
    await vi.waitFor(() => expect($('zap-send')).toBeTruthy());
    expect(fetches.map((f) => f.url)).toEqual([`/api/zap/info?address=${encodeURIComponent(LUD16)}`]);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    flushSync();
    const sub = await vi.waitFor(() => { const s = reader.subscriptions.find((x) => x.filters.some((f) => f.kinds?.includes(9735) && f['#a'])); expect(s).toBeTruthy(); return s!; });
    const request = finalizeEvent({ kind: 9734, created_at: NOW, content: 'Love the goats', tags: [['relays', 'wss://relay.example.org'], ['amount', '100000'], ['p', host.pk], ['a', address]] }, fan.sk);
    const bolt11 = signedInvoice({ amount: '1u', timestamp: NOW, descriptionHash: sha256(JSON.stringify(request)) }).invoice;
    const receipt = (by: typeof lnServer) => finalizeEvent({ kind: 9735, created_at: NOW, content: '', tags: [['p', host.pk], ['a', address], ['bolt11', bolt11], ['description', JSON.stringify(request)]] }, by.sk);
    sub.handlers.onEvent(receipt(fan)); // not the address's key: not a zap
    flushSync();
    expect(document.querySelector('aside.chat')!.textContent).not.toContain('sats from');
    sub.handlers.onEvent(receipt(lnServer));
    flushSync();
    await vi.waitFor(() => expect(document.querySelector('aside.chat')!.textContent).toContain('⚡ 100 sats from Fan'));
    expect(document.querySelector('aside.chat')!.textContent).toContain('Love the goats');
  });
});
