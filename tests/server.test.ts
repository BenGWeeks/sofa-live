// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApi, isOwnRequest } from '../server/api.ts';
import { loadEnv, parseDotEnv, parseRelays } from '../server/env.ts';
import { redact } from '../server/log.ts';
import { allowedHostsFor, CSP, handler, HOST, serve } from '../server/main.ts';
import { DEFAULT_RELAYS } from '../shared/api.ts';

const HOSTS = allowedHostsFor(5178);
const env = { port: 5178, relays: ['wss://relay.example.org'] };
const req = (headers: Record<string, string>, method = 'GET', url = '/api/config') => ({ headers, method, url }) as unknown as IncomingMessage;

function fakeRes() {
  const out = { status: 200, headers: {} as Record<string, string>, body: '' };
  const res = {
    set statusCode(v: number) { out.status = v; },
    get statusCode() { return out.status; },
    setHeader: (k: string, v: string) => { out.headers[k] = v; },
    end: (b?: string | Buffer) => { out.body = b ? b.toString() : ''; },
  } as unknown as ServerResponse;
  return { res, out };
}

const own = { host: '127.0.0.1:5178', 'x-sofa-live': '1' };

describe('who may call the API', () => {
  it('needs our host, our origin (if any) and our header', () => {
    expect(isOwnRequest(req(own), HOSTS)).toBe(true);
    expect(isOwnRequest(req({ ...own, origin: 'http://127.0.0.1:5178' }), HOSTS)).toBe(true);
    expect(isOwnRequest(req({ host: 'localhost:5178', origin: 'http://localhost:5178', 'x-sofa-live': '1' }), HOSTS)).toBe(true);
    expect(isOwnRequest(req({ host: '127.0.0.1:5178' }), HOSTS)).toBe(false);
    expect(isOwnRequest(req({ ...own, host: 'evil.example:5178' }), HOSTS)).toBe(false);
    expect(isOwnRequest(req({ ...own, host: '127.0.0.1:5177' }), HOSTS)).toBe(false);
    expect(isOwnRequest(req({ ...own, origin: 'https://evil.example' }), HOSTS)).toBe(false);
    expect(isOwnRequest(req({ ...own, origin: 'http://localhost:5178' }), HOSTS)).toBe(false);
    expect(isOwnRequest(req({ ...own, origin: 'https://127.0.0.1:5178' }), HOSTS)).toBe(false);
    expect(isOwnRequest(req({ ...own, origin: 'null' }), HOSTS)).toBe(false);
  });

  it('serves the relays to our own page', async () => {
    const api = createApi({ env, version: '0.1.0', allowedHosts: () => HOSTS });
    const { res, out } = fakeRes();
    expect(await api(req(own), res)).toBe(true);
    expect(out.status).toBe(200);
    expect(JSON.parse(out.body)).toEqual({ relays: ['wss://relay.example.org'], version: '0.1.0' });
    expect(out.headers['cache-control']).toBe('no-store');
  });

  it('refuses other sites, other hosts and other methods', async () => {
    const api = createApi({ env, version: 't', allowedHosts: () => HOSTS });
    for (const [headers, method, status] of [
      [{ ...own, origin: 'https://evil.example' }, 'GET', 403],
      [{ ...own, host: 'rebind.example:5178' }, 'GET', 403],
      [{ host: '127.0.0.1:5178' }, 'GET', 403],
      [own, 'POST', 405],
      [own, 'PUT', 405],
    ] as const) {
      const { res, out } = fakeRes();
      await api(req(headers, method), res);
      expect(out.status, `${method} ${JSON.stringify(headers)}`).toBe(status);
    }
    const { res, out } = fakeRes();
    await api(req(own, 'GET', '/api/anything'), res);
    expect(out.status).toBe(404);
    expect(await api(req(own, 'GET', '/index.html'), fakeRes().res)).toBe(false);
  });
});

describe('serving the page', () => {
  const dist = mkdtempSync(join(tmpdir(), 'sofa-live-dist-'));
  writeFileSync(join(dist, 'index.html'), '<!doctype html><title>Sofa Live</title>');
  mkdirSync(join(dist, 'assets'));
  writeFileSync(join(dist, 'assets', 'app.js'), 'console.log(1)');
  const serveFile = handler(env, 't', dist);
  const get = async (url: string, host = '127.0.0.1:5178', method = 'GET') => {
    const { res, out } = fakeRes();
    await serveFile(req({ host }, method, url), res);
    return out;
  };

  it('refuses any other Host (no DNS rebinding), for files too', async () => {
    expect((await get('/', 'attacker.example:5178')).status).toBe(403);
    expect((await get('/', '192.168.1.5:5178')).status).toBe(403);
    expect((await get('/')).status).toBe(200);
  });

  it('the page has a strict content security policy: https pictures and streams, wss relays, scripts only from here', async () => {
    const out = await get('/');
    expect(out.headers['content-security-policy']).toBe(CSP);
    expect(CSP).toContain("script-src 'self'");
    expect(CSP).toContain("connect-src 'self' https: wss:");
    expect(CSP).not.toMatch(/connect-src[^;]*\bhttp:/);
    expect(CSP).not.toMatch(/img-src[^;]*\*/);
    expect(out.headers['x-content-type-options']).toBe('nosniff');
    expect(out.headers['referrer-policy']).toBe('no-referrer');
  });

  it('never serves outside dist/', async () => {
    expect((await get('/../package.json')).body).not.toContain('sofa-live');
    expect((await get('/%2e%2e/%2e%2e/etc/passwd')).body).not.toContain('root:');
    expect((await get('/..%2f..%2fpackage.json')).body).not.toContain('sofa-live');
    expect((await get('/%E0%A4%A')).status).toBe(400);
  });

  it('assets and the single-page fallback', async () => {
    expect((await get('/assets/app.js')).headers['content-type']).toContain('javascript');
    expect((await get('/player/somewhere')).body).toContain('Sofa Live');
    expect((await get('/', '127.0.0.1:5178', 'DELETE')).status).toBe(405);
  });

  it('listens on 127.0.0.1 only', async () => {
    expect(HOST).toBe('127.0.0.1');
    const server = await serve({ port: 0, relays: [] }, 't', dist);
    try {
      const address = server.address();
      expect(typeof address === 'object' && address?.address).toBe('127.0.0.1');
    } finally { server.close(); }
  });
});

describe('settings', () => {
  it('default port 5178 and the four default relays', () => {
    const e = loadEnv('/nonexistent', {});
    expect(e.port).toBe(5178);
    expect(e.relays).toEqual(DEFAULT_RELAYS);
    expect(DEFAULT_RELAYS).toEqual(['wss://relay.damus.io', 'wss://nos.lol', 'wss://relay.primal.net', 'wss://relay.snort.social']);
  });

  it('relays: wss:// only, no credentials, no repeats, at most 8', () => {
    expect(parseRelays('wss://a.example.org, ws://b.example.org, https://c.example.org, wss://u:p@d.example.org, wss://a.example.org')).toEqual(['wss://a.example.org']);
    expect(parseRelays(Array.from({ length: 12 }, (_, i) => `wss://r${i}.example.org`).join(','))).toHaveLength(8);
    // Set, but nothing usable: refused, never swapped for the public relays.
    expect(() => parseRelays('ws://only-plain.example.org')).toThrow(/no usable relay/);
    // Not set at all: the public relays. Set but blank: refused too.
    expect(parseRelays(undefined)).toEqual(DEFAULT_RELAYS);
    expect(() => parseRelays('')).toThrow(/blank/);
    expect(() => parseRelays('  ')).toThrow(/blank/);
    expect(() => loadEnv('/nonexistent', { NOSTR_RELAYS: '' })).toThrow(/blank/);
  });

  it('.env: a blank NOSTR_RELAYS line is refused; a .env that can’t be read is an error, not an absence', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sofa-live-env-'));
    writeFileSync(join(dir, '.env'), 'NOSTR_RELAYS=\n');
    expect(() => loadEnv(dir, {})).toThrow(/blank/);
    writeFileSync(join(dir, '.env'), 'NOSTR_RELAYS=wss://private.example.org\n');
    expect(loadEnv(dir, {}).relays).toEqual(['wss://private.example.org']);
    // A directory where the file should be: can't be read (as unreadable permissions would be).
    const broken = mkdtempSync(join(tmpdir(), 'sofa-live-env-'));
    mkdirSync(join(broken, '.env'));
    expect(() => loadEnv(broken, {})).toThrow(/Can’t read .env|Can't read .env/);
  });

  it('.env lines, and a bad port falls back', () => {
    expect(parseDotEnv('# c\nPORT=6000\nNOSTR_RELAYS="wss://x.example.org"\nbad line')).toEqual({ PORT: '6000', NOSTR_RELAYS: 'wss://x.example.org' });
    expect(loadEnv('/nonexistent', { PORT: 'abc' }).port).toBe(5178);
    expect(loadEnv('/nonexistent', { PORT: '70000' }).port).toBe(5178);
  });

  it('the log never prints a pairing code or a key', () => {
    expect(redact('pairing nostrconnect://abc?secret=1 and nsec1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqq')).toBe('pairing [redacted] and [redacted]');
  });
});
