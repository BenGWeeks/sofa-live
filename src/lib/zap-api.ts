/**
 * The page's calls to the local server's zap routes (ZAPS only: nothing else imports this, so a
 * locked build leaves it out). The answers are checked again here before they are used.
 */
import { CLIENT_HEADER } from '../../shared/api.ts';
import { ZAP_INFO_PATH, ZAP_INVOICE_PATH, type ZapInfo, type ZapInvoice, type ZapInvoiceRequest } from '../../shared/zaps.ts';
import { bolt11Msats } from './zaps.ts';

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

async function call(path: string, init: RequestInit = {}): Promise<unknown> {
  let res: Response;
  try { res = await fetch(path, { ...init, headers: { [CLIENT_HEADER]: '1', ...(init.headers as Record<string, string> | undefined) } }); } catch { throw new ApiError(0, 'Couldn’t reach Sofa Live’s server. Try again.'); }
  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok) throw new ApiError(res.status, typeof body?.error === 'string' ? body.error.slice(0, 200) : 'That didn’t work. Try again.');
  return body;
}

const HEX64 = /^[0-9a-f]{64}$/;

export const zapApi = {
  async info(address: string): Promise<ZapInfo> {
    const b = await call(`${ZAP_INFO_PATH}?address=${encodeURIComponent(address)}`) as ZapInfo;
    if (!b || b.address !== address || !HEX64.test(b.nostrPubkey) || !(b.minSats >= 1 && b.maxSats >= b.minSats)) throw new ApiError(502, 'The server sent something odd. Try again.');
    return b;
  },
  async invoice(req: ZapInvoiceRequest): Promise<ZapInvoice> {
    const b = await call(ZAP_INVOICE_PATH, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(req) }) as ZapInvoice;
    // The server checked it in full; this checks only that it is the amount asked for.
    if (!b || typeof b.invoice !== 'string' || b.sats !== req.sats || bolt11Msats(b.invoice) !== req.sats * 1000 || !HEX64.test(b.nostrPubkey)
      || !(b.showForMs > 0) || !(b.expiresInMs > 0)) throw new ApiError(502, 'The server sent an invoice that doesn’t match. Try again.');
    return b;
  },
};
