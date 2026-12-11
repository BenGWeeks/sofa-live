/**
 * Signing in: the person scans a NIP-46 `nostrconnect://` QR code with their signer app (Amber,
 * for example). The TV gets their public key, and keeps the session with the phone (as Sofa
 * Podcasts does), so that it can ask the phone to sign later. The TV never holds an nsec: what it
 * keeps is a throwaway client key made for this pairing, the phone signer's public key and the
 * relays they talk over, and the person's public key. The pairing's one-time secret is dropped.
 *
 * The signer is asked for the public key only (PERMISSIONS: no standing permission to sign
 * anything, so the phone asks about each signature). A chat post or zap request (when a build
 * has them) is signed only after "Allow posting" has been said once on the TV, kept with the
 * session. A follow list (Follow / Unfollow, on in this version) is signed only through the
 * app's own Follow path, after its confirmation on the TV. Sign out forgets all of it: the
 * session, the approval, the key.
 *
 * Every talk with the phone (pairing, and each signature later) goes through a pool of its own
 * (pairingPool), held to limits: only the configured relays (the signer can't move it to others:
 * relay switching is off, and any other relay is refused), a cap on messages, on the size of one
 * message (larger while the phone signs: PHONE_MESSAGE_CHARS) and on all characters taken in,
 * and a time limit. When it ends (done, cancelled, timed out, failed or over budget) the whole
 * pool is closed: every connection, every subscription. Publishing uses a pool of its own too,
 * which sends nothing once it is closed or the caller says it may not (checked before each send).
 */
import { AbstractSimplePool } from 'nostr-tools/abstract-pool';
import { generateSecretKey, getPublicKey, verifyEvent, type EventTemplate, type VerifiedEvent } from 'nostr-tools/pure';
import { BunkerSigner, createNostrConnectURI } from 'nostr-tools/nip46';
import * as nip44 from 'nostr-tools/nip44';
import { bytesToHex, hexToBytes, normalizeURL } from 'nostr-tools/utils';
import { CHAT_POSTING, ZAPS } from '../../../shared/features.ts';
import { MAX_MESSAGE_CHARS, relayAllowed, signedEvent } from './reader.ts';

/** The session with the phone: no secret of the person's in here. */
export interface SavedSession {
  /** This pairing's own throwaway key (hex): it only identifies the TV to the phone. */
  clientSecret: string;
  /** The phone signer: its key, and the relays they talk over. */
  bunker: { pubkey: string; relays: string[] };
}

export interface Account {
  pubkey: string;
  pairedAt: number;
  /** null: an account kept by an older version (key only): it can't post until paired again. */
  session: SavedSession | null;
  /** When "Allow posting" was said for this pairing; null: not yet. */
  approvedAt: number | null;
}

export const ACCOUNT_KEY = 'sofa-live:account';
/** What is asked of the signer: the public key, and signatures only for what this build can post. */
// No standing permission for follow lists (kind 3): the phone asks about each change.
export const PERMISSIONS = ['get_public_key', ...(CHAT_POSTING ? ['sign_event:1311'] : []), ...(ZAPS ? ['sign_event:9734'] : [])];
const HEX64 = /^[0-9a-f]{64}$/;
/** NIP-46 messages. */
const NOSTR_CONNECT = 24133;

function readSession(raw: unknown): SavedSession | null {
  const v = raw as SavedSession | null;
  if (!v || typeof v !== 'object' || typeof v.clientSecret !== 'string' || !HEX64.test(v.clientSecret)) return null;
  const b = v.bunker;
  if (!b || typeof b.pubkey !== 'string' || !HEX64.test(b.pubkey) || !Array.isArray(b.relays)) return null;
  const relays = b.relays.filter((r): r is string => typeof r === 'string' && relayAllowed(r)).slice(0, PAIRING_RELAYS);
  return relays.length ? { clientSecret: v.clientSecret, bunker: { pubkey: b.pubkey, relays } } : null;
}

/** An account record as stored (the active one, or one in the list); null if it isn't one. */
function readAccount(raw: unknown): Account | null {
  const v = raw as Partial<Account> | null;
  if (!v || typeof v !== 'object' || typeof v.pubkey !== 'string' || !HEX64.test(v.pubkey)) return null;
  const session = readSession(v.session);
  const approvedAt = session && Number.isSafeInteger(v.approvedAt) && (v.approvedAt as number) > 0 ? v.approvedAt as number : null;
  return { pubkey: v.pubkey, pairedAt: Number(v.pairedAt) || 0, session, approvedAt };
}

/** What is written for an account: these fields and nothing else. */
function stored({ pubkey, pairedAt, session, approvedAt }: Account): Account {
  return { pubkey, pairedAt, session: session && { clientSecret: session.clientSecret, bunker: { pubkey: session.bunker.pubkey, relays: [...session.bunker.relays] } }, approvedAt };
}

/** The active account: who is signed in now, in every window. */
export function loadAccount(storage: Pick<Storage, 'getItem'>): Account | null {
  try {
    return readAccount(JSON.parse(storage.getItem(ACCOUNT_KEY) ?? 'null'));
  } catch {
    return null;
  }
}

/**
 * Save it; null forgets everything (sign out). False if storage refused (full or unwritable):
 * signing in is then for this session only, and signing out has not forgotten anything.
 */
export function saveAccount(storage: Pick<Storage, 'setItem' | 'removeItem'>, account: Account | null): boolean {
  try {
    if (account) storage.setItem(ACCOUNT_KEY, JSON.stringify(stored(account)));
    else storage.removeItem(ACCOUNT_KEY);
    return true;
  } catch {
    return false;
  }
}

/**
 * Every account paired on this TV (at most MAX_ACCOUNTS are added), in the order they were
 * added. Each is a whole pairing, kept as the active one is; one is active (ACCOUNT_KEY), or none.
 */
export const ACCOUNTS_KEY = 'sofa-live:accounts';
export const MAX_ACCOUNTS = 4;

/** A paired account, with when it was last made active and whether its phone stopped answering. */
export interface PairedAccount extends Account {
  /** Larger: made active more recently (signing out of the active one goes to the largest left). */
  usedAt: number;
  /** A signature asked of this pairing's phone went unanswered (cleared by the next one it signs). */
  silent: boolean;
}

/**
 * The paired accounts. The active one is always among them, as ACCOUNT_KEY holds it (an
 * account kept before there was a list, or one whose list entry is older, is taken from there:
 * nothing else changes). Throws if storage can't be read (so nothing is written over the list).
 */
export function loadAccounts(storage: Pick<Storage, 'getItem'>): PairedAccount[] {
  const text = storage.getItem(ACCOUNTS_KEY), activeText = storage.getItem(ACCOUNT_KEY);
  let raw: unknown = [], active: Account | null = null;
  try { raw = JSON.parse(text ?? '[]'); } catch { /* unreadable: none */ }
  try { active = readAccount(JSON.parse(activeText ?? 'null')); } catch { /* unreadable: none */ }
  const list: PairedAccount[] = [];
  for (const r of Array.isArray(raw) ? raw : []) {
    const a = readAccount(r);
    if (!a || list.some((x) => x.pubkey === a.pubkey)) continue;
    const { usedAt, silent } = r as Partial<PairedAccount>;
    list.push({ ...a, usedAt: Number.isSafeInteger(usedAt) && (usedAt as number) > 0 ? usedAt as number : 0, silent: silent === true });
  }
  if (active) {
    const i = list.findIndex((x) => x.pubkey === active.pubkey);
    const was = list[i];
    if (!was) list.unshift({ ...active, usedAt: 0, silent: false });
    else list[i] = { ...active, usedAt: was.usedAt, silent: was.silent && samePairing(was, active) };
  }
  return list;
}

/**
 * How many times the accounts have changed on this TV: raised before every change of the list or
 * the active account, in any window. A question asked for an account (Sign out, Add account, Pair
 * again) records it when it opens, and is refused if it has moved by the time it is acted on
 * (checked under the lock): even a change undone since (A, then B, then A again) counts.
 */
export const ACCOUNTS_REV_KEY = 'sofa-live:accounts-rev';

/** The count as stored (0: none yet). NaN if storage can't be read: then nothing matches it. */
export function loadAccountsRev(storage: Pick<Storage, 'getItem'>): number {
  let text: string | null;
  try { text = storage.getItem(ACCOUNTS_REV_KEY); } catch { return NaN; }
  const n = Number(text ?? 0);
  return Number.isSafeInteger(n) && n >= 0 ? n : 0;
}

/** Raise the count. False if storage refused (or couldn't be read): then nothing else is written. */
export function bumpAccountsRev(storage: Pick<Storage, 'getItem' | 'setItem'>): boolean {
  const n = loadAccountsRev(storage);
  if (Number.isNaN(n)) return false;
  try { storage.setItem(ACCOUNTS_REV_KEY, String(n + 1)); return true; } catch { return false; }
}

/** Save the list (none: removed). False if storage refused. */
export function saveAccounts(storage: Pick<Storage, 'setItem' | 'removeItem'>, list: PairedAccount[]): boolean {
  try {
    if (list.length) storage.setItem(ACCOUNTS_KEY, JSON.stringify(list.map((a) => ({ ...stored(a), usedAt: a.usedAt, silent: a.silent }))));
    else storage.removeItem(ACCOUNTS_KEY);
    return true;
  } catch {
    return false;
  }
}

const ids = new WeakMap<Account, string>();
/**
 * One pairing's own id, for binding dialogs to it: the person, this pairing's client key (a new
 * one each time, so two pairings of the same person in the same second differ) and when.
 */
export function pairingId(account: Account): string {
  let id = ids.get(account);
  if (id === undefined) {
    let client = 'none';
    if (account.session) { try { client = getPublicKey(hexToBytes(account.session.clientSecret)); } catch { /* unreadable: none */ } }
    id = `${account.pubkey}:${client}:${account.pairedAt}`;
    ids.set(account, id);
  }
  return id;
}

/** The same pairing (the same person, through the same phone session), whatever its approval. */
export function samePairing(a: Account | null, b: Account | null): boolean {
  if (!a || !b) return a === b;
  return a.pubkey === b.pubkey && a.pairedAt === b.pairedAt && a.session?.clientSecret === b.session?.clientSecret && a.session?.bunker.pubkey === b.session?.bunker.pubkey;
}

/** Given up before it was done: the phone may still answer, but nobody is listening. */
export class PairingCancelled extends Error {}
/** What is said when the phone doesn't answer a signature in time (Amber may have dropped this TV). */
export const PHONE_SILENT = 'Your phone didn’t answer. If you removed Sofa from your signer, pair again.';
/** The phone didn't answer in time: the account is marked "Phone not answering" (see LiveApp). */
export class PhoneSilent extends PairingCancelled {
  constructor() { super(PHONE_SILENT); }
}
/** The relays sent more than pairing ever needs: it is stopped. */
export class PairingOverBudget extends Error {}

/** Messages taken from all relays while pairing (a pairing needs a handful). */
export const PAIRING_MAX_MESSAGES = 200;
/** Characters taken from all relays while pairing. */
export const PAIRING_MAX_CHARS = 400_000;
/** The relays a pairing uses: the first few configured. */
export const PAIRING_RELAYS = 3;

/** NIP-44's largest message (bytes of plaintext), as signers implement it. */
export const NIP44_MAX_BYTES = 65_535;
/** The characters of a NIP-46 message's encrypted content for `bytes` of plaintext: base64 of version, nonce, length, padded text and MAC. */
export const encryptedChars = (bytes: number): number => 4 * Math.ceil((1 + 32 + 2 + nip44.v2.utils.calcPaddedLen(bytes) + 32) / 3);
/** The kind 24133 event around that content, inside a relay's ["EVENT", sub, …] message (generous). */
export const NIP46_WRAPPING_CHARS = 1000;
/**
 * The most one relay message may be while the phone signs: the largest answer NIP-44 can carry
 * (a follow list of about 850 people). Only the signing pool takes this much; every other
 * reader keeps MAX_MESSAGE_CHARS. Three relays sending it once each is still within PAIRING_MAX_CHARS.
 */
export const PHONE_MESSAGE_CHARS = encryptedChars(NIP44_MAX_BYTES) + NIP46_WRAPPING_CHARS;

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
export interface PoolOptions {
  /** Told of everything sent (publishing: which relays the event went to). */
  onSend?: (url: string, data: string) => void;
  /** Told of every message received within the budget. */
  onReceive?: (url: string, data: string) => void;
  /** Asked right before each send: false, and it is not sent (and onNotSent is told). */
  maySend?: () => boolean;
  onNotSent?: () => void;
  /** The most one message may be (default MAX_MESSAGE_CHARS; the signing pool takes PHONE_MESSAGE_CHARS). */
  maxMessageChars?: number;
}

export function pairingPool(relays: string[], onOverBudget: () => void, WS: typeof WebSocket = globalThis.WebSocket, { onSend, onReceive, maySend, onNotSent, maxMessageChars = MAX_MESSAGE_CHARS }: PoolOptions = {}): PairingPool {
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
      // Once closed (given up, or cancelled), nothing more is sent: dropped, as a closed socket would.
      const send = ws.send.bind(ws);
      ws.send = (data: Parameters<WebSocket['send']>[0]) => {
        if (closed) return;
        if (maySend && !maySend()) { onNotSent?.(); return; }
        if (typeof data === 'string') onSend?.(ws.url, data);
        send(data);
      };
      ws.addEventListener('message', (m: MessageEvent) => {
        if (over || closed) { m.stopImmediatePropagation(); return; }
        const size = typeof m.data === 'string' ? m.data.length : Infinity;
        chars += Math.max(64, size);
        if (size > maxMessageChars || ++messages > PAIRING_MAX_MESSAGES || chars > PAIRING_MAX_CHARS) { m.stopImmediatePropagation(); overBudget(); return; }
        if (typeof m.data === 'string') onReceive?.(ws.url, m.data);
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

export interface Paired {
  pubkey: string;
  session: SavedSession;
}

export interface Pairing {
  /** Show this as a QR code. */
  uri: string;
  /** The person's public key and the session, once the signer app has accepted. */
  paired: Promise<Paired>;
  cancel(): void;
}

export interface PairingOptions {
  relays: string[];
  appName: string;
  /** How long to wait for the phone, in ms. */
  timeoutMs?: number;
  /** Tests: a fake WebSocket. */
  WS?: typeof WebSocket;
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

/** `work`, but settled as soon as `signal` aborts (with its reason), whatever `work` is still waiting for. */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  work.catch(() => undefined); // given up: how it ends no longer matters
  const given = new Promise<never>((_resolve, reject) => {
    const stop = () => reject(signal.reason instanceof Error ? signal.reason : new PairingCancelled('Cancelled'));
    if (signal.aborted) stop(); else signal.addEventListener('abort', stop, { once: true });
  });
  return Promise.race([given, work]);
}

/**
 * Show a QR code; resolve with the person's public key and the session, then hang up (a
 * signature later opens a talk of its own). However it ends (the key, Cancel, the time limit, a
 * failure, too much from the relays), the promise settles at once and every pool is closed.
 *
 * One phone only: the first answer that is signed, encrypted to this TV and carries this QR
 * code's secret ends the listening there and then. Any later answer (another phone that saw the
 * code) is ignored, and that first phone's key is the one asked for the person's key and kept.
 * (nostr-tools' own `fromURI` can still take a second answer while it closes, so it isn't used.)
 */
export function startPairing(options: PairingOptions): Pairing {
  const clientSecret = generateSecretKey();
  const clientPubkey = getPublicKey(clientSecret);
  const secret = bytesToHex(generateSecretKey()).slice(0, 16);
  const uri = pairingUri(clientSecret, secret, options);
  const relays = options.relays.slice(0, PAIRING_RELAYS);
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(new PairingCancelled('Pairing timed out')), options.timeoutMs ?? 5 * 60_000);
  const overBudget = () => abort.abort(new PairingOverBudget('The relays sent too much while pairing'));
  const pools: PairingPool[] = [];
  const open = () => { const p = pairingPool(relays, overBudget, options.WS); pools.push(p); return p; };

  /** The phone that answers first with this code's secret: its key. */
  const discover = () => new Promise<string>((resolve, reject) => {
    const discovery = open();
    let done = false;
    const sub = discovery.pool.subscribe(relays, { kinds: [NOSTR_CONNECT], '#p': [clientPubkey], limit: 0 }, {
      onevent: (event) => {
        if (done) return;
        if (event.kind !== NOSTR_CONNECT || !HEX64.test(event.pubkey) || !event.tags.some((t) => t[0] === 'p' && t[1] === clientPubkey) || !verifyEvent(event)) return;
        let result: unknown;
        try { result = (JSON.parse(nip44.decrypt(event.content, nip44.getConversationKey(clientSecret, event.pubkey))) as { result?: unknown }).result; } catch { return; }
        if (result !== secret) return;
        done = true; // before anything else: no other answer is looked at from here on
        const phone = event.pubkey;
        try { sub.close(); } catch { /* closing anyway */ }
        discovery.close();
        resolve(phone);
      },
      onclose: () => { if (!done) reject(new Error('The relays closed before your phone answered')); },
    });
  });

  const work = (async (): Promise<Paired> => {
    const phone = await discover();
    if (abort.signal.aborted) throw abort.signal.reason;
    // Pinned from the start: only this phone's answers are read.
    const signer = BunkerSigner.fromBunker(clientSecret, { pubkey: phone, relays, secret: null }, { pool: open().pool });
    try {
      const pubkey: unknown = await signer.getPublicKey();
      if (typeof pubkey !== 'string' || !HEX64.test(pubkey)) throw new Error('The signer sent something that is not a public key');
      // The phone's key and our relays; the one-time secret is not kept.
      return { pubkey, session: { clientSecret: bytesToHex(clientSecret), bunker: { pubkey: phone, relays } } };
    } finally {
      try { await signer.close(); } catch { /* already closed */ }
    }
  })();
  const paired = untilAborted(work, abort.signal).finally(() => {
    clearTimeout(timer);
    abort.abort(new PairingCancelled('Pairing ended')); // a pool still being opened is closed too
    for (const p of pools) p.close();
  });
  return { uri, paired, cancel: () => abort.abort(new PairingCancelled('Pairing was cancelled')) };
}

/** The phone signed something else (or as someone else): not used. */
export class SignatureRefused extends Error {}

/** Did the signer sign what it was given, and nothing else? */
export function signedAsAsked(event: VerifiedEvent, asked: EventTemplate, pubkey: string): boolean {
  return event.pubkey === pubkey && event.kind === asked.kind && event.content === asked.content && event.created_at === asked.created_at
    && JSON.stringify(event.tags) === JSON.stringify(asked.tags) && signedEvent(event);
}

/** The event and nothing else: whatever more a signer adds is not the person's to have posted. */
const standard = ({ id, pubkey, created_at, kind, tags, content, sig }: VerifiedEvent): VerifiedEvent => ({ id, pubkey, created_at, kind, tags, content, sig }) as VerifiedEvent;

export interface SignOptions {
  /** The relays configured now: the session's relays must be among them. */
  relays: string[];
  signal?: AbortSignal;
  timeoutMs?: number;
  WS?: typeof WebSocket;
}

/** Signing on the phone (tests give a fake). */
export type PhoneSigner = (account: Account, template: EventTemplate, options: SignOptions) => Promise<VerifiedEvent>;

/**
 * Ask the phone to sign `template`, over a pool of its own (closed when it is done, however it
 * ends). The answer must be exactly what was asked, signed by the signed-in key, or it is refused.
 */
export const signOnPhone: PhoneSigner = async (account, template, { relays, signal, timeoutMs = 120_000, WS }) => {
  const session = account.session;
  if (!session) throw new SignatureRefused('Sign in again to post: this sign-in can’t sign');
  const configured = new Set(relays.map((r) => normalizeURL(r)));
  const use = session.bunker.relays.filter((r) => configured.has(normalizeURL(r)));
  if (!use.length) throw new SignatureRefused('Sign in again: the relays have changed since you signed in');
  const abort = new AbortController();
  const stop = () => abort.abort(signal?.reason instanceof Error ? signal.reason : new PairingCancelled('Cancelled'));
  if (signal?.aborted) stop(); else signal?.addEventListener('abort', stop, { once: true });
  const timer = setTimeout(() => abort.abort(new PhoneSilent()), timeoutMs);
  const { pool, close } = pairingPool(use, () => abort.abort(new PairingOverBudget('The relays sent too much')), WS, { maxMessageChars: PHONE_MESSAGE_CHARS });
  const signer = BunkerSigner.fromBunker(hexToBytes(session.clientSecret), { pubkey: session.bunker.pubkey, relays: use, secret: null }, { pool, timeout: timeoutMs + 5_000 }); // the timer above says it first
  try {
    const event = await untilAborted(signer.signEvent(template), abort.signal);
    if (!signedAsAsked(event, template, account.pubkey)) throw new SignatureRefused('Your phone signed something other than what was shown, so it wasn’t used');
    return standard(event);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
    try { await signer.close(); } catch { /* already closed */ }
    close();
  }
};

export interface PublishResult {
  /** Relays that said OK. */
  ok: string[];
  /** Relays that refused it, didn't answer, or weren't reached. */
  failed: string[];
  /** Relays it was written to (an OK or not): none means it never left this TV. */
  sent: string[];
  /** Relays that answered OK false (refused it, as opposed to no answer at all). */
  rejected?: string[];
}
export interface PublishOptions {
  /** Abort: nothing more is sent, and what is known so far is returned at once. */
  signal?: AbortSignal;
  /** Asked right before each send (the account still the one it was signed for?): false stops it all, as an abort does. */
  mayPublish?: () => boolean;
  /** Tests: a fake WebSocket. */
  WS?: typeof WebSocket;
}
/** Sending a signed event to the relays (tests give a fake). */
export type Publisher = (event: VerifiedEvent, relays: string[], options?: PublishOptions) => Promise<PublishResult>;

/**
 * Send it to `relays` over a pool of its own, closed when every relay has answered (or after
 * 10 s), or as soon as `signal` aborts: then nothing more is sent.
 */
export const publishToRelays: Publisher = async (event, relays, { signal, WS, mayPublish } = {}) => {
  const targets = relays.filter(relayAllowed);
  const ok: string[] = [], failed: string[] = [];
  const sent = new Set<string>();
  const refused = new Set<string>();
  /** OK false "duplicate:": the relay already has it, which is as good as OK. */
  const has = new Set<string>();
  const sentBy = (url: string, data: string) => { if (data.startsWith('["EVENT"') && data.includes(event.id)) sent.add(normalizeURL(url)); };
  // An explicit OK false for this event; a duplicate is no refusal: the relay has it (as good as OK).
  const answeredBy = (url: string, data: string) => {
    if (!data.includes('"OK"') || !data.includes(event.id)) return;
    try {
      const m = JSON.parse(data) as unknown[];
      if (!Array.isArray(m) || m[0] !== 'OK' || m[1] !== event.id || m[2] !== false) return;
      if (typeof m[3] === 'string' && m[3].startsWith('duplicate:')) has.add(normalizeURL(url)); else refused.add(normalizeURL(url));
    } catch { /* not an OK */ }
  };
  const result = () => {
    const good = targets.filter((t) => ok.includes(t) || has.has(normalizeURL(t)));
    return {
      ok: good, failed: targets.filter((t) => !good.includes(t)), sent: targets.filter((t) => sent.has(normalizeURL(t))),
      rejected: targets.filter((t) => !good.includes(t) && refused.has(normalizeURL(t))),
    };
  };
  if (signal?.aborted || (mayPublish && !mayPublish())) return { ok: [], failed: targets, sent: [], rejected: [] };
  let stop = () => undefined as void;
  const stopped = new Promise<void>((resolve) => { stop = () => { close(); resolve(); }; signal?.addEventListener('abort', stop, { once: true }); });
  const { pool, close } = pairingPool(targets, () => close(), WS, { onSend: sentBy, onReceive: answeredBy, maySend: mayPublish, onNotSent: () => stop() });
  try {
    const each = pool.publish(targets, event, { maxWait: 10_000 }).map((p, i) => p.then(() => { ok.push(targets[i]!); }, () => { failed.push(targets[i]!); }));
    await Promise.race([Promise.all(each), stopped]);
    return result();
  } finally { close(); }
};
