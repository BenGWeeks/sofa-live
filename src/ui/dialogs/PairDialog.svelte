<script lang="ts">
  /**
   * Sign in: a nostrconnect:// QR code for the phone's signer app. The TV asks only for the
   * person's public key, never holds their private key, and hangs up once it has the key.
   */
  import { onMount } from 'svelte';
  import { app } from '../../lib/app.svelte.ts';
  import { startPairing, type Pairing } from '../../lib/nostr/account.ts';
  import QrCode from '../parts/QrCode.svelte';
  import Frame from './Frame.svelte';

  let pairing = $state<Pairing | null>(null);
  let failed = $state(false);
  let gone = false;

  function begin() {
    failed = false;
    pairing?.cancel();
    // No config, no relays: nothing to pair over (and no relay the owner didn't choose).
    if (!app.relays.length) { pairing = null; failed = true; return; }
    const mine = pairing = startPairing({ relays: app.relays, appName: 'Sofa Live' });
    mine.pubkey.then((pubkey) => {
      if (gone || pairing !== mine) return;
      app.signIn(pubkey);
      app.toast('Signed in', 'ok');
      app.router.closeDialog();
    }, () => {
      if (gone || pairing !== mine) return;
      failed = true;
    });
  }

  onMount(() => {
    begin();
    // Back (or leaving any other way) gives up at once: a late answer from the phone signs nobody in.
    return () => { gone = true; pairing?.cancel(); };
  });
</script>

<Frame title="Sign in with Nostr" wide>
  <div class="pair">
    {#if pairing}<QrCode text={pairing.uri} />{/if}
    <div class="side">
      {#if failed}
        <p>No answer from a signer app. Try again?</p>
      {:else}
        <p>Scan this with your signer app (Amber, for example), then approve on your phone.</p>
      {/if}
      <p class="muted small">Sofa Live asks only for your public key, to show streams from people you follow. It can’t post anything, and your private key never leaves your phone.</p>
      <div class="row">
        <button class="btn" data-focusable data-autofocus onclick={() => app.router.closeDialog()}>Cancel</button>
        {#if failed}<button class="btn" data-focusable onclick={begin}>Try again</button>{/if}
      </div>
    </div>
  </div>
</Frame>

<style>
  .pair { display: grid; grid-template-columns: auto 1fr; gap: 3rem; align-items: center; }
  .side { display: grid; gap: 1.6rem; }
</style>
