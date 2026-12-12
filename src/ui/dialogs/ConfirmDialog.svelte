<script lang="ts">
  import { app } from '../../lib/app.svelte.ts';
  import type { Dialog } from '../../lib/nav/router.svelte.ts';
  import Frame from './Frame.svelte';
  let { dialog }: { dialog: Extract<Dialog, { kind: 'confirm' }> } = $props();
</script>

<Frame title={dialog.title}>
  <p class="muted">{dialog.body}</p>
  <div class="row">
    <button class="btn" data-focusable data-autofocus onclick={() => app.router.closeDialog()}>{dialog.dismissLabel ?? 'Cancel'}</button>
    <button class="btn" class:danger={dialog.danger} data-focusable onclick={() => app.router.closeDialog(dialog.onConfirm)}>{dialog.confirmLabel}</button>
  </div>
</Frame>
