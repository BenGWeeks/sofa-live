<script lang="ts">
  /**
   * Live chat beside the stream: plain text, names and pictures from profiles. Not focusable: the
   * remote keeps controlling the stream ("Say something", when posting is unlocked, is a player
   * button). With ZAPS unlocked, zaps show too ("⚡ 100 sats from Ben"), but only receipts signed
   * by the key the host's Lightning address names.
   */
  import { tick } from 'svelte';
  import { CHAT_POSTING, ZAPS } from '../../../shared/features.ts';
  import { app } from '../../lib/app.svelte.ts';
  import { zapApi } from '../../lib/zap-api.ts';
  import { parseZapReceipt, zapFilters } from '../../lib/zaps.ts';
  import { addMessage, chatFilters, parseChat, type ChatMessage } from '../../lib/live/chat.ts';
  import { displayName } from '../../lib/live/profiles.ts';
  import Avatar from './Avatar.svelte';

  let { address, host }: { address: string; host: string } = $props();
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
    let closeZaps: (() => void) | null = null;
    if (ZAPS) {
      // Zaps: only once the host's Lightning address has named the key its receipts are signed with.
      const lud16 = app.profiles.get(host)?.lud16 ?? '';
      if (lud16) {
        void zapApi.info(lud16).then((info) => {
          if (lookups.signal.aborted) return;
          closeZaps = app.reader.subscribe(app.relays, zapFilters(target), {
            onEvent: (event) => {
              const z = parseZapReceipt(event, { address: target, host, nostrPubkey: info.nostrPubkey, verify: app.verify });
              if (!z) return;
              messages = addMessage(messages, { id: z.id, pubkey: z.sender, at: z.at, text: z.comment, zapSats: z.sats });
              wanted.push(z.sender);
              timer ??= setTimeout(askNames, 400);
              void tick().then(() => list?.scrollTo({ top: list.scrollHeight }));
            },
          }, { maxEventsPerRelay: 500, maxChars: 4_000_000 });
        }, () => undefined);
      }
    }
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
    return () => { close(); closeZaps?.(); lookups.abort(); if (timer) clearTimeout(timer); };
  });
</script>

<aside class="chat" aria-label="Live chat">
  <header>
    <h2>Chat</h2>
    <p class="muted small">{CHAT_POSTING ? 'Live chat' : 'Read-only on the TV'}</p>
  </header>
  <ol bind:this={list}>
    {#each messages as m (m.id)}
      {@const profile = app.profiles.get(m.pubkey)}
      <li>
        <Avatar picture={profile?.picture ?? ''} name={displayName(m.pubkey, profile)} size="3.2rem" />
        <div>
          {#if ZAPS && m.zapSats}
            <p class="zap">⚡ {m.zapSats.toLocaleString('en')} {m.zapSats === 1 ? 'sat' : 'sats'} from {displayName(m.pubkey, profile)}</p>
            {#if m.text}<p class="text">{m.text}</p>{/if}
          {:else}
            <p class="who">{displayName(m.pubkey, profile)}</p>
            <p class="text">{m.text}</p>
          {/if}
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
  .zap { font-size: var(--text-min); font-weight: 800; color: var(--fg); }
</style>
