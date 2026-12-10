/**
 * Zaps (NIP-57) on the page: the zap request the phone signs, and the receipts that say a zap
 * arrived. Used only when ZAPS is unlocked (shared/features.ts).
 *
 * A zap request (kind 9734) names the stream (`a`), its host (`p`), the amount in millisats and
 * the relays the receipt should go to. Its comment is its content. It is never posted by the TV:
 * the Lightning address's server gets it with the invoice request, and publishes the receipt.
 *
 * A receipt (kind 9735) counts only if all of this holds: its signature is good, it is signed
 * with the key the Lightning address gave (`nostrPubkey`), its `description` is a well-formed,
 * signed zap request for this stream, and its invoice's amount is the one asked for (when the
 * request says). When watching for our own zap, its `bolt11` must be our invoice, exactly.
 */
import type { Filter } from 'nostr-tools/filter';
import type { Event } from 'nostr-tools/pure';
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
  /** Where the receipt should be published: the configured relays. */
  relays: string[];
  comment: string;
  now: number;
}

/** The zap request for the phone to sign, exactly as NIP-57 lays it out. */
export function zapRequestTemplate({ address, host, sats, relays, comment, now }: ZapRequestInput): { kind: number; created_at: number; tags: string[][]; content: string } {
  if (!/^30311:[0-9a-f]{64}:/.test(address)) throw new Error('Not a stream address');
  if (!HEX64.test(host)) throw new Error('Not a host key');
  if (!Number.isInteger(sats) || sats < 1) throw new Error('Choose a whole number of sats');
  if (!relays.length) throw new Error('No relays');
  return {
    kind: ZAP_REQUEST_KIND,
    created_at: now,
    content: comment.slice(0, MAX_ZAP_COMMENT),
    tags: [['relays', ...relays], ['amount', String(sats * 1000)], ['p', host], ['a', address]],
  };
}

const MSATS_PER_BTC = 100_000_000_000n;
const DIVISOR: Record<string, bigint> = { '': 1n, m: 1_000n, u: 1_000_000n, n: 1_000_000_000n, p: 1_000_000_000_000n };

/** The amount written in a BOLT 11 invoice's prefix, in millisats; null if none or unreadable. */
export function bolt11Msats(invoice: string): number | null {
  if (typeof invoice !== 'string' || invoice.length > 4096) return null;
  const text = invoice.trim().toLowerCase();
  const sep = text.lastIndexOf('1');
  const m = /^ln(?:bcrt|bc|tbs|tb|sb)(\d+)([munp]?)$/.exec(text.slice(0, Math.max(0, sep)));
  if (!m) return null;
  const scaled = BigInt(m[1]!) * MSATS_PER_BTC, divisor = DIVISOR[m[2]!]!;
  if (scaled % divisor !== 0n) return null;
  const msats = scaled / divisor;
  return msats > 0n && msats <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(msats) : null;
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
  let request: unknown;
  try { request = JSON.parse(raw); } catch { return null; }
  if (!eventShaped(request) || request.kind !== ZAP_REQUEST_KIND) return null;
  // The request names this stream and its host, once each.
  const a = tag(request, 'a'), p = tag(request, 'p');
  if (a.length !== 1 || a[0]![1] !== check.address || p.length !== 1 || p[0]![1] !== check.host) return null;
  const msats = bolt11Msats(invoice);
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
