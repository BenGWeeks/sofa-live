import { describe, expect, it } from 'vitest';
import { schnorr } from '@noble/curves/secp256k1.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { buildRows, collectLiveStreams, FRESH_S, hostProofValid, isFresh, isRadio, LONG_RUNNING_FRESH_S, markedAdult, newestByAddress, parseLiveEvent, radioTagged, streamUrlOf, topicTags, viewersLabel, fallbackGradient, streamsOf, updateLatest, MAX_KNOWN } from '../src/lib/live/streams.ts';
import { signedEvent } from '../src/lib/nostr/reader.ts';
import { forged, liveEvent, NOW, person, type Person } from './fixtures.ts';

/** NIP-53's host proof: the host's signature over the SHA-256 of the stream's address. */
const proof = (host: Person, address: string) => bytesToHex(schnorr.sign(sha256(new TextEncoder().encode(address)), host.sk));

const alice = person(), bob = person(), service = person();
const collect = (events: Parameters<typeof collectLiveStreams>[0]) => collectLiveStreams(events, NOW, signedEvent);

describe('reading a live event (kind 30311)', () => {
  it('takes what a tile shows: title, picture, host, viewers, topics, stream', () => {
    const s = parseLiveEvent(liveEvent(service, { title: 'Cowboy Coffee Radio', image: 'https://image.nostr.build/a.jpg', viewers: 5, topics: ['music', 'radio'], extra: [['p', alice.pk, '', 'Host', proof(alice, `30311:${service.pk}:stream-1`)]] }), NOW)!;
    expect(s).toMatchObject({ title: 'Cowboy Coffee Radio', image: 'https://image.nostr.build/a.jpg', viewers: 5, topics: ['music', 'radio'], host: alice.pk, pubkey: service.pk });
    expect(s.key).toBe(`${service.pk}:stream-1`);
    expect(s.address).toBe(`30311:${service.pk}:stream-1`);
  });

  it('the host is the p tag with the Host role, in any case; else the author', () => {
    const hosted = proof(alice, `30311:${service.pk}:stream-1`);
    expect(parseLiveEvent(liveEvent(service, { extra: [['p', alice.pk, '', 'host', hosted]] }), NOW)!.host).toBe(alice.pk);
    // Named, but never agreed (no proof): the author is shown instead.
    expect(parseLiveEvent(liveEvent(service, { extra: [['p', alice.pk, '', 'host']] }), NOW)!.host).toBe(service.pk);
    expect(parseLiveEvent(liveEvent(service, { extra: [['p', alice.pk, '', 'Speaker']] }), NOW)!.host).toBe(service.pk);
    expect(parseLiveEvent(liveEvent(service, { extra: [['p', 'not-a-key', '', 'Host']] }), NOW)!.host).toBe(service.pk);
  });

  it('only status=live', () => {
    expect(parseLiveEvent(liveEvent(alice, { status: 'ended' }), NOW)).toBeNull();
    expect(parseLiveEvent(liveEvent(alice, { status: 'planned' }), NOW)).toBeNull();
    expect(parseLiveEvent(liveEvent(alice, { status: 'live' }), NOW)).not.toBeNull();
  });

  it('needs a d tag, and the right kind', () => {
    const e = liveEvent(alice);
    expect(parseLiveEvent({ ...e, tags: e.tags.filter((t) => t[0] !== 'd') }, NOW)).toBeNull();
    expect(parseLiveEvent({ ...e, kind: 30312 }, NOW)).toBeNull();
  });

  it('titles are plain, one line and short; a missing title still shows something', () => {
    const s = parseLiveEvent(liveEvent(alice, { title: 'Hi‮there\n<b>bold</b>\u0007 ' + 'x'.repeat(300) }), NOW)!;
    expect(s.title).not.toMatch(/[‮\n\u0007]/);
    expect(s.title).toContain('<b>bold</b>'); // shown as text, never as HTML
    expect([...s.title].length).toBeLessThanOrEqual(90);
    expect(parseLiveEvent(liveEvent(alice, { title: '' }), NOW)!.title).toBe('Live now');
  });
});

describe('freshness', () => {
  it('updated in the last 2 hours: live', () => {
    expect(isFresh(NOW - 60, null, NOW)).toBe(true);
    expect(isFresh(NOW - FRESH_S, null, NOW)).toBe(true);
    expect(isFresh(NOW - FRESH_S - 1, null, NOW)).toBe(false);
  });

  it('not updated for over 2 hours: dropped, even with a recent start', () => {
    expect(parseLiveEvent(liveEvent(alice, { at: NOW - 3 * 3600, starts: NOW - 4 * 3600 }), NOW)).toBeNull();
  });

  it('a long-running 24/7 stream still being updated now and then stays', () => {
    const started = NOW - 7 * 24 * 3600;
    expect(parseLiveEvent(liveEvent(alice, { at: NOW - 10 * 3600, starts: started }), NOW)).not.toBeNull();
    // ...but not once it has stopped being updated.
    expect(parseLiveEvent(liveEvent(alice, { at: NOW - LONG_RUNNING_FRESH_S - 60, starts: started }), NOW)).toBeNull();
  });

  it('never from the future', () => {
    expect(parseLiveEvent(liveEvent(alice, { at: NOW + 3600 }), NOW)).toBeNull();
    expect(parseLiveEvent(liveEvent(alice, { at: NOW + 60 }), NOW)).not.toBeNull();
  });

  it('a starts that is not a number is ignored', () => {
    expect(parseLiveEvent(liveEvent(alice, { at: NOW - 10 * 3600, extra: [['starts', 'yesterday']] }), NOW)).toBeNull();
  });
});

describe('dedupe: one stream per pubkey + d tag, the newest', () => {
  it('keeps the newest of several updates', () => {
    const old = liveEvent(alice, { title: 'Old', at: NOW - 600, viewers: 1 });
    const newer = liveEvent(alice, { title: 'New', at: NOW - 60, viewers: 9 });
    const streams = collect([old, newer, old]);
    expect(streams).toHaveLength(1);
    expect(streams[0]!.title).toBe('New');
  });

  it('a newer "ended" replaces an older "live": the stream is gone', () => {
    expect(collect([liveEvent(alice, { at: NOW - 600 }), liveEvent(alice, { status: 'ended', at: NOW - 60 })])).toEqual([]);
  });

  it('a forged newer event does not hide or change a stream: its signature fails, and the older one counts', () => {
    const real = liveEvent(alice, { title: 'Real', at: NOW - 600 });
    const fake = forged(liveEvent(alice, { title: 'Real', at: NOW - 60 }), { tags: [['d', 'stream-1'], ['title', 'Fake'], ['status', 'ended'], ['streaming', 'https://evil.example.org/x.m3u8']] });
    const streams = collect([real, fake]);
    expect(streams.map((s) => s.title)).toEqual(['Real']);
  });

  it('nothing with a bad signature is shown at all', () => {
    expect(collect([forged(liveEvent(alice, { title: 'Signed' }), { content: 'changed' })])).toEqual([]);
    expect(newestByAddress([forged(liveEvent(alice), { sig: '0'.repeat(128) })], signedEvent)).toEqual([]);
  });

  it('the same d tag from different people is different streams', () => {
    expect(collect([liveEvent(alice, { d: 'x', streaming: 'https://a.example.org/a.m3u8' }), liveEvent(bob, { d: 'x', streaming: 'https://b.example.org/b.m3u8' })])).toHaveLength(2);
  });

  it('two addresses with the same playlist are two streams: which arrived first decides nothing', () => {
    const a = liveEvent(alice, { d: 'x', viewers: 5 }), b = liveEvent(bob, { d: 'y', viewers: 4 });
    for (const order of [[a, b], [b, a]]) {
      const streams = collect(order);
      expect(streams.map((s) => s.key)).toEqual([`${alice.pk}:x`, `${bob.pk}:y`]);
      expect(streams.map((s) => s.address)).toEqual([`30311:${alice.pk}:x`, `30311:${bob.pk}:y`]);
    }
  });

  it('a forged copy with the same id, arriving first, does not hide the real one', () => {
    const real = liveEvent(alice, { title: 'Real' });
    const bad = forged(real, { sig: 'f'.repeat(128) });
    expect(bad.id).toBe(real.id);
    expect(collect([bad, real]).map((s) => s.title)).toEqual(['Real']);
    expect(collect([bad, bad, real]).map((s) => s.title)).toEqual(['Real']);
    expect(collect([bad])).toEqual([]);
  });

  it('sorts by viewers, then most recently updated', () => {
    const streams = collect([
      liveEvent(alice, { d: 'a', viewers: 2, streaming: 'https://a.example.org/1.m3u8' }),
      liveEvent(bob, { d: 'b', viewers: 40, streaming: 'https://a.example.org/2.m3u8' }),
      liveEvent(service, { d: 'c', streaming: 'https://a.example.org/3.m3u8' }),
    ]);
    expect(streams.map((s) => s.viewers)).toEqual([40, 2, null]);
  });
});

describe('stream and picture addresses', () => {
  it('needs an https HLS playlist on a public host', () => {
    const url = (u: string | string[]) => streamUrlOf((Array.isArray(u) ? u : [u]).map((x) => ['streaming', x]));
    expect(url('https://api-uk.zap.stream/abc/hls/live.m3u8')).toBe('https://api-uk.zap.stream/abc/hls/live.m3u8');
    expect(url('https://radio.example.org:9443/nostr/live.M3U8?token=1')).toBe('https://radio.example.org:9443/nostr/live.M3U8?token=1');
    expect(url('http://video.example.org/live.m3u8')).toBe('');
    expect(url('https://video.example.org/live.mp4')).toBe('');
    expect(url('moq://api-uk.zap.stream/abc')).toBe('');
    expect(url('rtmp://video.example.org/live')).toBe('');
    expect(url('https://192.168.1.10/live.m3u8')).toBe('');
    expect(url('https://localhost/live.m3u8')).toBe('');
    expect(url('https://tv.local/live.m3u8')).toBe('');
    expect(url('https://user:pass@video.example.org/live.m3u8')).toBe('');
    expect(url('javascript:alert(1)//.m3u8')).toBe('');
    // The first usable one, whatever comes before it.
    expect(url(['moq://x.example.org/a', 'https://x.example.org/a.m3u8'])).toBe('https://x.example.org/a.m3u8');
  });

  it('an event with no playable stream is not shown', () => {
    expect(parseLiveEvent(liveEvent(alice, { streaming: ['moq://x.example.org/a', 'http://x.example.org/a.m3u8'] }), NOW)).toBeNull();
    expect(parseLiveEvent(liveEvent(alice, { streaming: [] }), NOW)).toBeNull();
  });

  it('pictures: public https only, else none (the gradient is shown)', () => {
    const img = (u: string) => parseLiveEvent(liveEvent(alice, { image: u }), NOW)!.image;
    expect(img('https://blossom.primal.net/abc.jpg')).toBe('https://blossom.primal.net/abc.jpg');
    expect(img('http://blossom.primal.net/abc.jpg')).toBe('');
    expect(img('data:image/svg+xml,<svg onload=alert(1)>')).toBe('');
    expect(img('https://10.0.0.1/a.png')).toBe('');
    expect(img('https://router.lan/a.png')).toBe('');
    expect(img('https://' + 'a'.repeat(3000) + '.com/x.png')).toBe('');
  });

  it('the fallback gradient is the same for the same stream', () => {
    expect(fallbackGradient('a:b')).toBe(fallbackGradient('a:b'));
    expect(fallbackGradient('a:b')).toMatch(/^linear-gradient\(/);
  });
});

describe('topic tags', () => {
  it('lower case, no repeats, without zap.stream category prefixes', () => {
    const t = (...v: string[]) => topicTags(v.map((x) => ['t', x]));
    expect(t('Music', 'music', 'internal:music', 'igdb:internal:gaming', 'Rock')).toEqual(['music', 'gaming', 'rock']);
  });

  it('leaves out anything that is not a short word', () => {
    const t = (...v: string[]) => topicTags(v.map((x) => ['t', x]));
    expect(t('igdb:1234', 'two words', '<script>', 'x'.repeat(40), '', 'christmas-music', '#bitcoin', 'Musik')).toEqual(['christmas-music', 'bitcoin', 'musik']);
  });

  it('at most 12 kept', () => {
    expect(topicTags(Array.from({ length: 30 }, (_, i) => ['t', `tag${i}`]))).toHaveLength(12);
  });

  it('streams marked for adults are left out: content-warning, an adult tag, or 🔞', () => {
    expect(markedAdult({ tags: [['content-warning', '']] })).toBe(true);
    expect(markedAdult({ tags: [['t', 'NSFW']] })).toBe(true);
    expect(markedAdult({ tags: [['title', 'No scruple gaming... 🔞']] })).toBe(true);
    expect(markedAdult({ tags: [['t', 'music']] })).toBe(false);
    expect(parseLiveEvent(liveEvent(alice, { topics: ['nsfw'] }), NOW)).toBeNull();
  });

  it('every topic tag counts for adults and radio, not only the 12 shown', () => {
    const many = Array.from({ length: 40 }, (_, i) => `tag${i}`);
    const adult = liveEvent(alice, { topics: [...many, 'nsfw'] });
    expect(topicTags(adult.tags)).not.toContain('nsfw');
    expect(markedAdult(adult)).toBe(true);
    expect(parseLiveEvent(adult, NOW)).toBeNull();
    // Even a marker that isn't a short word, written with a prefix.
    expect(markedAdult({ tags: [...many.map((t) => ['t', t]), ['t', 'internal:18+']] })).toBe(true);
    const radio = parseLiveEvent(liveEvent(alice, { topics: [...many, 'radio'] }), NOW)!;
    expect(radio.topics).not.toContain('radio');
    expect(radioTagged({ tags: [...many.map((t) => ['t', t]), ['t', 'radio']] })).toBe(true);
    expect(radio.radioTagged).toBe(true);
    expect(isRadio(radio, new Map())).toBe(true);
  });
});

describe('Home rows', () => {
  const streams = collect([
    liveEvent(alice, { d: 'a', viewers: 50, topics: ['gaming'], streaming: 'https://a.example.org/1.m3u8' }),
    liveEvent(service, { d: 'b', viewers: 10, topics: ['music', 'radio'], host: bob.pk, streaming: 'https://a.example.org/2.m3u8' }),
    liveEvent(bob, { d: 'c', viewers: 3, streaming: 'https://a.example.org/3.m3u8' }),
  ]);

  it('signed out: Live now and Radio (tagged music or radio)', () => {
    const rows = buildRows(streams);
    expect(rows.map((r) => r.id)).toEqual(['live', 'radio']);
    expect(rows[1]!.streams.map((s) => s.viewers)).toEqual([10]);
  });

  it('a stream found to be sound only joins Radio, only while its playlist is the one it was found on', () => {
    const c = streams[2]!;
    const rows = buildRows(streams, { audioOnly: new Map([[c.key, c.streamUrl]]) });
    expect(rows.find((r) => r.id === 'radio')!.streams.map((s) => s.viewers)).toEqual([10, 3]);
    // Found on another playlist address: not known to be sound only now.
    const moved = buildRows(streams, { audioOnly: new Map([[c.key, 'https://a.example.org/old.m3u8']]) });
    expect(moved.find((r) => r.id === 'radio')!.streams.map((s) => s.viewers)).toEqual([10]);
  });

  it('signed in: streams by someone followed, or hosted by them with a proof, come first', () => {
    const address = `30311:${service.pk}:p`;
    const unproven = collect([liveEvent(service, { d: 'p', viewers: 7, host: bob.pk, streaming: 'https://a.example.org/4.m3u8' })]);
    // The proof goes in the Host p tag's fifth field.
    const withProof = liveEvent(service, { d: 'p', viewers: 7, streaming: 'https://a.example.org/4.m3u8', extra: [['p', bob.pk, '', 'Host', proof(bob, address)]] });
    expect(unproven[0]!.hostProven).toBe(false);
    const all = [...streams, ...collect([withProof])];
    expect(all.at(-1)!.hostProven).toBe(true);
    const rows = buildRows(all, { follows: new Set([bob.pk]) });
    expect(rows.map((r) => r.id)).toEqual(['following', 'live', 'radio']);
    expect(rows[0]!.title).toBe('From people you follow');
    // Bob's own "c", and "p" which he proved he hosts; not "b", which only names him.
    expect(rows[0]!.streams.map((s) => s.viewers)).toEqual([3, 7]);
    expect(rows[1]!.streams.map((s) => s.viewers)).toEqual([3, 7, 50, 10]);
  });

  it('a named host without a proof (or a bad one) is not "someone you follow"; the stream stays in Live now', () => {
    const address = `30311:${service.pk}:q`;
    const claims = [
      liveEvent(service, { d: 'q', host: bob.pk }),
      liveEvent(service, { d: 'q', extra: [['p', bob.pk, '', 'Host', proof(alice, address)]] }),
      liveEvent(service, { d: 'q', extra: [['p', bob.pk, '', 'Host', proof(bob, `30311:${service.pk}:other`)]] }),
      liveEvent(service, { d: 'q', extra: [['p', bob.pk, '', 'Host', 'zz']] }),
    ];
    for (const claim of claims) {
      const s = collect([claim]);
      expect(s[0]!.host).toBe(service.pk); // never shown as Bob's
      expect(s[0]!.hostProven).toBe(false);
      expect(buildRows(s, { follows: new Set([bob.pk]) }).map((r) => r.id)).toEqual(['live']);
    }
    expect(hostProofValid(bob.pk, address, proof(bob, address))).toBe(true);
  });

  it('no "From people you follow" row when nobody followed is live, or when signed out', () => {
    expect(buildRows(streams, { follows: new Set([person().pk]) }).map((r) => r.id)).toEqual(['live', 'radio']);
    expect(buildRows(streams, { follows: null }).map((r) => r.id)).toEqual(['live', 'radio']);
    expect(buildRows([])).toEqual([]);
  });

  it('viewer counts read well', () => {
    expect(viewersLabel(3)).toBe('3 watching');
    expect(viewersLabel(1250)).toBe('1.3k watching');
    expect(viewersLabel(12_000)).toBe('12k watching');
    expect(viewersLabel(null)).toBe('');
  });
});

describe('review of da9f297: copies and hosts', () => {
  it('a damaged body under a good id and signature can’t stand in for the intact copy', () => {
    const good = liveEvent(alice, { d: 'x', title: 'Real' });
    const damaged = { ...good, tags: good.tags.map((t) => (t[0] === 'title' ? ['title', 'Changed'] : t)) };
    // The damaged one comes first: it fails, but is not remembered as "this id and signature fail".
    expect(collectLiveStreams([damaged, good], NOW, signedEvent).map((s) => s.title)).toEqual(['Real']);
    expect(collectLiveStreams([good, damaged], NOW, signedEvent).map((s) => s.title)).toEqual(['Real']);
  });

  it('a host who never agreed is not shown as the host: the author is', () => {
    const named = person();
    const [s] = collectLiveStreams([liveEvent(alice, { d: 'h', host: named.pk })], NOW, signedEvent);
    expect(s!.hostProven).toBe(false);
    expect(s!.host).toBe(alice.pk);
  });

  it('newest per address is kept from read to read, whatever its status', () => {
    const live = liveEvent(alice, { d: 'k', at: NOW - 600 });
    const ended = liveEvent(alice, { d: 'k', at: NOW - 60, status: 'ended' });
    let known = updateLatest(new Map(), [ended], signedEvent, { now: NOW, hideAdult: true });
    known = updateLatest(known, [live], signedEvent, { now: NOW, hideAdult: true });
    expect([...known.values()]).toEqual([ended]);
    known = updateLatest(known, [live], signedEvent, { now: NOW, hideAdult: true });
    expect([...known.values()]).toEqual([ended]);
    expect(streamsOf(known.values(), NOW)).toEqual([]);
    // A read without the address, complete or not, forgets nothing.
    expect(updateLatest(known, [], signedEvent, { now: NOW, hideAdult: true }).size).toBe(1);
    // Too old to be live: dropped.
    expect(updateLatest(known, [], signedEvent, { now: NOW + 3 * 86_400, hideAdult: true }).size).toBe(0);
  });
});

describe('review of d5ab9af: the kept announcements', () => {
  it('one dated further ahead than the clock allows never enters, so it can’t stand over correct ones (a broadcaster’s clock, corrected)', () => {
    const ahead = liveEvent(alice, { d: 'f', at: NOW + 86_400, title: 'Wrong clock' });
    let known = updateLatest(new Map(), [ahead], signedEvent, { now: NOW, hideAdult: true });
    expect(known.size).toBe(0);
    const fixed = liveEvent(alice, { d: 'f', at: NOW - 60, title: 'Clock fixed' });
    known = updateLatest(known, [ahead, fixed], signedEvent, { now: NOW, hideAdult: true });
    expect(streamsOf(known.values(), NOW).map((s) => s.title)).toEqual(['Clock fixed']);
    known = updateLatest(known, [ahead, liveEvent(alice, { d: 'f', at: NOW + 10, title: 'Later' })], signedEvent, { now: NOW + 20, hideAdult: true });
    expect(streamsOf(known.values(), NOW + 20).map((s) => s.title)).toEqual(['Later']);
    // Within the five minutes allowed: counts.
    expect(updateLatest(new Map(), [liveEvent(bob, { d: 'g', at: NOW + 200 })], signedEvent, { now: NOW, hideAdult: true }).size).toBe(1);
    expect(collectLiveStreams([ahead, fixed], NOW, signedEvent).map((s) => s.title)).toEqual(['Clock fixed']);
  });

  it('past MAX_KNOWN, ones that could be shown are kept before hidden ones (ended, marked for adults)', () => {
    const family = liveEvent(alice, { d: 'family', at: NOW - 600 });
    // Copies of two signed ones with other d tags (not re-signed: this check takes any, to stay quick).
    const ended = liveEvent(bob, { at: NOW - 60, status: 'ended' }), adult = liveEvent(bob, { at: NOW - 60, topics: ['nsfw'] });
    const hidden = Array.from({ length: MAX_KNOWN }, (_, i) => {
      const base = i % 2 ? ended : adult;
      return { ...base, id: i.toString(16).padStart(64, '0'), tags: base.tags.map((t) => (t[0] === 'd' ? ['d', `h${i}`] : t)) };
    });
    const known = updateLatest(new Map(), [family, ...hidden], () => true, { now: NOW, hideAdult: true });
    expect(known.size).toBe(MAX_KNOWN);
    expect(known.has(`${alice.pk}:family`)).toBe(true);
    expect(streamsOf(known.values(), NOW).map((s) => s.pubkey)).toEqual([alice.pk]);
  });
});

describe('review of a391ff7: the cap and age-out', () => {
  /** Copies of one signed announcement at other addresses (not re-signed: these checks take any, to stay quick). */
  const copies = (base: ReturnType<typeof liveEvent>, n: number, prefix: string) => Array.from({ length: n }, (_, i) => ({
    ...base, id: `${prefix}${i.toString(16)}`.padStart(64, '0'), tags: base.tags.map((t) => (t[0] === 'd' ? ['d', `${prefix}${i}`] : t)),
  }));
  const any = () => true;

  it('at the limit, a new announcement for a known address is never dropped for older ones, so an older LIVE copy can’t come back', () => {
    // Full: 2,000 addresses, among them Alice's stream, live; the others older and playable.
    const liveX = liveEvent(alice, { d: 'x', at: NOW - 600, title: 'Alice live' });
    const others = copies(liveEvent(bob, { at: NOW - 1200 }), MAX_KNOWN - 1, 'o');
    let known = updateLatest(new Map(), [liveX, ...others], any, { now: NOW, hideAdult: true });
    expect(known.size).toBe(MAX_KNOWN);
    // A read brings Alice's "ended" and some new addresses: past the limit.
    const endedX = liveEvent(alice, { d: 'x', at: NOW - 60, status: 'ended' });
    const fresh = copies(liveEvent(service, { at: NOW - 900 }), 5, 'n');
    known = updateLatest(known, [endedX, ...fresh], any, { now: NOW, hideAdult: true });
    expect(known.size).toBe(MAX_KNOWN);
    expect(known.get(`${alice.pk}:x`)).toEqual(endedX);
    // A relay behind the others sends the older LIVE copy again, read after read: never on Home.
    for (let i = 0; i < 3; i++) {
      known = updateLatest(known, [liveX, ...copies(liveEvent(service, { at: NOW - 900 }), 5, `m${i}`)], any, { now: NOW, hideAdult: true });
      expect(streamsOf(known.values(), NOW, { hideAdult: true }).some((s) => s.title === 'Alice live')).toBe(false);
    }
    // Every address kept holds its newest announcement (a whole address goes, never just its latest).
    for (const e of known.values()) expect(e.created_at).toBeGreaterThanOrEqual(NOW - 1200);
  });

  it('ranks with the TV’s setting: with Hide adult streams off, a playable adult stream outlives 2,000 newer ended ones', () => {
    const adult = liveEvent(alice, { d: 'adult', at: NOW - 600, topics: ['nsfw'] });
    const ended = copies(liveEvent(bob, { at: NOW - 60, status: 'ended' }), MAX_KNOWN, 'e');
    const shown = updateLatest(new Map(), [adult, ...ended], any, { now: NOW, hideAdult: false });
    expect(shown.has(`${alice.pk}:adult`)).toBe(true);
    expect(streamsOf(shown.values(), NOW, { hideAdult: false }).map((s) => s.pubkey)).toEqual([alice.pk]);
    // Hidden on this TV, it is not on Home, so it goes first (oldest).
    expect(updateLatest(new Map(), [adult, ...ended], any, { now: NOW, hideAdult: true }).has(`${alice.pk}:adult`)).toBe(false);
  });

  it('a stream that aged out stays out until a new announcement: 2 h, 2 h + 1 s, 12 h replay', () => {
    const T = NOW;
    const once = liveEvent(alice, { d: 'age', at: T, starts: T });
    let known = updateLatest(new Map(), [once], signedEvent, { now: T, hideAdult: true });
    const onHome = (at: number) => streamsOf(updateLatest(known, [], signedEvent, { now: at, hideAdult: true }).values(), at).length;
    expect(onHome(T)).toBe(1);
    expect(onHome(T + FRESH_S)).toBe(1);
    expect(onHome(T + FRESH_S + 1)).toBe(0);
    for (const later of [12 * 3600, 12 * 3600 + 1, 20 * 3600, LONG_RUNNING_FRESH_S]) expect(onHome(T + later)).toBe(0);
    // A new announcement 12 hours after its start says it is long-running: listed for 24 hours from then.
    const again = liveEvent(alice, { d: 'age', at: T + 12 * 3600, starts: T });
    known = updateLatest(known, [again], signedEvent, { now: T + 12 * 3600, hideAdult: true });
    expect(onHome(T + 12 * 3600)).toBe(1);
    expect(onHome(T + 12 * 3600 + 20 * 3600)).toBe(1);
    expect(onHome(T + 12 * 3600 + LONG_RUNNING_FRESH_S + 1)).toBe(0);
    // The rule itself: long-running only by the announcement's own dates.
    expect(isFresh(T, T, T + 12 * 3600)).toBe(false);
    expect(isFresh(T, T - 12 * 3600, T + 12 * 3600)).toBe(true);
  });
});

describe('thumb (zap.stream’s snapshot), a fallback for image', () => {
  it('is read like image: public https only', () => {
    const thumb = 'https://api-uk.zap.stream/abc/thumb.webp?n=1';
    const s = parseLiveEvent(liveEvent(alice, { image: 'https://blossom.nogood.studio/6d5b', extra: [['thumb', thumb]] }), NOW)!;
    expect(s.image).toBe('https://blossom.nogood.studio/6d5b');
    expect(s.thumb).toBe(thumb);
    expect(parseLiveEvent(liveEvent(alice, { extra: [['thumb', 'http://api-uk.zap.stream/t.webp']] }), NOW)!.thumb).toBe('');
    expect(parseLiveEvent(liveEvent(alice, { extra: [['thumb', 'https://192.168.1.2/t.webp']] }), NOW)!.thumb).toBe('');
    expect(parseLiveEvent(liveEvent(alice), NOW)!.thumb).toBe('');
  });
});
