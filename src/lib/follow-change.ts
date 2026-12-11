/**
 * Follow and Unfollow (FOLLOWING): the one place a follow list (kind 3) is changed and signed.
 *
 * Three invariants, which every path goes through:
 * - **I1, evidence first:** every checked follow list or relay list this TV is sent (by any
 *   read: the follows row, a Follow's reads, one that then ends in a drop or a budget cut) is
 *   recorded as the mark (`record`) before anything else is decided. Marks only rise: the
 *   newer of the two, in one synchronous step under the mark's own Web Lock, then read back.
 * - **I2, durable before sending:** the signed list is kept (pending) and read back before the
 *   first socket send; if storage won't keep it, nothing is sent (NO_STORAGE).
 * - **I3, still the newest when sent:** right before each socket send, the stored mark is read
 *   again: anything newer than the list this change was made to (other than this change itself)
 *   stops it (CHANGED_MEANWHILE). The stored account is checked there too.
 *
 * And the reads:
 * - One change at a time: a Web Lock per person (exclusive, across this TV's windows, let go if
 *   a window dies), held from the read before signing to the end of sending. Sign-out and signing
 *   in as someone else take it first. No Web Locks: no Follow.
 * - The person's relay list (NIP-65) is asked of the configured and signer's relays, then of the
 *   relays it names (a newer one there is taken, and its relays asked in turn). Every relay it
 *   says they write to must be one this TV uses (else refused, naming it) and must answer (EOSE),
 *   for both lists; of the configured and signer's relays, all but one when there are three or
 *   more. Relays need not agree: the base is the newest signed list any of them sent, or the one
 *   this TV signed (pending) if newer, and never older than the mark. Anything dropped refuses.
 * - The change is worked out under the lock, from the list just read; the plan gives only who,
 *   what, and which list was confirmed.
 * - Delivery: OK from a relay is done; every relay refusing it (OK false) is refused, and pending
 *   is forgotten so it can be tried again; no answer at all is uncertain: pending stays, the next
 *   change builds on it, and the same Follow again sends it again (no new signature).
 */
import type { Event, EventTemplate, VerifiedEvent } from 'nostr-tools/pure';
import { normalizeURL } from 'nostr-tools/utils';
import {
  changedTags, coversRelays, dropPending, FOLLOW_LIST_KIND, FOLLOW_READ, followCount, followListTemplate, fitsPhoneSigning, isNewerList, keepMark, loadPending, newerThan, newestSigned,
  olderThanMark, RELAY_LIST_KIND, savePending, uniqueRelays, writeRelays, type FollowAction,
} from './live/follow-edit.ts';
import { followFilter, followsOf } from './live/follows.ts';
import { loadAccount, PairingCancelled, PairingOverBudget, samePairing, signedAsAsked, SignatureRefused, type Account, type Publisher, type PublishResult } from './nostr/account.ts';
import type { RelayReader } from './nostr/reader.ts';
import { plainLine } from './nostr/text.ts';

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
export const CHANGED_MEANWHILE = 'Your follow list changed while this was under way, so nothing was sent. Try again';
export const CHANGED_WHILE_SENDING = 'Your follow list changed while this was being sent: check it in another app before trying again';
export const RELAYS_CHANGED = 'Your relays changed while this was under way, so nothing was sent. Try again';
export const CLOCK_AHEAD = 'This TV’s clock looks ahead of the relays’, so nothing was changed. Check the date and time';
export const NOTHING_TO_CHANGE = 'There’s nothing to change in your follow list';
export const PHONE_REFUSED = 'Your phone didn’t sign it, so nothing was changed. If it keeps refusing, sign out and sign in again on your phone';
export const MAYBE_SAVED = 'Your change may not have been saved: it was sent, but no relay confirmed it. Follow again to send it again';
export const NOT_SENT = 'No relay could be reached, so nothing was changed';
export const REJECTED = 'Every relay refused your change, so nothing was changed';
export type FollowDone = 'followed' | 'unfollowed';

/** How a relay is named in a message: its address, plain and short (it comes from the person's relay list). */
const named = (relay: string): string => plainLine(relay, 60) || 'one of your relays';
export const writeRelaySilent = (relay: string): string => `Your relay ${named(relay)} didn’t answer, so nothing was changed`;
export const writeRelayAuth = (relay: string): string => `Your relay ${named(relay)} wants this TV to log in before it reads, which it can’t, so nothing was changed`;
export const relayNotUsed = (relay: string): string => `Your relay list names ${named(relay)}, which this TV won’t use (only public wss:// relays), so nothing was changed`;

/**
 * The TV's clock may be this far ahead of the newest event it has checked (any kind, anyone's
 * but the signed-in person's own) before Follow refuses (s): a list dated in the future could
 * never be replaced by any other app.
 */
export const CLOCK_AHEAD_S = 60 * 60;

/** What prepareFollow read, to show in the confirmation. commitFollow reads again; it takes only who and what from here. */
export interface FollowPlan {
  pubkey: string;
  action: FollowAction;
  pairing: string | null;
  /** The newest list, read just now. */
  base: Event;
  /** The tags with the change made (to show); null: nothing to change. */
  tags: string[][] | null;
  /** The change is already in the list this TV signed, which no relay has confirmed: Follow sends it again. */
  resend: boolean;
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
  /** The newest created_at among events this TV has checked (for the clock check); 0 if none. */
  newestEventAt(): number;
  /** The follows row. */
  showFollows(follows: Set<string>, pairing: string | null): void;
}

/** One relay's answer to one question. */
interface RelayRead { relay: string; events: Event[]; answered: boolean; dropped: boolean; auth: boolean }

interface Read { base: Event; readFrom: string[]; sendTo: string[]; relayListAt: number; unconfirmed: boolean }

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
    return this.#locks.request(`sofa-live-follow:${pubkey}`, { mode: 'exclusive' }, async () => work()) as Promise<T>;
  }

  /**
   * I1: record the newest checked list of `kind` among `events` as the mark (if newer), under the
   * mark's lock. False if storage won't keep it.
   */
  async record(kind: number, pubkey: string, events: Event[]): Promise<boolean> {
    const list = newestSigned(events, kind, pubkey, (e) => this.#host.verify(e));
    if (!list) return true;
    const keep = () => keepMark(this.#host.storage, kind, pubkey, list, this.#host.now());
    if (!this.#locks) return keep();
    return this.#locks.request(`sofa-live-mark:${pubkey}`, { mode: 'exclusive' }, async () => keep()) as Promise<boolean>;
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
      ? { relay: relays[i]!, events: r.value.events, answered: r.value.eose > 0, dropped: r.value.dropped > 0, auth: (r.value.closed ?? []).some((c) => c.startsWith('auth-required')) }
      : { relay: relays[i]!, events: [], answered: false, dropped: false, auth: false }));
  }

  /**
   * Enough relays answered? Every write relay must (else refused, naming it); of the others
   * (configured and the signer's), one may be missing when there are three or more of them.
   */
  #enough(reads: RelayRead[], home: string[], writes: string[], otherwise: string): void {
    const mustAnswer = new Set(writes.map((r) => normalizeURL(r)));
    for (const r of reads) {
      if (r.answered || !mustAnswer.has(normalizeURL(r.relay))) continue;
      throw new FollowRefused(r.auth ? writeRelayAuth(r.relay) : writeRelaySilent(r.relay));
    }
    if (reads.filter((r) => !r.answered).length > (home.length >= 3 ? 1 : 0)) throw new FollowRefused(otherwise);
  }

  /** The newest relay list and follow list, read in full (see the rules above), or refused. */
  async #read(account: Paired, signal: AbortSignal): Promise<Read> {
    const { storage, verify, now } = this.#host;
    const pk = account.pubkey;
    const home = uniqueRelays(this.#host.relays(), account.session.bunker.relays);
    if (!home.length) throw new FollowRefused(NO_FOLLOW_LIST);
    // The relay list: from the configured and signer's relays, then from the relays it names
    // (a newer one there names others in turn), until no new relay is named.
    const rl: RelayRead[] = [];
    let relayList: Event | null = null;
    let writes: string[] = [];
    for (let round = 0; ; round++) {
      const asked = new Set(rl.map((r) => normalizeURL(r.relay)));
      const ask = (round === 0 ? home : writes).filter((r) => !asked.has(normalizeURL(r)));
      if (!ask.length) break;
      if (round > 3) throw new FollowRefused(RELAYS_CHANGED);
      rl.push(...await this.#each(ask, [{ kinds: [RELAY_LIST_KIND], authors: [pk], limit: 2 }], signal));
      const all = rl.flatMap((r) => r.events);
      if (!await this.record(RELAY_LIST_KIND, pk, all)) throw new FollowRefused(NO_STORAGE); // I1
      if (rl.some((r) => r.dropped)) throw new FollowRefused(RELAY_LIST_NOT_IN_FULL);
      relayList = newestSigned(all, RELAY_LIST_KIND, pk, verify);
      const w = writeRelays(relayList);
      if (w.refused !== null) throw new FollowRefused(relayNotUsed(w.refused));
      if (w.tooMany) throw new FollowRefused(TOO_MANY_WRITE_RELAYS);
      writes = w.relays;
    }
    this.#enough(rl, home, writes, NO_RELAY_LIST);
    if (olderThanMark(storage, RELAY_LIST_KIND, pk, relayList, now())) throw new FollowRefused(RELAY_LIST_OLDER);
    // The follow list, from all of them.
    const readFrom = uniqueRelays(home, writes);
    const sendTo = uniqueRelays(this.#host.relays(), writes);
    const fl = await this.#each(readFrom, followFilter(pk), signal);
    const seen = fl.flatMap((r) => r.events);
    if (!await this.record(FOLLOW_LIST_KIND, pk, seen)) throw new FollowRefused(NO_STORAGE); // I1
    if (fl.some((r) => r.dropped)) throw new FollowRefused(NOT_IN_FULL);
    this.#enough(fl, home, writes, NO_FOLLOW_LIST);
    // The newest any relay sent, or the one this TV signed if that is newer.
    const pending = loadPending(storage, pk, verify, now());
    const base = newestSigned([...seen, ...(pending ? [pending] : [])], FOLLOW_LIST_KIND, pk, verify);
    if (!base) throw new FollowRefused(NO_FOLLOW_LIST);
    if (olderThanMark(storage, FOLLOW_LIST_KIND, pk, base, now())) throw new FollowRefused(OLDER_THAN_SEEN);
    const unconfirmed = base.id === pending?.id && !seen.some((e) => e.id === base.id);
    return { base, readFrom, sendTo, relayListAt: relayList?.created_at ?? 0, unconfirmed };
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
      const { base, readFrom, unconfirmed } = await this.#read(account, stop.signal);
      if (stop.signal.aborted || !this.#host.accountFor(pairing)) throw new FollowCancelled('Signed-in account changed');
      this.#host.showFollows(followsOf(base), pairing);
      const tags = changedTags(base, pubkey, action);
      if (tags && !fitsPhoneSigning(followListTemplate(base, tags, this.#host.now()), account.pubkey)) throw new FollowRefused(TOO_BIG);
      return { pubkey, action, pairing, base, tags, resend: !tags && unconfirmed, count: followCount(base), readFrom };
    } finally { stop.done(); }
  }

  /**
   * Step two, once confirmed: under the lock, read again (it must be the list confirmed), work
   * out the change from it, have the phone sign exactly that (or, for a change no relay has
   * confirmed, take the list already signed), read once more, keep it, and send. Only who and
   * what (`plan.pubkey`, `plan.action`) and the list confirmed (`plan.base.id`) come from the plan.
   */
  async commit(plan: FollowPlan, signal?: AbortSignal): Promise<FollowDone> {
    const account = this.#account(plan.pairing);
    const stop = this.#guard(account.pubkey, signal);
    try {
      const run = await this.#locks!.request(`sofa-live-follow:${account.pubkey}`, { mode: 'exclusive', ifAvailable: true }, async (lock) => {
        if (!lock) throw new FollowRefused(BUSY);
        return this.#commitHeld(plan, account, stop.signal);
      });
      return run as FollowDone;
    } finally { stop.done(); }
  }

  async #commitHeld(plan: FollowPlan, account: Paired, signal: AbortSignal): Promise<FollowDone> {
    const { storage, now, verify } = this.#host;
    const pk = account.pubkey;
    const stillHere = () => !signal.aborted && !!this.#host.accountFor(plan.pairing);
    const first = await this.#read(account, signal);
    if (!stillHere()) throw new FollowCancelled('Signed-in account changed');
    if (first.base.id !== plan.base.id) throw new FollowRefused(CHANGED_BEFORE);
    if (!coversRelays(first.readFrom, plan.readFrom)) throw new FollowRefused(RELAYS_CHANGED);
    // Worked out again, here, from the list just read.
    const tags = changedTags(first.base, plan.pubkey, plan.action);
    let event: VerifiedEvent;
    if (!tags) {
      // Already in the list: only a list this TV signed that no relay has confirmed is sent again.
      if (!first.unconfirmed) throw new FollowRefused(NOTHING_TO_CHANGE);
      event = first.base as VerifiedEvent;
    } else {
      const template = followListTemplate(first.base, tags, now());
      if (!fitsPhoneSigning(template, pk)) throw new FollowRefused(TOO_BIG);
      const newest = Math.max(this.#host.newestEventAt(), first.base.created_at, first.relayListAt);
      if (now() > newest + CLOCK_AHEAD_S) throw new FollowRefused(CLOCK_AHEAD);
      try {
        event = await this.#host.signOnPhone(template, plan.pairing, signal);
      } catch (e) {
        if (signal.aborted || !this.#host.accountFor(plan.pairing)) throw new FollowCancelled('Signed-in account changed');
        if (e instanceof PairingCancelled || e instanceof PairingOverBudget || e instanceof SignatureRefused || e instanceof FollowCancelled) throw e;
        throw new FollowRefused(PHONE_REFUSED);
      }
      if (!signedAsAsked(event, template, pk)) throw new FollowRefused('Your phone signed something other than what was asked, so nothing was sent');
    }
    const again = await this.#read(account, signal);
    if (!coversRelays(again.readFrom, first.readFrom)) throw new FollowRefused(RELAYS_CHANGED);
    if (again.base.id !== first.base.id && isNewerList(again.base, first.base)) throw new FollowRefused(CHANGED_MEANWHILE);
    if (!stillHere()) throw new FollowCancelled('Signed-in account changed');
    // I2: kept, and read back, before anything is sent.
    // A list sent again keeps the list it was made from (it is pending already).
    if (tags ? !savePending(storage, pk, event, first.base, verify, now()) : loadPending(storage, pk, verify, now())?.id !== event.id) throw new FollowRefused(NO_STORAGE);
    // I3, and the account: checked right before each send.
    const changed = () => newerThan(storage, pk, first.base, event.id, now());
    const mayPublish = () => !signal.aborted && samePairing(loadAccount(storage), account) && !changed();
    const sendTo = uniqueRelays(first.sendTo, again.sendTo);
    let result: PublishResult;
    try {
      result = await this.#host.publish(event, sendTo, { signal, mayPublish });
    } catch {
      throw new FollowRefused(MAYBE_SAVED);
    }
    const rejected = !result.ok.length && result.sent.length > 0 && (result.rejected ?? []).length === sendTo.length;
    if (result.ok.length) await this.record(FOLLOW_LIST_KIND, pk, [event]);
    // Certainly not on any relay (refused by all, or a new list that never left): forgotten, so it can be tried again.
    else if (rejected || (!result.sent.length && tags)) dropPending(storage, pk, event.id);
    if (changed()) throw new FollowRefused(result.sent.length ? CHANGED_WHILE_SENDING : CHANGED_MEANWHILE);
    if (!stillHere()) {
      if (result.sent.length && !rejected) throw new FollowRefused(MAYBE_SAVED);
      throw new FollowCancelled('Signed-in account changed');
    }
    if (!result.ok.length) throw new FollowRefused(rejected ? REJECTED : result.sent.length ? MAYBE_SAVED : NOT_SENT);
    this.#host.showFollows(followsOf(event), plan.pairing);
    return plan.action === 'follow' ? 'followed' : 'unfollowed';
  }
}
