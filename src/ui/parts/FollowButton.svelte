<script lang="ts">
  /**
   * Follow / Unfollow the stream's host (FOLLOWING): shown only for a proven host, when signed
   * in. Your follow list is read in full first, then you are asked, with what was read ("Your
   * list: N people, last changed …") so a wrong list would show; the first time, also that
   * follow lists are public. The question is bound to the pairing it was asked for, so a
   * sign-out or another account closes it. Then the app makes the one change, signed on the
   * phone (see follow-change.ts). The first read belongs to this player and this stream:
   * leaving (or another stream, even the same host's) stops it, and no question is asked. Once
   * confirmed, the change is finished even if the player is left, and how it went is always
   * said; only a sign-out stops it, and then nothing is said for the old account (except that a
   * change already sent may not have been saved).
   */
  import { onDestroy } from 'svelte';
  import { app, FollowCancelled, FollowRefused, MAYBE_SAVED, NotAllowed, PairingChanged, RelayRefused, STOP_CHECKING_BODY, STOP_CHECKING_OFFER_BODY, stopCheckingOffer, stopCheckingTitle, stoppedChecking } from '../../lib/app.svelte.ts';
  import { listAge } from '../../lib/live/follow-edit.ts';
  import { displayName } from '../../lib/live/profiles.ts';
  import type { LiveStream } from '../../lib/live/streams.ts';
  import { PairingCancelled, PairingOverBudget, PhoneSilent, SignatureRefused } from '../../lib/nostr/account.ts';

  let { stream }: { stream: LiveStream } = $props();
  const name = $derived(displayName(stream.host, app.profiles.get(stream.host)));
  // A change of this TV's own that no relay has confirmed shows as not yet made: pressing it again sends it again.
  const following = $derived((app.follows?.has(stream.host) ?? false) !== app.followsUnsent.has(stream.host));
  let busy = $state(false);
  /** The first read, stopped when this player goes. */
  const reading = new AbortController();
  onDestroy(() => reading.abort(new FollowCancelled('Left the player')));

  /** Say what went wrong, unless the account changed meanwhile (nothing is said for an old one, unless it may have been sent). */
  function sayWhy(e: unknown, pairing: string | null) {
    if (e instanceof FollowRefused && e.message === MAYBE_SAVED) { app.toast(e.message, 'error'); return; }
    if (app.pairing !== pairing) return;
    if (e instanceof RelayRefused && e.stoppable) { offerToStopChecking(e, pairing); return; }
    if (e instanceof PairingChanged || e instanceof FollowCancelled) app.toast('Cancelled, so nothing was changed', 'error');
    else if (e instanceof FollowRefused || e instanceof NotAllowed || e instanceof SignatureRefused) app.toast(e.message, 'error');
    else if (e instanceof PairingOverBudget) app.toast('Your phone’s answer was more than this TV takes, so nothing was changed', 'error');
    else if (e instanceof PhoneSilent) app.toast(e.message, 'error'); // says to pair again (and the account menu offers it)
    else if (e instanceof PairingCancelled) app.toast(`${e.message}, so nothing was changed`, 'error');
    else app.toast('Something went wrong, so nothing was changed. Try again', 'error');
  }

  /**
   * A relay no current list names couldn't be reached or didn't answer: say so, and offer to stop
   * checking it (asked first). Nothing else changes; no Follow runs.
   */
  function offerToStopChecking(e: RelayRefused, pairing: string | null) {
    const { relay, pubkey } = e;
    app.router.openDialog({
      kind: 'confirm', title: stopCheckingOffer(e), body: STOP_CHECKING_OFFER_BODY, confirmLabel: 'Stop checking…', dismissLabel: 'Close', pairing,
      onConfirm: () => app.router.openDialog({
        kind: 'confirm', title: stopCheckingTitle(relay), body: STOP_CHECKING_BODY, confirmLabel: 'Stop checking', danger: true, pairing,
        onConfirm: () => {
          if (app.stopCheckingRelay(pubkey, relay)) app.toast(stoppedChecking(relay));
          else app.toast('This TV’s storage won’t keep that, so nothing was changed', 'error');
        },
      }),
    });
  }


  async function ask() {
    if (busy) return;
    busy = true;
    const pairing = app.pairing;
    const host = stream.host, key = stream.key, who = name;
    const action = following ? 'unfollow' : 'follow';
    app.toast('Reading your follow list');
    try {
      const plan = await app.prepareFollow(host, action, pairing, reading.signal);
      // Still this player, this host, this account: else no question (the viewer has moved on).
      if (app.pairing !== pairing || reading.signal.aborted || stream.key !== key || stream.host !== host) return;
      if (!plan.tags && !plan.resend) { app.toast(action === 'follow' ? `You already follow ${who}` : `You don’t follow ${who}`); return; }
      const verb = action === 'follow' ? 'Follow' : 'Unfollow';
      const first = !app.followExplained;
      const list = plan.resend
        ? `No relay has confirmed your last change, which already ${action === 'follow' ? 'follows' : 'unfollows'} them: ${verb} sends it again.`
        : `Your list: ${plan.count} ${plan.count === 1 ? 'person' : 'people'}, last changed ${listAge(plan.base.created_at, app.now())}.`;
      app.router.openDialog({
        kind: 'confirm', title: `${verb} ${who}?`, confirmLabel: verb, pairing,
        body: `This updates your public Nostr follow list. ${list}${first ? ' Follow lists on Nostr are public: anyone can see who you follow. Your phone asks you to approve each change, and nothing else in your list is touched.' : ''}`,
        onConfirm: () => { app.followIsExplained(); void run(plan, who); },
      });
    } catch (e) {
      // Before the question: nothing to say once the viewer has moved on.
      if (!reading.signal.aborted) sayWhy(e, pairing);
    } finally {
      busy = false;
    }
  }

  async function run(plan: Awaited<ReturnType<typeof app.prepareFollow>>, who: string) {
    busy = true;
    app.toast('Your phone will ask you to approve');
    try {
      const done = await app.commitFollow(plan);
      if (app.pairing === plan.pairing) app.toast(done === 'saved' ? 'Already saved' : done === 'followed' ? `Following ${who}` : `Unfollowed ${who}`, 'ok');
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
