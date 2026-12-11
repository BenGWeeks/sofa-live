<script lang="ts" module>
  /**
   * A picture in sight this long in a row, with nothing of it yet, counts as slow: a host that
   * never answers can take minutes to give an error.
   */
  export const SLOW_MS = 6000;
  /** Loaded but still decoding after this long: shown anyway if it has a size (until the decode fails), else it has failed. */
  export const DECODE_MS = 1000;
  /** How much of a picture must be in sight to count: the observer's threshold and the test are the same. */
  const IN_SIGHT = 0.01;

  /**
   * Pictures found slow or failed this session (oldest first, at most MAX), shared by every Artwork:
   * another one showing the same picture (the Home tile, then the Player's cover) doesn't wait for
   * it again, it only lets it keep trying out of sight. Back online, it is forgotten.
   */
  export const knownBad = {
    MAX: 500,
    urls: new Set<string>(),
    has(url: string) { return this.urls.has(url); },
    add(url: string) {
      this.urls.delete(url);
      this.urls.add(url);
      for (const old of this.urls) { if (this.urls.size <= this.MAX) break; this.urls.delete(old); }
    },
    delete(url: string) { this.urls.delete(url); },
    clear() { this.urls.clear(); },
  };
  // Once for the session, so a reconnect is heard even while no Artwork is on screen.
  function forgetBadOnline() { knownBad.clear(); }
  if (typeof window !== 'undefined') {
    window.addEventListener('online', forgetBadOnline);
    import.meta.hot?.dispose(() => window.removeEventListener('online', forgetBadOnline));
  }

  /** One picture of the pair, for as long as its URL stays in the pair. */
  class Picture {
    readonly url: string;
    /** What is known of the URL. slow: in sight too long with nothing (still loading, out of sight). */
    status = $state<'trying' | 'slow' | 'failed'>('trying');
    /** Its element (it has one at most) has loaded and decoded. A fresh element starts again. */
    loaded = $state(false);
    constructor(url: string) {
      this.url = url;
      if (knownBad.has(url)) this.status = 'slow';
    }
  }
</script>

<script lang="ts">
  /**
   * A stream's picture: its `image`, else (missing, or it won't load) its `thumb`, else the gradient
   * of its own (always painted underneath) with its title on it, also while the picture loads.
   * Both are public https only, checked when the event was read.
   *
   * - A picture that gives an error (or whose decode fails) is not tried again, so an
   *   error can't loop, while it stays the stream's image or thumb, or until the TV is back online.
   *   A stream update forgets only the URLs it drops: one that stays keeps its element and what is
   *   known of it; a new one gets a fresh try.
   * - Whatever replaces a loaded picture on show (an update, a retry once back online, or the next
   *   picture when the new one fails or goes slow), the loaded one stays underneath, on its own
   *   element, until one on top has loaded or there is none: no blink. Not across streams (the
   *   Player's cover on Up and Down): another stream's picture is never kept.
   * - A slow one (in sight SLOW_MS in a row, and not a byte of it yet) only steps aside: the next
   *   picture shows, while the slow one keeps loading, hidden, and takes its place if it arrives.
   *   Slow or failed this session (knownBad): a fresh try starts out of sight, without the wait.
   * - In sight means an IntersectionObserver says at least IN_SIGHT of it is (the viewport, after
   *   every clipping parent: a tile scrolled out of its shelf is not in sight). The deadline runs
   *   only while it is; with no observer there is none. Loaded, slow or failed: no more watching.
   */
  import { fallbackGradient, type LiveStream } from '../../lib/live/streams.ts';
  let { stream, big = false }: { stream: LiveStream; big?: boolean } = $props();

  // Kept between runs (plain, so they are bookkeeping, not dependencies). `pictures` is the only
  // writer of `known`, and `view` the only writer of `lastKey`, `onShow` and `under`: written
  // anywhere else, they would go stale, as nothing re-runs for them.
  let known = new Map<string, Picture>(); // the same Picture for a URL as long as it stays in the pair
  let lastKey: string | undefined; // the stream `view` last saw
  let onShow: Picture | undefined; // what was on show (loaded) after the last run of `view`
  let under: Picture | null = null; // a loaded picture kept underneath while the one on top loads

  // (Made apart from `view`: state made in a derived isn't a dependency of that same run.)
  const pictures = $derived.by(() => {
    const next = new Map<string, Picture>();
    for (const url of [stream.image, stream.thumb]) {
      if (url && !next.has(url)) next.set(url, known.get(url) ?? (onShow?.url === url ? onShow : new Picture(url)));
    }
    known = next;
    return [...next.values()];
  });

  const view = $derived.by(() => {
    const sameStream = stream.key === lastKey;
    lastKey = stream.key;
    const tried = pictures.filter((p) => p.status !== 'failed');
    // The first that has loaded, or is still within its time.
    const shown = tried.find((p) => p.loaded || p.status !== 'slow');
    // What was on show stays underneath while the one now on top is still loading.
    const prev = under ?? onShow;
    under = sameStream && prev?.loaded && prev.status !== 'failed' && shown && shown !== prev && !shown.loaded ? prev : null;
    onShow = under ?? (shown?.loaded ? shown : undefined);
    // Up to the one shown: those before it are slow ones, still loading out of sight.
    const kept = shown ? tried.slice(0, tried.indexOf(shown) + 1) : tried;
    return { shown, under, kept: under ? [under, ...kept.filter((p) => p !== under)] : kept };
  });

  /** Back online: what failed for want of a network gets another try (knownBad is cleared above). */
  function online() {
    for (const p of known.values()) if (p.status === 'failed') p.status = 'trying';
  }

  /** One element's picture: its load (once decoded) or error, and until then its deadline. */
  function watch(el: HTMLImageElement, pic: Picture) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let decodeTimer: ReturnType<typeof setTimeout> | undefined;
    let io: IntersectionObserver | null = null;
    let decoding = false, settled = false, gone = false;
    const stop = () => { clearTimeout(timer); timer = undefined; io?.disconnect(); io = null; };
    const settle = () => { settled = true; stop(); clearTimeout(decodeTimer); };
    const ready = () => { if (settled) return; settle(); pic.loaded = true; knownBad.delete(pic.url); };
    // An error, or a failed decode, is final, even after it seemed to load (while the element is
    // still on the page): a corrupt picture can report a size and still not decode.
    const failed = () => { if (gone) return; settle(); knownBad.add(pic.url); pic.status = 'failed'; };
    // Still decoding after DECODE_MS: one with a size can be painted meanwhile; one without has failed.
    const slowDecode = () => { if (settled) return; if (el.naturalWidth > 0) ready(); else failed(); };
    const loaded = () => {
      if (settled || decoding) return;
      stop();
      if (typeof el.decode !== 'function') return ready();
      // Shown once decoded, so taking over leaves no empty frame.
      decoding = true;
      decodeTimer = setTimeout(slowDecode, DECODE_MS);
      el.decode().then(ready, failed);
    };
    el.addEventListener('load', loaded);
    el.addEventListener('error', failed);
    if (el.complete && el.naturalWidth > 0) loaded();
    else if (pic.status === 'trying' && typeof IntersectionObserver === 'function') {
      io = new IntersectionObserver((entries) => {
        // In order, so a batched exit and re-entry start the time again; none once stopped.
        for (const e of entries) {
          if (!io) return;
          // Touching the edge can count as intersecting with no area: that is not in sight.
          if (e.isIntersecting && e.intersectionRatio >= IN_SIGHT) {
            timer ??= setTimeout(() => {
              stop();
              // The host answered and its bytes are coming: not slow. (So a transfer that stalls
              // after the size is known never steps aside; only an error would end it.)
              if (el.naturalWidth > 0) return;
              knownBad.add(pic.url);
              pic.status = 'slow';
            }, SLOW_MS);
          } else { clearTimeout(timer); timer = undefined; }
        }
      }, { threshold: [0, IN_SIGHT] });
      io.observe(el);
    }
    return {
      destroy() {
        gone = true;
        settle();
        pic.loaded = false;
        el.removeEventListener('load', loaded);
        el.removeEventListener('error', failed);
      },
    };
  }
</script>

<svelte:window ononline={online} />

<div class="art" class:big style:background={fallbackGradient(stream.key)}>
  <!-- Keyed by the Picture: one per URL for as long as the URL stays in the pair. -->
  {#each view.kept as pic (pic)}
    <img src={pic.url} class:waiting={pic !== view.shown && pic !== view.under} class:under={pic === view.under}
      alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" use:watch={pic} />
  {/each}
  {#if !view.under && !view.shown?.loaded}<span class="title clamp3" aria-hidden="true">{stream.title}</span>{/if}
</div>

<style>
  .art { position: relative; width: 100%; aspect-ratio: 16 / 9; border-radius: var(--radius); overflow: hidden; display: grid; place-items: center; background: var(--surface-2); }
  img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; display: block; }
  /* A slow picture still loading, out of sight (in place, so the browser still fetches it). */
  img.waiting { opacity: 0; pointer-events: none; }
  .title { padding: 0 2rem; font-size: 2.4rem; font-weight: 900; line-height: 1.1; text-align: center; color: #fff; text-shadow: 0 0.2rem 0.6rem rgba(0, 0, 0, 0.35); }
  .big .title { font-size: 4rem; }
  .clamp3 { display: -webkit-box; -webkit-line-clamp: 3; line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
</style>
