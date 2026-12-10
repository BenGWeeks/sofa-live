/**
 * Zaps (NIP-57), between the TV page and its local server: only used when ZAPS is unlocked
 * (shared/features.ts). The server reads the streamer's Lightning address (LNURL-pay) and asks it
 * for an invoice for a zap request the phone signed; it checks the invoice in full before the
 * page shows it as a QR code. Nothing here pays: the phone's wallet does.
 */

export const ZAP_INFO_PATH = '/api/zap/info';
export const ZAP_INVOICE_PATH = '/api/zap/invoice';

/** The amounts offered, in sats; any other whole number can be typed in. */
export const ZAP_AMOUNTS = [21, 100, 500, 1000];
export const MAX_ZAP_SATS = 1_000_000;
/** The longest zap comment sent. */
export const MAX_ZAP_COMMENT = 280;

export const CANT_ZAP = 'This streamer can’t receive zaps';

/** A Lightning address that takes zaps. */
export interface ZapInfo {
  address: string;
  /** The key its zap receipts (kind 9735) are signed with. */
  nostrPubkey: string;
  minSats: number;
  maxSats: number;
}

export interface ZapInvoiceRequest {
  address: string;
  sats: number;
  /** The signed kind 9734 zap request. */
  zapRequest: unknown;
}

export interface ZapInvoice {
  id: string;
  invoice: string;
  sats: number;
  /** Receipts for it must be signed with this key. */
  nostrPubkey: string;
  /** When the invoice expires (ms, the server's wall clock). */
  expiresAt: number;
  /** How long it had left when the server checked it. */
  expiresInMs: number;
  /** How long the page may show it, at most. */
  showForMs: number;
}

const LN_ADDRESS = /^[a-z0-9._+-]{1,64}@(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/** A Lightning address (LUD-16), lower case, or ''. */
export function lightningAddress(value: unknown): string {
  if (typeof value !== 'string') return '';
  const v = value.trim().toLowerCase();
  return v.length <= 254 && LN_ADDRESS.test(v) ? v : '';
}

