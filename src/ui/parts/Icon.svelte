<script lang="ts">
  /** Line icons on a 24-unit grid, drawn for this app. */
  const PATHS: Record<string, string> = {
    play: 'M8 5.5v13l11-6.5z',
    pause: 'M7 5h3.5v14H7zM13.5 5H17v14h-3.5z',
    chat: 'M4 5h16v11h-8l-5 4v-4H4zM8 9.5h8M8 12.5h5',
    eye: 'M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12zM12 9.2a2.8 2.8 0 1 1 0 5.6 2.8 2.8 0 0 1 0-5.6z',
    updown: 'M12 3l4 5H8zM12 21l-4-5h8z',
    refresh: 'M19 8a7.5 7.5 0 1 0 .5 6M19 4v4h-4',
    back: 'M11 7 6 12l5 5M6 12h12',
    bolt: 'M13.5 2.5 5 13.5h6l-1 8 8.5-11h-6z',
    say: 'M4 20l1-4L16 5l3 3L8 19zM14 7l3 3',
    settings: 'M10.3 5.6L10.4 2.9L13.6 2.9L13.7 5.6L15.3 6.3L17.3 4.5L19.5 6.7L17.7 8.7L18.4 10.3L21.1 10.4L21.1 13.6L18.4 13.7L17.7 15.3L19.5 17.3L17.3 19.5L15.3 17.7L13.7 18.4L13.6 21.1L10.4 21.1L10.3 18.4L8.7 17.7L6.7 19.5L4.5 17.3L6.3 15.3L5.6 13.7L2.9 13.6L2.9 10.4L5.6 10.3L6.3 8.7L4.5 6.7L6.7 4.5L8.7 6.3zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
  };
  let { name, class: cls = 'icon' }: { name: string; class?: string } = $props();
  const filled = $derived(name === 'play' || name === 'pause' || name === 'updown');
</script>

<svg class={cls} viewBox="0 0 24 24" aria-hidden="true">
  <path d={PATHS[name] ?? ''} fill={filled ? 'currentColor' : 'none'} stroke="currentColor" stroke-width={filled ? 0.6 : 2} stroke-linecap="round" stroke-linejoin="round" />
</svg>
