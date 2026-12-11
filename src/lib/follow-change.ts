/**
 * Follow and Unfollow (FOLLOWING): the one place a follow list (kind 3) is changed and signed.
 *
 * The rules, each structural rather than a patch:
 * - **One change at a time, atomically:** a Web Lock per person (`navigator.locks`, exclusive,
 *   across this TV's windows, let go if a window dies) is held from the read before signing to
 *   the end of sending. Sign-out and signing in as someone else take the same lock first, so they
 *   wait for a change under way (and ask it to stop). No Web Locks: no Follow.
 * - **Never build on anything older than the newest list ever seen:** the base is the newest
 *   signed list seen from any relay in the read (from one that was cut short too), or the last
 *   list this TV sent; the newest seen is kept as a mark, even when the change is then refused,
 *   and a list older than the mark is never built on. No durable storage for that: no Follow.
 * - **Read in full, from enough relays:** the person's relay list (NIP-65) and their follow list
 *   are each read relay by relay. Only a real EOSE counts as an answer; anything dropped refuses.
 *   Every one of the person's write relays must answer; of the configured and signer's relays,
 *   one may be missing when there are three or more; most that answer must hold a follow list.
 * - **The change is worked out here, from the list just read:** never from what a caller passes.
 * - **The phone signs exactly that**, and the list is read again before sending; a newer list,
 *   or a different set of relays, and nothing is sent. Each send first checks the stored account
 *   is still the one it was signed for.
 * - **Uncertain delivery is remembered:** a list sent with no OK (or cut short after sending) is
 *   kept as the mark and as pending, so the next change builds on it.
 */
import type { Event, EventTemplate, VerifiedEvent } from 'nostr-tools/pure';
import { changedTags, coversRelays, FOLLOW_LIST_KIND, FOLLOW_READ, followCount, followListTemplate, fitsPhoneSigning, isNewerList, keepMark, loadPending, newestSigned, olderThanMark, RELAY_LIST_KIND, rememberSent, uniqueRelays, writeRelays, type FollowAction } from './live/follow-edit.ts';
import { followFilter, followsOf } from './live/follows.ts';
import { loadAccount, PairingCancelled, PairingOverBudget, samePairing, signedAsAsked, SignatureRefused, type Account, type Publisher, type PublishResult } from './nostr/account.ts';
import type { RelayReader } from './nostr/reader.ts';
import { normalizeURL } from 'nostr-tools/utils';

/** A Follow or Unfollow that changed nothing (or may not have), and why: said to the viewer as it is. */
export class FollowRefused extends Error {}
/** Signed out, or signed in as someone else, or stopped: nothing more is done. */
export class FollowCancelled extends Error {}

export const NO_FOLLOW_LIST = 'Couldn’t load your follow list, so nothing was changed';
export const NOT_IN_FULL = 'Your follow list couldn’t be read in full, so nothing was changed';
export const OLDER_THAN_SEEN = 'The relays sent an older follow list than this TV has seen, so nothing was changed';
export const NO_RELAY_LIST = 'Couldn’t read your relay list, so nothing was changed';
export const RELAY_LIST_NOT_IN_FULL = 'Your relay list couldn’t be read in full, so nothing was changed';
export const RELAY_LIST_OLDER = 'The relays sent an older relay list than this TV has seen, so nothing was changed';
export const TOO_MANY_WRITE_RELAYS = 'Your relay list names more than 20 relays to write to, so nothing was changed';
export const TOO_BIG = 'Your follow list is too big to sign through your phone, so nothing was changed';
export const NO_LOCKS = 'This TV can’t make sure only one follow change happens at a time, so nothing was changed';
export const NO_STORAGE = 'This TV’s storage won’t keep what Follow needs, so nothing was changed';
export const BUSY = 'A follow change is already under way on this TV, so nothing was changed';
export const CHANGED_BEFORE = 'Your follow list changed since it was read, so nothing was changed. Try again';
export const CHANGED_MEANWHILE = 'Your follow list changed while your phone was asked, so nothing was sent. Try again';
export const RELAYS_CHANGED = 'Your relays changed while this was under way, so nothing was sent. Try again';
export const CLOCK_AHEAD = 'This TV’s clock looks ahead of the relays’, so nothing was changed. Check the date and time';
export const NOTHING_TO_CHANGE = 'There’s nothing to change in your follow list';
export const PHONE_REFUSED = 'Your phone didn’t sign it, so nothing was changed. If it keeps refusing, sign out and sign in again on your phone';
export const MAYBE_SAVED = 'Your change may not have been saved: it was sent, but no relay confirmed it';
export const NOT_SENT = 'No relay could be reached, so nothing was changed';
export type FollowDone = 'followed' | 'unfollowed';

/**
 * The TV's clock may be this far ahead of the newest event it has seen (announcements, whose
 * long-running streams may be a day old, and the person's lists) before Follow refuses (s): a
 * list dated far in the future could never be replaced by any other app.
 */
export const CLOCK_AHEAD_S = 2 * 24 * 60 * 60;

/** What prepareFollow read, to show in the confirmation. commitFollow reads again; it takes only who and what from here. */
export interface FollowPlan {
  pubkey: string;
  action: FollowAction;
  pairing: string | null;
  /** The newest list, read just now. */
  base: Event;
  /** The tags with the change made (to show); null: nothing to change. */
  tags: string[][] | null;
  /** How many people the list follows now. */
  count: number;
  /** Where it was read from. */
  readFrom: string[];
}

type Paired = Account & { session: NonNullable<Account['session']> };

/** What the editor needs of the app. */
export interface FollowHost {
  reader: RelayReader;
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  now(): number;
  verify(e: Event): boolean;
  /** The configured relays. */
  relays(): string[];
  /** The account for `pairing` (storage read first), or null if it is no longer signed in. */
  accountFor(pairing: string | null): Account | null;
  /** The phone signs, for `pairing` (no "Allow posting" needed); a changed account is FollowCancelled. */
  signOnPhone(template: EventTemplate, pairing: string | null, signal: AbortSignal): Promise<VerifiedEvent>;
  publish: Publisher;
  /** The newest created_at among events this TV has seen (for the clock check); 0 if none. */
  newestEventAt(): number;
  /** The follows row. */
  showFollows(follows: Set<string>, pairing: string | null): void;
}

/** One relay's answer to one question. */
interface RelayRead { relay: string; events: Event[]; answered: boolean; dropped: boolean }

export class FollowEditor {
  #host: FollowHost;
  #locks: LockManager | null;
  /** Changes and reads under way, by whose they are: stopped on sign-out (here or in another window). */
  #running = new Map<AbortController, string>();

  constructor(host: FollowHost, locks: LockManager | null) {
    this.#host = host;
    this.#locks = locks;
  }

  /** Stop everything under way (for `pubkey`, or all). */
  stop(pubkey?: string): void {
    for (const [c, pk] of this.#running) if (!pubkey || pk === pubkey) c.abort(new FollowCancelled('Signed out'));
  }

  /**
   * Run `work` holding `pubkey`'s follow lock: it waits for a change under way (in any window) to
   * finish or stop. Sign-out and signing in as someone else go through here. Without Web Locks
   * there is no Follow, so nothing to wait for.
   */
  async exclusive<T>(pubkey: string, work: () => T | Promise<T>): Promise<T> {
    if (!this.#locks) return work();
    return this.#locks.request(lockName(pubkey), { mode: 'exclusive' }, async () => work()) as Promise<T>;
  }

  #account(pairing: string | null): Paired {
    const account = this.#host.accountFor(pairing);
    if (!account) throw new FollowCancelled('Signed-in account changed');
    if (!account.session) throw new FollowRefused('Sign out and sign in again on your phone to follow from this TV');
    if (!this.#locks) throw new FollowRefused(NO_LOCKS);
    return account as Paired;
  }

  #guard(pubkey: string, signal?: AbortSignal): { signal: AbortSignal; done(): void } {
    const mine = new AbortController();
    const stop = () => mine.abort(signal?.reason);
    if (signal?.aborted) stop(); else signal?.addEventListener('abort', stop, { once: true });
    this.#running.set(mine, pubkey);
    return { signal: mine.signal, done: () => { this.#running.delete(mine); signal?.removeEventListener('abort', stop); } };
  }

  /** Ask each relay on its own; a relay that couldn't be reached has answered nothing. */
  async #each(relays: string[], filters: Parameters<RelayReader['query']>[1], signal: AbortSignal): Promise<RelayRead[]> {
    const reads = await Promise.allSettled(relays.map((r) => this.#host.reader.query([r], filters, { ...FOLLOW_READ, signal })));
    if (signal.aborted) throw new FollowCancelled('Cancelled');
    return reads.map((r, i) => (r.status === 'fulfilled'
      ? { relay: relays[i]!, events: r.value.events, answered: r.value.eose > 0, dropped: r.value.dropped > 0 }
      : { relay: relays[i]!, events: [], answered: false, dropped: false }));
  }

  /**
   * Enough relays answered? Every write relay must; of the others (configured and the signer's),
   * one may be missing when there are three or more of them.
   */
  #enough(reads: RelayRead[], home: string[], writes: string[]): boolean {
    const mustAnswer = new Set(writes.map((r) => normalizeURL(r)));
    const missing = reads.filter((r) => !r.answered);
    if (missing.some((r) => mustAnswer.has(normalizeURL(r.relay)))) return false;
    return missing.length <= (home.length >= 3 ? 1 : 0);
  }

  /** The newest relay list and follow list, read in full (see the rules above), or refused. */
  async #read(account: Paired, signal: AbortSignal): Promise<{ base: Event; readFrom: string[]; sendTo: string[]; relayListAt: number }> {
    const { storage, verify } = this.#host;
    const pk = account.pubkey;
    const home = uniqueRelays(this.#host.relays(), account.session.bunker.relays);
    if (!home.length) throw new FollowRefused(NO_FOLLOW_LIST);
    // The person's relay list (NIP-65): where they write.
    const rl = await this.#each(home, [{ kinds: [RELAY_LIST_KIND], authors: [pk], limit: 2 }], signal);
    if (rl.some((r) => r.dropped)) throw new FollowRefused(RELAY_LIST_NOT_IN_FULL);
    const relayList = newestSigned(rl.flatMap((r) => r.events), RELAY_LIST_KIND, pk, verify);
    if (!keepMark(storage, RELAY_LIST_KIND, pk, relayList)) throw new FollowRefused(NO_STORAGE);
    if (!this.#enough(rl, home, [])) throw new FollowRefused(NO_RELAY_LIST);
    if (olderThanMark(storage, RELAY_LIST_KIND, pk, relayList)) throw new FollowRefused(RELAY_LIST_OLDER);
    const writes = writeRelays(relayList);
    if (!writes) throw new FollowRefused(TOO_MANY_WRITE_RELAYS);
    // The follow list, from all of them.
    const readFrom = uniqueRelays(home, writes);
    const sendTo = uniqueRelays(this.#host.relays(), writes);
    const fl = await this.#each(readFrom, followFilter(pk), signal);
    if (fl.some((r) => r.dropped)) throw new FollowRefused(NOT_IN_FULL);
    // The newest seen anywhere (cut short or not), or the last this TV sent: kept, whatever comes next.
    const pending = loadPending(storage, pk, verify);
    const base = newestSigned([...fl.flatMap((r) => r.events), ...(pending ? [pending] : [])], FOLLOW_LIST_KIND, pk, verify);
    if (!keepMark(storage, FOLLOW_LIST_KIND, pk, base)) throw new FollowRefused(NO_STORAGE);
    const answered = fl.filter((r) => r.answered);
    const holding = answered.filter((r) => newestSigned(r.events, FOLLOW_LIST_KIND, pk, verify)).length;
    if (!this.#enough(fl, home, writes) || holding * 2 <= answered.length) throw new FollowRefused(NO_FOLLOW_LIST);
    if (!base) throw new FollowRefused(NO_FOLLOW_LIST);
    if (olderThanMark(storage, FOLLOW_LIST_KIND, pk, base)) throw new FollowRefused(OLDER_THAN_SEEN);
    return { base, readFrom, sendTo, relayListAt: relayList?.created_at ?? 0 };
  }

  /**
   * Step one: read the newest list in full, and work out the change (to show in the
   * confirmation). Nothing is signed or sent. A list too big to sign is refused here, before
   * anything is asked.
   */
  async prepare(pubkey: string, action: FollowAction, pairing: string | null, signal?: AbortSignal): Promise<FollowPlan> {
    const account = this.#account(pairing);
    const stop = this.#guard(account.pubkey, signal);
    try {
      const { base, readFrom } = await this.#read(account, stop.signal);
      if (stop.signal.aborted || !this.#host.accountFor(pairing)) throw new FollowCancelled('Signed-in account changed');
      this.#host.showFollows(followsOf(base), pairing);
      const tags = changedTags(base, pubkey, action);
      if (tags && !fitsPhoneSigning(followListTemplate(base, tags, this.#host.now()), account.pubkey)) throw new FollowRefused(TOO_BIG);
      return { pubkey, action, pairing, base, tags, count: followCount(base), readFrom };
    } finally { stop.done(); }
  }

  /**
   * Step two, once confirmed: under the lock, read again (it must be the list confirmed), work
   * out the change from it, have the phone sign exactly that, read once more, and send. Only who
   * and what (`plan.pubkey`, `plan.action`) and the list confirmed (`plan.base.id`) are taken
   * from the plan.
   */
  async commit(plan: FollowPlan, signal?: AbortSignal): Promise<FollowDone> {
    const account = this.#account(plan.pairing);
    const pk = account.pubkey;
    const stop = this.#guard(pk, signal);
    try {
      const run = await this.#locks!.request(lockName(pk), { mode: 'exclusive', ifAvailable: true }, async (lock) => {
        if (!lock) throw new FollowRefused(BUSY);
        return this.#commitHeld(plan, account, stop.signal);
      });
      return run as FollowDone;
    } finally { stop.done(); }
  }

  async #commitHeld(plan: FollowPlan, account: Paired, signal: AbortSignal): Promise<FollowDone> {
    const { storage, now } = this.#host;
    const pk = account.pubkey;
    const stillHere = () => !signal.aborted && !!this.#host.accountFor(plan.pairing);
    const first = await this.#read(account, signal);
    if (!stillHere()) throw new FollowCancelled('Signed-in account changed');
    if (first.base.id !== plan.base.id) throw new FollowRefused(CHANGED_BEFORE);
    if (!coversRelays(first.readFrom, plan.readFrom)) throw new FollowRefused(RELAYS_CHANGED);
    // Worked out again, here, from the list just read.
    const tags = changedTags(first.base, plan.pubkey, plan.action);
    if (!tags) throw new FollowRefused(NOTHING_TO_CHANGE);
    const template = followListTemplate(first.base, tags, now());
    if (!fitsPhoneSigning(template, pk)) throw new FollowRefused(TOO_BIG);
    const newest = Math.max(this.#host.newestEventAt(), first.base.created_at, first.relayListAt);
    if (now() > newest + CLOCK_AHEAD_S) throw new FollowRefused(CLOCK_AHEAD);
    let event: VerifiedEvent;
    try {
      event = await this.#host.signOnPhone(template, plan.pairing, signal);
    } catch (e) {
      if (signal.aborted || !this.#host.accountFor(plan.pairing)) throw new FollowCancelled('Signed-in account changed');
      if (e instanceof PairingCancelled || e instanceof PairingOverBudget || e instanceof SignatureRefused || e instanceof FollowCancelled) throw e;
      throw new FollowRefused(PHONE_REFUSED);
    }
    if (!signedAsAsked(event, template, pk)) throw new FollowRefused('Your phone signed something other than what was asked, so nothing was sent');
    const again = await this.#read(account, signal);
    if (!coversRelays(again.readFrom, first.readFrom)) throw new FollowRefused(RELAYS_CHANGED);
    if (isNewerList(again.base, first.base)) throw new FollowRefused(CHANGED_MEANWHILE);
    if (!stillHere()) throw new FollowCancelled('Signed-in account changed');
    // Each send checks the stored account is still this one (another window may have signed out).
    const mayPublish = () => !signal.aborted && samePairing(loadAccount(storage), account);
    let result: PublishResult;
    try {
      result = await this.#host.publish(event, uniqueRelays(first.sendTo, again.sendTo), { signal, mayPublish });
    } catch {
      rememberSent(storage, pk, event);
      throw new FollowRefused(MAYBE_SAVED);
    }
    // Sent at all: kept as the mark and as pending (if storage won't, the next change is refused when it reads).
    if (result.sent.length) rememberSent(storage, pk, event);
    if (!stillHere()) {
      if (result.sent.length) throw new FollowRefused(MAYBE_SAVED);
      throw new FollowCancelled('Signed-in account changed');
    }
    if (!result.ok.length) throw new FollowRefused(result.sent.length ? MAYBE_SAVED : NOT_SENT);
    this.#host.showFollows(followsOf(event), plan.pairing);
    return plan.action === 'follow' ? 'followed' : 'unfollowed';
  }
}

const lockName = (pubkey: string): string => `sofa-live-follow:${pubkey}`;
