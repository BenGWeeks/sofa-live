<script lang="ts" module>
  /** How long the overlay stays after a key. */
  export const OVERLAY_MS = 4000;
  /** How often the player's clock moves on (so a stream ageing out leaves Up and Down, and the hint). */
  export const CLOCK_MS = 5000;
</script>

<script lang="ts">
  /**
   * The player, full screen. Video plays in the App's <video>; a stream with sound only (radio)
   * shows its picture large with a gentle equaliser instead.
   *
   * Keys: OK or Play/Pause pauses and plays (playing again goes back to live; there is no
   * seeking). Up/Down or Channel go to the previous/next stream of the row it was opened from.
   * The Chat button shows the read-only chat. Back leaves. Any key shows the overlay (title,
   * host, viewers, LIVE) for 4 seconds.
   *
   * Sofa sends the remote's transport buttons (Play, Pause, Stop) through MPRIS, which reaches
   * the page as Media Session actions, so those are handled here: Stop leaves the player. Its
   * Info button opens Sofa's own guide, so the chat has no remote shortcut through Sofa (an
   * Info or F9 key press, from a keyboard, still toggles it).
   */
  import { onMount, tick, untrack } from 'svelte';
  import { CHAT_POSTING, FOLLOWING, ZAPS } from '../../../shared/features.ts';
  import { ADULT_HIDDEN, app, STREAM_ENDED, type Current } from '../../lib/app.svelte.ts';
  import { isNewer } from '../../lib/live/streams.ts';
  import { focusEl } from '../../lib/nav/focus.ts';
  import { isChannel, isInfo, isOk, withModifier } from '../../lib/nav/keys.ts';
  import { displayName } from '../../lib/live/profiles.ts';
  import { viewersLabel, type LiveStream, type Row } from '../../lib/live/streams.ts';
  import Artwork from '../parts/Artwork.svelte';
  import Avatar from '../parts/Avatar.svelte';
  import ChatPanel from '../parts/ChatPanel.svelte';
  import SocialButtons from '../parts/SocialButtons.svelte';
  import FollowButton from '../parts/FollowButton.svelte';
  import Equaliser from '../parts/Equaliser.svelte';
  import Icon from '../parts/Icon.svelte';

  let { row, streamKey, onkeys }: { row: Row['id']; streamKey: string; onkeys: (handler: ((e: KeyboardEvent) => boolean) | null) => void } = $props();

  const player = app.player;
  // The row's order as it was when the player opened: Up and Down go along it, even if Home changes.
  const list: LiveStream[] = untrack(() => [...app.rowStreams(row)]);
  // The time the player judges freshness by: moves on every CLOCK_MS, and at each Up or Down.
  let clock = $state(untrack(() => app.now()));
  $effect(() => {
    const every = setInterval(() => { clock = app.now(); }, CLOCK_MS);
    return () => clearInterval(every);
  });
  /**
   * The session: the announcement this stream plays by. Tuned (from a tile, or Up and Down) only
   * if the newest kept announcement says it is live now (app.current, fresh by the clock); from
   * then on it moves only to a newer signed announcement for the address (newer as the app's
   * cache decides it). Its address is pinned in that cache while it plays, so it is never
   * forgotten (too old to keep, past the limit, ranked again) and its newest is always seen.
   */
  interface Session { key: string; c: Current; tuned: boolean }
  const tune = (key: string): Session => ({ key, c: app.current(key), tuned: app.whyNotTune(key) !== STREAM_ENDED });
  let session = $state<Session>(untrack(() => tune(streamKey)));
  $effect.pre(() => {
    const key = streamKey;
    const newest = app.current(key);
    untrack(() => {
      if (session.key !== key) session = tune(key);
      else if (newest.at !== null && newest.id !== null && session.c.at !== null && session.c.id !== null
        && isNewer({ at: newest.at, id: newest.id }, { at: session.c.at, id: session.c.id })) session = { key, c: newest, tuned: true };
    });
  });
  // Pinned while tuned to it (unpinned on leaving, or on Up and Down to another).
  const pinKey = $derived(session.tuned ? session.key : null);
  $effect(() => {
    if (pinKey) return app.pin(pinKey);
  });
  // Its details as its session has them (else, while leaving, as the row had them).
  const stream = $derived(session.c.playable ?? list.find((s) => s.key === streamKey) ?? app.visible.find((s) => s.key === streamKey) ?? null);
  const profile = $derived(stream ? app.profiles.get(stream.host) : undefined);
  const host = $derived(stream ? displayName(stream.host, profile) : '');
  // A named host who never confirmed it: the one who announced it is shown, as that.
  const byline = $derived(stream && !stream.hostProven ? `Announced by ${host}` : host);
  const radio = $derived(player.audioOnly !== false);

  let overlay = $state(true);
  let chat = $state(false);
  let timer: ReturnType<typeof setTimeout> | null = null;
  let playButton: HTMLButtonElement | undefined = $state();

  function showOverlay() {
    overlay = true;
    if (timer) clearTimeout(timer);
    timer = setTimeout(hideOverlay, OVERLAY_MS);
  }
  function hideOverlay() {
    // Errors stay on screen until dealt with.
    if (player.state === 'error') return;
    // Not under a dialog (Say something, Zap): taking the focus back to Play would take the remote
    // away from it. Wait until it closes.
    if (app.router.dialogs.length) { showOverlay(); return; }
    overlay = false;
    // Hidden: OK goes back to meaning Play/Pause.
    if (playButton && document.activeElement !== playButton) focusEl(playButton);
  }

  // Played: the session's playlist, restarted only when that URL changes (paused, if the viewer
  // had paused this stream), and never while it is hidden here or refused (it is leaving, below).
  const hidden = $derived(app.settings.hideAdult && session.c.adult);
  const url = $derived(hidden || !session.tuned ? null : session.c.playable?.streamUrl ?? null);
  const playingKey = $derived(session.key);
  let lastKey: string | null = null;
  $effect(() => {
    const playing = url, key = playingKey;
    if (!playing) return;
    untrack(() => {
      const keepPause = lastKey === key && player.state === 'paused';
      lastKey = key;
      player.play(playing, { paused: keepPause });
    });
  });

  /**
   * Where Up and Down go: the row in its order when the player opened, but each stream as its
   * newest announcement has it now, so one that has ended or been marked for adults since (with
   * the family filter on) is skipped.
   */
  function tunable(now: number): LiveStream[] {
    return list.filter((s) => s.key === streamKey || app.whyNotTune(s.key, now) === null);
  }
  // The same list for the keys and the hint, so they always agree.
  const tunableNow = $derived(tunable(clock));

  function go(step: -1 | 1) {
    clock = app.now();
    const along = tunableNow;
    if (along.length < 2) return;
    const i = Math.max(0, along.findIndex((s) => s.key === streamKey));
    const next = along[(i + step + along.length) % along.length]!;
    app.router.replace({ name: 'player', row, key: next.key });
  }

  // Leave, stopping it now and going Home (closing any dialog on the way), if it couldn't be
  // tuned (no longer live), or its session's announcement is marked for adults while they are
  // hidden here (turned on here or in another window, or newly marked, even on an announcement
  // with no playable URL), or a newer one ends it or leaves it with no usable playlist.
  const leaveBecause = $derived(
    hidden ? ADULT_HIDDEN
    : !session.tuned ? STREAM_ENDED
    : session.c.playable ? null
    : session.c.ended ? STREAM_ENDED
    : 'This stream can’t be played any more',
  );
  let leaving = false;
  $effect(() => {
    const why = leaveBecause;
    if (leaving || !why) return;
    leaving = true;
    untrack(() => {
      player.stop();
      app.toast(why);
      app.router.home();
    });
  });

  function onKey(e: KeyboardEvent): boolean {
    if (withModifier(e)) return false;
    const wasHidden = !overlay;
    showOverlay();
    if (e.key === 'ArrowUp' || isChannel(e) === -1) { go(-1); return true; }
    if (e.key === 'ArrowDown' || isChannel(e) === 1) { go(1); return true; }
    switch (e.key) {
      case 'MediaPlayPause': player.toggle(); return true;
      case 'MediaPlay': player.resume(); return true;
      case 'MediaPause': player.pause(); return true;
      case 'MediaStop': app.router.back(); return true;
      // Live: there is nowhere to seek to.
      case 'MediaRewind': case 'MediaFastForward': case 'MediaTrackNext': case 'MediaTrackPrevious': return true;
    }
    if (isInfo(e)) { chat = !chat; return true; }
    // OK while the overlay is hidden: Play/Pause, whatever button was last focused.
    if (isOk(e) && wasHidden && player.state !== 'error') { player.toggle(); return true; }
    return false;
  }

  /** Sofa's transport buttons, as Media Session actions (MPRIS). */
  const ACTIONS: [MediaSessionAction, () => void][] = [
    ['play', () => { showOverlay(); player.resume(); }],
    ['pause', () => { showOverlay(); player.pause(); }],
    ['stop', () => app.router.back()],
  ];
  function mediaSession(on: boolean) {
    const session = typeof navigator !== 'undefined' ? navigator.mediaSession : undefined;
    if (!session?.setActionHandler) return;
    for (const [action, handler] of ACTIONS) {
      try { session.setActionHandler(action, on ? handler : null); } catch { /* not supported here */ }
    }
  }

  onMount(() => {
    onkeys(onKey);
    mediaSession(true);
    showOverlay();
    void tick().then(() => { if (playButton) focusEl(playButton); });
    return () => {
      mediaSession(false);
      onkeys(null);
      if (timer) clearTimeout(timer);
      player.stop();
    };
  });

  // A failure: focus Retry, so OK tries again; but not from under an open dialog (a zap, a post):
  // then once it has closed.
  $effect(() => {
    if (player.state !== 'error') return;
    overlay = true;
    if (app.router.dialogs.length) return;
    void tick().then(() => { if (!app.router.dialogs.length) focusEl(document.querySelector<HTMLElement>('[data-key="retry"]')); });
  });
</script>

<div class="player" class:radio class:chat-open={chat}>
  {#if stream && radio}
    <div class="stage">
      <div class="cover"><Artwork {stream} big /></div>
      <div class="about">
        <span class="live-badge">LIVE</span>
        <h1 class="clamp2">{stream.title}</h1>
        <p class="host"><Avatar picture={profile?.picture ?? ''} name={host} size="3.6rem" /><span class="name">{byline}</span></p>
        {#if stream.viewers !== null}<p class="viewers"><Icon name="eye" />{viewersLabel(stream.viewers)}</p>{/if}
        {#if player.audioOnly === true}
          <Equaliser playing={player.state === 'playing' && !player.buffering} />
        {:else if player.state === 'loading'}
          <p class="muted">Tuning in…</p>
        {/if}
      </div>
    </div>
  {/if}

  {#if !stream}
    <div class="error"><h2>That stream has gone</h2><p class="muted">It is no longer live.</p></div>
  {/if}

  {#if player.state === 'error'}
    <div class="error" role="alert">
      <h2>Can’t play this stream</h2>
      <p>{player.error}</p>
      <div class="row">
        <button class="btn" data-focusable data-key="retry" onclick={() => player.retry()}><Icon name="refresh" />Retry</button>
        <button class="btn" data-focusable data-key="leave" onclick={() => app.router.back()}><Icon name="back" />Back to Home</button>
      </div>
    </div>
  {/if}

  {#if player.buffering && player.state === 'playing'}<p class="buffering">Catching up…</p>{/if}

  <div class="overlay" class:shown={overlay} aria-hidden={!overlay}>
    <!-- Radio shows the title, host and viewers large already: the overlay adds only the controls. -->
    {#if stream && !radio}
      <div class="top">
        <span class="live-badge">LIVE</span>
        <div class="info">
          <p class="title">{stream.title}</p>
          <p class="meta"><Avatar picture={profile?.picture ?? ''} name={host} size="2.6rem" />{byline}{#if stream.viewers !== null}<span class="dot">·</span><Icon name="eye" />{viewersLabel(stream.viewers)}{/if}</p>
        </div>
      </div>
    {/if}
    <div class="bottom">
      <div class="row" data-focus-row>
        <button bind:this={playButton} class="btn" data-focusable data-autofocus data-key="play" onclick={() => player.toggle()}>
          <Icon name={player.state === 'paused' ? 'play' : 'pause'} />{player.state === 'paused' ? 'Play' : 'Pause'}
        </button>
        <button class="btn" data-focusable data-key="chat" aria-pressed={chat} onclick={() => (chat = !chat)}><Icon name="chat" />{chat ? 'Hide chat' : 'Chat'}</button>
        {#if (CHAT_POSTING || ZAPS) && stream}<SocialButtons {stream} chatOpen={chat} />{/if}
        <!-- Follow: a proven host only (as zaps), signed in, and not yourself. -->
        {#if FOLLOWING && stream && stream.hostProven && app.account && stream.host !== app.account.pubkey}<FollowButton {stream} />{/if}
      </div>
      {#if tunableNow.length > 1}<p class="hint"><Icon name="updown" />Up and Down change stream</p>{/if}
    </div>
  </div>

  {#if chat && stream}<ChatPanel address={stream.address} host={stream.host} />{/if}
</div>

<style>
  .player { position: fixed; inset: 0; overflow: hidden; }
  .player.radio { background: radial-gradient(ellipse at 30% 40%, var(--surface-2), var(--bg) 70%); }
  .stage { position: absolute; inset: 0; display: grid; grid-template-columns: 56rem 1fr; gap: 4.5rem; align-items: center; padding: 0 7rem; }
  .chat-open .stage { right: 34rem; grid-template-columns: 30rem 1fr; padding: 0 4rem; gap: 3rem; }
  .chat-open .about h1 { font-size: 2.8rem; }
  .cover { border-radius: 2rem; overflow: hidden; box-shadow: 0 2rem 5rem rgba(0, 0, 0, 0.45); }
  .about { display: grid; gap: 1.6rem; justify-items: start; min-width: 0; }
  .about h1 { max-width: 100%; overflow-wrap: anywhere; }
  .host { display: flex; align-items: center; gap: 1rem; font-size: 2rem; font-weight: 700; color: var(--muted); max-width: 100%; min-width: 0; }
  .host .name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .viewers { display: inline-flex; align-items: center; gap: 0.6rem; color: var(--muted); font-weight: 700; }
  .viewers :global(.icon) { width: 2rem; height: 2rem; }
  .error { position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%); width: 70rem; display: grid; gap: 1.6rem; padding: 3.4rem; border-radius: 2rem; background: var(--surface); z-index: 6; box-shadow: 0 2rem 6rem rgba(0, 0, 0, 0.6); }
  .buffering { position: absolute; left: 50%; top: 2.4rem; transform: translateX(-50%); padding: 0.4rem 1.4rem; border-radius: 999px; background: rgba(15, 18, 22, 0.85); font-size: var(--text-min); z-index: 5; }
  /* The overlay: always there (so OK has a button to press), shown for a moment after any key. */
  .overlay { position: absolute; inset: 0; display: flex; flex-direction: column; justify-content: space-between; padding: 3rem 4rem; opacity: 0; transition: opacity 250ms ease; pointer-events: none; z-index: 5;
    background: linear-gradient(rgba(8, 10, 12, 0.8), transparent 24%, transparent 70%, rgba(8, 10, 12, 0.85)); }
  .overlay.shown { opacity: 1; }
  .chat-open .overlay { right: 34rem; }
  .top { display: flex; gap: 1.6rem; align-items: flex-start; }
  .top .live-badge { margin-top: 0.6rem; }
  .info { display: grid; gap: 0.4rem; min-width: 0; }
  .title { font-size: 2.6rem; font-weight: 900; line-height: 1.15; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .meta { display: flex; align-items: center; gap: 0.8rem; color: var(--muted); font-weight: 700; }
  .meta :global(.icon) { width: 2rem; height: 2rem; }
  .dot { margin: 0 0.2rem; }
  .bottom { margin-top: auto; display: flex; align-items: center; justify-content: space-between; gap: 2rem; }
  /* One line, always: Up and Down change stream here, so a wrapped second line of buttons could
     not be reached with the remote. With the chat open the hint goes under them, to make room. */
  .bottom .row { flex-wrap: nowrap; }
  .chat-open .bottom { flex-direction: column; align-items: flex-start; gap: 1.2rem; }
  .hint { display: inline-flex; align-items: center; gap: 0.6rem; color: var(--muted); font-size: var(--text-min); font-weight: 700; }
  .hint :global(.icon) { width: 1.8rem; height: 1.8rem; }
</style>
