// @vitest-environment jsdom
/**
 * Zap receipts as the TV's page checks them: in a browser there is no Node `Buffer`, and a valid
 * receipt must still be read (it was once refused there, so a paid zap never said "Zapped").
 */
import { createHash } from 'node:crypto';
import { finalizeEvent } from 'nostr-tools/pure';
import { afterEach, describe, expect, it } from 'vitest';
import { decodeInvoice } from '../shared/bolt11.ts';
import { signedEvent } from '../src/lib/nostr/reader.ts';
import { parseZapReceipt, zapRequestTemplate } from '../src/lib/zaps.ts';
import { person } from './fixtures.ts';
import { signedInvoice } from './invoice-fixtures.ts';

const viewer = person(), host = person(), lnServer = person();
const ADDRESS = `30311:${host.pk}:live`;
const NOW = 1_800_000_000;

// Made first, with Node's help; checked after, without it.
const request = finalizeEvent(zapRequestTemplate({ address: ADDRESS, host: host.pk, sats: 100, relays: ['wss://relay.example.org'], comment: 'gm', now: NOW }), viewer.sk);
const invoice = signedInvoice({ amount: '1u', timestamp: NOW, expiry: 600, descriptionHash: createHash('sha256').update(JSON.stringify(request)).digest('hex') }).invoice;
const receipt = finalizeEvent({ kind: 9735, created_at: NOW + 5, content: '', tags: [['p', host.pk], ['a', ADDRESS], ['bolt11', invoice], ['description', JSON.stringify(request)]] }, lnServer.sk);

const saved = (globalThis as { Buffer?: unknown }).Buffer;
afterEach(() => { (globalThis as { Buffer?: unknown }).Buffer = saved; });

describe('in a browser (no Buffer)', () => {
  it('a valid receipt is read, for the chat and for our own "Zapped"', () => {
    delete (globalThis as { Buffer?: unknown }).Buffer;
    expect(typeof (globalThis as { Buffer?: unknown }).Buffer).toBe('undefined');
    expect(decodeInvoice(invoice).amountMsats).toBe(100_000);
    const check = { address: ADDRESS, host: host.pk, nostrPubkey: lnServer.pk, verify: signedEvent };
    expect(parseZapReceipt(receipt, check)).toMatchObject({ sender: viewer.pk, sats: 100, comment: 'gm' });
    expect(parseZapReceipt(receipt, { ...check, invoice, requestId: request.id })).not.toBeNull();
  });
});
