<script lang="ts">
  /**
   * A chat message, exactly as it will be posted (CHAT_POSTING): Post or Cancel. Post asks the
   * phone to sign it, then sends it to the relays. Bound to the pairing it was opened for.
   */
  import { untrack } from 'svelte';
  import { app } from '../../lib/app.svelte.ts';
  import type { Dialog } from '../../lib/nav/router.svelte.ts';
  import Frame from './Frame.svelte';

  let { dialog }: { dialog: Extract<Dialog, { kind: 'post' }> } = $props();
  const { address, text, pairing } = untrack(() => dialog);
  let step = $state<'review' | 'signing' | 'failed'>('review');
  let error = $state('');
  const abort = new AbortController();

  async function post() {
    if (step === 'signing') return;
    step = 'signing';
    error = '';
    try {
      const result = await app.postChat(address, text, pairing, abort.signal);
      if (abort.signal.aborted) return;
      if (!result.ok.length) throw new Error('No relay took it. Try again.');
      app.toast('Posted to chat', 'ok');
      app.router.closeDialog();
    } catch (e) {
      if (abort.signal.aborted) return;
      error = (e as Error).message || 'That didn’t work. Try again.';
      step = 'failed';
    }
  }

  $effect(() => () => abort.abort(new Error('Closed')));
</script>

<Frame title="Post to chat?">
  <p class="muted small">This is exactly what will be posted, publicly, as you:</p>
  <blockquote class="text" data-key="post-text">{text}</blockquote>
  {#if step === 'signing'}<p role="status">Approve it on your phone…</p>{/if}
  {#if error}<p class="error" role="alert">{error}</p>{/if}
  <div class="row">
    <button class="btn" data-focusable data-autofocus data-key="post-cancel" onclick={() => app.router.closeDialog()}>Cancel</button>
    <button class="btn primary" data-focusable data-key="post-send" disabled={step === 'signing'} onclick={post}>Post</button>
  </div>
</Frame>

<style>
  .text { margin: 0; padding: 1.4rem 1.8rem; border-radius: var(--radius); background: var(--surface-2); font-size: 2rem; overflow-wrap: anywhere; white-space: pre-wrap; }
  .error { color: var(--danger); }
</style>
