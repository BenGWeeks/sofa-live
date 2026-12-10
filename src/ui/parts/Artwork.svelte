<script lang="ts">
  /**
   * A stream's picture (public https only, checked when it was read), or, if there is none or it
   * won't load, a gradient of its own with its title on it.
   */
  import { fallbackGradient, type LiveStream } from '../../lib/live/streams.ts';
  let { stream, big = false }: { stream: LiveStream; big?: boolean } = $props();
  let broken = $state('');
  const showImage = $derived(!!stream.image && broken !== stream.image);
</script>

<div class="art" class:big style:background={showImage ? undefined : fallbackGradient(stream.key)}>
  {#if showImage}
    <img src={stream.image} alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" onerror={() => (broken = stream.image)} />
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
