<script lang="ts">
  /**
   * Home: rows of large tiles. "From people you follow" (signed in, and someone followed is live),
   * "Live now", and "Radio". Left and Right go along a row, Up and Down between rows; OK plays.
   */
  import { app, SOME_RELAYS } from '../../lib/app.svelte.ts';
  import type { LiveStream, Row } from '../../lib/live/streams.ts';
  import Icon from '../parts/Icon.svelte';
  import StreamTile from '../parts/StreamTile.svelte';

  function play(row: Row, stream: LiveStream) {
    // A tile from before the clock moved on, or before the newest announcement: tuned only if
    // the stream is still live by it (and the tile goes, if not).
    const why = app.whyNotTune(stream.key);
    if (why) { app.toast(why); app.showNow(); return; }
    app.router.push({ name: 'player', row: row.id, key: stream.key });
  }
</script>

<div class="home">
  {#if app.loading}
    <section aria-busy="true" aria-label="Looking for live streams">
      <h2>Live now</h2>
      <div class="shelf">{#each [0, 1, 2, 3] as i (i)}<div class="ghost"></div>{/each}</div>
    </section>
  {:else if app.configError}
    <div class="empty" role="alert">
      <h2>{app.configError}</h2>
      <p class="muted">Sofa Live couldn’t read its settings from this TV, so it hasn’t contacted any relay. Try again in a moment.</p>
      <button class="btn" data-focusable data-autofocus data-key="retry" onclick={() => void app.retry()}><Icon name="refresh" />Retry</button>
    </div>
  {:else if !app.rows.length}
    <div class="empty">
      {#if app.error}
        <h2>Can’t find live streams</h2>
        <p class="muted">{app.error}</p>
      {:else if !app.confirmed}
        <!-- Only a read that finished can say nobody is live. -->
        <h2>{SOME_RELAYS}</h2>
        <p class="muted">No relay finished sending the list of live streams, so Sofa Live can’t tell who’s live yet.</p>
      {:else}
        <h2>Nobody’s live right now</h2>
        <p class="muted">Streams appear here as soon as they start. Sofa Live checks again every minute.</p>
      {/if}
      <button class="btn" data-focusable data-autofocus data-key="retry" onclick={() => void app.retry()}><Icon name="refresh" />Try again</button>
    </div>
  {:else}
    {#if app.error || app.partial}
      <p class="notice muted" role="status">{app.error ? 'Couldn’t reach the relays just now: these were live at the last check.' : `${SOME_RELAYS}: some streams may be missing.`}</p>
    {/if}
    {#each app.rows as row, r (row.id)}
      <section aria-label={row.title}>
        <h2>{row.title} <span class="count">{row.streams.length}</span></h2>
        <div class="shelf" data-focus-row>
          {#each row.streams as stream, i (stream.key)}
            <StreamTile {stream} key="{row.id}:{stream.key}" autofocus={r === 0 && i === 0} onplay={() => play(row, stream)} />
          {/each}
        </div>
      </section>
    {/each}
  {/if}
</div>

<style>
  .home { display: grid; gap: 2.2rem; }
  section { display: grid; gap: 1rem; }
  h2 { display: flex; align-items: baseline; gap: 1rem; }
  .count { font-size: var(--text-min); color: var(--muted); font-weight: 700; }
  /* A shelf scrolls sideways; the padding leaves room for the focus outline. */
  .shelf { display: flex; gap: 1rem; overflow-x: auto; overflow-y: hidden; padding: 0.6rem 0.4rem; margin: 0 -0.4rem; scrollbar-width: none; }
  .ghost { flex: none; width: 34rem; aspect-ratio: 16 / 13; border-radius: var(--radius); background: var(--surface); }
  .notice { margin: 0; }
  .empty { padding: 4rem; border-radius: var(--radius); background: var(--surface); display: grid; gap: 1.6rem; justify-items: start; max-width: 80rem; }
</style>
