/**
 * Before anything is signed for the account (a chat message, a zap): signed in, with a session
 * that can sign, and posting allowed once on the TV. Only feature code (CHAT_POSTING, ZAPS) uses
 * this, so a locked build has none of it.
 */
import { app } from '../lib/app.svelte.ts';

export const ALLOW_POSTING_BODY = 'Posts on Nostr are public and permanent: they can’t really be deleted. Sofa Live only posts when you choose to (a chat message, or a zap), shows you exactly what it will post first, and your signer app on your phone approves each one.';

/** Run `then` once the account can post; else open what it needs first (Sign in, or Allow posting). */
export function whenCanPost(then: (pairing: string) => void): void {
  const account = app.account;
  if (!account) { app.router.openDialog({ kind: 'pair' }); return; }
  if (!account.session) { app.toast('Sign out and sign in again to post from this TV', 'error'); return; }
  const pairing = app.pairing!;
  if (app.approved) { then(pairing); return; }
  app.router.openDialog({
    kind: 'confirm', title: 'Allow posting to Nostr?', body: ALLOW_POSTING_BODY, confirmLabel: 'Allow posting', pairing,
    onConfirm: () => {
      // Refused if this TV signed out or in as someone else meanwhile (in another window, too).
      if (!app.approve(pairing)) { app.toast('Signed-in account changed', 'error'); return; }
      app.toast('Posting allowed', 'ok');
      then(pairing);
    },
  });
}
