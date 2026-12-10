import { describe, expect, it } from 'vitest';
import { buildRows, collectLiveStreams, FRESH_S, isFresh, LONG_RUNNING_FRESH_S, markedAdult, newestByAddress, parseLiveEvent, streamUrlOf, topicTags, viewersLabel, fallbackGradient } from '../src/lib/live/streams.ts';
import { signedEvent } from '../src/lib/nostr/reader.ts';
import { forged, liveEvent, NOW, person } from './fixtures.ts';

const alice = person(), bob = person(), service = person();
const collect = (events: Parameters<typeof collectLiveStreams>[0]) => collectLiveStreams(events, NOW, signedEvent);

describe('reading a live event (kind 30311)', () => {
  it('takes what a tile shows: title, picture, host, viewers, topics, stream', () => {
    const s = parseLiveEvent(liveEvent(service, { title: 'Cowboy Coffee Radio', image: 'https://image.nostr.build/a.jpg', viewers: 5, topics: ['music', 'radio'], host: alice.pk }), NOW)!;
    expect(s).toMatchObject({ title: 'Cowboy Coffee Radio', image: 'https://image.nostr.build/a.jpg', viewers: 5, topics: ['music', 'radio'], host: alice.pk, pubkey: service.pk });
    expect(s.key).toBe(`${service.pk}:stream-1`);
    expect(s.address).toBe(`30311:${service.pk}:stream-1`);
  });

  it('the host is the p tag with the Host role, in any case; else the author', () => {
    expect(parseLiveEvent(liveEvent(service, { extra: [['p', alice.pk, '', 'host']] }), NOW)!.host).toBe(alice.pk);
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

  it('the same stream address announced twice is shown once', () => {
    expect(collect([liveEvent(alice, { d: 'x' }), liveEvent(bob, { d: 'y' })])).toHaveLength(1);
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

  it('a stream found to be sound only joins Radio', () => {
    const rows = buildRows(streams, { audioOnly: new Set([streams[2]!.key]) });
    expect(rows.find((r) => r.id === 'radio')!.streams.map((s) => s.viewers)).toEqual([10, 3]);
  });

  it('signed in: streams whose host is followed come first, in their own row and in Live now', () => {
    const rows = buildRows(streams, { follows: new Set([bob.pk]) });
    expect(rows.map((r) => r.id)).toEqual(['following', 'live', 'radio']);
    expect(rows[0]!.title).toBe('From people you follow');
    // Bob hosts "b" (through the service's Host tag) and "c" (his own).
    expect(rows[0]!.streams.map((s) => s.viewers)).toEqual([10, 3]);
    expect(rows[1]!.streams.map((s) => s.viewers)).toEqual([10, 3, 50]);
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
