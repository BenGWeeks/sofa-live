<script lang="ts">
  /**
   * Sign in: a nostrconnect:// QR code for the phone's signer app. The TV gets the person's
   * public key and keeps the session (never their private key), and hangs up once it has them.
   * Signed in already: Add account (the new one is made active). `again`: Pair again, for a paired
   * account whose phone stopped answering; its new session replaces the old, and its data stays
   * (a different person scanning it is added as a new account). Bound to the active pairing when
   * it opened and, for Pair again, to that account's pairing: on the first change seen (here or
   * from another window) the code is cancelled and the dialog closes. The guard is the accounts'
   * change count, recorded when it opened: if it has moved by the time the answer is saved
   * (checked under the lock), whatever happened meanwhile, the answer is dropped.
   */
  import { onMount, untrack } from 'svelte';
  import { ACCOUNTS_CHANGED, ACCOUNTS_FULL, app, holds, SIGN_IN_FAILED } from '../../lib/app.svelte.ts';
  import { CHAT_POSTING, FOLLOWING, ZAPS } from '../../../shared/features.ts';
  import { MAX_ACCOUNTS, pairingId, startPairing, type Pairing } from '../../lib/nostr/account.ts';
  import { nameOf } from '../accounts.ts';
  import QrCode from '../parts/QrCode.svelte';
  import Frame from './Frame.svelte';

  let { again }: { again?: string } = $props();
  let pairing = $state<Pairing | null>(null);
  // Why the last try failed: no phone answered, it did but this TV couldn't save the sign-in, or
  // this would be a fifth account.
  let failed = $state<'no-answer' | 'not-saved' | 'full' | null>(null);
  // What this dialog was opened for, fixed then: the active pairing and (Pair again) the one it replaces.
  let bound = untrack(() => {
    const target = again ? app.accounts.find((a) => a.pubkey === again) : undefined;
    return { active: app.pairing, rev: app.accountsRev(), ...(target ? { target: pairingId(target) } : {}) };
  });
  const title = $derived(again ? `Pair ${nameOf(again)} again` : app.account ? 'Add an account' : 'Sign in with Nostr');
  let gone = false;
  /** Our own sign-in is being saved: the change it makes is not one to close early for (the count, checked under the lock, guards it). */
  let saving = false;
  $effect(() => {
    const ok = holds(bound, app.account, app.accounts);
    if (ok || saving || gone) return;
    untrack(() => {
      gone = true; // the code is cancelled as the dialog closes (onMount's cleanup)
      app.toast(ACCOUNTS_CHANGED, 'error');
      app.router.closeDialog();
    });
  });

  function begin() {
    failed = null;
    // Try again, still for the same accounts: counted from now (a failed save of ours moved the count).
    if (holds(bound, app.account, app.accounts)) bound = { ...bound, rev: app.accountsRev() };
    pairing?.cancel();
    // No config, no relays: nothing to pair over (and no relay the owner didn't choose).
    if (!app.relays.length) { pairing = null; failed = 'no-answer'; return; }
    // Four paired already: nobody is dropped to make room (Pair again replaces one, so it may go on).
    if (!again && app.accounts.length >= MAX_ACCOUNTS) { pairing = null; failed = 'full'; return; }
    const mine = pairing = startPairing({ relays: app.relays, appName: 'Sofa Live' });
    mine.paired.then(async (paired) => {
      if (gone || pairing !== mine) return;
      // Not saved on this TV: not signed in (and nobody else is shown as if they were).
      saving = true;
      // The effect above sees our own change while this is set (it runs before signIn returns).
      // Anything thrown is taken as not saved (said, never left unhandled).
      const saved = await app.signIn(paired, () => !gone && pairing === mine, bound).catch(() => false as const).finally(() => { saving = false; });
      if (gone || pairing !== mine) return;
      if (saved === 'changed') { app.toast(ACCOUNTS_CHANGED, 'error'); app.router.closeDialog(); return; }
      // Not taken: the code is spent, so it goes; Try again gives a fresh one (for the same account).
      if (saved === 'full') { app.toast(ACCOUNTS_FULL, 'error'); pairing = null; failed = 'full'; return; }
      if (!saved) { app.toast(SIGN_IN_FAILED, 'error'); pairing = null; failed = 'not-saved'; return; }
      // Pair again for the account already active stays as it was; for another, it is now the one signed in.
      const name = nameOf(paired.pubkey);
      app.toast(paired.pubkey !== again ? `Signed in as ${name}` : bound.active === bound.target ? 'Paired again' : `Paired again. Signed in as ${name}`, 'ok');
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

<Frame {title} wide>
  <div class="pair">
    {#if pairing}<QrCode text={pairing.uri} />{/if}
    <div class="side">
      {#if failed === 'full'}
        <p data-key="pair-failed">{ACCOUNTS_FULL}</p>
      {:else if failed === 'not-saved'}
        <p data-key="pair-failed">Your phone answered, but this TV couldn’t save your sign-in. Try again?</p>
      {:else if failed}
        <p data-key="pair-failed">No answer from a signer app. Try again?</p>
      {:else}
        <p>Scan this with your signer app (Amber, for example), then approve on your phone.</p>
      {/if}
      <p class="muted small">{CHAT_POSTING || ZAPS ? 'Sofa Live uses your public key to show streams from people you follow. It posts only when you choose to, and your phone approves each post. Your private key never leaves your phone.' : FOLLOWING ? 'Sofa Live uses your public key to show streams from people you follow. It changes your follow list only when you choose Follow or Unfollow, and your phone approves each change. Your private key never leaves your phone.' : 'Sofa Live asks only for your public key, to show streams from people you follow. It can’t post anything, and your private key never leaves your phone.'}</p>
      <div class="row">
        <button class="btn" data-focusable data-autofocus onclick={() => app.router.closeDialog()}>Cancel</button>
        {#if failed && (failed !== 'full' || again)}<button class="btn" data-focusable data-key="pair-try-again" onclick={begin}>Try again</button>{/if}
      </div>
    </div>
  </div>
</Frame>

<style>
  .pair { display: grid; grid-template-columns: auto 1fr; gap: 3rem; align-items: center; }
  .side { display: grid; gap: 1.6rem; }
</style>
