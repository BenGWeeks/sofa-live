<script lang="ts">
  /**
   * Follow / Unfollow the stream's host (FOLLOWING): shown only for a proven host, when signed
   * in. Your follow list is read in full first, then you are asked, with what was read ("Your
   * list: N people, last changed …") so a wrong list would show; the first time, also that
   * follow lists are public. The question is bound to the pairing it was asked for, so a
   * sign-out or another account closes it. Then the app makes the one change, signed on the
   * phone (see LiveApp.prepareFollow and commitFollow). Leaving the player after confirming
   * still finishes it; a sign-out stops it, and then nothing is said for the old account.
   */
  import { app, FollowRefused, NotAllowed, PairingChanged } from '../../lib/app.svelte.ts';
  import { listAge } from '../../lib/live/follow-edit.ts';
  import { displayName } from '../../lib/live/profiles.ts';
  import type { LiveStream } from '../../lib/live/streams.ts';
  import { PairingCancelled, PairingOverBudget, SignatureRefused } from '../../lib/nostr/account.ts';

  let { stream }: { stream: LiveStream } = $props();
  const name = $derived(displayName(stream.host, app.profiles.get(stream.host)));
  const following = $derived(app.follows?.has(stream.host) ?? false);
  let busy = $state(false);

  /** Say what went wrong, unless the account changed meanwhile (nothing is said for an old one). */
  function sayWhy(e: unknown, pairing: string | null) {
    if (app.pairing !== pairing) return;
    if (e instanceof PairingChanged) app.toast('Cancelled, so nothing was changed', 'error');
    else if (e instanceof FollowRefused || e instanceof NotAllowed || e instanceof SignatureRefused) app.toast(e.message, 'error');
    else if (e instanceof PairingOverBudget) app.toast('Your phone’s answer was more than this TV takes, so nothing was changed', 'error');
    else if (e instanceof PairingCancelled) app.toast(`${e.message}, so nothing was changed`, 'error');
    else app.toast('Your phone didn’t sign it, so nothing was changed. If it keeps refusing, sign out and sign in again on your phone', 'error');
  }

  async function ask() {
    if (busy) return;
    busy = true;
    const pairing = app.pairing;
    const host = stream.host, who = name;
    const action = following ? 'unfollow' : 'follow';
    app.toast('Reading your follow list');
    try {
      const plan = await app.prepareFollow(host, action, pairing);
      if (app.pairing !== pairing) return;
      if (!plan.tags) { app.toast(action === 'follow' ? `You already follow ${who}` : `You don’t follow ${who}`); return; }
      const verb = action === 'follow' ? 'Follow' : 'Unfollow';
      const first = !app.followExplained;
      const list = `Your list: ${plan.count} ${plan.count === 1 ? 'person' : 'people'}, last changed ${listAge(plan.base.created_at, app.now())}.`;
      app.router.openDialog({
        kind: 'confirm', title: `${verb} ${who}?`, confirmLabel: verb, pairing,
        body: `This updates your public Nostr follow list. ${list}${first ? ' Follow lists on Nostr are public: anyone can see who you follow. Your phone asks you to approve each change, and nothing else in your list is touched.' : ''}`,
        onConfirm: () => { app.followIsExplained(); void run(plan, who); },
      });
    } catch (e) {
      sayWhy(e, pairing);
    } finally {
      busy = false;
    }
  }

  async function run(plan: Awaited<ReturnType<typeof app.prepareFollow>>, who: string) {
    busy = true;
    app.toast('Your phone will ask you to approve');
    try {
      const done = await app.commitFollow(plan);
      if (app.pairing === plan.pairing) app.toast(done === 'followed' ? `Following ${who}` : `Unfollowed ${who}`, 'ok');
    } catch (e) {
      sayWhy(e, plan.pairing);
    } finally {
      busy = false;
    }
  }
</script>

<!-- aria-disabled, not disabled: a disabled button would lose the remote's focus. -->
<button class="btn" data-focusable data-key="follow" aria-pressed={following} aria-disabled={busy} onclick={ask}>
  {following ? 'Unfollow' : 'Follow'}
</button>
