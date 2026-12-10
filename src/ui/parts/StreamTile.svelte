<script lang="ts">
  /** One live stream on Home: picture, LIVE, viewers, title, host and topics. OK plays it. */
  import { app } from '../../lib/app.svelte.ts';
  import { displayName } from '../../lib/live/profiles.ts';
  import { SHOWN_TOPICS, viewersLabel, type LiveStream } from '../../lib/live/streams.ts';
  import Artwork from './Artwork.svelte';
  import Avatar from './Avatar.svelte';
  import Icon from './Icon.svelte';

  let { stream, key, autofocus = false, onplay }: { stream: LiveStream; key: string; autofocus?: boolean; onplay: () => void } = $props();
  const profile = $derived(app.profiles.get(stream.host));
  const host = $derived(displayName(stream.host, profile));
  // A named host who never confirmed it: the one who announced it is shown, as that.
  const byline = $derived(stream.hostProven ? host : `Announced by ${host}`);
</script>

<button class="tile" data-focusable data-key={key} data-autofocus={autofocus || undefined} onclick={onplay} aria-label="{stream.title}, {byline}{stream.adult ? ', for adults' : ''}">
  <div class="picture">
    <Artwork {stream} />
    <span class="live-badge badge">LIVE</span>
    {#if stream.adult}<span class="adult" title="Marked for adults">18+</span>{/if}
    {#if stream.viewers !== null}<span class="viewers"><Icon name="eye" />{viewersLabel(stream.viewers)}</span>{/if}
  </div>
  <div class="text">
    <h3 class="clamp2">{stream.title}</h3>
    <p class="host"><Avatar picture={profile?.picture ?? ''} name={host} size="2.8rem" /><span class="name">{byline}</span></p>
    {#if stream.topics.length}
      <p class="topics">{#each stream.topics.slice(0, SHOWN_TOPICS) as t (t)}<span class="pill">#{t}</span>{/each}</p>
    {/if}
  </div>
</button>

<style>
  .tile { flex: none; width: 34rem; display: grid; gap: 1.1rem; padding: 0.8rem; border-radius: calc(var(--radius) + 0.6rem); align-content: start; }
  .tile:focus { background: var(--surface); }
  .picture { position: relative; }
  .badge { position: absolute; top: 1rem; left: 1rem; }
  .adult { position: absolute; top: 1rem; right: 1rem; padding: 0.15rem 0.8rem; border-radius: 0.6rem; background: rgba(15, 18, 22, 0.85); border: 0.15rem solid var(--fg); font-size: var(--text-min); font-weight: 900; }
  .viewers { position: absolute; bottom: 1rem; right: 1rem; display: inline-flex; align-items: center; gap: 0.5rem; padding: 0.15rem 0.9rem; border-radius: 0.6rem; background: rgba(15, 18, 22, 0.8); font-size: var(--text-min); font-weight: 700; }
  .viewers :global(.icon) { width: 1.6rem; height: 1.6rem; }
  .text { display: grid; gap: 0.6rem; padding: 0 0.4rem; }
  h3 { font-size: 1.8rem; line-height: 1.2; }
  .host { display: flex; align-items: center; gap: 0.8rem; color: var(--muted); font-size: var(--text-min); font-weight: 700; min-width: 0; }
  .name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .topics { display: flex; gap: 0.6rem; flex-wrap: nowrap; overflow: hidden; }
</style>
