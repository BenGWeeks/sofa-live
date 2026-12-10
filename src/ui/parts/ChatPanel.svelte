<script lang="ts">
  /**
   * Live chat beside the stream, read-only: plain text, names and pictures from profiles. Nothing
   * can be posted from the TV. Not focusable: the remote keeps controlling the stream.
   */
  import { tick } from 'svelte';
  import { app } from '../../lib/app.svelte.ts';
  import { addMessage, chatFilters, parseChat, type ChatMessage } from '../../lib/live/chat.ts';
  import { displayName } from '../../lib/live/profiles.ts';
  import Avatar from './Avatar.svelte';

  let { address }: { address: string } = $props();
  let messages = $state<ChatMessage[]>([]);
  let status = $state<'connecting' | 'live' | 'unreachable' | 'budget'>('connecting');
  let list: HTMLElement | undefined = $state();

  $effect(() => {
    const target = address;
    messages = [];
    status = 'connecting';
    let wanted: string[] = [];
    let timer: ReturnType<typeof setTimeout> | null = null;
    // Closing the chat stops its name lookups too: waiting ones are dropped, one under way stopped.
    const lookups = new AbortController();
    const askNames = () => { timer = null; void app.wantProfiles(wanted, lookups.signal); wanted = []; };
    const close = app.reader.subscribe(app.relays, chatFilters(target), {
      onEvent: (event) => {
        const m = parseChat(event, target, app.now(), app.verify);
        if (!m) return;
        messages = addMessage(messages, m);
        wanted.push(m.pubkey);
        timer ??= setTimeout(askNames, 400);
        void tick().then(() => list?.scrollTo({ top: list.scrollHeight }));
      },
      onCaughtUp: () => { status = 'live'; },
      onStopped: (reason) => { status = reason; },
    });
    return () => { close(); lookups.abort(); if (timer) clearTimeout(timer); };
  });
</script>

<aside class="chat" aria-label="Live chat">
  <header>
    <h2>Chat</h2>
    <p class="muted small">Read-only on the TV</p>
  </header>
  <ol bind:this={list}>
    {#each messages as m (m.id)}
      {@const profile = app.profiles.get(m.pubkey)}
      <li>
        <Avatar picture={profile?.picture ?? ''} name={displayName(m.pubkey, profile)} size="3.2rem" />
        <div>
          <p class="who">{displayName(m.pubkey, profile)}</p>
          <p class="text">{m.text}</p>
        </div>
      </li>
    {/each}
  </ol>
  {#if !messages.length}
    <p class="muted note">
      {status === 'connecting' ? 'Joining the chat…' : status === 'unreachable' ? 'Couldn’t reach the chat.' : 'No messages yet.'}
    </p>
  {/if}
  {#if status === 'budget'}<p class="muted small note">Chat paused: it was sending too much.</p>{/if}
</aside>

<style>
  .chat { position: absolute; top: 0; right: 0; bottom: 0; width: 34rem; display: flex; flex-direction: column; gap: 1rem; padding: 2.4rem 2rem; background: rgba(15, 18, 22, 0.92); z-index: 4; }
  header { display: grid; gap: 0.2rem; }
  ol { list-style: none; margin: 0; padding: 0; flex: 1; overflow-y: auto; display: flex; flex-direction: column; gap: 1.2rem; scrollbar-width: none; mask-image: linear-gradient(transparent, #000 3rem); }
  li { display: flex; gap: 1rem; align-items: flex-start; }
  li:first-child { margin-top: auto; }
  li > div { min-width: 0; }
  .who { font-size: var(--text-min); font-weight: 800; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .text { font-size: var(--text-min); white-space: pre-line; overflow-wrap: anywhere; }
  .note { padding: 1rem 0; }
</style>
