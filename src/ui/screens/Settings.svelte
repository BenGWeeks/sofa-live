<script lang="ts">
  /** Settings: the family filter, the account, the relays (read-only here; set in .env), and About. */
  import { CHAT_POSTING, FOLLOWING, ZAPS } from '../../../shared/features.ts';
  import { app, SAVE_FAILED, sayHowApprovalWent, shortRelay, ALWAYS_WAIT_LABEL, alwaysWaiting, SKIP_CONFIRM_BODY, SKIP_CONFIRM_LABEL, SKIP_LABEL, skipConfirmTitle } from '../../lib/app.svelte.ts';
  import { askSignOut } from '../accounts.ts';
  import { displayName } from '../../lib/live/profiles.ts';

  const POSTS = CHAT_POSTING || ZAPS;

  const pubkey = $derived(app.account?.pubkey ?? '');
  const name = $derived(pubkey ? displayName(pubkey, app.profiles.get(pubkey)) : '');

  function signOut() {
    if (app.account) askSignOut(app.account);
  }

  function toggleAdult() {
    if (!app.settings.hideAdult) {
      if (app.setHideAdult(true)) app.toast('Adult streams hidden'); else app.toast(SAVE_FAILED, 'error');
      return;
    }
    app.router.openDialog({
      kind: 'confirm', title: 'Show adult streams?', confirmLabel: 'Show them',
      body: 'Streams their makers marked for adults (a content warning, an nsfw tag, or 🔞) will be listed, with an 18+ tag. Anyone using this TV will see them.',
      onConfirm: () => { if (app.setHideAdult(false)) app.toast('Adult streams shown, tagged 18+'); else app.toast(SAVE_FAILED, 'error'); },
    });
  }

  const followRelays = $derived(FOLLOWING && pubkey ? app.followRelays : null);

  function skipWhenDown(relay: string) {
    const pairing = app.pairing;
    app.router.openDialog({
      kind: 'confirm', title: skipConfirmTitle(relay), body: SKIP_CONFIRM_BODY, confirmLabel: SKIP_CONFIRM_LABEL, danger: true, pairing,
      onConfirm: () => { void app.skipRelayWhenDown(pairing, relay).then((done) => { if (done) app.toast(`${shortRelay(relay)} will be skipped when it can’t be reached or read`); }); },
    });
  }

  function alwaysWait(relay: string) {
    void app.alwaysWaitFor(app.pairing, relay).then((done) => { if (done) app.toast(alwaysWaiting(relay)); });
  }


  function allowPosting() {
    if (!POSTS) return;
    const pairing = app.pairing;
    app.router.openDialog({
      kind: 'confirm', title: 'Allow posting to Nostr?', confirmLabel: 'Allow posting', pairing,
      body: 'Posts on Nostr are public and permanent: they can’t really be deleted. Sofa Live only posts when you choose to (a chat message, or a zap), shows you exactly what it will post first, and your signer app on your phone approves each one.',
      onConfirm: () => { sayHowApprovalWent(app.approve(pairing)); },
    });
  }
</script>

<section class="settings">
  <h1>Settings</h1>

  <div class="group">
    <h2>Family</h2>
    <div class="item">
      <div>
        <h3>Hide adult streams</h3>
        <p class="muted small">Leaves out streams their makers marked for adults. When it’s off, they show with an 18+ tag.</p>
      </div>
      <div class="row">
        <button class="btn toggle" class:on={app.settings.hideAdult} role="switch" aria-checked={app.settings.hideAdult} data-focusable data-key="hide-adult" onclick={toggleAdult}>{app.settings.hideAdult ? 'On' : 'Off'}</button>
      </div>
    </div>
  </div>

  <div class="group">
    <h2>Nostr</h2>
    <div class="item">
      <div>
        <h3>{pubkey ? `Signed in as ${name}` : 'Not signed in'}</h3>
        <p class="muted small">{pubkey ? (POSTS ? 'Your follow list puts streams from people you follow first. Sofa Live posts only when you choose to, and your phone approves each post.' : FOLLOWING ? 'Your follow list puts streams from people you follow first. Sofa Live changes it only when you choose Follow or Unfollow in the player, and your phone approves each change.' : 'Read-only: your follow list puts streams from people you follow first. Sofa Live never posts.') : 'Sign in with your phone’s signer app to see streams from people you follow first. Optional.'}</p>
      </div>
      <div class="row">
        {#if POSTS && pubkey && app.account?.session && !app.approved}<button class="btn" data-focusable data-key="allow-posting" onclick={allowPosting}>Allow posting</button>{/if}
        {#if pubkey || app.accounts.length}<button class="btn" data-focusable data-key="accounts" onclick={() => app.router.openDialog({ kind: 'account' })}>Accounts</button>{/if}
        {#if pubkey}<button class="btn danger" data-focusable data-autofocus data-key="sign-out" onclick={signOut}>Sign out</button>
        {:else}<button class="btn" data-focusable data-autofocus data-key="sign-in" onclick={() => app.router.openDialog({ kind: 'pair' })}>Sign in</button>{/if}
      </div>
    </div>
    <div class="item">
      <div>
        <h3>Relays</h3>
        <p class="muted small">Where live streams, profiles and chat are read from. Change them with NOSTR_RELAYS in the app’s .env file.</p>
        <p class="relays">{#each app.relays as relay, i (relay)}{#if i}<span class="sep muted">·</span>{/if}<code>{relay}</code>{/each}</p>
      </div>
    </div>
    {#if followRelays?.skippable.length}
      <div class="item">
        <div>
          <h3>Relays checked for your follow list</h3>
          <p class="muted small">Before each Follow or Unfollow, Sofa Live also checks these older relays, in case your newest follow list is only there. They aren’t in your current relay list, so you can let Follow skip one when it can’t be reached.</p>
          {#each followRelays.skippable as relay (relay)}
            <div class="row relay-row"><code>{shortRelay(relay)}</code><button class="btn" data-focusable data-key={`skip:${relay}`} onclick={() => skipWhenDown(relay)}>{SKIP_LABEL}</button></div>
          {/each}
        </div>
      </div>
    {/if}
    {#if followRelays?.skipped.length}
      <div class="item">
        <div>
          <h3>Relays skipped when down</h3>
          <p class="muted small">Still checked when they can be reached. To make Follow wait for one every time, choose Always wait for it.</p>
          {#each followRelays.skipped as relay (relay)}
            <div class="row relay-row"><code>{shortRelay(relay)}</code><button class="btn" data-focusable data-key={`always-wait:${relay}`} onclick={() => alwaysWait(relay)}>{ALWAYS_WAIT_LABEL}</button></div>
          {/each}
        </div>
      </div>
    {/if}
  </div>

  <div class="group">
    <h2>About</h2>
    <!-- Focusable (to read, nothing to press), so Down always reaches it, however long the page. -->
    <div class="item about" data-focusable data-key="about" tabindex="-1" role="group" aria-label="About Sofa Live">
      <div class="app">
        <img class="mark" src="/icon.svg" alt="" />
        <div>
          <h3>Sofa Live {app.config?.version || __APP_VERSION__}</h3>
          <p class="muted small">Nostr live streams (NIP-53), the same ones zap.stream and other Nostr clients show. Watch and listen only.</p>
          <p class="muted small">MIT licence.</p>
        </div>
      </div>
      <div class="maker"><span class="muted small">by</span><img src="/brand/knowall.png" alt="KnowAll AI" /></div>
    </div>
  </div>
</section>

<style>
  .settings { max-width: 110rem; display: grid; gap: 1rem; padding-bottom: 4rem; }
  .group { margin-top: 2.6rem; display: grid; gap: 1rem; }
  .group h2 { margin-bottom: 0.4rem; }
  .item { display: flex; justify-content: space-between; align-items: center; gap: 3rem; padding: 1.4rem 2rem; border-radius: var(--radius); background: var(--surface); }
  .item:focus-within { background: var(--surface-2); }
  .item:focus-within .btn:not(:focus) { background: var(--surface-3); }
  .item h3 { font-size: 1.9rem; margin-bottom: 0.3rem; }
  .item > div:first-child { min-width: 0; flex: 1; }
  .relays { margin-top: 0.6rem; }
  .relay-row { margin-top: 0.5rem; align-items: center; gap: 1rem; }
  .toggle { min-width: 9rem; justify-content: center; }
  .toggle.on:not(:focus) { background: var(--surface-3); box-shadow: inset 0 0 0 0.2rem var(--fg); }
  .sep { margin: 0 0.8rem; }
  code { font-size: var(--text-min); color: var(--fg); }
  .about { padding: 2rem 2.4rem; }
  .app { display: flex; gap: 2rem; align-items: center; }
  .mark { width: 7rem; height: 7rem; flex: none; }
  .maker { display: grid; justify-items: center; gap: 0.4rem; flex: none; }
  .maker img { width: 11rem; height: auto; }
</style>
