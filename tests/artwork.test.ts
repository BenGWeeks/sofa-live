/**
 * A stream's picture: `image`, else `thumb` (missing, or it won't load), else the gradient with
 * the title. A picture that fails is never tried again; an update with another image or thumb
 * starts over. (The NoGood Radio case: its image host doesn't answer; zap.stream's thumb loads.)
 */
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LiveStream } from '../src/lib/live/streams.ts';
import Artwork, { LOAD_MS } from '../src/ui/parts/Artwork.svelte';
import { reactive } from './reactive.svelte.ts';

const IMAGE = 'https://blossom.nogood.studio/6d5b.webp';
const THUMB = 'https://api-uk.zap.stream/abc/thumb.webp?n=1';

const stream = (o: Partial<LiveStream> = {}): LiveStream => ({
  key: 'k', address: '30311:k:d', pubkey: 'p', host: 'p', hostProven: true, title: 'NoGood Radio', summary: '',
  image: IMAGE, thumb: THUMB, streamUrl: 'https://tv.example.org/a.m3u8', viewers: null, topics: [], radioTagged: true,
  starts: null, updatedAt: 0, adult: false, ...o,
});

let component: Record<string, unknown> | null = null;
afterEach(() => { if (component) unmount(component); component = null; document.body.innerHTML = ''; });

function show(s: LiveStream) {
  const props = reactive({ stream: s });
  component = mount(Artwork, { target: document.body, props });
  flushSync();
  return props;
}
const img = () => document.querySelector('img');
const shown = () => img()?.getAttribute('src') ?? null;
const fail = () => { img()!.dispatchEvent(new Event('error')); flushSync(); };
const placeholder = () => document.querySelector('.title')?.textContent ?? null;

describe('Artwork: image, then thumb, then the gradient', () => {
  it('shows the image first', () => {
    show(stream());
    expect(shown()).toBe(IMAGE);
  });

  it('the image won’t load (its host doesn’t answer): the thumb', () => {
    show(stream());
    fail();
    expect(shown()).toBe(THUMB);
  });

  it('no image at all: the thumb straight away', () => {
    show(stream({ image: '' }));
    expect(shown()).toBe(THUMB);
  });

  it('both fail: the gradient with the title, and nothing is tried again (no loop)', () => {
    show(stream());
    fail();
    fail();
    expect(img()).toBeNull();
    expect(placeholder()).toBe('NoGood Radio');
  });

  it('a late error from the image, after the thumb is shown, doesn’t count against the thumb', () => {
    show(stream());
    const first = img()!;
    fail();
    expect(shown()).toBe(THUMB);
    expect(img()).not.toBe(first);
    // The old element's error again (replayed, or late): it names the image, already failed.
    first.dispatchEvent(new Event('error'));
    flushSync();
    expect(shown()).toBe(THUMB);
  });

  it('the same picture as image and thumb: tried once', () => {
    show(stream({ thumb: IMAGE }));
    fail();
    expect(img()).toBeNull();
  });

  it('a stream update with a new image starts over: the new image is shown', () => {
    const props = show(stream());
    fail();
    fail();
    expect(img()).toBeNull();
    props.stream = stream({ image: 'https://image.example.org/new.jpg' });
    flushSync();
    expect(shown()).toBe('https://image.example.org/new.jpg');
  });

  it('a stream update with only a new thumb starts over too', () => {
    const props = show(stream());
    fail();
    fail();
    props.stream = stream({ thumb: 'https://api-uk.zap.stream/abc/thumb.webp?n=2' });
    flushSync();
    expect(shown()).toBe(IMAGE);
    fail();
    expect(shown()).toBe('https://api-uk.zap.stream/abc/thumb.webp?n=2');
  });

  it('no picture at all: the gradient', () => {
    show(stream({ image: '', thumb: '' }));
    expect(img()).toBeNull();
    expect(placeholder()).toBe('NoGood Radio');
  });
});

describe('Artwork: a picture whose host never answers', () => {
  const onScreen = { left: 10, top: 10, right: 110, bottom: 60, width: 100, height: 50, x: 10, y: 10 } as DOMRect;
  const offScreen = { left: 10, top: 5000, right: 110, bottom: 5050, width: 100, height: 50, x: 10, y: 5000 } as DOMRect;
  const real = Element.prototype.getBoundingClientRect;
  afterEach(() => { vi.useRealTimers(); Element.prototype.getBoundingClientRect = real; });

  it('on screen and not loaded after two checks: counts as failed, so the thumb shows', () => {
    vi.useFakeTimers();
    Element.prototype.getBoundingClientRect = () => onScreen;
    show(stream());
    vi.advanceTimersByTime(LOAD_MS);
    flushSync();
    expect(shown()).toBe(IMAGE); // just seen: one more interval
    vi.advanceTimersByTime(LOAD_MS);
    flushSync();
    expect(shown()).toBe(THUMB);
  });

  it('loaded in time: kept', () => {
    vi.useFakeTimers();
    Element.prototype.getBoundingClientRect = () => onScreen;
    show(stream());
    img()!.dispatchEvent(new Event('load'));
    vi.advanceTimersByTime(5 * LOAD_MS);
    flushSync();
    expect(shown()).toBe(IMAGE);
  });

  it('seen on screen once, then scrolled off before the second check: not failed', () => {
    vi.useFakeTimers();
    Element.prototype.getBoundingClientRect = () => onScreen;
    show(stream());
    vi.advanceTimersByTime(LOAD_MS);
    Element.prototype.getBoundingClientRect = () => offScreen;
    vi.advanceTimersByTime(LOAD_MS);
    flushSync();
    expect(shown()).toBe(IMAGE);
  });

  it('off screen (a lazy picture not asked for yet): never failed for that', () => {
    vi.useFakeTimers();
    Element.prototype.getBoundingClientRect = () => offScreen;
    show(stream());
    vi.advanceTimersByTime(10 * LOAD_MS);
    flushSync();
    expect(shown()).toBe(IMAGE);
  });
});
