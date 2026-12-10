// @vitest-environment node
/**
 * Zaps (NIP-57): the zap request's shape, the server's checks of the Lightning address and of the
 * invoice (above all its description hash), every refusal, and which receipts count. Lightning
 * addresses are fakes; invoices are signed with a test node key (tests/invoice-fixtures.ts).
 */
import { createHash } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { finalizeEvent, type Event } from 'nostr-tools/pure';
import { describe, expect, it } from 'vitest';
import { CANT_ZAP } from '../shared/zaps.ts';
import { createApi } from '../server/api.ts';
import { checkZapRequest, CLOCK_NOT_SET, MAX_QR_MS, ZapRefused, Zaps, type JsonFetch } from '../server/zaps.ts';
import { signedEvent } from '../src/lib/nostr/reader.ts';
import { bolt11Msats, parseZapReceipt, zapRequestTemplate } from '../src/lib/zaps.ts';
import { person } from './fixtures.ts';
import { signedInvoice } from './invoice-fixtures.ts';

const viewer = person(), host = person(), service = person(), lnServer = person(), stranger = person();
const ADDRESS = `30311:${service.pk}:stream-1`;
const RELAYS = ['wss://relay.example.org'];
const LUD16 = 'host@pay.example.org';
const NOW_MS = 1_800_000_000_000;
const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

const AMOUNT: Record<number, string> = { 21: '210n', 100: '1u', 500: '5u', 1000: '10u' };

function zapRequest(sats = 100, o: { comment?: string; at?: number; by?: typeof viewer; tags?: string[][] } = {}): Event {
  const t = zapRequestTemplate({ address: ADDRESS, host: host.pk, sats, relays: RELAYS, comment: o.comment ?? 'gm', now: o.at ?? NOW_MS / 1000 });
  if (o.tags) t.tags = o.tags;
  return finalizeEvent(t, (o.by ?? viewer).sk);
}

const PARAMS = {
  tag: 'payRequest', callback: 'https://pay.example.org/lnurlp/host/callback', minSendable: 1000, maxSendable: 10_000_000,
  metadata: JSON.stringify([['text/plain', 'Zap the host'], ['text/identifier', LUD16]]), allowsNostr: true, nostrPubkey: lnServer.pk,
};

interface FakeAddress { getJson: JsonFetch; asked: string[] }
/** A Lightning address: its LNURL-pay answer (changed by `params`), and an invoice from `invoice`. */
function lightning(params: Record<string, unknown> = {}, invoice?: (url: URL) => Record<string, unknown>): FakeAddress {
  const asked: string[] = [];
  return {
    asked,
    getJson: async (raw) => {
      asked.push(raw);
      const url = new URL(raw);
      if (url.pathname === '/.well-known/lnurlp/host') return { ...PARAMS, ...params };
      if (url.href.startsWith(String(params.callback ?? PARAMS.callback))) {
        if (invoice) return invoice(url);
        const nostr = url.searchParams.get('nostr')!;
        const sats = Number(url.searchParams.get('amount')) / 1000;
        return { pr: signedInvoice({ amount: AMOUNT[sats]!, timestamp: NOW_MS / 1000 - 5, expiry: 600, descriptionHash: sha256(nostr) }).invoice };
      }
      throw new Error(`unexpected ${raw}`);
    },
  };
}
const synced = async () => true;
const zaps = (a: FakeAddress, opts: { synced?: () => Promise<boolean> } = {}) => new Zaps(a.getJson, () => NOW_MS, opts.synced ?? synced);

describe('the zap request (kind 9734)', () => {
  it('names the stream, its host, the amount in millisats and the relays; the comment is its content', () => {
    const t = zapRequestTemplate({ address: ADDRESS, host: host.pk, sats: 21, relays: RELAYS, comment: 'Great stream', now: 1000 });
    expect(t).toEqual({ kind: 9734, created_at: 1000, content: 'Great stream', tags: [['relays', ...RELAYS], ['amount', '21000'], ['p', host.pk], ['a', ADDRESS]] });
    expect(() => zapRequestTemplate({ address: 'nope', host: host.pk, sats: 21, relays: RELAYS, comment: '', now: 1 })).toThrow();
    expect(() => zapRequestTemplate({ address: ADDRESS, host: host.pk, sats: 1.5, relays: RELAYS, comment: '', now: 1 })).toThrow();
    expect(() => zapRequestTemplate({ address: ADDRESS, host: host.pk, sats: 21, relays: [], comment: '', now: 1 })).toThrow();
  });

  it('names only plain public relays for the receipt: no private relay, path, query or credentials', () => {
    const t = zapRequestTemplate({ address: ADDRESS, host: host.pk, sats: 21, now: 1, comment: '', relays: [
      'wss://relay.private.example.org/inbox?token=secret', 'wss://192.168.1.20', 'wss://relay.lan', 'wss://u:p@nos.lol',
      'wss://nos.lol/', 'wss://relay.damus.io:4443', 'ws://plain.example.org', 'wss://nos.lol',
    ] });
    expect(t.tags[0]).toEqual(['relays', 'wss://nos.lol', 'wss://relay.damus.io:4443']);
    expect(() => zapRequestTemplate({ address: ADDRESS, host: host.pk, sats: 21, now: 1, comment: '', relays: ['wss://relay.home', 'wss://x.org/a?t=1'] })).toThrow(/public/);
    // The server refuses a request naming any other kind.
    const now = NOW_MS / 1000;
    for (const bad of ['wss://relay.example.org/inbox', 'wss://relay.example.org?t=1', 'wss://10.0.0.1', 'wss://u:p@relay.example.org']) {
      expect(() => checkZapRequest(zapRequest(100, { tags: [['relays', bad], ['amount', '100000'], ['p', host.pk], ['a', ADDRESS]] }), 100, now), bad).toThrow(/public relays/);
    }
  });

  it('the server takes only a signed one, for one stream and host, for the amount chosen, made now', () => {
    const now = NOW_MS / 1000;
    expect(checkZapRequest(zapRequest(100), 100, now).kind).toBe(9734);
    const refused = (e: unknown, sats = 100) => expect(() => checkZapRequest(e, sats, now)).toThrow(ZapRefused);
    refused(zapRequest(100), 500); // another amount
    refused({ ...zapRequest(100), content: 'changed' }); // signature
    refused(finalizeEvent({ kind: 1, created_at: now, tags: [], content: '' }, viewer.sk));
    refused(zapRequest(100, { at: now - 3600 }));
    refused(zapRequest(100, { tags: [['relays', ...RELAYS], ['amount', '100000'], ['p', host.pk], ['p', stranger.pk], ['a', ADDRESS]] }));
    refused(zapRequest(100, { tags: [['amount', '100000'], ['p', host.pk], ['a', ADDRESS]] })); // no relays
    refused(zapRequest(100, { tags: [['relays', 'https://relay.example.org'], ['amount', '100000'], ['p', host.pk], ['a', ADDRESS]] }));
    refused(null);
  });
});

describe('can this streamer receive zaps?', () => {
  it('yes: allowsNostr, a nostrPubkey, an https callback, metadata naming this address', async () => {
    const info = await zaps(lightning()).info(LUD16);
    expect(info).toEqual({ address: LUD16, nostrPubkey: lnServer.pk, minSats: 1, maxSats: 10_000 });
  });

  it('every other answer: "This streamer can’t receive zaps", never a plain payment instead', async () => {
    const cases: Record<string, unknown>[] = [
      { allowsNostr: undefined }, { allowsNostr: false }, { allowsNostr: 'true' },
      { nostrPubkey: undefined }, { nostrPubkey: 'npub1xyz' }, { nostrPubkey: 'A'.repeat(64) },
      { callback: 'http://pay.example.org/cb' }, { tag: 'withdrawRequest' }, { minSendable: 0 },
      { metadata: JSON.stringify([['text/identifier', 'someone@else.example.org']]) }, { metadata: JSON.stringify([['text/plain', 'no one']]) },
      { status: 'ERROR' },
    ];
    for (const params of cases) {
      await expect(zaps(lightning(params)).info(LUD16), JSON.stringify(params)).rejects.toThrow(CANT_ZAP);
    }
    await expect(zaps(lightning()).info('not an address')).rejects.toThrow(CANT_ZAP);
    await expect(zaps(lightning()).info('a@192.168.1.2')).rejects.toThrow(CANT_ZAP);
    await expect(new Zaps(async () => { throw new Error('down'); }, () => NOW_MS, synced).info(LUD16)).rejects.toThrow(CANT_ZAP);
  });
});

describe('the invoice', () => {
  it('asks with nostr= (the signed zap request, exactly) and amount, and checks the description hash is its SHA-256', async () => {
    const a = lightning();
    const request = zapRequest(500);
    const got = await zaps(a).invoice({ address: LUD16, sats: 500, zapRequest: request });
    const call = new URL(a.asked.at(-1)!);
    expect(call.searchParams.get('amount')).toBe('500000');
    expect(call.searchParams.get('nostr')).toBe(JSON.stringify(request));
    expect(got.sats).toBe(500);
    expect(got.nostrPubkey).toBe(lnServer.pk);
    expect(bolt11Msats(got.invoice)).toBe(500_000);
    expect(got.showForMs).toBeLessThanOrEqual(MAX_QR_MS);
    expect(got.expiresInMs).toBe(595_000);
  });

  it('refused: a description hash of anything else (the metadata, another request)', async () => {
    const other = zapRequest(100, { comment: 'something else' });
    for (const hash of [sha256(PARAMS.metadata), sha256(JSON.stringify(other)), undefined]) {
      const a = lightning({}, () => ({ pr: signedInvoice({ amount: '1u', timestamp: NOW_MS / 1000, expiry: 600, descriptionHash: hash }).invoice }));
      await expect(zaps(a).invoice({ address: LUD16, sats: 100, zapRequest: zapRequest(100) })).rejects.toThrow(/description hash/);
    }
  });

  it('refused: another amount, too little time left, dated in the future, unreadable, none', async () => {
    const request = zapRequest(100);
    const hash = sha256(JSON.stringify(request));
    const invoice = (o: Partial<Parameters<typeof signedInvoice>[0]>) => lightning({}, () => ({ pr: signedInvoice({ amount: '1u', timestamp: NOW_MS / 1000, expiry: 600, descriptionHash: hash, ...o }).invoice }));
    await expect(zaps(invoice({ amount: '2u' })).invoice({ address: LUD16, sats: 100, zapRequest: request })).rejects.toThrow(/amount does not match/);
    await expect(zaps(invoice({ timestamp: NOW_MS / 1000 - 590 })).invoice({ address: LUD16, sats: 100, zapRequest: request })).rejects.toThrow(/too little time/);
    await expect(zaps(invoice({ timestamp: NOW_MS / 1000 + 60 })).invoice({ address: LUD16, sats: 100, zapRequest: request })).rejects.toThrow(/future/);
    await expect(zaps(lightning({}, () => ({ pr: 'lnbc1notaninvoice' }))).invoice({ address: LUD16, sats: 100, zapRequest: request })).rejects.toThrow(ZapRefused);
    await expect(zaps(lightning({}, () => ({ status: 'ERROR', reason: 'no' }))).invoice({ address: LUD16, sats: 100, zapRequest: request })).rejects.toThrow(/no invoice/);
  });

  it('refused before anything is asked: a clock not set automatically, an address that can’t take zaps, an amount it won’t take', async () => {
    const a = lightning();
    await expect(zaps(a, { synced: async () => false }).invoice({ address: LUD16, sats: 100, zapRequest: zapRequest(100) })).rejects.toThrow(CLOCK_NOT_SET);
    expect(a.asked).toEqual([]);
    const plain = lightning({ allowsNostr: false });
    await expect(zaps(plain).invoice({ address: LUD16, sats: 100, zapRequest: zapRequest(100) })).rejects.toThrow(/doesn’t take zaps/);
    expect(plain.asked.some((u) => u.includes('callback'))).toBe(false);
    await expect(zaps(lightning({ maxSendable: 50_000 })).invoice({ address: LUD16, sats: 100, zapRequest: zapRequest(100) })).rejects.toThrow(/takes 1 to 50 sats/);
    await expect(zaps(lightning()).invoice({ address: LUD16, sats: 0, zapRequest: zapRequest(100) })).rejects.toThrow(/whole number/);
  });
});

describe('zap receipts (kind 9735)', () => {
  const request = zapRequest(100, { comment: 'Love it' });
  const invoice = signedInvoice({ amount: '1u', timestamp: NOW_MS / 1000, expiry: 600, descriptionHash: sha256(JSON.stringify(request)) }).invoice;
  const receipt = (o: { by?: typeof viewer; bolt11?: string; description?: string; p?: string } = {}) => finalizeEvent({
    kind: 9735, created_at: NOW_MS / 1000 + 3, content: '',
    tags: [['p', o.p ?? host.pk], ['a', ADDRESS], ['bolt11', o.bolt11 ?? invoice], ['description', o.description ?? JSON.stringify(request)]],
  }, (o.by ?? lnServer).sk);
  const check = { address: ADDRESS, host: host.pk, nostrPubkey: lnServer.pk, verify: signedEvent };

  it('one that holds up: who zapped, how much (from the invoice), their comment', () => {
    expect(parseZapReceipt(receipt(), check)).toMatchObject({ sender: viewer.pk, sats: 100, comment: 'Love it', invoice });
    // Watching for our own zap: matched by its invoice, exactly.
    expect(parseZapReceipt(receipt(), { ...check, invoice })).not.toBeNull();
  });

  it('refused: signed by any key but the address’s, for another invoice, stream or host, or not as signed', () => {
    expect(parseZapReceipt(receipt({ by: stranger }), check)).toBeNull();
    expect(parseZapReceipt(receipt(), { ...check, invoice: signedInvoice({ amount: '1u', timestamp: NOW_MS / 1000 }).invoice })).toBeNull();
    expect(parseZapReceipt(receipt(), { ...check, address: `30311:${service.pk}:other` })).toBeNull();
    expect(parseZapReceipt(receipt({ p: stranger.pk }), check)).toBeNull();
    expect(parseZapReceipt({ ...receipt(), content: 'changed' }, check)).toBeNull();
    // The zap request inside: its signature, its amount against the invoice's, its shape.
    expect(parseZapReceipt(receipt({ description: JSON.stringify({ ...request, content: 'forged' }) }), check)).toBeNull();
    expect(parseZapReceipt(receipt({ bolt11: signedInvoice({ amount: '5u', timestamp: NOW_MS / 1000 }).invoice }), check)).toBeNull();
    expect(parseZapReceipt(receipt({ description: '{not json' }), check)).toBeNull();
    expect(parseZapReceipt(receipt({ description: JSON.stringify(zapRequest(100, { tags: [['relays', ...RELAYS], ['amount', '100000'], ['p', host.pk], ['a', `30311:${service.pk}:other`]] })) }), check)).toBeNull();
  });

  it('the invoice must be made for exactly this description: another person’s request with our invoice is not our zap', () => {
    // The review's case: a provider-signed receipt with our real invoice, but someone else's signed
    // request (same host, stream and amount) as its description.
    const theirs = zapRequest(100, { comment: 'not from them', by: stranger });
    expect(parseZapReceipt(receipt({ description: JSON.stringify(theirs) }), check)).toBeNull();
    // The same request, written with other bytes (spacing): not what the invoice was made for.
    expect(parseZapReceipt(receipt({ description: JSON.stringify(request, null, 1) }), check)).toBeNull();
    // An invoice with no description hash, or a damaged one (checksum), or an unsigned-looking one.
    expect(parseZapReceipt(receipt({ bolt11: signedInvoice({ amount: '1u', timestamp: NOW_MS / 1000 }).invoice }), check)).toBeNull();
    const last = invoice.at(-1) === 'q' ? 'p' : 'q';
    expect(parseZapReceipt(receipt({ bolt11: invoice.slice(0, -1) + last }), check)).toBeNull();
    expect(parseZapReceipt(receipt({ bolt11: 'lnbc1u1notaninvoice' }), check)).toBeNull();
  });

  it('watching for our own zap: the description must be our request (its id), and the invoice ours', () => {
    expect(parseZapReceipt(receipt(), { ...check, invoice, requestId: request.id })).not.toBeNull();
    expect(parseZapReceipt(receipt(), { ...check, invoice, requestId: zapRequest(100).id })).toBeNull();
    // Someone else's zap of the same amount, a moment later: its own invoice and request; not ours.
    const theirs = zapRequest(100, { by: stranger });
    const theirInvoice = signedInvoice({ amount: '1u', timestamp: NOW_MS / 1000, descriptionHash: sha256(JSON.stringify(theirs)) }).invoice;
    const theirReceipt = receipt({ bolt11: theirInvoice, description: JSON.stringify(theirs) });
    expect(parseZapReceipt(theirReceipt, check)).toMatchObject({ sender: stranger.pk }); // a zap, for the chat
    expect(parseZapReceipt(theirReceipt, { ...check, invoice, requestId: request.id })).toBeNull();
  });

  it('reads the amount from the invoice', () => {
    expect(bolt11Msats(signedInvoice({ amount: '210n', timestamp: 1 }).invoice)).toBe(21_000);
    expect(bolt11Msats(signedInvoice({ amount: '10u', timestamp: 1 }).invoice)).toBe(1_000_000);
    expect(bolt11Msats(signedInvoice({ amount: '', timestamp: 1 }).invoice)).toBeNull();
    expect(bolt11Msats('nonsense')).toBeNull();
  });
});

describe('the zap routes', () => {
  const env = { port: 5178, relays: RELAYS };
  const hosts = () => ['127.0.0.1:5178'];
  async function call(api: ReturnType<typeof createApi>, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const text = body === undefined ? '' : JSON.stringify(body);
    const req = Object.assign(Readable.from(text ? [Buffer.from(text)] : []), {
      method, url: path, headers: { host: '127.0.0.1:5178', 'x-sofa-live': '1', 'content-type': 'application/json', ...headers },
    }) as unknown as IncomingMessage;
    let status = 0, out = '';
    const res = { statusCode: 0, setHeader() {}, end(b: string) { status = res.statusCode; out = b; } } as unknown as ServerResponse & { statusCode: number };
    await api(req, res);
    return { status, body: out ? JSON.parse(out) as Record<string, unknown> : null };
  }

  it('locked (this version): no zap routes at all', async () => {
    const api = createApi({ env, version: 't', allowedHosts: hosts });
    expect((await call(api, 'GET', `/api/zap/info?address=${LUD16}`)).status).toBe(404);
    expect((await call(api, 'POST', '/api/zap/invoice', { address: LUD16, sats: 100, zapRequest: zapRequest(100) })).status).toBe(405);
  });

  it('unlocked: info and invoice, still only for our own page', async () => {
    const api = createApi({ env, version: 't', allowedHosts: hosts, features: { zaps: true }, zaps: zaps(lightning()) });
    expect((await call(api, 'GET', `/api/zap/info?address=${LUD16}`)).body).toMatchObject({ nostrPubkey: lnServer.pk });
    const ok = await call(api, 'POST', '/api/zap/invoice', { address: LUD16, sats: 100, zapRequest: zapRequest(100) });
    expect(ok.status).toBe(200);
    expect(bolt11Msats(ok.body!.invoice as string)).toBe(100_000);
    expect((await call(api, 'POST', '/api/zap/invoice', { address: LUD16, sats: 500, zapRequest: zapRequest(100) })).status).toBe(422);
    expect((await call(api, 'GET', `/api/zap/info?address=nobody`)).body).toEqual({ error: CANT_ZAP });
    expect((await call(api, 'GET', '/api/zap/invoice')).status).toBe(405);
    expect((await call(api, 'POST', '/api/zap/invoice', { sats: 1 }, { 'x-sofa-live': '' })).status).toBe(403);
    expect((await call(api, 'POST', '/api/zap/invoice', { sats: 1 }, { origin: 'https://evil.example.org' })).status).toBe(403);
    expect((await call(api, 'POST', '/api/zap/invoice', { sats: 1 }, { 'content-type': 'text/plain' })).status).toBe(415);
    expect((await call(api, 'POST', '/api/zap/invoice', { pad: 'x'.repeat(40_000) })).status).toBe(413);
  });
});
