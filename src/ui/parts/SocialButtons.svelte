<script lang="ts">
  /**
   * The player's posting and zap buttons, beside Pause and Chat: only in a build where they are
   * unlocked (CHAT_POSTING, ZAPS), loaded only there. "Say something" shows while the chat is open.
   */
  import { CHAT_POSTING, ZAPS } from '../../../shared/features.ts';
  import { app } from '../../lib/app.svelte.ts';
  import { cleanPost, MAX_CHAT_TEXT } from '../../lib/live/chat.ts';
  import type { LiveStream } from '../../lib/live/streams.ts';
  import { UNPROVEN } from '../../lib/zaps.ts';
  import { whenCanPost } from '../social.ts';
  import Icon from './Icon.svelte';

  let { stream, chatOpen }: { stream: LiveStream; chatOpen: boolean } = $props();

  function say() {
    const address = stream.address;
    whenCanPost((pairing) => {
      app.router.openDialog({
        kind: 'keyboard', title: 'Say something', submitLabel: 'Next', pairing,
        hint: `Your message to the stream’s chat, up to ${MAX_CHAT_TEXT} characters. You’ll see it before it’s posted.`,
        onSubmit: (value) => {
          const text = cleanPost(value);
          if (!text) { app.toast('Type a message first'); return; }
          // The keyboard goes, and the exact message is shown instead.
          app.router.closeDialog(() => app.router.openDialog({ kind: 'post', address, text, pairing }));
        },
      });
    });
  }

  function zap() {
    // Bound to the account if signed in; if not, signing in from it is fine.
    app.router.openDialog({ kind: 'zap', stream, pairing: app.pairing ?? undefined });
  }
</script>

{#if CHAT_POSTING && chatOpen}
  <button class="btn" data-focusable data-key="say" onclick={say}><Icon name="say" />Say something</button>
{/if}
{#if ZAPS}
  <!-- Only a host who proved they host this stream can be zapped. -->
  {#if stream.hostProven}<button class="btn" data-focusable data-key="zap" onclick={zap}><Icon name="bolt" />Zap</button>
  {:else}<p class="unproven muted small" data-key="zap-unproven">{UNPROVEN}</p>{/if}
{/if}

<style>
  .unproven { display: inline-flex; align-items: center; gap: 0.6rem; }
</style>
