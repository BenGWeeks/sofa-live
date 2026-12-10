/**
 * Pairing with a phone signer (NIP-46), against fake relay sockets and a pretend phone: the pool
 * is the pairing's own, uses only the first configured relays, never switches relays, is held to
 * a budget, and is closed in full however pairing ends.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { finalizeEvent, generateSecretKey, getPublicKey, type Event } from 'nostr-tools/pure';
import * as nip44 from 'nostr-tools/nip44';
import { PAIRING_MAX_MESSAGES, PairingCancelled, PairingOverBudget, startPairing } from '../src/lib/nostr/account.ts';

/** Enough of a WebSocket for nostr-tools: handlers set as properties are listeners, as in a browser. */
class FakeSocket extends EventTarget {
  static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
  static all: FakeSocket[] = [];
  static onSend: ((ws: FakeSocket, msg: unknown[]) => void) | null = null;
  readonly CONNECTING = 0; readonly OPEN = 1; readonly CLOSING = 2; readonly CLOSED = 3;
  url: string;
  readyState = 0;
  sent: unknown[][] = [];
  #handlers = new Map<string, EventListener>();
  constructor(url: string | URL) {
    super();
    this.url = String(url);
    FakeSocket.all.push(this);
    setTimeout(() => { if (this.readyState === 0) { this.readyState = 1; this.dispatchEvent(new Event('open')); } }, 0);
  }
  #prop(name: string, fn: EventListener | null) {
    const old = this.#handlers.get(name);
    if (old) this.removeEventListener(name, old);
    if (fn) { this.#handlers.set(name, fn); this.addEventListener(name, fn); } else this.#handlers.delete(name);
  }
  set onopen(fn: EventListener | null) { this.#prop('open', fn); }
  set onmessage(fn: EventListener | null) { this.#prop('message', fn); }
  set onclose(fn: EventListener | null) { this.#prop('close', fn); }
  set onerror(fn: EventListener | null) { this.#prop('error', fn); }
  send(data: string) {
    if (this.readyState !== 1) return; // a closed socket drops what is sent, as a browser's does
    const msg = JSON.parse(data) as unknown[];
    this.sent.push(msg);
    FakeSocket.onSend?.(this, msg);
  }
  close() {
    if (this.readyState >= 2) return;
    this.readyState = 3;
    this.dispatchEvent(new Event('close'));
  }
  receive(msg: unknown[] | string) {
    if (this.readyState !== 1) return;
    this.dispatchEvent(new MessageEvent('message', { data: typeof msg === 'string' ? msg : JSON.stringify(msg) }));
  }
  /** The subscriptions it was asked for and not told to close. */
  get openSubs(): string[] {
    const subs = new Set<string>();
    for (const m of this.sent) { if (m[0] === 'REQ') subs.add(m[1] as string); if (m[0] === 'CLOSE') subs.delete(m[1] as string); }
    return this.readyState === 1 ? [...subs] : [];
  }
}

const RELAYS = ['wss://r1.example.org', 'wss://r2.example.org', 'wss://r3.example.org', 'wss://r4.example.org'];
const WS = FakeSocket as unknown as typeof WebSocket;
afterEach(() => { for (const s of FakeSocket.all) s.close(); FakeSocket.all = []; FakeSocket.onSend = null; vi.useRealTimers(); });

const listening = () => FakeSocket.all.filter((s) => s.openSubs.length > 0);

describe('pairing with the phone', () => {
  it('uses only the first three configured relays', async () => {
    const p = startPairing({ relays: RELAYS, appName: 'Sofa Live', WS });
    await vi.waitFor(() => expect(listening()).toHaveLength(3));
    expect(FakeSocket.all.map((s) => s.url).sort()).toEqual(RELAYS.slice(0, 3).map((r) => `${r}/`).sort());
    p.cancel();
    await expect(p.paired).rejects.toBeInstanceOf(PairingCancelled);
  });

  it('Cancel closes every subscription and every connection, and settles at once', async () => {
    const p = startPairing({ relays: RELAYS, appName: 'Sofa Live', WS });
    await vi.waitFor(() => expect(listening()).toHaveLength(3));
    p.cancel();
    await expect(p.paired).rejects.toBeInstanceOf(PairingCancelled);
    expect(listening()).toEqual([]);
    expect(FakeSocket.all.every((s) => s.readyState === 3)).toBe(true);
  });

  it('the time limit closes everything too', async () => {
    const p = startPairing({ relays: RELAYS, appName: 'Sofa Live', WS, timeoutMs: 80 });
    await vi.waitFor(() => expect(listening()).toHaveLength(3));
    await expect(p.paired).rejects.toThrow(/timed out/);
    expect(FakeSocket.all.every((s) => s.readyState === 3)).toBe(true);
  });

  it('too much from the relays stops it: too many messages, or one too big', async () => {
    for (const flood of [(s: FakeSocket) => { for (let i = 0; i <= PAIRING_MAX_MESSAGES; i++) s.receive(['NOTICE', 'hi']); }, (s: FakeSocket) => s.receive(['NOTICE', 'x'.repeat(70_000)])]) {
      const p = startPairing({ relays: RELAYS, appName: 'Sofa Live', WS });
      await vi.waitFor(() => expect(listening()).toHaveLength(3));
      flood(listening()[0]!);
      await expect(p.paired).rejects.toBeInstanceOf(PairingOverBudget);
      expect(FakeSocket.all.every((s) => s.readyState === 3)).toBe(true);
      FakeSocket.all = [];
    }
  });

  it('a pairing that works: the key, no relay switching, and then everything is closed', async () => {
    const phone = generateSecretKey(), phonePk = getPublicKey(phone);
    const user = getPublicKey(generateSecretKey());
    const p = startPairing({ relays: RELAYS, appName: 'Sofa Live', WS });
    const uri = new URL(p.uri);
    const client = uri.hostname || uri.pathname.replace(/^\/+/, '');
    const secret = uri.searchParams.get('secret')!;
    const key = nip44.getConversationKey(phone, client);
    // One request goes to every relay: counted once each.
    const requests = new Map<string, string>();
    const reply = (ws: FakeSocket, sub: string, body: object) => ws.receive(['EVENT', sub, finalizeEvent({ kind: 24133, created_at: Math.floor(Date.now() / 1000), tags: [['p', client]], content: nip44.encrypt(JSON.stringify(body), key) }, phone)]);
    // The phone: answers each request the TV sends.
    FakeSocket.onSend = (ws, msg) => {
      if (msg[0] !== 'EVENT') return;
      const ev = msg[1] as Event;
      ws.receive(['OK', ev.id, true, '']);
      const req = JSON.parse(nip44.decrypt(ev.content, key)) as { id: string; method: string };
      requests.set(req.id, req.method);
      const sub = ws.openSubs.at(-1)!;
      setTimeout(() => reply(ws, sub, { id: req.id, result: req.method === 'get_public_key' ? user : 'no' }), 0);
    };
    await vi.waitFor(() => expect(listening()).toHaveLength(3));
    // The phone scans the code: it says so with the secret.
    reply(listening()[0]!, listening()[0]!.openSubs[0]!, { id: 'connect', result: secret });
    const paired = await p.paired;
    expect(paired.pubkey).toBe(user);
    // Kept: the throwaway client key, the phone's key and our relays; never the one-time secret.
    expect(paired.session.bunker).toEqual({ pubkey: phonePk, relays: RELAYS.slice(0, 3) });
    expect(paired.session.clientSecret).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(paired)).not.toContain(secret);
    expect([...requests.values()]).toEqual(['get_public_key']);
    expect(listening()).toEqual([]);
    expect(FakeSocket.all.every((s) => s.readyState === 3)).toBe(true);
    expect(FakeSocket.all.some((s) => s.url.startsWith('wss://r4.'))).toBe(false);
  });

  /** Phones that saw the QR code: each answers what is asked of it with `result(method)`. */
  function phones(p: { uri: string }, results: ((method: string) => unknown)[]) {
    const uri = new URL(p.uri);
    const client = uri.hostname || uri.pathname.replace(/^\/+/, '');
    const secret = uri.searchParams.get('secret')!;
    const all = results.map((result) => { const sk = generateSecretKey(); return { sk, pk: getPublicKey(sk), key: nip44.getConversationKey(sk, client), result, asked: [] as string[] }; });
    const reply = (ws: FakeSocket, sub: string, phone: typeof all[number], body: object) => ws.receive(['EVENT', sub, finalizeEvent({ kind: 24133, created_at: Math.floor(Date.now() / 1000), tags: [['p', client]], content: nip44.encrypt(JSON.stringify(body), phone.key) }, phone.sk)]);
    const seen = new Set<string>();
    FakeSocket.onSend = (ws, msg) => {
      if (msg[0] !== 'EVENT') return;
      const ev = msg[1] as Event;
      ws.receive(['OK', ev.id, true, '']);
      // Whichever phone it was sent to (the p tag) reads it and answers.
      const phone = all.find((ph) => ev.tags.some((t) => t[0] === 'p' && t[1] === ph.pk));
      if (!phone) return;
      const req = JSON.parse(nip44.decrypt(ev.content, phone.key)) as { id: string; method: string };
      if (!seen.has(req.id)) phone.asked.push(req.method); // one request goes to every relay: counted once
      seen.add(req.id);
      const sub = ws.openSubs.at(-1)!;
      setTimeout(() => reply(ws, sub, phone, { id: req.id, result: phone.result(req.method) }), 0);
    };
    /** Each phone, in turn and at once, says it scanned the code (with its secret). */
    const scan = () => { const ws = listening()[0]!; const sub = ws.openSubs[0]!; for (const ph of all) reply(ws, sub, ph, { id: 'connect', result: secret }); };
    return { all, scan };
  }

  it('one phone only: of two answering with the secret at once, the first is used and kept', async () => {
    const userA = getPublicKey(generateSecretKey()), userB = getPublicKey(generateSecretKey());
    const p = startPairing({ relays: RELAYS, appName: 'Sofa Live', WS });
    const { all: [a, b], scan } = phones(p, [() => userA, () => userB]);
    await vi.waitFor(() => expect(listening()).toHaveLength(3));
    scan();
    const paired = await p.paired;
    // The key asked for is the first phone's answer, and the session kept is with that phone.
    expect(paired.pubkey).toBe(userA);
    expect(paired.session.bunker.pubkey).toBe(a!.pk);
    expect(a!.asked).toEqual(['get_public_key']);
    expect(b!.asked).toEqual([]);
    expect(FakeSocket.all.every((s) => s.readyState === 3)).toBe(true);
  });

  it('an answer with the wrong secret, or not signed by its sender, is not a phone', async () => {
    const user = getPublicKey(generateSecretKey());
    const p = startPairing({ relays: RELAYS, appName: 'Sofa Live', WS, timeoutMs: 400 });
    const { all: [phone] } = phones(p, [() => user]);
    await vi.waitFor(() => expect(listening()).toHaveLength(3));
    const uri = new URL(p.uri);
    const client = uri.hostname || uri.pathname.replace(/^\/+/, '');
    const ws = listening()[0]!, sub = ws.openSubs[0]!;
    const answer = (result: string) => finalizeEvent({ kind: 24133, created_at: Math.floor(Date.now() / 1000), tags: [['p', client]], content: nip44.encrypt(JSON.stringify({ id: 'connect', result }), phone!.key) }, phone!.sk);
    ws.receive(['EVENT', sub, answer('not-the-secret')]);
    ws.receive(['EVENT', sub, { ...answer(uri.searchParams.get('secret')!), sig: 'f'.repeat(128) }]);
    await expect(p.paired).rejects.toThrow(/timed out/);
    expect(phone!.asked).toEqual([]);
  });

  it('a public key that isn’t one (a list holding a key, an npub) is refused', async () => {
    const user = getPublicKey(generateSecretKey());
    for (const bad of [[user], `npub1${user.slice(5)}`, user.toUpperCase()]) {
      const p = startPairing({ relays: RELAYS, appName: 'Sofa Live', WS });
      const { scan } = phones(p, [() => bad]);
      await vi.waitFor(() => expect(listening()).toHaveLength(3));
      scan();
      await expect(p.paired, JSON.stringify(bad)).rejects.toThrow(/not a public key/);
      expect(FakeSocket.all.every((s) => s.readyState === 3)).toBe(true);
      FakeSocket.all = [];
    }
  });
});
