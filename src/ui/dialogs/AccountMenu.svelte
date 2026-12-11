<script lang="ts">
  /**
   * The account menu, dropped down from the account button: who is signed in (shown, not
   * focusable), what that is used for, and Sign out. Back closes it.
   */
  import { CHAT_POSTING, FOLLOWING, ZAPS } from '../../../shared/features.ts';
  import { app, sayHowSignOutWent } from '../../lib/app.svelte.ts';
  import { displayName } from '../../lib/live/profiles.ts';
  import { shortNpub } from '../../lib/nostr/text.ts';
  import Avatar from '../parts/Avatar.svelte';

  const router = app.router;
  /** Anything in this build can post (a chat message, a zap request). */
  const POSTS = CHAT_POSTING || ZAPS;
  const pubkey = $derived(app.account?.pubkey ?? '');
  const profile = $derived(pubkey ? app.profiles.get(pubkey) : undefined);
  const name = $derived(pubkey ? displayName(pubkey, profile) : '');

  function signOut() {
    // Bound to this pairing: closed if another account is signed in by then, and refused if so.
    const pairing = app.pairing;
    router.closeDialog(() => router.openDialog({
      kind: 'confirm', title: 'Sign out?', confirmLabel: 'Sign out', danger: true,
      body: 'Sofa Live forgets who you are on this TV and stops showing “From people you follow”. You can sign in again at any time.',
      onConfirm: () => sayHowSignOutWent(app.signOut(pairing)),
      pairing,
    }));
  }
</script>

<div class="layer">
  <div class="menu" data-focus-scope role="dialog" aria-modal="true" aria-label="Your account">
    <div class="who">
      <Avatar picture={profile?.picture ?? ''} {name} size="6rem" />
      <div class="names">
        <p class="name"><bdi>{name}</bdi></p>
        {#if pubkey && profile?.name}<p class="muted small">{shortNpub(pubkey)}</p>{/if}
      </div>
    </div>
    <p class="muted small">{POSTS
      ? 'Sofa Live uses your follow list to put streams from people you follow first. It posts only when you choose to (after “Allow posting”), and your phone approves each one.'
      : FOLLOWING ? 'Sofa Live uses your follow list to put streams from people you follow first. It changes that list only when you choose Follow or Unfollow in the player, and your phone approves each change.'
      : 'Read-only: Sofa Live uses your follow list to put streams from people you follow first. It never posts.'}</p>
    <button class="btn item danger" data-focusable data-autofocus data-key="account-sign-out" onclick={signOut}>Sign out</button>
  </div>
</div>

<style>
  .layer { position: fixed; inset: 0; z-index: 30; background: rgba(6, 8, 10, 0.5); }
  .menu { position: absolute; top: 7.4rem; right: 4rem; width: 38rem; display: grid; gap: 1.8rem; padding: 2.2rem; border-radius: 2rem; background: var(--surface); box-shadow: 0 2rem 6rem rgba(0, 0, 0, 0.6); }
  .who { display: flex; align-items: center; gap: 1.4rem; min-width: 0; }
  .names { min-width: 0; display: grid; gap: 0.3rem; }
  .name { font-size: 2rem; font-weight: 800; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .item { width: 100%; justify-content: flex-start; }
</style>
