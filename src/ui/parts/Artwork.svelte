<script lang="ts" module>
  /**
   * A picture in sight for two of these in a row (12 s) and still not loaded counts as slow: a host
   * that never answers can take minutes to give an error.
   */
  export const LOAD_MS = 6000;
  /** How much of a picture must be in sight to count: the observer's threshold and the test are the same. */
  const IN_SIGHT = 0.01;

  /**
   * Pictures found slow or failed this session (oldest first, at most MAX), shared by every Artwork:
   * another one showing the same picture (the Home tile, then the Player's cover) doesn't wait for
   * it again, it only lets it keep trying out of sight.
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

  /** One picture of the pair, for as long as its URL stays in the pair. */
  class Picture {
    readonly url: string;
    /** trying: not heard from yet. slow: in sight too long (still loading, out of sight). */
    status = $state<'trying' | 'slow' | 'loaded' | 'failed'>('trying');
    constructor(url: string) {
      this.url = url;
      if (knownBad.has(url)) this.status = 'slow';
    }
  }
</script>

<script lang="ts">
  /**
   * A stream's picture: its `image`, else (missing, or it won't load) its `thumb`, else the gradient
   * of its own (always painted underneath) with its title on it. Both are public https only,
   * checked when the event was read.
   *
   * - A picture that gives an error is not tried again (so an error can't loop) while it stays the
   *   stream's image or thumb. A stream update forgets only the URLs it drops: one that stays keeps
   *   its element and what is known of it (no blink); a new one gets a fresh try.
   * - A slow one (in sight for 2 × LOAD_MS and still not loaded) only steps aside: the next picture
   *   shows, while the slow one keeps loading, hidden, and takes its place if it arrives.
   * - Slow or failed this session (knownBad): a fresh try starts out of sight, without the wait.
   * - In sight means an IntersectionObserver says at least IN_SIGHT of it is (the viewport, after
   *   every clipping parent: a tile scrolled out of its shelf is not in sight). The deadline runs
   *   only while it is; with no observer there is none. Loaded, slow or failed: no more watching.
   */
  import { fallbackGradient, type LiveStream } from '../../lib/live/streams.ts';
  let { stream, big = false }: { stream: LiveStream; big?: boolean } = $props();

  // The same Picture for a URL as long as it stays in the pair; a URL dropped is forgotten.
  let known = new Map<string, Picture>();
  const pictures = $derived.by(() => {
    const next = new Map<string, Picture>();
    for (const url of [stream.image, stream.thumb]) if (url && !next.has(url)) next.set(url, known.get(url) ?? new Picture(url));
    known = next;
    return [...next.values()];
  });
  const tried = $derived(pictures.filter((p) => p.status !== 'failed'));
  // The first that has loaded, or is still within its time.
  const shown = $derived(tried.find((p) => p.status !== 'slow'));
  // Up to the one shown: those before it are slow ones, still loading out of sight.
  const kept = $derived(shown ? tried.slice(0, tried.indexOf(shown) + 1) : tried);

  /** One element's picture: its load or error, and (until it is heard from) its deadline. */
  function watch(el: HTMLImageElement, pic: Picture) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let io: IntersectionObserver | null = null;
    const stop = () => { clearTimeout(timer); timer = undefined; io?.disconnect(); io = null; };
    const loaded = () => {
      stop();
      knownBad.delete(pic.url);
      // Shown once decoded, so taking over from another picture leaves no empty frame between.
      if (typeof el.decode !== 'function') pic.status = 'loaded';
      else void el.decode().catch(() => {}).then(() => { if (pic.status !== 'failed') pic.status = 'loaded'; });
    };
    const failed = () => { stop(); knownBad.add(pic.url); pic.status = 'failed'; };
    el.addEventListener('load', loaded);
    el.addEventListener('error', failed);
    if (pic.status === 'trying' && typeof IntersectionObserver === 'function') {
      io = new IntersectionObserver((entries) => {
        const e = entries.at(-1);
        // Touching the edge can count as intersecting with no area: that is not in sight.
        if (e?.isIntersecting && e.intersectionRatio >= IN_SIGHT) {
          timer ??= setTimeout(() => { stop(); knownBad.add(pic.url); pic.status = 'slow'; }, 2 * LOAD_MS);
        } else { clearTimeout(timer); timer = undefined; }
      }, { threshold: [0, IN_SIGHT] });
      io.observe(el);
    }
    return { destroy() { stop(); el.removeEventListener('load', loaded); el.removeEventListener('error', failed); } };
  }
</script>

<div class="art" class:big style:background={fallbackGradient(stream.key)}>
  <!-- Keyed by the Picture: one per URL for as long as the URL stays in the pair. -->
  {#each kept as pic (pic)}
    <img src={pic.url} class:waiting={pic !== shown} alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" use:watch={pic} />
  {/each}
  {#if !shown}<span class="title clamp3" aria-hidden="true">{stream.title}</span>{/if}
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
