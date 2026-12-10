/**
 * Zaps (NIP-57), the server's part: only made when ZAPS is unlocked (shared/features.ts).
 *
 * The page asks two things. "Can this Lightning address take zaps?" (GET /api/zap/info): its
 * LNURL-pay answer (LUD-06/16) must say `allowsNostr: true` and give a `nostrPubkey`, its callback
 * must be https, and its metadata must name this address and no other (as Sofa Podcasts checks).
 * If not: "This streamer can't receive zaps", and nothing else is offered (never a plain payment
 * instead). And "an invoice for this zap" (POST /api/zap/invoice), with the zap request the
 * phone signed: it is checked (signed, kind 9734, one stream, one host, the amount asked, our
 * relays), sent as `nostr=` with `amount`, and the invoice that comes back is checked in full
 * (bolt11.ts): its amount must be exactly what was asked, its description hash must be the
 * SHA-256 of exactly that zap request, and it must have time left by this PC's clock, which must
 * be set automatically (NTP). Nothing here pays: the phone's wallet does.
 *
 * Every LNURL request is https, redirects included, to public hosts only, through safe-fetch.ts.
 */
import { createHash } from 'node:crypto';
import { verifyEvent, type Event } from 'nostr-tools/pure';
import { CANT_ZAP, lightningAddress, MAX_ZAP_COMMENT, MAX_ZAP_SATS, type ZapInfo, type ZapInvoice, type ZapInvoiceRequest } from '../shared/zaps.ts';
import { decodeInvoice, InvoiceError, type DecodedInvoice } from '../shared/bolt11.ts';
import { receiptRelay } from '../shared/hosts.ts';
import { clockSynced as systemClockSynced, type ClockSynced } from './payments/clock-sync.ts';
import { safeFetchText } from './safe-fetch.ts';

export type JsonFetch = (url: string) => Promise<unknown>;

/** Refused, with what to tell the person. */
export class ZapRefused extends Error {}

/** An invoice is not used with less than this left. */
export const MIN_INVOICE_LIFE_MS = 30_000;
/** How far ahead of this PC's clock an invoice's timestamp may be. */
export const MAX_FUTURE_MS = 5_000;
/** BOLT 11: an invoice with no `x` field expires an hour after its timestamp. */
export const DEFAULT_EXPIRY_SECONDS = 3600;
/** A code is shown for this long at most, even if its invoice lasts longer. */
export const MAX_QR_MS = 10 * 60_000;
/** A zap request signed this long before (or after) now is not used. */
export const ZAP_REQUEST_AGE_S = 10 * 60;
export const CLOCK_NOT_SET = 'This PC’s clock isn’t set automatically, so a code can’t be timed.';
export const TOO_LITTLE_TIME = 'That code had too little time left. Make a new one.';

const HEX64 = /^[0-9a-f]{64}$/;

/** The JSON at an https address on a public host (redirects too), small and quick. */
export const fetchJson: JsonFetch = async (url) => {
  const got = await safeFetchText(url, { httpsOnly: true, maxBytes: 128 * 1024, timeoutMs: 10_000, accept: 'application/json' });
  if (got.status < 200 || got.status >= 300) throw new ZapRefused(`The Lightning address answered ${got.status}`);
  try { return JSON.parse(got.body); } catch { throw new ZapRefused('The Lightning address sent something that is not JSON'); }
};

const https = (value: unknown, what: string): URL => {
  let url: URL;
  try { url = new URL(String(value)); } catch { throw new ZapRefused(`The Lightning address gave a bad ${what}`); }
  if (url.protocol !== 'https:' || url.username || url.password) throw new ZapRefused(`The Lightning address ${what} is not https`);
  return url;
};

/** Every `text/identifier` and `text/email` entry must be `address` (case aside), and there must be one. */
export function checkMetadataIdentity(metadata: string, address: string): void {
  let entries: unknown;
  try { entries = JSON.parse(metadata); } catch { throw new ZapRefused('The Lightning address sent metadata that could not be read'); }
  if (!Array.isArray(entries) || !entries.every((e) => Array.isArray(e) && typeof e[0] === 'string')) throw new ZapRefused('The Lightning address sent metadata that could not be read');
  const named = (entries as unknown[][]).filter((e) => e[0] === 'text/identifier' || e[0] === 'text/email');
  if (!named.length) throw new ZapRefused('The Lightning address does not say who it is for');
  const want = address.toLowerCase();
  if (!named.every((e) => typeof e[1] === 'string' && e[1].toLowerCase() === want)) throw new ZapRefused('The Lightning address says it is for someone else');
}

interface PayParams { callback: URL; minMsats: number; maxMsats: number; nostrPubkey: string }

/** LNURL-pay for a Lightning address that takes zaps, or ZapRefused. */
export async function payParams(addressInput: unknown, getJson: JsonFetch): Promise<PayParams> {
  const address = lightningAddress(addressInput);
  if (!address) throw new ZapRefused('Not a Lightning address');
  const [user, domain] = address.split('@') as [string, string];
  const p = await getJson(`https://${domain}/.well-known/lnurlp/${encodeURIComponent(user)}`) as Record<string, unknown>;
  if (!p || typeof p !== 'object' || p.status === 'ERROR') throw new ZapRefused('The Lightning address did not answer');
  if (p.tag !== 'payRequest' || typeof p.callback !== 'string' || typeof p.metadata !== 'string') throw new ZapRefused('The Lightning address is not a pay request');
  // Zaps: it must say so, and say which key signs its receipts. Never a plain payment instead.
  if (p.allowsNostr !== true) throw new ZapRefused('The Lightning address doesn’t take zaps');
  if (typeof p.nostrPubkey !== 'string' || !HEX64.test(p.nostrPubkey)) throw new ZapRefused('The Lightning address gave no key for its zap receipts');
  const callback = https(p.callback, 'callback');
  const minMsats = Number(p.minSendable), maxMsats = Number(p.maxSendable);
  if (!(Number.isSafeInteger(minMsats) && Number.isSafeInteger(maxMsats) && minMsats > 0 && maxMsats >= minMsats)) throw new ZapRefused('The Lightning address gave no amounts it accepts');
  checkMetadataIdentity(p.metadata, address);
  return { callback, minMsats, maxMsats, nostrPubkey: p.nostrPubkey };
}

/**
 * The zap request as the phone signed it, checked: a signed kind 9734 for one stream and one
 * host, for exactly `sats`, naming only wss relays, signed about now. Returns it unchanged.
 */
export function checkZapRequest(value: unknown, sats: number, nowS: number): Event {
  const e = value as Event;
  const fail = (why: string): never => { throw new ZapRefused(`That zap request can’t be used: ${why}`); };
  if (!e || typeof e !== 'object' || e.kind !== 9734 || typeof e.content !== 'string' || !Array.isArray(e.tags)) fail('it is not a zap request');
  if (!verifyEvent({ id: e.id, pubkey: e.pubkey, created_at: e.created_at, kind: e.kind, tags: e.tags, content: e.content, sig: e.sig })) fail('its signature is wrong');
  if (Math.abs(e.created_at - nowS) > ZAP_REQUEST_AGE_S) fail('it isn’t from now');
  if (e.content.length > MAX_ZAP_COMMENT) fail('its comment is too long');
  const named = (n: string) => e.tags.filter((t) => t[0] === n);
  const p = named('p'), a = named('a'), amount = named('amount'), relays = named('relays');
  if (p.length !== 1 || !HEX64.test(p[0]![1] ?? '')) fail('it must name one host');
  if (a.length !== 1 || !/^30311:[0-9a-f]{64}:/.test(a[0]![1] ?? '')) fail('it must name one stream');
  if (amount.length !== 1 || amount[0]![1] !== String(sats * 1000)) fail('its amount isn’t the one chosen');
  const list = relays.length === 1 ? relays[0]!.slice(1) : [];
  // Plain public relays only (wss://host[:port]): nothing private, no path or token, goes out in it.
  if (!list.length || list.length > 8 || !list.every((r) => receiptRelay(r) === r)) fail('it must name public relays for its receipt (wss://host only)');
  return e;
}

export class Zaps {
  #getJson: JsonFetch;
  #now: () => number;
  #clockSynced: ClockSynced;

  constructor(getJson: JsonFetch = fetchJson, now: () => number = Date.now, synced: ClockSynced = systemClockSynced()) {
    this.#getJson = getJson;
    this.#now = now;
    this.#clockSynced = synced;
  }

  /** Can this address take zaps? Any failure: CANT_ZAP (the reason goes to the log only). */
  async info(addressInput: unknown): Promise<ZapInfo> {
    const p = await payParams(addressInput, this.#getJson).catch((e: unknown) => { throw new ZapRefused(CANT_ZAP, { cause: e }); });
    return { address: lightningAddress(addressInput), nostrPubkey: p.nostrPubkey, minSats: Math.ceil(p.minMsats / 1000), maxSats: Math.min(MAX_ZAP_SATS, Math.floor(p.maxMsats / 1000)) };
  }

  /** The invoice for this signed zap request, checked in full, or ZapRefused. */
  async invoice(req: ZapInvoiceRequest): Promise<ZapInvoice> {
    const sats = req?.sats;
    if (typeof sats !== 'number' || !Number.isInteger(sats) || sats < 1 || sats > MAX_ZAP_SATS) throw new ZapRefused('Choose a whole number of sats');
    const zapRequest = checkZapRequest(req.zapRequest, sats, Math.floor(this.#now() / 1000));
    // A code is timed by this PC's clock: only when it is set automatically (NTP) is that trusted.
    if (!await this.#clockSynced()) throw new ZapRefused(CLOCK_NOT_SET);
    const p = await payParams(req.address, this.#getJson);
    const msats = sats * 1000;
    if (msats < p.minMsats || msats > p.maxMsats) throw new ZapRefused(`This streamer takes ${Math.ceil(p.minMsats / 1000).toLocaleString('en')} to ${Math.floor(p.maxMsats / 1000).toLocaleString('en')} sats`);
    // The zap request is sent exactly as these characters, and the invoice must commit to exactly them.
    const nostr = JSON.stringify(zapRequest);
    const url = new URL(p.callback.href);
    url.searchParams.set('amount', String(msats));
    url.searchParams.set('nostr', nostr);
    const answer = await this.#getJson(url.href) as Record<string, unknown>;
    if (!answer || typeof answer !== 'object' || answer.status === 'ERROR' || typeof answer.pr !== 'string') throw new ZapRefused('The Lightning address gave no invoice');
    let decoded: DecodedInvoice;
    try { decoded = decodeInvoice(answer.pr); } catch (e) { throw new ZapRefused(e instanceof InvoiceError ? e.message : 'The invoice could not be read'); }
    if (decoded.amountMsats !== msats) throw new ZapRefused('The invoice amount does not match');
    const hash = createHash('sha256').update(nostr, 'utf8').digest('hex');
    if (decoded.descriptionHash !== hash) throw new ZapRefused('The invoice is not for this zap (its description hash does not match)');
    const now = this.#now();
    if (decoded.timestamp * 1000 > now + MAX_FUTURE_MS) throw new ZapRefused('The invoice is dated in the future: check this PC’s clock');
    const lifetimeMs = (decoded.expirySeconds ?? DEFAULT_EXPIRY_SECONDS) * 1000;
    const expiresAt = decoded.timestamp * 1000 + lifetimeMs;
    const expiresInMs = expiresAt - now;
    if (expiresInMs < MIN_INVOICE_LIFE_MS) throw new ZapRefused(TOO_LITTLE_TIME);
    return { id: crypto.randomUUID(), invoice: answer.pr, sats, nostrPubkey: p.nostrPubkey, expiresAt, expiresInMs, showForMs: Math.min(expiresInMs, lifetimeMs, MAX_QR_MS) };
  }
}
