import { afterEach, describe, expect, it, vi } from 'vitest';
import { errorMessage, httpsOnlyLoader, LivePlayer, MESSAGES, START_TIMEOUT_MS } from '../src/lib/player/live-player.svelte.ts';
import { FakeHls, fakeFactory } from './fake-hls.ts';


function video(): HTMLVideoElement {
  const v = document.createElement('video');
  v.play = vi.fn(() => Promise.resolve());
  v.pause = vi.fn();
  v.load = vi.fn();
  return v;
}

afterEach(() => { FakeHls.made = []; vi.useRealTimers(); });

describe('the live player', () => {
  it('plays an https stream through hls.js', () => {
    const p = new LivePlayer(fakeFactory);
    p.attach(video());
    p.play('https://video.noderunnersradio.com/hls/stream.m3u8');
    expect(p.state).toBe('loading');
    expect(FakeHls.made[0]!.source).toBe('https://video.noderunnersradio.com/hls/stream.m3u8');
  });

  it('refuses a stream that is not public https, without loading it', () => {
    const p = new LivePlayer(fakeFactory);
    p.attach(video());
    for (const url of ['http://video.example.org/a.m3u8', 'https://192.168.1.2/a.m3u8', 'file:///etc/passwd']) {
      p.play(url);
      expect(p.state).toBe('error');
      expect(p.error).toBe(MESSAGES.refused);
    }
    expect(FakeHls.made).toHaveLength(0);
  });

  it('every playlist, segment and key goes through a loader that refuses anything but public https', () => {
    const loaded: string[] = [];
    class Base { stats = { aborted: false }; load(context: { url: string }) { loaded.push(context.url); } }
    const Loader = httpsOnlyLoader(Base as never);
    const errors: unknown[] = [];
    const callbacks = { onError: (e: unknown) => errors.push(e), onSuccess: () => {}, onTimeout: () => {} };
    const loader = new Loader({} as never);
    loader.load({ url: 'https://cdn.example.org/seg1.ts' } as never, {} as never, callbacks as never);
    loader.load({ url: 'http://cdn.example.org/seg2.ts' } as never, {} as never, callbacks as never);
    loader.load({ url: 'https://10.0.0.1/key' } as never, {} as never, callbacks as never);
    expect(loaded).toEqual(['https://cdn.example.org/seg1.ts']);
    expect(errors).toHaveLength(2);
    expect(errorMessage({ type: 'networkError', details: 'manifestLoadError', response: { text: 'refused' } })).toBe(MESSAGES.refused);
  });

  it('a sound-only playlist is radio from the start', () => {
    const heard: string[] = [];
    const p = new LivePlayer(fakeFactory, (url) => heard.push(url));
    p.attach(video());
    p.play('https://radio.example.org/live.m3u8');
    FakeHls.made[0]!.emit('hlsManifestParsed', { levels: [{ audioCodec: 'mp4a.40.2' }] });
    expect(p.audioOnly).toBe(true);
    expect(heard).toEqual(['https://radio.example.org/live.m3u8']);
  });

  it('fatal errors become plain messages; a media error is tried once more first', () => {
    const p = new LivePlayer(fakeFactory);
    p.attach(video());
    p.play('https://tv.example.org/live.m3u8');
    const hls = FakeHls.made[0]!;
    hls.emit('hlsError', { fatal: false, type: 'networkError', details: 'fragLoadError' });
    expect(p.state).toBe('loading');
    hls.emit('hlsError', { fatal: true, type: 'mediaError', details: 'bufferStalledError' });
    expect(hls.recovered).toBe(1);
    expect(p.state).toBe('loading');
    hls.emit('hlsError', { fatal: true, type: 'mediaError', details: 'bufferStalledError' });
    expect(p.state).toBe('error');
    expect(p.error).toBe(MESSAGES.media);
    expect(hls.destroyed).toBe(true);
    expect(errorMessage({ type: 'networkError', details: 'manifestLoadError' })).toBe(MESSAGES.unreachable);
    expect(errorMessage({ type: 'networkError', details: 'levelLoadTimeOut' })).toBe(MESSAGES.lost);
    expect(errorMessage({ type: 'otherError' })).toBe(MESSAGES.other);
  });

  it('Retry starts the same stream again', () => {
    const p = new LivePlayer(fakeFactory);
    p.attach(video());
    p.play('https://tv.example.org/live.m3u8');
    FakeHls.made[0]!.emit('hlsError', { fatal: true, type: 'networkError', details: 'manifestLoadError' });
    p.retry();
    expect(p.state).toBe('loading');
    expect(FakeHls.made[1]!.source).toBe('https://tv.example.org/live.m3u8');
  });

  it('a stream that never starts says so', () => {
    vi.useFakeTimers();
    const p = new LivePlayer(fakeFactory);
    p.attach(video());
    p.play('https://tv.example.org/live.m3u8');
    vi.advanceTimersByTime(START_TIMEOUT_MS + 1);
    expect(p.state).toBe('error');
    expect(p.error).toBe(MESSAGES.silent);
  });

  it('pause, then play again goes back to the live edge (no seeking otherwise)', () => {
    const v = video();
    const p = new LivePlayer(fakeFactory);
    p.attach(v);
    p.play('https://tv.example.org/live.m3u8');
    v.dispatchEvent(new Event('playing'));
    expect(p.state).toBe('playing');
    p.toggle();
    expect(p.state).toBe('paused');
    v.currentTime = 40;
    p.toggle();
    expect(v.currentTime).toBe(100);
    expect(v.play).toHaveBeenCalled();
  });
});
