<script lang="ts">
  /**
   * Follow / Unfollow the stream's host (FOLLOWING): shown only for a proven host, when signed
   * in. Asks first (the first time, also that follow lists are public); the confirmation is bound
   * to the pairing it was opened for, so a sign-out or another account closes it. Then the app
   * makes the one change, signed on the phone (see LiveApp.changeFollow).
   */
  import { app, FollowRefused, NotAllowed, PairingChanged } from '../../lib/app.svelte.ts';
  import { displayName } from '../../lib/live/profiles.ts';
  import type { LiveStream } from '../../lib/live/streams.ts';
  import { PairingCancelled, SignatureRefused } from '../../lib/nostr/account.ts';

  let { stream }: { stream: LiveStream } = $props();
  const name = $derived(displayName(stream.host, app.profiles.get(stream.host)));
  const following = $derived(app.follows?.has(stream.host) ?? false);
  let busy = $state(false);

  function ask() {
    if (busy) return;
    const pairing = app.pairing;
    const host = stream.host, who = name;
    const action = following ? 'unfollow' : 'follow';
    const verb = action === 'follow' ? 'Follow' : 'Unfollow';
    const first = !app.followExplained;
    app.router.openDialog({
      kind: 'confirm', title: `${verb} ${who}?`, confirmLabel: verb, pairing,
      body: `This updates your public Nostr follow list.${first ? ' Follow lists on Nostr are public: anyone can see who you follow. Your phone approves each change, and nothing else in your list is touched.' : ''}`,
      onConfirm: () => { app.followIsExplained(); void run(host, who, action, pairing); },
    });
  }

  async function run(host: string, who: string, action: 'follow' | 'unfollow', pairing: string | null) {
    busy = true;
    app.toast('Reading your follow list, then your phone will ask you to approve');
    try {
      const done = await app.changeFollow(host, action, pairing);
      const said = { followed: `Following ${who}`, unfollowed: `Unfollowed ${who}`, 'already-following': `You already follow ${who}`, 'not-following': `You don’t follow ${who}` }[done];
      app.toast(said, done === 'followed' || done === 'unfollowed' ? 'ok' : 'info');
    } catch (e) {
      if (e instanceof PairingChanged) app.toast('Signed-in account changed, so nothing was changed', 'error');
      else if (e instanceof FollowRefused || e instanceof NotAllowed || e instanceof SignatureRefused) app.toast(e.message, 'error');
      else if (e instanceof PairingCancelled) app.toast(`${e.message}, so nothing was changed`, 'error');
      else app.toast('Your phone didn’t approve it, so nothing was changed', 'error');
    } finally {
      busy = false;
    }
  }
</script>

<button class="btn" data-focusable data-key="follow" aria-pressed={following} disabled={busy} onclick={ask}>
  {following ? 'Unfollow' : 'Follow'}
</button>
