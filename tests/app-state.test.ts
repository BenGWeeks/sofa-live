/**
 * The app's state without its screens: the config failing closed, the profile caches and lookups,
 * what a failed or cut-short relay read does to Home, and the sound-only flag.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONFIG_FAILED, LiveApp, MAX_LOOKUPS, PROFILE_CACHE } from '../src/lib/app.svelte.ts';
import { ConfigError, parseConfig } from '../src/lib/api.ts';
import { FRESH_S, MAX_STREAMS } from '../src/lib/live/streams.ts';
import { ACCOUNT_KEY } from '../src/lib/nostr/account.ts';
import { signedEvent } from '../src/lib/nostr/reader.ts';
import { loadSettings, saveSettings, SETTINGS_KEY } from '../src/lib/settings.ts';
import { fakeFactory, FakeHls } from './fake-hls.ts';
import { FakeReader, liveEvent, NOW, person, profileEvent } from './fixtures.ts';

const host1 = person(), host2 = person(), me = person();

function memory(account?: string) {
  const m = new Map<string, string>(account ? [[ACCOUNT_KEY, JSON.stringify({ pubkey: account, pairedAt: 1 })]] : []);
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
}

const config = async () => ({ relays: ['wss://relay.example.org'], version: 't' });
let apps: LiveApp[] = [];
function make(reader: FakeReader, opts: { now?: () => number; account?: string; config?: () => Promise<{ relays: string[]; version: string }> } = {}): LiveApp {
  const a = new LiveApp({ reader, storage: memory(opts.account), now: opts.now ?? (() => NOW), config: opts.config ?? config, hls: fakeFactory, verify: signedEvent });
  apps.push(a);
  return a;
}
afterEach(() => { for (const a of apps) a.stop(); apps = []; FakeHls.made = []; });

describe('the config fails closed', () => {
  it('a failed config: no relay is contacted at all (not even for the signed-in key), and it says so', async () => {
    const reader = new FakeReader([liveEvent(host1)]);
    const a = make(reader, { account: me.pk, config: async () => { throw new Error('500'); } });
    await a.start();
    expect(a.configError).toBe(CONFIG_FAILED);
    expect(a.relays).toEqual([]);
    expect(reader.queries).toEqual([]);
    expect(reader.subscriptions).toEqual([]);
    // Asking for names or the account's data still contacts nobody.
    await a.wantProfiles([host1.pk]);
    await a.loadAccountData();
    expect(reader.queries).toEqual([]);
  });

  it('Retry reads the config again, and only then the relays', async () => {
    const reader = new FakeReader([liveEvent(host1)]);
    let ok = false;
    const a = make(reader, { config: async () => { if (!ok) throw new Error('down'); return { relays: ['wss://mine.example.org'], version: 't' }; } });
    await a.start();
    expect(reader.queries).toHaveLength(0);
    ok = true;
    await a.retry();
    expect(a.configError).toBe('');
    expect(a.relays).toEqual(['wss://mine.example.org']);
    expect(a.streams).toHaveLength(1);
  });

  it('a malformed config is refused, never patched up with built-in relays', () => {
    for (const bad of [null, {}, { relays: [] }, { relays: 'wss://a.example.org' }, { relays: ['ws://plain.example.org'] }, { relays: ['wss://ok.example.org', 'https://no.example.org'] }, { relays: Array.from({ length: 9 }, (_, i) => `wss://r${i}.example.org`) }]) {
      expect(() => parseConfig(bad), JSON.stringify(bad)).toThrow(ConfigError);
    }
    expect(parseConfig({ relays: ['wss://a.example.org'], version: '1' })).toEqual({ relays: ['wss://a.example.org'], version: '1' });
  });
});

describe('profiles: bounded caches, bounded lookups', () => {
  it(`remembers at most ${PROFILE_CACHE} keys and profiles, the least recently wanted going first`, async () => {
    const people = Array.from({ length: PROFILE_CACHE + 20 }, () => person());
    const reader = new FakeReader(people.map((p, i) => profileEvent(p, { name: `P${i}` })));
    const a = make(reader);
    await a.loadConfig();
    await a.wantProfiles(people.slice(0, 300).map((p) => p.pk));
    // Wanted again: now among the most recent.
    await a.wantProfiles([people[0]!.pk]);
    await a.wantProfiles(people.slice(300).map((p) => p.pk));
    expect(a.profiles.size).toBe(PROFILE_CACHE);
    expect(a.profiles.has(people[0]!.pk)).toBe(true);
    expect(a.profiles.has(people[1]!.pk)).toBe(false);
    expect(a.profiles.get(people.at(-1)!.pk)?.name).toBe(`P${people.length - 1}`);
    // An evicted key may be asked about again; one still remembered is not.
    const asked = reader.queries.length;
    await a.wantProfiles([people[0]!.pk]);
    expect(reader.queries.length).toBe(asked);
    await a.wantProfiles([people[1]!.pk]);
    expect(reader.queries.length).toBe(asked + 1);
  });

  it(`at most ${MAX_LOOKUPS} lookups at once; the rest wait their turn`, async () => {
    const reader = new FakeReader([]);
    const a = make(reader);
    await a.loadConfig();
    reader.hold = true;
    const done = [1, 2, 3, 4, 5].map(() => a.wantProfiles([person().pk]));
    expect(reader.held).toHaveLength(MAX_LOOKUPS);
    expect(a.lookups).toEqual({ waiting: 3, running: 2 });
    reader.held[0]!.release();
    await vi.waitFor(() => expect(reader.held).toHaveLength(3));
    expect(a.lookups.running).toBe(2);
    for (let i = 0; i < 5; i++) { reader.held.forEach((h) => h.release()); await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); }
    await Promise.all(done);
    expect(reader.held).toHaveLength(5);
    expect(a.lookups).toEqual({ waiting: 0, running: 0 });
  });

  it('the chat closing stops its lookups: waiting ones dropped, one under way aborted', async () => {
    const reader = new FakeReader([]);
    const a = make(reader);
    await a.loadConfig();
    reader.hold = true;
    const other = a.wantProfiles([person().pk]);
    const chat = new AbortController();
    const chatters = [person(), person(), person()];
    const done = chatters.map((p) => a.wantProfiles([p.pk], chat.signal));
    expect(reader.held).toHaveLength(2);
    chat.abort();
    await Promise.all(done);
    expect(reader.held[1]!.aborted).toBe(true);
    expect(reader.held[0]!.aborted).toBe(false);
    // The two that were waiting were never asked.
    expect(reader.held).toHaveLength(2);
    expect(a.lookups.waiting).toBe(0);
    reader.held[0]!.release();
    await other;
    // Stopped keys may be asked about again later.
    reader.hold = false;
    const before = reader.queries.length;
    await a.wantProfiles([chatters[2]!.pk]);
    expect(reader.queries.length).toBe(before + 1);
  });
});

describe('when relays fail', () => {
  it('a cut-short read keeps what was shown (still fresh), adds what came, and says some relays didn’t answer', async () => {
    let now = NOW;
    const a1 = liveEvent(host1, { d: 'a', at: NOW - 60, streaming: 'https://tv.example.org/a.m3u8' });
    const reader = new FakeReader([a1]);
    const a = make(reader, { now: () => now });
    await a.start();
    expect(a.streams).toHaveLength(1);
    expect(a.confirmed).toBe(true);
    // Cut short: only a new stream arrived; the old one is not dropped for not being sent.
    reader.complete = false;
    reader.events = [liveEvent(host2, { d: 'b', at: NOW, streaming: 'https://tv.example.org/b.m3u8' })];
    await a.refresh();
    expect(a.partial).toBe(true);
    expect(a.streams.map((s) => s.pubkey).sort()).toEqual([host1.pk, host2.pk].sort());
    // Later, still cut short: the old one is no longer fresh by the clock, so it goes.
    now = NOW + FRESH_S - 30;
    reader.events = [];
    await a.refresh();
    expect(a.streams.map((s) => s.pubkey)).toEqual([host2.pk]);
  });

  it('the newest announcement for an address wins: an older copy, in any later read, can’t bring back one marked for adults or ended', async () => {
    for (const newer of [
      liveEvent(host1, { d: 'a', at: NOW - 30, topics: ['nsfw'], streaming: 'https://tv.example.org/a.m3u8' }), // marked for adults since
      liveEvent(host1, { d: 'a', at: NOW - 30, status: 'ended', streaming: 'https://tv.example.org/a.m3u8' }), // ended since
    ]) {
      const older = liveEvent(host1, { d: 'a', at: NOW - 600, streaming: 'https://tv.example.org/a.m3u8' });
      const reader = new FakeReader([older]);
      const a = make(reader);
      await a.start();
      expect(a.streams.map((s) => s.pubkey)).toEqual([host1.pk]);
      // The newer announcement comes (in a cut-short read): the tile goes.
      reader.complete = false;
      reader.events = [newer];
      await a.refresh();
      expect(a.streams).toEqual([]);
      // Then an older, unmarked live copy, cut short or complete: still no tile.
      reader.events = [older];
      await a.refresh();
      expect(a.streams).toEqual([]);
      reader.complete = true;
      await a.refresh();
      expect(a.streams).toEqual([]);
      // And a failed read keeps it so.
      reader.fail = true;
      await a.refresh();
      expect(a.streams).toEqual([]);
    }
  });

  it('the reviewer’s five reads: a newer adult or ended one is remembered even when a complete read leaves the address out', async () => {
    for (const change of [{ topics: ['nsfw'] }, { status: 'ended' }]) {
      const older = liveEvent(host1, { d: 'a', at: NOW - 600, streaming: 'https://tv.example.org/a.m3u8' });
      const newer = liveEvent(host1, { d: 'a', at: NOW - 30, streaming: 'https://tv.example.org/a.m3u8', ...change });
      const reader = new FakeReader([older]);
      const a = make(reader);
      await a.start();
      expect(a.streams).toHaveLength(1); // 1. the older live one
      reader.events = [newer];
      await a.refresh();
      expect(a.streams).toHaveLength(0); // 2. the newer one hides it
      reader.events = [older];
      await a.refresh();
      expect(a.streams).toHaveLength(0); // 3. the older copy again: still hidden
      reader.complete = true;
      reader.events = [];
      await a.refresh();
      expect(a.streams).toHaveLength(0); // 4. a complete read without the address
      reader.events = [older];
      await a.refresh();
      expect(a.streams).toHaveLength(0); // 5. the older copy once more: still hidden
    }
  });

  it('a failed read drops what is no longer fresh', async () => {
    let now = NOW;
    const reader = new FakeReader([liveEvent(host1, { at: NOW - 60 })]);
    const a = make(reader, { now: () => now });
    await a.start();
    expect(a.streams).toHaveLength(1);
    reader.fail = true;
    await a.refresh();
    expect(a.streams).toHaveLength(1);
    expect(a.error).not.toBe('');
    now = NOW + FRESH_S + 30;
    await a.refresh();
    expect(a.streams).toEqual([]);
  });

  it('"nobody is live" only after a read a relay finished', async () => {
    const reader = new FakeReader([]);
    reader.complete = false;
    const a = make(reader);
    await a.start();
    expect(a.streams).toEqual([]);
    expect(a.confirmed).toBe(false);
    expect(a.partial).toBe(true);
    reader.complete = true;
    await a.refresh();
    expect(a.confirmed).toBe(true);
    expect(a.partial).toBe(false);
  });
});

describe('sound only', () => {
  it('found both ways, and forgotten when the stream’s playlist address changes', async () => {
    const reader = new FakeReader([liveEvent(host1, { streaming: 'https://tv.example.org/a.m3u8' })]);
    const a = make(reader);
    await a.start();
    const key = a.streams[0]!.key;
    const v = document.createElement('video');
    v.play = () => Promise.resolve();
    v.pause = () => undefined;
    v.load = () => undefined;
    a.player.attach(v);
    a.player.play('https://tv.example.org/a.m3u8');
    FakeHls.made.at(-1)!.emit('hlsManifestParsed', { levels: [{ audioCodec: 'mp4a.40.2' }] });
    expect(a.audioOnly.get(key)).toBe('https://tv.example.org/a.m3u8');
    expect(a.rows.map((r) => r.id)).toEqual(['live', 'radio']);
    // Pictures after all: out of Radio.
    Object.defineProperty(v, 'readyState', { value: 4, configurable: true });
    Object.defineProperty(v, 'videoWidth', { value: 1280, configurable: true });
    Object.defineProperty(v, 'videoHeight', { value: 720, configurable: true });
    v.dispatchEvent(new Event('resize'));
    expect(a.audioOnly.has(key)).toBe(false);
    expect(a.rows.map((r) => r.id)).toEqual(['live']);
    // Sound only again, then the stream moves to another playlist: no longer known.
    a.player.play('https://tv.example.org/a.m3u8');
    FakeHls.made.at(-1)!.emit('hlsManifestParsed', { levels: [{ audioCodec: 'mp4a.40.2' }] });
    expect(a.audioOnly.has(key)).toBe(true);
    reader.events = [liveEvent(host1, { streaming: 'https://tv.example.org/new.m3u8', at: NOW - 10 })];
    await a.refresh();
    expect(a.audioOnly.has(key)).toBe(false);
    expect(a.rows.map((r) => r.id)).toEqual(['live']);
    a.player.detach();
  });
});

describe('Settings → Hide adult streams', () => {
  it('on unless switched off here: a missing, unreadable or odd value means on', () => {
    const m = new Map<string, string>();
    const s = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
    expect(loadSettings(s)).toEqual({ hideAdult: true });
    for (const raw of ['{bad', 'null', '{"hideAdult":"no"}', '{"hideAdult":0}']) { m.set(SETTINGS_KEY, raw); expect(loadSettings(s).hideAdult, raw).toBe(true); }
    saveSettings(s, { hideAdult: false });
    expect(loadSettings(s)).toEqual({ hideAdult: false });
  });

  it('hidden streams don’t use up Home’s places: 80 busier adult streams and one family one show the family one', async () => {
    const busy = Array.from({ length: MAX_STREAMS }, (_, i) => liveEvent(person(), { d: `x${i}`, viewers: 1000 + i, topics: ['nsfw'], streaming: `https://tv.example.org/x${i}.m3u8` }));
    const family = liveEvent(host1, { d: 'f', viewers: 1, streaming: 'https://tv.example.org/f.m3u8' });
    const a = make(new FakeReader([...busy, family]));
    await a.start();
    expect(a.rows.flatMap((r) => r.streams).map((s) => s.pubkey)).toEqual([host1.pk]);
    // Shown again when the setting is switched off (then the cut is the 80 busiest, marked 18+).
    a.setHideAdult(false);
    expect(a.streams).toHaveLength(MAX_STREAMS);
    expect(a.streams.every((s) => s.adult)).toBe(true);
    a.setHideAdult(true);
    expect(a.streams.map((s) => s.pubkey)).toEqual([host1.pk]);
  });

  it('streams marked for adults are left out; switched off, they show, marked adult (the tile says 18+)', async () => {
    const reader = new FakeReader([
      liveEvent(host1, { d: 'a', viewers: 9, streaming: 'https://tv.example.org/a.m3u8' }),
      liveEvent(host2, { d: 'b', viewers: 5, topics: Array.from({ length: 30 }, (_, i) => `t${i}`).concat('nsfw'), streaming: 'https://tv.example.org/b.m3u8' }),
    ]);
    const a = make(reader);
    await a.start();
    expect(a.settings.hideAdult).toBe(true);
    expect(a.rows.flatMap((r) => r.streams).map((s) => s.pubkey)).toEqual([host1.pk]);
    expect(a.rowStreams('live').map((s) => s.pubkey)).toEqual([host1.pk]);
    a.setHideAdult(false);
    const shown = a.rows.find((r) => r.id === 'live')!.streams;
    expect(shown.map((s) => [s.pubkey, s.adult])).toEqual([[host1.pk, false], [host2.pk, true]]);
    // Kept on this TV: a new start remembers it.
    expect(JSON.parse(a.storage.getItem(SETTINGS_KEY)!)).toEqual({ hideAdult: false });
    a.setHideAdult(true);
    expect(a.rows.flatMap((r) => r.streams).map((s) => s.pubkey)).toEqual([host1.pk]);
  });
});
