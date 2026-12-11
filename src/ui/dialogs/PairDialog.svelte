<script lang="ts">
  /**
   * Sign in: a nostrconnect:// QR code for the phone's signer app. The TV gets the person's
   * public key and keeps the session (never their private key), and hangs up once it has them.
   */
  import { onMount } from 'svelte';
  import { app, SIGN_IN_FAILED } from '../../lib/app.svelte.ts';
  import { CHAT_POSTING, FOLLOWING, ZAPS } from '../../../shared/features.ts';
  import { startPairing, type Pairing } from '../../lib/nostr/account.ts';
  import QrCode from '../parts/QrCode.svelte';
  import Frame from './Frame.svelte';

  let pairing = $state<Pairing | null>(null);
  // Why the last try failed: no phone answered, or it did but this TV couldn't save the sign-in.
  let failed = $state<'no-answer' | 'not-saved' | null>(null);
  let gone = false;

  function begin() {
    failed = null;
    pairing?.cancel();
    // No config, no relays: nothing to pair over (and no relay the owner didn't choose).
    if (!app.relays.length) { pairing = null; failed = 'no-answer'; return; }
    const mine = pairing = startPairing({ relays: app.relays, appName: 'Sofa Live' });
    mine.paired.then(async (paired) => {
      if (gone || pairing !== mine) return;
      // Not saved on this TV: not signed in (and nobody else is shown as if they were).
      const saved = await app.signIn(paired, () => !gone && pairing === mine);
      if (gone || pairing !== mine) return;
      if (!saved) { app.toast(SIGN_IN_FAILED, 'error'); failed = 'not-saved'; return; }
      app.toast('Signed in', 'ok');
      app.router.closeDialog();
    }, () => {
      if (gone || pairing !== mine) return;
      failed = 'no-answer';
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
      {#if failed === 'not-saved'}
        <p data-key="pair-failed">Your phone answered, but this TV couldn’t save your sign-in. Try again?</p>
      {:else if failed}
        <p data-key="pair-failed">No answer from a signer app. Try again?</p>
      {:else}
        <p>Scan this with your signer app (Amber, for example), then approve on your phone.</p>
      {/if}
      <p class="muted small">{CHAT_POSTING || ZAPS ? 'Sofa Live uses your public key to show streams from people you follow. It posts only when you choose to, and your phone approves each post. Your private key never leaves your phone.' : FOLLOWING ? 'Sofa Live uses your public key to show streams from people you follow. It changes your follow list only when you choose Follow or Unfollow, and your phone approves each change. Your private key never leaves your phone.' : 'Sofa Live asks only for your public key, to show streams from people you follow. It can’t post anything, and your private key never leaves your phone.'}</p>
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
