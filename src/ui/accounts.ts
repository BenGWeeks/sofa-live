/**
 * The account menu's actions (as in Sofa Podcasts and Sofa Market): switch to a paired account,
 * add one, pair one again, and sign out of one (asked first).
 */
import { app, sayHowSignOutWent, SLOW_ACCOUNT_MS, SWITCH_FAILED } from '../lib/app.svelte.ts';
import { displayName } from '../lib/live/profiles.ts';
import { pairingId, type Account } from '../lib/nostr/account.ts';

export const nameOf = (pubkey: string): string => displayName(pubkey, app.profiles.get(pubkey));

/**
 * Switch to a paired account (no phone needed). The menu closes first. Always asked of the app,
 * even for the account shown as active: a switch of ours still waiting its turn may change that,
 * and the last one chosen must win. Already active by its turn: nothing is said.
 */
export async function switchTo(pubkey: string): Promise<void> {
  app.router.closeDialog();
  const slow = setTimeout(() => app.toast('Switching…'), SLOW_ACCOUNT_MS); // waiting its turn
  let result: Awaited<ReturnType<typeof app.switchTo>>;
  try { result = await app.switchTo(pubkey); } catch { result = 'not-saved'; } finally { clearTimeout(slow); } // thrown: said as not saved
  if (result === 'already') return;
  if (result === 'switched') app.toast(`Signed in as ${nameOf(pubkey)}`, 'ok');
  else if (result === 'gone') app.toast('That account isn’t on this TV any more', 'error');
  else app.toast(SWITCH_FAILED, 'error');
}

/** Pairing, from the menu: Add account, or Pair again for one whose phone stopped answering (bound to it: see PairDialog). */
export function pair(again?: string): void {
  app.router.closeDialog(() => app.router.openDialog(again ? { kind: 'pair', again } : { kind: 'pair' }));
}

/**
 * Sign out of `account`, asked first. The question is bound to the active pairing when it
 * opened (it closes if that changes), and on confirming the accounts' change count is checked
 * against storage, under the lock: any change since it opened (even one undone), and nothing is
 * done. The active one goes as sign-out
 * does; another is only taken off this TV's list.
 */
export function askSignOut(account: Account): void {
  const pairing = pairingId(account);
  const opening = app.pairing;
  const rev = app.accountsRev();
  const active = pairing === opening;
  const name = nameOf(account.pubkey);
  const others = app.accounts.some((a) => a.pubkey !== account.pubkey);
  const body = !active ? `Sofa Live forgets ${name} on this TV. You can add them again at any time.`
    : others ? 'Sofa Live forgets this account on this TV and switches to the one you used before it. You can add it again at any time.'
    : 'Sofa Live forgets who you are on this TV and stops showing “From people you follow”. You can sign in again at any time.';
  app.router.closeDialog(() => app.router.openDialog({
    kind: 'confirm', title: `Sign out of ${name}?`, confirmLabel: 'Sign out', danger: true, body,
    onConfirm: () => sayHowSignOutWent(app.forgetAccount(pairing, opening, rev), name),
    pairing: opening,
  }));
}
