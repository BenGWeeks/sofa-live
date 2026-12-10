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
   * Each picture that fails is not tried again (so an error can't loop); a stream update with
   * another image or thumb starts over.
   */
  import { fallbackGradient, type LiveStream } from '../../lib/live/streams.ts';
  let { stream, big = false }: { stream: LiveStream; big?: boolean } = $props();
  const pictures = $derived([...new Set([stream.image, stream.thumb].filter(Boolean))]);
  // The pictures that failed, for this image and thumb only.
  const pair = $derived(`${stream.image}\n${stream.thumb}`);
  let failed = $state<{ pair: string; urls: string[] }>({ pair: '', urls: [] });
  const src = $derived(pictures.find((u) => !(failed.pair === pair && failed.urls.includes(u))) ?? '');

  function fail(url: string) {
    const urls = failed.pair === pair ? failed.urls : [];
    if (url && !urls.includes(url)) failed = { pair, urls: [...urls, url] };
  }
  function onerror(e: Event) {
    // The picture that failed, by its own src (not one shown since).
    fail((e.currentTarget as HTMLImageElement).getAttribute('src') ?? '');
  }

  let img: HTMLImageElement | undefined = $state();
  let loaded = '';
  // The deadline: only while it is on screen (a lazy picture off screen hasn't been asked for).
  $effect(() => {
    const el = img, url = src;
    if (!el || !url) return;
    let seen = false;
    let timer = setTimeout(function check() {
      if (loaded === url) return;
      const r = el.getBoundingClientRect();
      const onScreen = r.bottom > 0 && r.right > 0 && r.top < window.innerHeight && r.left < window.innerWidth;
      if (onScreen && seen) { fail(url); return; }
      seen = onScreen;
      timer = setTimeout(check, LOAD_MS);
    }, LOAD_MS);
    return () => clearTimeout(timer);
  });
</script>

<div class="art" class:big style:background={src ? undefined : fallbackGradient(stream.key)}>
  {#if src}
    <!-- Its own element for each picture: a late error from one can only name that one. -->
    {#key src}<img bind:this={img} {src} alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" {onerror} onload={() => (loaded = src)} />{/key}
  {:else}
    <span class="title clamp3">{stream.title}</span>
  {/if}
</div>

<style>
  .art { position: relative; width: 100%; aspect-ratio: 16 / 9; border-radius: var(--radius); overflow: hidden; display: grid; place-items: center; background: var(--surface-2); }
  img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .title { padding: 0 2rem; font-size: 2.4rem; font-weight: 900; line-height: 1.1; text-align: center; color: #fff; text-shadow: 0 0.2rem 0.6rem rgba(0, 0, 0, 0.35); }
  .big .title { font-size: 4rem; }
  .clamp3 { display: -webkit-box; -webkit-line-clamp: 3; line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
</style>
