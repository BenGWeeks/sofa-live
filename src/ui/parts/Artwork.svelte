<script lang="ts" module>
  /**
   * A picture on screen and still not loaded after this long, checked twice (so one just scrolled
   * into view gets its time), counts as failed: a host that never answers can take minutes to
   * give an error.
   */
  export const LOAD_MS = 6000;
</script>

<script lang="ts">
  /**
   * A stream's picture: its `image`, else (missing, or it won't load) its `thumb`, else a gradient
   * of its own with its title on it. Both are public https only, checked when the event was read.
   *
   * - A picture that gives an error is not tried again (so an error can't loop), for this image
   *   and thumb. A stream update with another image or thumb starts over: what failed before is
   *   forgotten, and every picture gets a fresh element (and a fresh try).
   * - A slow one (on screen and still not loaded after two checks, LOAD_MS apart) only steps
   *   aside: the next picture shows, while the slow one keeps loading, hidden, and takes its place
   *   if it arrives.
   * - Each element keeps its own deadline and its own "loaded": nothing is read from whatever is
   *   shown now, and an element no longer on the page counts for nothing.
   * - On screen means an IntersectionObserver says so (the viewport, after every clipping parent:
   *   a tile scrolled out of its shelf is not on screen). With none, no deadline.
   */
  import { SvelteSet } from 'svelte/reactivity';
  import { fallbackGradient, type LiveStream } from '../../lib/live/streams.ts';
  let { stream, big = false }: { stream: LiveStream; big?: boolean } = $props();
  const pair = $derived(`${stream.image}\n${stream.thumb}`);
  const pictures = $derived([...new Set([stream.image, stream.thumb].filter(Boolean))]);
  // This image and thumb's history: new whenever either changes.
  const seen = $derived.by(() => {
    void pair;
    return { failed: new SvelteSet<string>(), slow: new SvelteSet<string>(), loaded: new SvelteSet<string>() };
  });
  const tried = $derived(pictures.filter((u) => !seen.failed.has(u)));
  // The first that has loaded, or is still within its time.
  const shown = $derived(tried.find((u) => seen.loaded.has(u) || !seen.slow.has(u)) ?? '');
  // Up to the one shown: those before it are slow ones, still loading out of sight.
  const kept = $derived(shown ? tried.slice(0, tried.indexOf(shown) + 1) : tried);

  /** This element's error or load, if it is still on the page (and so of this pair). */
  function heard(el: HTMLImageElement, url: string, what: 'failed' | 'loaded') {
    if (!el.isConnected) return;
    if (what === 'loaded') done.add(el);
    seen[what].add(url);
  }
  const done = new WeakSet<HTMLImageElement>();

  /** The deadline for one element: on screen at two checks in a row and still not loaded. */
  function deadline(el: HTMLImageElement, url: string) {
    let visible = false, before = false;
    const io = typeof IntersectionObserver === 'function'
      // Touching the edge can count as intersecting with no area: only some of it in sight counts,
      // and the small threshold makes the observer say so when it moves from the edge into view.
      ? new IntersectionObserver((entries) => { for (const e of entries) visible = e.isIntersecting && e.intersectionRatio > 0; }, { threshold: [0, 0.01] })
      : null;
    io?.observe(el);
    let timer = setTimeout(function check() {
      if (done.has(el) || !el.isConnected) return;
      if (visible && before) { seen.slow.add(url); return; }
      before = visible;
      timer = setTimeout(check, LOAD_MS);
    }, LOAD_MS);
    return { destroy() { clearTimeout(timer); io?.disconnect(); } };
  }
</script>

<div class="art" class:big style:background={shown ? undefined : fallbackGradient(stream.key)}>
  {#key pair}
    {#each kept as url (url)}
      <img src={url} class:waiting={url !== shown} alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer"
        onerror={(e) => heard(e.currentTarget as HTMLImageElement, url, 'failed')}
        onload={(e) => heard(e.currentTarget as HTMLImageElement, url, 'loaded')}
        use:deadline={url} />
    {/each}
  {/key}
  {#if !shown}<span class="title clamp3">{stream.title}</span>{/if}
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
