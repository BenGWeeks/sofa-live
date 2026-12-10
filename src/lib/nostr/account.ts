/**
 * Signing in, read-only: the person scans a NIP-46 `nostrconnect://` QR code with their signer app
 * (Amber, for example), which tells the TV their public key. That is all the TV asks for
 * (`get_public_key`) and all it keeps. The TV never holds an nsec, signs nothing, and drops the
 * connection to the signer as soon as it has the key. Posting (chat, zaps) is not built; when it
 * is, it will ask to pair again with more permissions, after Ben's approval.
 *
 * The talk with the phone goes through a pool of its own (pairingPool), held to the same limits
 * as every other relay read: only the configured relays (the signer can't move it to others:
 * relay switching is off, and any other relay is refused), a cap on messages, on the size of one
 * message and on all characters taken in, and a time limit. When pairing ends (done, cancelled,
 * timed out, failed or over budget) the whole pool is closed: every connection, every subscription.
 *
 * What is kept (localStorage): the public key, and when it was paired.
 */
import { AbstractSimplePool } from 'nostr-tools/abstract-pool';
import { generateSecretKey, getPublicKey, verifyEvent } from 'nostr-tools/pure';
import { BunkerSigner, createNostrConnectURI } from 'nostr-tools/nip46';
import { normalizeURL } from 'nostr-tools/utils';
import { bytesToHex } from 'nostr-tools/utils';
import { MAX_MESSAGE_CHARS, relayAllowed } from './reader.ts';

export interface Account {
  pubkey: string;
  pairedAt: number;
}

export const ACCOUNT_KEY = 'sofa-live:account';
/** The only thing asked of the signer. */
export const PERMISSIONS = ['get_public_key'];
const HEX64 = /^[0-9a-f]{64}$/;

export function loadAccount(storage: Pick<Storage, 'getItem'>): Account | null {
  try {
    const raw = JSON.parse(storage.getItem(ACCOUNT_KEY) ?? 'null') as Partial<Account> | null;
    if (!raw || typeof raw.pubkey !== 'string' || !HEX64.test(raw.pubkey)) return null;
    return { pubkey: raw.pubkey, pairedAt: Number(raw.pairedAt) || 0 };
  } catch {
    return null;
  }
}

export function saveAccount(storage: Pick<Storage, 'setItem' | 'removeItem'>, account: Account | null): void {
  try {
    if (account) storage.setItem(ACCOUNT_KEY, JSON.stringify({ pubkey: account.pubkey, pairedAt: account.pairedAt }));
    else storage.removeItem(ACCOUNT_KEY);
  } catch { /* storage full or unwritable: signed in for this session only */ }
}

/** Given up before it was done: the phone may still answer, but nobody is listening. */
export class PairingCancelled extends Error {}
/** The relays sent more than pairing ever needs: it is stopped. */
export class PairingOverBudget extends Error {}

/** Messages taken from all relays while pairing (a pairing needs a handful). */
export const PAIRING_MAX_MESSAGES = 200;
/** Characters taken from all relays while pairing. */
export const PAIRING_MAX_CHARS = 400_000;
/** The relays a pairing uses: the first few configured. */
export const PAIRING_RELAYS = 3;

export interface PairingPool {
  pool: AbstractSimplePool;
  /** Close every connection the pool has made, and any it is making. */
  close(): void;
}

/**
 * A pool for one pairing: connects only to `relays`, and counts everything they send. Over the
 * budget (or one message too big, or not text), `onOverBudget` is called and the caller closes it.
 * `WS`: tests give a fake.
 */
export function pairingPool(relays: string[], onOverBudget: () => void, WS: typeof WebSocket = globalThis.WebSocket): PairingPool {
  const allowed = new Set(relays.filter(relayAllowed).map((r) => normalizeURL(r)));
  const sockets = new Set<WebSocket>();
  let messages = 0, chars = 0, over = false, closed = false;
  const overBudget = () => { if (!over) { over = true; onOverBudget(); } };
  // Every message is counted before nostr-tools sees it; past the budget nothing more is passed on.
  class BoundedSocket extends WS {
    constructor(url: string | URL, protocols?: string | string[]) {
      super(url, protocols);
      // eslint-disable-next-line @typescript-eslint/no-this-alias
      const ws = this;
      if (closed) { try { ws.close(); } catch { /* not open */ } }
      sockets.add(ws);
      ws.addEventListener('close', () => sockets.delete(ws));
      ws.addEventListener('message', (m: MessageEvent) => {
        if (over || closed) { m.stopImmediatePropagation(); return; }
        const size = typeof m.data === 'string' ? m.data.length : Infinity;
        chars += Math.max(64, size);
        if (size > MAX_MESSAGE_CHARS || ++messages > PAIRING_MAX_MESSAGES || chars > PAIRING_MAX_CHARS) { m.stopImmediatePropagation(); overBudget(); }
      });
    }
  }
  const pool = new AbstractSimplePool({
    verifyEvent,
    websocketImplementation: BoundedSocket as unknown as typeof WebSocket,
    enableReconnect: false,
    maxWaitForConnection: 10_000,
    allowConnectingToRelay: (url) => !closed && allowed.has(normalizeURL(url)),
  });
  return {
    pool,
    close() {
      closed = true;
      try { pool.destroy(); } catch { /* already closed */ }
      for (const ws of sockets) { try { ws.close(); } catch { /* already closed */ } }
      sockets.clear();
    },
  };
}

export interface Pairing {
  /** Show this as a QR code. */
  uri: string;
  /** The person's public key, once the signer app has accepted. */
  pubkey: Promise<string>;
  cancel(): void;
}

export interface PairingOptions {
  relays: string[];
  appName: string;
  /** How long to wait for the phone, in ms. */
  timeoutMs?: number;
}

export function pairingUri(clientSecret: Uint8Array, secret: string, options: PairingOptions): string {
  return createNostrConnectURI({
    clientPubkey: getPublicKey(clientSecret),
    relays: options.relays.slice(0, PAIRING_RELAYS),
    secret,
    perms: PERMISSIONS,
    name: options.appName,
  });
}

/**
 * Show a QR code; resolve with the public key the signer app gives, then hang up. However it
 * ends (the key, Cancel, the time limit, a failure, too much from the relays), the promise
 * settles at once and the whole pairing pool is closed.
 */
export function startPairing(options: PairingOptions & { WS?: typeof WebSocket }): Pairing {
  // A throwaway key for this one conversation with the phone: never saved.
  const clientSecret = generateSecretKey();
  const secret = bytesToHex(generateSecretKey()).slice(0, 16);
  const uri = pairingUri(clientSecret, secret, options);
  const relays = options.relays.slice(0, PAIRING_RELAYS);
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(new PairingCancelled('Pairing timed out')), options.timeoutMs ?? 5 * 60_000);
  const { pool, close } = pairingPool(relays, () => abort.abort(new PairingOverBudget('The relays sent too much while pairing')), options.WS);
  // Settles as soon as it is given up, whatever nostr-tools is still waiting for.
  const given = new Promise<never>((_resolve, reject) => {
    const stop = () => reject(abort.signal.reason instanceof Error ? abort.signal.reason : new PairingCancelled('Pairing was cancelled'));
    if (abort.signal.aborted) stop(); else abort.signal.addEventListener('abort', stop, { once: true });
  });
  const work = (async () => {
    // No relay switching: the signer can't move the talk to relays of its choosing.
    const signer = await BunkerSigner.fromURI(clientSecret, uri, { pool, skipSwitchRelays: true }, abort.signal);
    try {
      const key = await signer.getPublicKey();
      if (!HEX64.test(key)) throw new Error('The signer sent something that is not a public key');
      return key;
    } finally {
      try { await signer.close(); } catch { /* already closed */ }
    }
  })();
  work.catch(() => undefined); // given up: how it ends no longer matters
  const pubkey = Promise.race([given, work]).finally(() => { clearTimeout(timer); close(); });
  return { uri, pubkey, cancel: () => abort.abort(new PairingCancelled('Pairing was cancelled')) };
}
