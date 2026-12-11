// @vitest-environment node
/**
 * This version ships with chat posting and zaps locked off: the constants, what the signer is
 * asked for, what the app refuses, and the build scan (scripts/check-build.ts) on made-up builds.
 * (`npm run check` runs the same scan on the real build.)
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CHAT_POSTING, FOLLOWING, ZAPS } from '../shared/features.ts';
import * as unlocked from '../shared/features.unlocked.ts';
import { APP_MARKERS, FOLLOW_MARKERS, NEVER, POSTING_ONLY, scanBuild, ZAP_ONLY } from '../scripts/check-build.ts';
import { LiveApp, NotAllowed } from '../src/lib/app.svelte.ts';
import { ACCOUNT_KEY, PERMISSIONS } from '../src/lib/nostr/account.ts';
import { FakeReader } from './fixtures.ts';
import { fakeFactory } from './fake-hls.ts';

describe('locked in this version', () => {
  it('CHAT_POSTING and ZAPS are false, FOLLOWING is true; only the test build turns the first two on', () => {
    expect(CHAT_POSTING).toBe(false);
    expect(ZAPS).toBe(false);
    expect(FOLLOWING).toBe(true);
    expect({ CHAT_POSTING: unlocked.CHAT_POSTING, ZAPS: unlocked.ZAPS, FOLLOWING: unlocked.FOLLOWING }).toEqual({ CHAT_POSTING: true, ZAPS: true, FOLLOWING: true });
  });

  it('the signer is asked for the public key only (no standing permission even for follow lists)', () => {
    expect(PERMISSIONS).toEqual(['get_public_key']);
  });

  it('the app refuses to post to chat, whatever is asked', async () => {
    const m = new Map<string, string>();
    const a = new LiveApp({ reader: new FakeReader(), storage: { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) }, hls: fakeFactory,
      phone: async () => { throw new Error('the phone must never be asked'); }, publish: async () => { throw new Error('nothing may be sent'); } });
    await expect(a.postChat(`30311:${'a'.repeat(64)}:x`, 'hello', 'any')).rejects.toBeInstanceOf(NotAllowed);
  });
});

describe('signing in this version', () => {
  it('no chat message, zap request, follow list or other kind reaches the phone through sign(), not even with a session approved by a test build', async () => {
    const account = { pubkey: 'a'.repeat(64), pairedAt: 1, session: { clientSecret: 'c'.repeat(64), bunker: { pubkey: 'b'.repeat(64), relays: ['wss://relay.example.org'] } }, approvedAt: 5 };
    const m = new Map<string, string>([[ACCOUNT_KEY, JSON.stringify(account)]]);
    let asked = 0;
    const a = new LiveApp({ reader: new FakeReader(), storage: { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) }, hls: fakeFactory,
      config: async () => ({ relays: ['wss://relay.example.org'], version: 't' }),
      phone: async () => { asked++; throw new Error('the phone must never be asked'); }, publish: async () => { throw new Error('nothing may be sent'); } });
    await a.start();
    expect(a.approved).toBe(true);
    for (const kind of [1311, 9734, 3, 1, 0, 7, 10002]) {
      await expect(a.sign({ kind, created_at: 1, tags: [], content: '' }, a.pairing), String(kind)).rejects.toBeInstanceOf(NotAllowed);
    }
    expect(asked).toBe(0);
  });
});

describe('the build scan', () => {
  let dir = '';
  afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = ''; });
  const build = (files: Record<string, string>) => {
    dir = mkdtempSync(join(tmpdir(), 'sofa-live-scan-'));
    for (const [name, text] of Object.entries(files)) { mkdirSync(join(dir, name, '..'), { recursive: true }); writeFileSync(join(dir, name), text); }
    return dir;
  };
  const html = '<!doctype html><script type="module" src="/assets/index.js"></script><link rel="stylesheet" href="/assets/index.css">';
  const app = [...APP_MARKERS, ...FOLLOW_MARKERS].map((s) => `"${s}"`).join(';');
  const locked = { CHAT_POSTING: false, ZAPS: false, FOLLOWING: true };

  it('a locked build passes', () => {
    expect(scanBuild(build({ 'index.html': html, 'assets/index.js': app, 'assets/index.css': '' }), locked).problems).toEqual([]);
  });

  it('any posting or zap string, or a standing permission to sign follow lists, in any file of the build, fails it', () => {
    expect(NEVER).toContain('sign_event:3');
    for (const s of [...POSTING_ONLY, ...ZAP_ONLY, ...NEVER]) {
      for (const file of ['assets/index.js', 'assets/lazy-chunk.js', 'stray.json']) {
        const files: Record<string, string> = { 'index.html': html, 'assets/index.js': app, 'assets/index.css': '' };
        files[file] = (files[file] ?? '') + `;x("${s}")`;
        expect(scanBuild(build(files), locked).problems.join('\n'), `${s} in ${file}`).toContain(s);
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it('fails with the flags on, or with no app', () => {
    expect(scanBuild(build({ 'index.html': html, 'assets/index.js': app }), { CHAT_POSTING: true, ZAPS: false, FOLLOWING: true }).problems.join()).toContain('CHAT_POSTING must be false');
    rmSync(dir, { recursive: true, force: true });
    expect(scanBuild(build({ 'index.html': html, 'assets/index.js': app }), { CHAT_POSTING: false, ZAPS: true, FOLLOWING: true }).problems.join()).toContain('ZAPS must be false');
    rmSync(dir, { recursive: true, force: true });
    expect(scanBuild(build({ 'index.html': html, 'assets/index.js': app }), { CHAT_POSTING: false, ZAPS: false, FOLLOWING: false }).problems.join()).toContain('FOLLOWING must be true');
    rmSync(dir, { recursive: true, force: true });
    expect(scanBuild(build({ 'index.html': '<!-- <script type="module" src="/assets/index.js"></script> -->', 'assets/index.js': app }), locked).problems.join()).toContain('loads no app');
  });

  it('Follow on: a build without Follow’s code in the app fails, and Follow’s code is no posting or zap string', () => {
    for (const s of FOLLOW_MARKERS) {
      const without = [...APP_MARKERS, ...FOLLOW_MARKERS.filter((m) => m !== s)].map((m) => `"${m}"`).join(';');
      expect(scanBuild(build({ 'index.html': html, 'assets/index.js': without }), locked).problems.join(), s).toContain(`lacks Follow's "${s}"`);
      rmSync(dir, { recursive: true, force: true });
    }
    for (const s of FOLLOW_MARKERS) for (const banned of [...POSTING_ONLY, ...ZAP_ONLY]) expect(s.includes(banned)).toBe(false);
  });
});
