<script lang="ts">
  /**
   * The header's account control, top right (as in Sofa Podcasts). Signed out: "Sign in", which
   * pairs the phone's signer to read the person's public key (and so their follows). Signed in:
   * their picture and name, which opens the account menu (as it does, signed out, while other
   * accounts are still paired on this TV). One button either way.
   */
  import { app } from '../../lib/app.svelte.ts';
  import { displayName } from '../../lib/live/profiles.ts';
  import Avatar from './Avatar.svelte';

  const pubkey = $derived(app.account?.pubkey ?? '');
  const profile = $derived(pubkey ? app.profiles.get(pubkey) : undefined);
  const name = $derived(pubkey ? displayName(pubkey, profile) : '');
</script>

<button class="tab account" class:signed-in={!!pubkey} data-focusable data-key="account" aria-haspopup={pubkey ? 'menu' : 'dialog'} onclick={() => app.router.openDialog({ kind: pubkey || app.accounts.length ? 'account' : 'pair' })}>
  {#if pubkey}
    <Avatar picture={profile?.picture ?? ''} {name} size="3.4rem" />
    <span class="name"><bdi>{name}</bdi></span>
  {:else}Sign in{/if}
</button>

<style>
  .account { display: inline-flex; align-items: center; gap: 0.6rem; padding: 0.7rem 1.8rem; border-radius: 999px; font-size: 1.6rem; font-weight: 800; color: var(--fg); background: var(--surface-2); }
  .account.signed-in { padding: 0.35rem 1.6rem 0.35rem 0.35rem; gap: 1rem; }
  .name { max-width: 22rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>
