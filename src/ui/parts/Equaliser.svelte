<script lang="ts">
  /**
   * A gentle bouncing equaliser while radio plays: CSS only, transforms only (cheap to draw), no
   * glow. Still when paused.
   */
  let { playing = true }: { playing?: boolean } = $props();
</script>

<div class="eq" class:playing aria-hidden="true">
  {#each [0, 1, 2, 3, 4, 5, 6] as i (i)}<i style:--i={i}></i>{/each}
</div>

<style>
  .eq { display: flex; align-items: flex-end; gap: 0.7rem; height: 6rem; }
  i { width: 1.2rem; height: 100%; border-radius: 0.6rem; background: var(--fg); transform-origin: bottom; transform: scaleY(0.18); }
  i:nth-child(odd) { background: var(--muted); }
  .playing i { animation: bounce calc(900ms + var(--i) * 130ms) ease-in-out calc(var(--i) * -170ms) infinite alternate; }
  @keyframes bounce {
    0% { transform: scaleY(0.15); }
    35% { transform: scaleY(0.75); }
    60% { transform: scaleY(0.4); }
    100% { transform: scaleY(0.95); }
  }
</style>
