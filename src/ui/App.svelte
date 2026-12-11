<script lang="ts">
  import { onMount, tick, untrack } from 'svelte';
  import { CHAT_POSTING, ZAPS } from '../../shared/features.ts';
  import { ACCOUNTS_CHANGED, app } from '../lib/app.svelte.ts';
  import { focusContent, focusEl, focusInitial, focusables, moveFocus, topScope } from '../lib/nav/focus.ts';
  import { isArrow, isBrowserBack, isKeyboardBack, withModifier } from '../lib/nav/keys.ts';
  import AccountButton from './parts/AccountButton.svelte';
  import Logo from './parts/Logo.svelte';
  import Toasts from './parts/Toasts.svelte';
  import Home from './screens/Home.svelte';
  import Player from './screens/Player.svelte';
  import Settings from './screens/Settings.svelte';
  import Icon from './parts/Icon.svelte';
  import AccountMenu from './dialogs/AccountMenu.svelte';
  import ConfirmDialog from './dialogs/ConfirmDialog.svelte';
  import PairDialog from './dialogs/PairDialog.svelte';
  import KeyboardDialog from './dialogs/KeyboardDialog.svelte';
  import PostDialog from './dialogs/PostDialog.svelte';
  import ZapDialog from './dialogs/ZapDialog.svelte';

  let { autostart = true }: { autostart?: boolean } = $props();
  const router = app.router;
  const screen = $derived(router.current.screen);
  const playing = $derived(screen.name === 'player');
  const showVideo = $derived(playing && app.player.audioOnly === false && app.player.state !== 'error');

  let media: HTMLVideoElement;
  let mainEl: HTMLElement;
  /** The open screen's own keys (the player's), asked first. */
  let screenKeys: ((e: KeyboardEvent) => boolean) | null = null;
  /** Coming back to a screen: the element to focus again, once it is there. */
  let pendingKey: string | null = null;

  /**
   * Nothing focused (a screen just opened, or what had the focus went away): focus what we left
   * the screen on, else its first meaningful thing. Home waits while it is still loading.
   */
  function placeFocus() {
    if (router.dialogs.length) return;
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected) return;
    if (pendingKey) {
      const el = focusables(topScope()).find((e) => e.dataset.key === pendingKey);
      if (el) { pendingKey = null; focusEl(el); return; }
      if (mainEl.querySelector('[aria-busy="true"]')) return;
      pendingKey = null;
    }
    if (focusContent(mainEl) === 'none') focusInitial(topScope());
  }

  let lastEntry: unknown = null;
  $effect(() => {
    const entry = router.current;
    if (entry === lastEntry) return;
    const sameScreen = (lastEntry as typeof entry | null)?.screen.name === entry.screen.name;
    lastEntry = entry;
    if (sameScreen) return; // the player moving to the next stream: focus stays
    mainEl.scrollTop = 0;
    pendingKey = router.restoreKey;
    void tick().then(placeFocus);
  });

  // A dialog acting for the signed-in account goes if the account does (signed out, or in as someone else).
  $effect(() => {
    const pairing = app.pairing;
    const index = router.dialogs.findIndex(({ dialog }) => 'pairing' in dialog && dialog.pairing !== undefined && dialog.pairing !== pairing);
    if (index < 0) return;
    untrack(() => { router.closeDialogsFrom(index); app.toast(ACCOUNTS_CHANGED); });
  });

  let lastDialogs = 0;
  $effect(() => {
    const n = router.dialogs.length;
    const opened = n > lastDialogs;
    lastDialogs = n;
    if (opened) void tick().then(() => focusInitial(topScope()));
  });

  onMount(() => {
    app.player.attach(media);
    router.start();
    if (autostart) void app.start();
    const unwatch = app.watchAccount();
    const observer = new MutationObserver(() => placeFocus());
    observer.observe(mainEl, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-busy'] });
    return () => { unwatch(); observer.disconnect(); app.player.detach(); app.stop(); };
  });

  function onKey(e: KeyboardEvent) {
    if (e.defaultPrevented) return;
    if (!router.dialogs.length && screenKeys?.(e)) { e.preventDefault(); return; }
    // Sofa's Back can reach web apps as Alt+Left or BrowserBack: the browser does the going back,
    // as long as nothing here cancels the key.
    if (isBrowserBack(e) || withModifier(e)) return;
    if (isArrow(e)) {
      e.preventDefault();
      pendingKey = null;
      moveFocus(e.key);
      return;
    }
    if (isKeyboardBack(e)) {
      e.preventDefault();
      router.back();
    }
  }
</script>

<svelte:window onkeydown={onKey} />

<!-- One media element for the whole app: it plays sound, and shows pictures on the player. -->
<video bind:this={media} class="media" class:visible={showVideo} playsinline></video>

<div class="page" data-focus-scope>
  {#if !playing}
    <header>
      <Logo />
      <span class="spacer"></span>
      <AccountButton />
      <button class="tab gear" class:active={screen.name === 'settings'} data-focusable data-key="settings" aria-label="Settings" onclick={() => { if (screen.name !== 'settings') router.push({ name: 'settings' }); }}><Icon name="settings" /></button>
    </header>
  {/if}

  <main bind:this={mainEl} class:fullscreen={playing}>
    {#key screen.name}
      {#if screen.name === 'home'}<Home />
      {:else if screen.name === 'settings'}<Settings />
      {:else if screen.name === 'player'}<Player row={screen.row} streamKey={screen.key} onkeys={(h) => (screenKeys = h)} />
      {/if}
    {/key}
  </main>
</div>

{#each router.dialogs as { dialog }, i (i)}
  {#if dialog.kind === 'pair'}<PairDialog again={dialog.again} />
  {:else if dialog.kind === 'account'}<AccountMenu />
  {:else if dialog.kind === 'confirm'}<ConfirmDialog {dialog} />
  <!-- Posting and zaps: only in a build where they are unlocked (a locked build has none of their code: npm run check scans it). -->
  {:else if (CHAT_POSTING || ZAPS) && dialog.kind === 'keyboard'}<KeyboardDialog {dialog} />
  {:else if CHAT_POSTING && dialog.kind === 'post'}<PostDialog {dialog} />
  {:else if ZAPS && dialog.kind === 'zap'}<ZapDialog {dialog} />
  {/if}
{/each}

<Toasts />

<style>
  .media { position: fixed; inset: 0; width: 100%; height: 100%; background: #000; object-fit: contain; opacity: 0; pointer-events: none; z-index: 0; }
  .media.visible { opacity: 1; }
  .page { position: relative; z-index: 1; height: 100%; display: flex; flex-direction: column; }
  header { display: flex; align-items: center; gap: 3rem; padding: 2rem 4rem 1rem; }
  .spacer { flex: 1; }
  .gear { display: inline-grid; place-items: center; padding: 0.9rem; border-radius: 50%; color: var(--muted); }
  .gear.active:not(:focus) { color: var(--fg); background: var(--surface-2); }
  .gear :global(.icon) { width: 2.6rem; height: 2.6rem; }
  main { flex: 1; overflow-y: auto; overflow-x: hidden; padding: 1.5rem 4rem 4rem; scrollbar-width: none; }
  main.fullscreen { padding: 0; }
</style>
