/**
 * A stream's picture: `image`, else `thumb` (missing, or it won't load), else the gradient with
 * the title. A picture that fails is never tried again while it stays; an update forgets only the
 * URLs it drops (a new one gets a fresh try, an unchanged one keeps its element and its state).
 * (The NoGood Radio case: its image host doesn't answer; zap.stream's thumb loads.)
 */
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveStream } from '../src/lib/live/streams.ts';
import Artwork, { DECODE_MS, SLOW_MS, knownBad } from '../src/ui/parts/Artwork.svelte';
import { reactive } from './reactive.svelte.ts';

const IMAGE = 'https://blossom.nogood.studio/6d5b.webp';
const THUMB = 'https://api-uk.zap.stream/abc/thumb.webp?n=1';
const THUMB2 = 'https://api-uk.zap.stream/abc/thumb.webp?n=2';

const stream = (o: Partial<LiveStream> = {}): LiveStream => ({
  key: 'k', address: '30311:k:d', pubkey: 'p', host: 'p', hostProven: true, title: 'NoGood Radio', summary: '',
  image: IMAGE, thumb: THUMB, streamUrl: 'https://tv.example.org/a.m3u8', viewers: null, topics: [], radioTagged: true,
  starts: null, updatedAt: 0, adult: false, ...o,
});

let component: Record<string, unknown> | null = null;
afterEach(() => { if (component) unmount(component); component = null; document.body.innerHTML = ''; knownBad.clear(); });

function show(s: LiveStream) {
  const props = reactive({ stream: s });
  component = mount(Artwork, { target: document.body, props });
  flushSync();
  return props;
}
function hide() { unmount(component!); component = null; flushSync(); }
/** The picture on show (not a slow one still loading out of sight, nor one kept underneath). */
const img = () => document.querySelector<HTMLImageElement>('img:not(.waiting):not(.under)');
const under = () => document.querySelector<HTMLImageElement>('img.under');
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

  it('the gradient is always painted underneath (no blank box while a picture loads); its title is hidden from screen readers', () => {
    show(stream());
    const art = document.querySelector<HTMLElement>('.art')!;
    expect(art.style.background).toContain('linear-gradient');
    fail();
    fail();
    expect(art.style.background).toContain('linear-gradient');
    expect(document.querySelector('.title')!.getAttribute('aria-hidden')).toBe('true');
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

  it('a stream update with a new image: the new image gets a fresh try, and is shown', () => {
    const props = show(stream());
    fail();
    fail();
    expect(img()).toBeNull();
    props.stream = stream({ image: 'https://image.example.org/new.jpg' });
    flushSync();
    expect(shown()).toBe('https://image.example.org/new.jpg');
  });

  it('a stream update with only a new thumb: the image keeps its failed mark; the old thumb stays underneath (no blink) until the new one loads', () => {
    const props = show(stream());
    fail();
    const old = img()!;
    load(old);
    props.stream = stream({ thumb: THUMB2 });
    flushSync();
    expect(shown()).toBe(THUMB2);
    expect(imgOf(IMAGE)).toBeNull();
    expect(under()).toBe(old);
    expect(placeholder()).toBeNull();
    load();
    expect(under()).toBeNull();
    expect(imgOf(THUMB)).toBeNull();
  });

  it('the old picture underneath goes when the new one fails', () => {
    const props = show(stream({ image: '' }));
    load();
    props.stream = stream({ image: '', thumb: THUMB2 });
    flushSync();
    expect(under()!.getAttribute('src')).toBe(THUMB);
    fail();
    expect(under()).toBeNull();
    expect(placeholder()).toBe('NoGood Radio');
  });

  it('the title shows while the picture is still loading, and goes once it has', () => {
    show(stream());
    expect(placeholder()).toBe('NoGood Radio');
    load();
    expect(placeholder()).toBeNull();
  });

  it('another stream (the Player’s Up and Down): the old cover goes at once, and the title shows while the new picture loads', () => {
    const props = show(stream());
    const old = img()!;
    load(old);
    props.stream = stream({ key: 'k2', title: 'Other Radio', image: 'https://image.example.org/b.jpg', thumb: '' });
    flushSync();
    expect(under()).toBeNull();
    expect(old.isConnected).toBe(false);
    expect(placeholder()).toBe('Other Radio');
  });

  it('back online: the retried image loads on top of the working thumb, which stays underneath until it has', () => {
    show(stream());
    fail();
    const thumb = img()!;
    load(thumb);
    window.dispatchEvent(new Event('online'));
    flushSync();
    expect(shown()).toBe(IMAGE);
    expect(under()).toBe(thumb);
    expect(placeholder()).toBeNull();
    load();
    expect(under()).toBeNull();
    expect(shown()).toBe(IMAGE);
  });

  it('back online while no Artwork is on screen: still nothing known bad when one is shown again', () => {
    show(stream());
    fail();
    expect(knownBad.has(IMAGE)).toBe(true);
    hide();
    window.dispatchEvent(new Event('online'));
    show(stream());
    expect(shown()).toBe(IMAGE);
  });

  it('back online: what failed gets another try, and nothing is known bad', () => {
    show(stream());
    fail();
    fail();
    expect(imgs()).toEqual([]);
    window.dispatchEvent(new Event('online'));
    flushSync();
    expect(shown()).toBe(IMAGE);
    expect(knownBad.urls.size).toBe(0);
  });

  it('only the thumb changes: the image keeps its very element (no blink)', () => {
    const props = show(stream());
    const first = img()!;
    load(first);
    props.stream = stream({ thumb: THUMB2 });
    flushSync();
    expect(img()).toBe(first);
    expect(shown()).toBe(IMAGE);
  });

  it('back to an earlier image and thumb: they get a fresh try, out of sight (they failed this session), and show if they arrive', () => {
    const props = show(stream());
    fail();
    fail();
    expect(placeholder()).toBe('NoGood Radio');
    props.stream = stream({ image: 'https://image.example.org/works.jpg', thumb: THUMB2 });
    flushSync();
    load();
    expect(shown()).toBe('https://image.example.org/works.jpg');
    props.stream = stream(); // both dropped, then back
    flushSync();
    // Both elements are back (a fresh try), loading hidden over the gradient.
    expect(imgs().map((i) => i.getAttribute('src'))).toEqual([IMAGE, THUMB]);
    expect(placeholder()).toBe('NoGood Radio');
    load(imgOf(IMAGE));
    expect(shown()).toBe(IMAGE);
    expect(placeholder()).toBeNull();
  });

  it('no picture at all: the gradient', () => {
    show(stream({ image: '', thumb: '' }));
    expect(imgs()).toEqual([]);
    expect(placeholder()).toBe('NoGood Radio');
  });

  it('known bad is bounded: past MAX, the oldest is forgotten; seen again, one counts as new', () => {
    for (let i = 0; i <= knownBad.MAX; i++) knownBad.add(`https://x.example.org/${i}.jpg`);
    expect(knownBad.urls.size).toBe(knownBad.MAX);
    expect(knownBad.has('https://x.example.org/0.jpg')).toBe(false);
    expect(knownBad.has(`https://x.example.org/${knownBad.MAX}.jpg`)).toBe(true);
    knownBad.add('https://x.example.org/1.jpg'); // the oldest, again: now the newest
    knownBad.add('https://x.example.org/new.jpg');
    expect(knownBad.has('https://x.example.org/1.jpg')).toBe(true);
    expect(knownBad.has('https://x.example.org/2.jpg')).toBe(false);
  });
});

describe('Artwork: a picture whose host never answers', () => {
  /** IntersectionObserver as the browser has it: the test says what is in sight (after clipping). */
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
  /**
   * What the observer reports: in sight (all of it), out of sight, just touching the edge
   * (intersecting, no area), or this much of it in sight.
   */
  const see = (el: Element | null, yes: boolean | 'edge' | number = true) => {
    const entry = yes === 'edge' ? { isIntersecting: true, intersectionRatio: 0 }
      : typeof yes === 'number' ? { isIntersecting: true, intersectionRatio: yes }
      : { isIntersecting: yes, intersectionRatio: yes ? 1 : 0 };
    for (const io of FakeIO.all) if (el && io.els.has(el)) io.cb([{ target: el, ...entry }]);
  };
  const watching = () => FakeIO.all.filter((io) => io.els.size > 0).length;
  const wait = (n = 1) => { vi.advanceTimersByTime(n * SLOW_MS); flushSync(); };
  const tick = (ms: number) => { vi.advanceTimersByTime(ms); flushSync(); };
  beforeEach(() => { vi.useFakeTimers(); FakeIO.all = []; vi.stubGlobal('IntersectionObserver', FakeIO); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('in sight SLOW_MS in a row with nothing of it: steps aside, so the thumb shows', () => {
    show(stream());
    see(img());
    tick(SLOW_MS - 1);
    expect(shown()).toBe(IMAGE);
    tick(1);
    expect(shown()).toBe(THUMB);
  });

  it('in sight 5 s, out, in again: the time starts again', () => {
    show(stream());
    see(img());
    tick(5000);
    see(img(), false);
    see(img());
    tick(5000);
    expect(shown()).toBe(IMAGE);
    tick(1000);
    expect(shown()).toBe(THUMB);
  });

  it('an exit and re-entry delivered together (batched): the time starts again', () => {
    show(stream());
    const el = img()!;
    see(el);
    tick(5000);
    for (const io of FakeIO.all) if (io.els.has(el)) {
      io.cb([{ target: el, isIntersecting: false, intersectionRatio: 0 }, { target: el, isIntersecting: true, intersectionRatio: 1 }]);
    }
    tick(5000);
    expect(shown()).toBe(IMAGE);
    tick(1000);
    expect(shown()).toBe(THUMB);
  });

  it('a delivery queued before it loaded, arriving after: counts for nothing (no timer)', () => {
    show(stream());
    const el = img()!;
    const io = FakeIO.all.find((o) => o.els.has(el))!;
    load(el);
    io.cb([{ target: el, isIntersecting: true, intersectionRatio: 1 }]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('at the deadline, a picture with a size (its host answered, the bytes are coming) doesn’t step aside', () => {
    show(stream());
    const el = img()!;
    Object.defineProperty(el, 'naturalWidth', { value: 640 });
    see(el);
    wait(3);
    expect(shown()).toBe(IMAGE);
    expect(watching()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('the new picture goes slow while the old one is underneath: the old one stays under the next', () => {
    const props = show(stream({ image: '' }));
    const old = img()!;
    load(old); // THUMB, on show
    props.stream = stream({ thumb: THUMB2 }); // IMAGE and THUMB2, neither loaded
    flushSync();
    expect(under()).toBe(old);
    see(img());
    wait(); // IMAGE goes slow: THUMB2 on top now
    expect(shown()).toBe(THUMB2);
    expect(under()).toBe(old);
    expect(placeholder()).toBeNull();
    load();
    expect(under()).toBeNull();
    expect(old.isConnected).toBe(false);
  });

  it('a picture once loaded, on a fresh element (after an update), gets a deadline again', () => {
    const props = show(stream({ image: '' }));
    load(); // the thumb
    props.stream = stream(); // an image comes: the thumb waits underneath
    flushSync();
    load(); // the image: the thumb's element goes
    expect(imgOf(THUMB)).toBeNull();
    props.stream = stream({ image: 'https://image.example.org/new.jpg' });
    flushSync();
    fail(); // the new image: back to the thumb, on a fresh element
    const fresh = imgOf(THUMB)!;
    expect(shown()).toBe(THUMB);
    see(fresh);
    wait();
    expect(placeholder()).toBe('NoGood Radio');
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

  it('loaded in time: kept, and no longer watched (no observer, no timer)', () => {
    show(stream());
    see(img());
    load();
    expect(watching()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    wait(5);
    expect(shown()).toBe(IMAGE);
  });

  it('marked slow: no longer watched (no observer, no timer) while it loads out of sight', () => {
    show(stream());
    const first = img()!;
    see(first);
    wait(2);
    expect(first.classList.contains('waiting')).toBe(true);
    expect(FakeIO.all.some((io) => io.els.has(first))).toBe(false);
    // Only the thumb, shown now, is watched; nothing is waiting to run until it is in sight.
    expect(watching()).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('out of sight, nothing runs: the deadline starts on coming into sight and stops on leaving', () => {
    show(stream());
    expect(vi.getTimerCount()).toBe(0);
    see(img());
    expect(vi.getTimerCount()).toBe(1);
    see(img(), false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('unmounted: its timer is cleared and its observer disconnected', () => {
    show(stream());
    see(img());
    expect(vi.getTimerCount()).toBe(1);
    hide();
    expect(vi.getTimerCount()).toBe(0);
    expect(watching()).toBe(0);
  });

  it('no IntersectionObserver: no deadline at all', () => {
    vi.stubGlobal('IntersectionObserver', undefined);
    show(stream());
    expect(vi.getTimerCount()).toBe(0);
    wait(10);
    expect(shown()).toBe(IMAGE);
  });

  it('already complete with a size when it mounts (from the cache): loaded at once, never watched', () => {
    const proto = HTMLImageElement.prototype;
    const complete = Object.getOwnPropertyDescriptor(proto, 'complete')!;
    const naturalWidth = Object.getOwnPropertyDescriptor(proto, 'naturalWidth')!;
    Object.defineProperty(proto, 'complete', { configurable: true, get: () => true });
    Object.defineProperty(proto, 'naturalWidth', { configurable: true, get: () => 640 });
    try {
      show(stream());
      expect(placeholder()).toBeNull();
      expect(watching()).toBe(0);
    } finally {
      Object.defineProperty(proto, 'complete', complete);
      Object.defineProperty(proto, 'naturalWidth', naturalWidth);
    }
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

  it('only the thumb changes: a slow image keeps its element and its slow mark (no new wait), and the new thumb shows', () => {
    const props = show(stream());
    const first = img()!;
    see(first);
    wait(2);
    expect(shown()).toBe(THUMB);
    props.stream = stream({ thumb: THUMB2 });
    flushSync();
    expect(shown()).toBe(THUMB2);
    expect(imgOf(IMAGE)).toBe(first);
    expect(first.classList.contains('waiting')).toBe(true);
  });

  it('only the thumb changes: a loaded image is never made slow by a new deadline', () => {
    const props = show(stream());
    see(img());
    load();
    props.stream = stream({ thumb: THUMB2 });
    flushSync();
    see(img());
    wait(10);
    expect(shown()).toBe(IMAGE);
  });

  it('an image dropped and back: the old element’s late load doesn’t count for the fresh one, which still steps aside when slow', () => {
    const props = show(stream());
    const old = img()!;
    props.stream = stream({ image: 'https://image.example.org/other.jpg' });
    flushSync();
    props.stream = stream();
    flushSync();
    const fresh = img()!;
    expect(fresh.getAttribute('src')).toBe(IMAGE);
    expect(fresh).not.toBe(old);
    load(old); // the old element's load, late: it is off the page
    see(fresh);
    wait(2);
    expect(shown()).toBe(THUMB);
  });

  it('shown again elsewhere (the Home tile, then the Player cover): a picture found slow doesn’t wait again', () => {
    show(stream());
    see(img());
    wait(2);
    expect(shown()).toBe(THUMB);
    hide();
    show(stream());
    // At once: the thumb shows, the image still gets a try out of sight, and takes over if it arrives.
    expect(shown()).toBe(THUMB);
    expect(imgOf(IMAGE)!.classList.contains('waiting')).toBe(true);
    load(imgOf(IMAGE));
    expect(shown()).toBe(IMAGE);
    expect(knownBad.has(IMAGE)).toBe(false);
  });

  it('shown again elsewhere: a picture that failed doesn’t wait again either', () => {
    show(stream());
    fail();
    hide();
    show(stream());
    expect(shown()).toBe(THUMB);
  });

  it('seen in sight, then scrolled off before its time is up: not slow', () => {
    show(stream());
    see(img());
    tick(5000);
    see(img(), false);
    wait(3);
    expect(shown()).toBe(IMAGE);
  });

  it('clipped out of sight (a tile scrolled out of its shelf): never slow', () => {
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

  it('the cutoff the observer reports at is the one that counts as in sight', () => {
    show(stream());
    const el = img()!;
    const io = FakeIO.all.find((o) => o.els.has(el))!;
    const cutoff = Math.max(...[io.options?.threshold ?? 0].flat());
    see(el, cutoff);
    wait(2);
    expect(shown()).toBe(THUMB);
  });

  it('scrolled from all in sight, through a sliver (0.5%), to the edge: the image is kept', () => {
    show(stream());
    const el = img()!;
    see(el);
    tick(3000);
    see(el, 0.005); // a sliver: below the cutoff, not in sight
    tick(3000);
    see(el, 'edge');
    wait(2);
    expect(shown()).toBe(IMAGE);
  });

  it('off screen (a lazy picture not asked for yet): never slow for that', () => {
    show(stream());
    wait(10);
    expect(shown()).toBe(IMAGE);
  });
});

describe('Artwork: shown once decoded', () => {
  const proto = HTMLImageElement.prototype as { decode?: unknown };
  const decode = proto.decode;
  afterEach(() => { vi.useRealTimers(); if (decode === undefined) delete proto.decode; else proto.decode = decode; });
  /** img.decode() that settles when the test says. */
  function stubDecode() {
    const pending: { resolve: () => void; reject: (e: Error) => void }[] = [];
    proto.decode = () => new Promise<void>((resolve, reject) => { pending.push({ resolve, reject }); });
    return pending;
  }
  /** The image waiting out of sight (slow this session), the thumb shown. */
  function slowImage() {
    knownBad.add(IMAGE);
    show(stream());
    expect(shown()).toBe(THUMB);
    return imgOf(IMAGE)!;
  }
  const settle = async () => { await new Promise((r) => setTimeout(r, 0)); flushSync(); };

  it('a slow image arriving takes over only once decoded (no empty frame between)', async () => {
    const pending = stubDecode();
    load(slowImage());
    await settle();
    expect(shown()).toBe(THUMB);
    pending[0]!.resolve();
    await settle();
    expect(shown()).toBe(IMAGE);
  });

  it('a picture that won’t decode has failed: the thumb stays, and it stays known bad', async () => {
    const pending = stubDecode();
    load(slowImage());
    pending[0]!.reject(new Error('EncodingError'));
    await settle();
    expect(shown()).toBe(THUMB);
    expect(imgOf(IMAGE)).toBeNull();
    expect(knownBad.has(IMAGE)).toBe(true);
  });

  it('an error while it decodes: failed, and the decode settling later changes nothing', async () => {
    const pending = stubDecode();
    const el = slowImage();
    load(el);
    fail(el);
    pending[0]!.resolve();
    await settle();
    expect(shown()).toBe(THUMB);
    expect(imgOf(IMAGE)).toBeNull();
  });

  it('still decoding after DECODE_MS with no size: failed, the thumb stays', () => {
    stubDecode();
    const el = slowImage();
    vi.useFakeTimers();
    load(el);
    vi.advanceTimersByTime(DECODE_MS);
    flushSync();
    expect(shown()).toBe(THUMB);
    expect(imgOf(IMAGE)).toBeNull();
    expect(knownBad.has(IMAGE)).toBe(true);
    vi.useRealTimers();
  });

  it('a decode that fails before DECODE_MS, even with a size (a corrupt picture can have one): failed, the thumb stays', async () => {
    const pending = stubDecode();
    const el = slowImage();
    Object.defineProperty(el, 'naturalWidth', { value: 640 });
    load(el);
    pending[0]!.reject(new Error('EncodingError'));
    await settle();
    expect(shown()).toBe(THUMB);
    expect(imgOf(IMAGE)).toBeNull();
    expect(knownBad.has(IMAGE)).toBe(true);
  });

  it('shown at DECODE_MS for its size, then its decode fails: failed after all, and the thumb comes back', async () => {
    const pending = stubDecode();
    const el = slowImage();
    vi.useFakeTimers();
    Object.defineProperty(el, 'naturalWidth', { value: 640 });
    load(el);
    vi.advanceTimersByTime(DECODE_MS);
    flushSync();
    expect(shown()).toBe(IMAGE);
    expect(imgOf(THUMB)).toBeNull();
    vi.useRealTimers();
    pending[0]!.reject(new Error('EncodingError'));
    await settle();
    expect(shown()).toBe(THUMB);
    expect(imgOf(IMAGE)).toBeNull();
    expect(knownBad.has(IMAGE)).toBe(true);
  });

  it('shown at DECODE_MS for its size, then a real error from its element: failed after all, and the thumb comes back', () => {
    stubDecode();
    const el = slowImage();
    vi.useFakeTimers();
    Object.defineProperty(el, 'naturalWidth', { value: 640 });
    load(el);
    vi.advanceTimersByTime(DECODE_MS);
    flushSync();
    expect(shown()).toBe(IMAGE);
    expect(imgOf(THUMB)).toBeNull();
    fail(el);
    expect(shown()).toBe(THUMB);
    expect(imgOf(IMAGE)).toBeNull();
    expect(knownBad.has(IMAGE)).toBe(true);
    vi.useRealTimers();
  });

  it('still decoding after DECODE_MS, with a size: shown', () => {
    stubDecode();
    const el = slowImage();
    vi.useFakeTimers();
    Object.defineProperty(el, 'naturalWidth', { value: 640 });
    load(el);
    vi.advanceTimersByTime(DECODE_MS);
    flushSync();
    expect(shown()).toBe(IMAGE);
    vi.useRealTimers();
  });
});
