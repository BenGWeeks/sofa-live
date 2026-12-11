/**
 * A stream's picture: `image`, else `thumb` (missing, or it won't load), else the gradient with
 * the title. A picture that fails is never tried again; an update with another image or thumb
 * starts over. (The NoGood Radio case: its image host doesn't answer; zap.stream's thumb loads.)
 */
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
/** The picture on show (not a slow one still loading out of sight). */
const img = () => document.querySelector<HTMLImageElement>('img:not(.waiting)');
const shown = () => img()?.getAttribute('src') ?? null;
const imgs = () => [...document.querySelectorAll<HTMLImageElement>('img')];
const imgOf = (url: string) => imgs().find((i) => i.getAttribute('src') === url) ?? null;
const fail = (el = img()) => { el!.dispatchEvent(new Event('error')); flushSync(); };
const load = (el = img()) => { el!.dispatchEvent(new Event('load')); flushSync(); };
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
    expect(imgs()).toEqual([]);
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
    expect(imgs()).toEqual([]);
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

  it('back to an earlier image and thumb: what failed before is forgotten, and tried again', () => {
    const props = show(stream());
    fail();
    fail();
    expect(placeholder()).toBe('NoGood Radio');
    props.stream = stream({ image: 'https://image.example.org/works.jpg' });
    flushSync();
    load();
    expect(shown()).toBe('https://image.example.org/works.jpg');
    props.stream = stream();
    flushSync();
    expect(shown()).toBe(IMAGE);
    expect(placeholder()).toBeNull();
  });

  it('no picture at all: the gradient', () => {
    show(stream({ image: '', thumb: '' }));
    expect(imgs()).toEqual([]);
    expect(placeholder()).toBe('NoGood Radio');
  });
});

describe('Artwork: a picture whose host never answers', () => {
  /** IntersectionObserver as the browser has it: the test says what is on screen (after clipping). */
  class FakeIO {
    static all: FakeIO[] = [];
    els = new Set<Element>();
    cb: (entries: { target: Element; isIntersecting: boolean; intersectionRatio: number }[]) => void;
    options: IntersectionObserverInit | undefined;
    constructor(cb: FakeIO['cb'], options?: IntersectionObserverInit) { this.cb = cb; this.options = options; FakeIO.all.push(this); }
    observe(el: Element) { this.els.add(el); }
    unobserve(el: Element) { this.els.delete(el); }
    disconnect() { this.els.clear(); }
    takeRecords() { return []; }
  }
  /** What the observer reports: in sight (some of it), out of sight, or just touching the edge (intersecting, no area). */
  const see = (el: Element | null, yes: boolean | 'edge' = true) => {
    const entry = yes === 'edge' ? { isIntersecting: true, intersectionRatio: 0 } : { isIntersecting: yes, intersectionRatio: yes ? 1 : 0 };
    for (const io of FakeIO.all) if (el && io.els.has(el)) io.cb([{ target: el, ...entry }]);
  };
  const wait = (n = 1) => { vi.advanceTimersByTime(n * LOAD_MS); flushSync(); };
  beforeEach(() => { vi.useFakeTimers(); FakeIO.all = []; vi.stubGlobal('IntersectionObserver', FakeIO); });
  const real = Element.prototype.getBoundingClientRect;
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); Element.prototype.getBoundingClientRect = real; });

  it('on screen and not loaded after two checks: steps aside, so the thumb shows', () => {
    show(stream());
    see(img());
    wait();
    expect(shown()).toBe(IMAGE); // just seen: one more interval
    wait();
    expect(shown()).toBe(THUMB);
  });

  it('a slow image keeps loading out of sight, and takes over from the thumb when it arrives', () => {
    show(stream());
    const first = img()!;
    see(first);
    wait(2);
    expect(shown()).toBe(THUMB);
    // The very same element, still there (still loading), only hidden.
    expect(imgOf(IMAGE)).toBe(first);
    expect(first.classList.contains('waiting')).toBe(true);
    load(first);
    expect(shown()).toBe(IMAGE);
    expect(img()).toBe(first);
    expect(imgOf(THUMB)).toBeNull();
  });

  it('a slow image that then gives an error is done with: the thumb stays', () => {
    show(stream());
    const first = img()!;
    see(first);
    wait(2);
    fail(first);
    expect(shown()).toBe(THUMB);
    expect(imgOf(IMAGE)).toBeNull();
  });

  it('both slow: the gradient, with both still loading out of sight; the first to arrive shows', () => {
    show(stream());
    see(img());
    wait(2);
    see(img());
    wait(2);
    expect(placeholder()).toBe('NoGood Radio');
    expect(imgs().map((i) => i.getAttribute('src'))).toEqual([IMAGE, THUMB]);
    load(imgOf(THUMB));
    expect(shown()).toBe(THUMB);
  });

  it('loaded in time: kept', () => {
    show(stream());
    see(img());
    load();
    wait(5);
    expect(shown()).toBe(IMAGE);
  });

  it('a removed element’s late load doesn’t count for the picture shown now: the thumb keeps its deadline', () => {
    show(stream());
    const first = img()!;
    fail(first);
    expect(shown()).toBe(THUMB);
    load(first); // the image's element, gone: its load is nobody's
    see(img());
    wait(2);
    expect(placeholder()).toBe('NoGood Radio');
  });

  it('the same picture on a fresh element (after an update) gets its own deadline, even if it loaded before', () => {
    const props = show(stream());
    see(img());
    load();
    props.stream = stream({ thumb: 'https://api-uk.zap.stream/abc/thumb.webp?n=2' });
    flushSync();
    const fresh = img()!;
    expect(fresh.getAttribute('src')).toBe(IMAGE);
    see(fresh);
    wait(2);
    expect(shown()).toBe('https://api-uk.zap.stream/abc/thumb.webp?n=2');
  });

  it('an element from before an update, loading late, doesn’t count for the fresh one: it still steps aside when slow', () => {
    const props = show(stream());
    const old = img()!;
    props.stream = stream({ thumb: 'https://api-uk.zap.stream/abc/thumb.webp?n=2' });
    flushSync();
    const fresh = img()!;
    expect(fresh).not.toBe(old);
    load(old); // the old element's load, late: it is off the page
    see(fresh);
    wait(2);
    expect(shown()).toBe('https://api-uk.zap.stream/abc/thumb.webp?n=2');
  });

  it('seen on screen once, then scrolled off before the second check: not slow', () => {
    show(stream());
    see(img());
    wait();
    see(img(), false);
    wait();
    expect(shown()).toBe(IMAGE);
  });

  it('clipped out of sight (a tile scrolled out of its shelf), however near the window: never slow', () => {
    // The window would say on screen; what counts is the observer, which knows the shelf clips it.
    Element.prototype.getBoundingClientRect = () => ({ left: 10, top: 10, right: 110, bottom: 60, width: 100, height: 50, x: 10, y: 10 }) as DOMRect;
    show(stream());
    see(img(), false);
    wait(10);
    expect(shown()).toBe(IMAGE);
  });

  it('only touching the edge of the view (intersecting, no area): not in sight; moving into view is, and the observer is set to say so', () => {
    show(stream());
    const el = img()!;
    // A threshold above 0: the observer reports again when it moves from the edge into view.
    const io = FakeIO.all.find((o) => o.els.has(el))!;
    const thresholds = [io.options?.threshold ?? 0].flat();
    expect(thresholds.some((t) => t > 0)).toBe(true);
    see(el, 'edge');
    wait(10);
    expect(shown()).toBe(IMAGE);
    see(el);
    wait(2);
    expect(shown()).toBe(THUMB);
  });

  it('off screen (a lazy picture not asked for yet): never slow for that', () => {
    show(stream());
    wait(10);
    expect(shown()).toBe(IMAGE);
  });
});
