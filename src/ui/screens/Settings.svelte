<script lang="ts">
  /** Settings: the relays (read-only here; set in .env), the account, and About. */
  import { app } from '../../lib/app.svelte.ts';
  import { displayName } from '../../lib/live/profiles.ts';

  const pubkey = $derived(app.account?.pubkey ?? '');
  const name = $derived(pubkey ? displayName(pubkey, app.profiles.get(pubkey)) : '');

  function signOut() {
    app.router.openDialog({
      kind: 'confirm', title: 'Sign out?', confirmLabel: 'Sign out', danger: true,
      body: 'Sofa Live forgets who you are on this TV and stops showing “From people you follow”. You can sign in again at any time.',
      onConfirm: () => { app.signOut(); app.toast('Signed out'); },
    });
  }
</script>

<section class="settings">
  <h1>Settings</h1>

  <div class="group">
    <h2>Nostr</h2>
    <div class="item">
      <div>
        <h3>{pubkey ? `Signed in as ${name}` : 'Not signed in'}</h3>
        <p class="muted small">{pubkey ? 'Read-only: your follow list puts streams from people you follow first. Sofa Live never posts.' : 'Sign in with your phone’s signer app to see streams from people you follow first. Optional.'}</p>
      </div>
      <div class="row">
        {#if pubkey}<button class="btn danger" data-focusable data-autofocus data-key="sign-out" onclick={signOut}>Sign out</button>
        {:else}<button class="btn" data-focusable data-autofocus data-key="sign-in" onclick={() => app.router.openDialog({ kind: 'pair' })}>Sign in</button>{/if}
      </div>
    </div>
    <div class="item">
      <div>
        <h3>Relays</h3>
        <p class="muted small">Where live streams, profiles and chat are read from. Change them with NOSTR_RELAYS in the app’s .env file.</p>
        <p class="relays">{#each app.config.relays as relay, i (relay)}{#if i}<span class="sep muted">·</span>{/if}<code>{relay}</code>{/each}</p>
      </div>
    </div>
  </div>

  <div class="group">
    <h2>About</h2>
    <!-- Focusable (to read, nothing to press), so Down always reaches it, however long the page. -->
    <div class="item about" data-focusable data-key="about" tabindex="-1" role="group" aria-label="About Sofa Live">
      <div class="app">
        <img class="mark" src="/icon.svg" alt="" />
        <div>
          <h3>Sofa Live {app.config.version || __APP_VERSION__}</h3>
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
  .sep { margin: 0 0.8rem; }
  code { font-size: var(--text-min); color: var(--fg); }
  .about { padding: 2rem 2.4rem; }
  .app { display: flex; gap: 2rem; align-items: center; }
  .mark { width: 7rem; height: 7rem; flex: none; }
  .maker { display: grid; justify-items: center; gap: 0.4rem; flex: none; }
  .maker img { width: 11rem; height: auto; }
</style>
