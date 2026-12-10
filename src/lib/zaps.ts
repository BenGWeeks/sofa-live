/**
 * Zaps (NIP-57) on the page: the zap request the phone signs, and the receipts that say a zap
 * arrived. Used only when ZAPS is unlocked (shared/features.ts).
 *
 * A zap request (kind 9734) names the stream (`a`), its host (`p`), the amount in millisats and
 * the relays the receipt should go to. Its comment is its content. It is never posted by the TV:
 * the Lightning address's server gets it with the invoice request, and publishes the receipt.
 *
 * A receipt (kind 9735) counts only if all of this holds: its signature is good, it is signed
 * with the key the Lightning address gave (`nostrPubkey`), its invoice decodes in full (checksum
 * and signature, shared/bolt11.ts) and its description hash is the SHA-256 of the receipt's
 * `description` exactly, that description is a well-formed, signed zap request for this stream
 * and host, and the invoice's amount is the one asked for (when the request says). When watching
 * for our own zap, its `bolt11` must be our invoice, and its description our own request (its id).
 *
 * The `relays` the receipt goes to are plain public relay addresses only (`wss://host[:port]`):
 * a private relay, or one with a path or a token in it, is never named in a zap request (it is
 * given to the Lightning address's server, and can end up public in the receipt).
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import type { Filter } from 'nostr-tools/filter';
import type { Event } from 'nostr-tools/pure';
import { decodeInvoice } from '../../shared/bolt11.ts';
import { receiptRelay } from '../../shared/hosts.ts';
import { MAX_ZAP_COMMENT } from '../../shared/zaps.ts';
import { eventShaped } from './nostr/reader.ts';
import { plainText } from './nostr/text.ts';

export const ZAP_REQUEST_KIND = 9734;
export const ZAP_RECEIPT_KIND = 9735;
const HEX64 = /^[0-9a-f]{64}$/;
const MAX_DESCRIPTION = 64_000;

export interface ZapRequestInput {
  /** The stream's address, `30311:<pubkey>:<d>`. */
  address: string;
  /** Who gets the zap: the stream's host. */
  host: string;
  sats: number;
  /** Where the receipt should be published: the configured relays (only the plain public ones are named). */
  relays: string[];
  comment: string;
  now: number;
}

/** The zap request for the phone to sign, exactly as NIP-57 lays it out. */
export function zapRequestTemplate({ address, host, sats, relays, comment, now }: ZapRequestInput): { kind: number; created_at: number; tags: string[][]; content: string } {
  if (!/^30311:[0-9a-f]{64}:/.test(address)) throw new Error('Not a stream address');
  if (!HEX64.test(host)) throw new Error('Not a host key');
  if (!Number.isInteger(sats) || sats < 1) throw new Error('Choose a whole number of sats');
  const named = receiptRelays(relays);
  if (!named.length) throw new Error(NO_RECEIPT_RELAY);
  return {
    kind: ZAP_REQUEST_KIND,
    created_at: now,
    content: comment.slice(0, MAX_ZAP_COMMENT),
    tags: [['relays', ...named], ['amount', String(sats * 1000)], ['p', host], ['a', address]],
  };
}

/** A stream whose named host never proved it: nobody is zapped. */
export const UNPROVEN = 'Can’t confirm who’s streaming';

export const NO_RECEIPT_RELAY = 'None of this TV’s relays is a public one the receipt could go to, so it can’t zap';

/** The relays a zap request may name: the plain public ones, without repeats. */
export const receiptRelays = (relays: string[]): string[] => [...new Set(relays.map(receiptRelay).filter((r): r is string => r !== null))];

/** The invoice's amount in millisats, decoded in full (checksum and signature); null if none or it doesn't decode. */
export function bolt11Msats(invoice: string): number | null {
  try { return decodeInvoice(invoice).amountMsats; } catch { return null; }
}

const tag = (e: Pick<Event, 'tags'>, name: string): string[][] => e.tags.filter((t) => t[0] === name);

export interface ZapReceipt {
  /** The receipt's id. */
  id: string;
  /** Who zapped: the zap request's signer. */
  sender: string;
  sats: number;
  comment: string;
  at: number;
  invoice: string;
}

export interface ReceiptCheck {
  /** The stream the zap must be for. */
  address: string;
  /** Its host: the one zapped. */
  host: string;
  /** The key the host's Lightning address signs receipts with. */
  nostrPubkey: string;
  verify: (e: Event) => boolean;
  /** Our own invoice, when watching for our zap: the receipt must carry exactly it. */
  invoice?: string;
  /** Our own zap request's id, when watching for our zap: the receipt's description must be it. */
  requestId?: string;
}

/** A zap receipt that holds up (see the top of this file), or null. */
export function parseZapReceipt(event: Event, check: ReceiptCheck): ZapReceipt | null {
  if (event.kind !== ZAP_RECEIPT_KIND || event.pubkey !== check.nostrPubkey) return null;
  const bolt11 = tag(event, 'bolt11');
  const description = tag(event, 'description');
  if (bolt11.length !== 1 || description.length !== 1) return null;
  const invoice = bolt11[0]![1] ?? '';
  if (check.invoice !== undefined && invoice !== check.invoice) return null;
  if (!tag(event, 'p').some((t) => t[1] === check.host)) return null;
  const raw = description[0]![1] ?? '';
  if (raw.length > MAX_DESCRIPTION) return null;
  // The invoice, decoded in full: it was made for exactly this description.
  let decoded: ReturnType<typeof decodeInvoice>;
  try { decoded = decodeInvoice(invoice); } catch { return null; }
  if (decoded.descriptionHash !== bytesToHex(sha256(new TextEncoder().encode(raw)))) return null;
  let request: unknown;
  try { request = JSON.parse(raw); } catch { return null; }
  if (!eventShaped(request) || request.kind !== ZAP_REQUEST_KIND) return null;
  if (check.requestId !== undefined && request.id !== check.requestId) return null;
  // The request names this stream and its host, once each.
  const a = tag(request, 'a'), p = tag(request, 'p');
  if (a.length !== 1 || a[0]![1] !== check.address || p.length !== 1 || p[0]![1] !== check.host) return null;
  const msats = decoded.amountMsats;
  if (msats === null) return null;
  const asked = tag(request, 'amount');
  if (asked.length > 1 || (asked.length === 1 && asked[0]![1] !== String(msats))) return null;
  if (!check.verify(event) || !check.verify(request)) return null;
  const sats = Math.floor(msats / 1000);
  if (sats < 1) return null;
  return { id: event.id, sender: request.pubkey, sats, comment: plainText(request.content, MAX_ZAP_COMMENT, 2), at: event.created_at, invoice };
}

/** Zaps for a stream, for its chat. */
export const zapFilters = (address: string, limit = 50): Filter[] => [{ kinds: [ZAP_RECEIPT_KIND], '#a': [address], limit }];

/** Receipts to the host since a moment: watching for our own zap. */
export const receiptFilters = (host: string, since: number): Filter[] => [{ kinds: [ZAP_RECEIPT_KIND], '#p': [host], since }];
