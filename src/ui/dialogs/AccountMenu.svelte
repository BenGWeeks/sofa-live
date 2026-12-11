<script lang="ts">
  /**
   * The account menu, dropped down from the account button: every account paired on this TV,
   * the active one marked "Signed in". Choosing another switches to it at once (no phone
   * needed). Each has Sign out (asked first), and Pair again if its phone stopped answering.
   * Add account pairs another, up to MAX_ACCOUNTS. Back closes it.
   */
  import { onMount } from 'svelte';
  import { CHAT_POSTING, FOLLOWING, ZAPS } from '../../../shared/features.ts';
  import { ACCOUNTS_FULL, app } from '../../lib/app.svelte.ts';
  import { MAX_ACCOUNTS } from '../../lib/nostr/account.ts';
  import { shortNpub } from '../../lib/nostr/text.ts';
  import { askSignOut, nameOf, pair, switchTo } from '../accounts.ts';
  import Avatar from '../parts/Avatar.svelte';

  /** Anything in this build can post (a chat message, a zap request). */
  const POSTS = CHAT_POSTING || ZAPS;
  const active = $derived(app.account?.pubkey ?? '');

  onMount(() => { void app.wantProfiles(app.accounts.map((a) => a.pubkey)); });
</script>

<div class="layer">
  <div class="menu" data-focus-scope role="dialog" aria-modal="true" aria-label="Your accounts">
    <ul class="accounts">
      {#each app.accounts as account, i (account.pubkey)}
        {@const on = account.pubkey === active}
        {@const name = nameOf(account.pubkey)}
        {@const profile = app.profiles.get(account.pubkey)}
        <li class="account">
          <button class="who" data-focusable data-key={`account-${i}`} data-autofocus={on || (!active && i === 0) ? '' : undefined} aria-current={on ? 'true' : undefined} onclick={() => switchTo(account.pubkey)}>
            <Avatar picture={profile?.picture ?? ''} {name} size="5rem" />
            <span class="names">
              <span class="name"><bdi>{name}</bdi></span>
              <span class="tags">
                {#if on}<span class="pill on" data-key={`account-active-${i}`}>Signed in</span>{/if}
                {#if account.silent}<span class="pill silent" data-key={`account-silent-${i}`}>Phone not answering</span>{/if}
                {#if !on && !account.silent && profile?.name}<span class="muted small">{shortNpub(account.pubkey)}</span>{/if}
              </span>
            </span>
          </button>
          {#if account.silent}<button class="btn" data-focusable data-key={`account-pair-again-${i}`} onclick={() => pair(account.pubkey)}>Pair again</button>{/if}
          <button class="btn danger-on-focus" data-focusable data-key={on ? 'account-sign-out' : `account-sign-out-${i}`} aria-label={`Sign out of ${name}`} onclick={() => askSignOut(account)}>Sign out</button>
        </li>
      {/each}
    </ul>
    {#if app.accounts.length < MAX_ACCOUNTS}
      <button class="btn item" data-focusable data-key="account-add" onclick={() => pair()}>Add account</button>
    {:else}
      <p class="small" data-key="accounts-full">{ACCOUNTS_FULL}</p>
    {/if}
    <p class="muted small">{POSTS
      ? 'Sofa Live uses your follow list to put streams from people you follow first. It posts only when you choose to (after “Allow posting”), and your phone approves each one.'
      : FOLLOWING ? 'Sofa Live uses your follow list to put streams from people you follow first. It changes that list only when you choose Follow or Unfollow in the player, and your phone approves each change.'
      : 'Read-only: Sofa Live uses your follow list to put streams from people you follow first. It never posts.'}</p>
  </div>
</div>

<style>
  .layer { position: fixed; inset: 0; z-index: 30; background: rgba(6, 8, 10, 0.5); }
  /* Never taller than the screen below the header: then the list of accounts scrolls (the focus rules keep the focused row in view). */
  .menu { position: absolute; top: 7.4rem; right: 4rem; width: 56rem; max-height: calc(100vh - 9.4rem); display: flex; flex-direction: column; gap: 1.8rem; padding: 2.2rem; border-radius: 2rem; background: var(--surface); box-shadow: 0 2rem 6rem rgba(0, 0, 0, 0.6); }
  .menu > :not(.accounts) { flex: none; }
  .accounts { flex: 0 1 auto; min-height: 0; overflow-y: auto; list-style: none; margin: 0; padding: 0.3rem; display: grid; align-content: start; gap: 1rem; }
  .account { display: flex; align-items: center; gap: 1rem; }
  .who { flex: 1; min-width: 0; display: flex; align-items: center; gap: 1.4rem; padding: 0.8rem 1.4rem 0.8rem 0.8rem; border-radius: 1.6rem; background: var(--surface-2); }
  .who:focus { outline: none; background: var(--focus); color: var(--focus-ink); }
  .who:focus .pill, .who:focus .muted { color: var(--focus-ink); background: rgba(13, 16, 19, 0.15); }
  .who:focus .muted { padding: 0.1rem 0.9rem; border-radius: 999px; }
  .pill { white-space: nowrap; }
  .names { min-width: 0; display: grid; gap: 0.3rem; }
  .name { font-size: 2rem; font-weight: 800; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .tags { display: flex; gap: 0.8rem; align-items: center; flex-wrap: wrap; }
  .pill.on { color: var(--fg); background: var(--surface-3); font-weight: 800; }
  .pill.silent { color: var(--danger); background: var(--surface-3); font-weight: 800; }
  .item { width: 100%; justify-content: flex-start; }
</style>
