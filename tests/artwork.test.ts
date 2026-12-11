/**
 * A stream's picture: `image`, else `thumb` (missing, or it won't load), else the gradient with
 * the title. A picture that fails is never tried again while it stays; an update forgets only the
 * URLs it drops (a new one gets a fresh try, an unchanged one keeps its element and its state).
 * (The NoGood Radio case: its image host doesn't answer; zap.stream's thumb loads.)
 */
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveStream } from '../src/lib/live/streams.ts';
import Artwork, { LOAD_MS, knownBad } from '../src/ui/parts/Artwork.svelte';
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

  it('a stream update with only a new thumb: the image keeps its failed mark, and the new thumb is shown', () => {
    const props = show(stream());
    fail();
    fail();
    props.stream = stream({ thumb: THUMB2 });
    flushSync();
    expect(shown()).toBe(THUMB2);
    expect(imgOf(IMAGE)).toBeNull();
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
  const wait = (n = 1) => { vi.advanceTimersByTime(n * LOAD_MS); flushSync(); };
  beforeEach(() => { vi.useFakeTimers(); FakeIO.all = []; vi.stubGlobal('IntersectionObserver', FakeIO); });
  const real = Element.prototype.getBoundingClientRect;
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); Element.prototype.getBoundingClientRect = real; });

  it('in sight and not loaded after two checks: steps aside, so the thumb shows', () => {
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

  it('seen in sight once, then scrolled off before the second check: not slow', () => {
    show(stream());
    see(img());
    wait();
    see(img(), false);
    wait();
    expect(shown()).toBe(IMAGE);
  });

  it('clipped out of sight (a tile scrolled out of its shelf), however near the window: never slow', () => {
    // The window would say in sight; what counts is the observer, which knows the shelf clips it.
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

  it('the cutoff the observer reports at is the one that counts as in sight', () => {
    show(stream());
    const el = img()!;
    const io = FakeIO.all.find((o) => o.els.has(el))!;
    const cutoff = Math.max(...[io.options?.threshold ?? 0].flat());
    see(el, cutoff);
    wait(2);
    expect(shown()).toBe(THUMB);
  });

  it('scrolled from all in sight, through a sliver (0.5%), to the edge: the image is kept through both checks', () => {
    show(stream());
    const el = img()!;
    see(el);
    wait();
    see(el, 0.005); // a sliver: below the cutoff, not in sight
    wait();
    see(el, 'edge');
    wait();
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
  afterEach(() => { if (decode === undefined) delete proto.decode; else proto.decode = decode; });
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

  it('decoding that fails still counts as loaded', async () => {
    const pending = stubDecode();
    load(slowImage());
    pending[0]!.reject(new Error('EncodingError'));
    await settle();
    expect(shown()).toBe(IMAGE);
  });
});
