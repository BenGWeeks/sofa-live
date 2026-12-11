/**
 * Follow and Unfollow (FOLLOWING): the one place a follow list (kind 3) is changed and signed.
 *
 * The core is K, the known list (follow-edit.ts): the newest follow list this TV knows, in full,
 * kept durably per person (and the same for the relay list). Every checked list that arrives,
 * from any read, is taken into K the moment it arrives (only ever a newer one); every list this
 * TV sends is K before its first send. Changes are made to K. Reads only find newer lists.
 *
 * G, the guard (mayGo), is checked right before signing and right before each socket send: what
 * goes out must be K with exactly the one change (or K itself, for this TV's own change). If K
 * has moved on (another app's change, seen here or in another window), nothing more is sent.
 *
 * And around them:
 * - One change at a time: a Web Lock per person, held from the read before signing to the end
 *   of sending; sign-out and signing in as someone else take it first. No Web Locks: no Follow.
 *   K is written under a second lock per person, read back each time.
 * - The read: the relay list (NIP-65) from the configured and signer's relays and from the
 *   relays it names (a newer one there is taken, its relays asked in turn); then the follow
 *   list from all of them. Every write relay must be one this TV uses and must answer (EOSE);
 *   of the configured and signer's relays, all but one when there are three or more. Anything
 *   dropped or cut off refuses (it might have held a newer list).
 * - Delivery: a relay's OK confirms it. Certainly never delivered (refused by every relay it
 *   reached, or a new change that never left): K goes back to what it was. No answer: K stays,
 *   unconfirmed, and the same Follow again sends it again (no new signature).
 */
import type { Event, EventTemplate, VerifiedEvent } from 'nostr-tools/pure';
import { normalizeURL } from 'nostr-tools/utils';
import {
  adoptKnown, changedTags, coversRelays, FOLLOW_LIST_KIND, FOLLOW_READ, followCount, followsIn, followListTemplate, fitsPhoneSigning, loadKnown, mayGo, observeKnown, RELAY_LIST_KIND, saveKnown,
  settleKnown, unconfirmed, uniqueRelays, writeRelays, type FollowAction, type Known,
} from './live/follow-edit.ts';
import { followFilter } from './live/follows.ts';
import { loadAccount, PairingCancelled, PairingOverBudget, samePairing, signedAsAsked, SignatureRefused, type Account, type Publisher, type PublishResult } from './nostr/account.ts';
import type { RelayReader } from './nostr/reader.ts';
import { plainLine } from './nostr/text.ts';

/** A Follow or Unfollow that changed nothing (or may not have), and why: said to the viewer as it is. */
export class FollowRefused extends Error {}
/** Signed out, or signed in as someone else, or stopped: nothing more is done. */
export class FollowCancelled extends Error {}

export const NO_FOLLOW_LIST = 'Couldn’t load your follow list, so nothing was changed';
export const NOT_IN_FULL = 'Your follow list couldn’t be read in full, so nothing was changed';
export const NO_RELAY_LIST = 'Couldn’t read your relay list, so nothing was changed';
export const RELAY_LIST_NOT_IN_FULL = 'Your relay list couldn’t be read in full, so nothing was changed';
export const TOO_MANY_WRITE_RELAYS = 'Your relay list names more than 20 relays to write to, so nothing was changed';
export const TOO_BIG = 'Your follow list is too big to sign through your phone, so nothing was changed';
export const NO_LOCKS = 'This TV can’t make sure only one follow change happens at a time, so nothing was changed';
export const NO_STORAGE = 'This TV’s storage won’t keep what Follow needs, so nothing was changed';
export const BUSY = 'A follow change is already under way on this TV, so nothing was changed';
export const CHANGED_BEFORE = 'Your follow list changed since it was read, so nothing was changed. Try again';
export const CHANGED_MEANWHILE = 'Your follow list changed while this was under way, so nothing was sent. Try again';
export const CHANGED_WHILE_SENDING = 'Your follow list changed while this was being sent: check it in another app before trying again';
export const CONFLICT = 'Your follow list was changed in another app while a change from this TV was unconfirmed, so nothing was changed. Check it in another app';
export const RELAYS_CHANGED = 'Your relays changed while this was under way, so nothing was sent. Try again';
export const FUTURE_DATED = 'Your follow list is dated ahead of this TV’s clock (another app’s clock, or this one’s), so nothing was changed';
export const NOTHING_TO_CHANGE = 'There’s nothing to change in your follow list';
export const PHONE_REFUSED = 'Your phone didn’t sign it, so nothing was changed. If it keeps refusing, sign out and sign in again on your phone';
export const MAYBE_SAVED = 'Your change may not have been saved: it was sent, but no relay confirmed it. Press the same button again to send it again';
export const NOT_SENT = 'No relay could be reached, so nothing was changed';
export const REJECTED = 'Every relay refused your change, so nothing was changed';
export type FollowDone = 'followed' | 'unfollowed';

/** How a relay is named in a message: its address, plain and short (it comes from the person's relay list). */
/** K is this TV's own unconfirmed change, and it changed `pubkey`: Follow (or Unfollow) sends it again. */
const resendable = (k: Known, pubkey: string): boolean => unconfirmed(k) && followsIn(k.parent!, pubkey) !== followsIn(k.list, pubkey);

const named = (relay: string): string => plainLine(relay, 60) || 'one of your relays';
export const writeRelaySilent = (relay: string): string => `Your relay ${named(relay)} didn’t answer, so nothing was changed`;
export const writeRelayAuth = (relay: string): string => `Your relay ${named(relay)} wants this TV to log in before it reads, which it can’t, so nothing was changed`;
export const relayNotUsed = (relay: string): string => `Your relay list names ${named(relay)}, which this TV won’t use (only public wss:// relays), so nothing was changed`;

/** A new list is dated max(now, K + 1): more than this past `now` (K dated in the future), and nothing is changed (s). */
export const MAX_AHEAD_S = 10 * 60;

/** What prepareFollow read, to show in the confirmation. commitFollow reads again; it takes only who and what from here. */
export interface FollowPlan {
  pubkey: string;
  action: FollowAction;
  pairing: string | null;
  /** K, read just now. */
  base: Event;
  /** The tags with the change made (to show); null: nothing to change. */
  tags: string[][] | null;
  /** The change is already in K, this TV's own change, which no relay has confirmed: Follow sends it again. */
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
  /** K (the follow list) changed for `pubkey`: the follows row. */
  knownChanged(pubkey: string, known: Known): void;
}

/** One relay's answer to one question. */
interface RelayRead { relay: string; answered: boolean; dropped: boolean; auth: boolean }

interface Read { known: Known; relayListId: string | null; readFrom: string[]; sendTo: string[] }

export class FollowEditor {
  #host: FollowHost;
  #locks: LockManager | null;
  /** Changes and reads under way, by whose they are: stopped on sign-out (here or in another window). */
  #running = new Map<AbortController, string>();
  /** Lists seen but not yet in storage, by kind and person: counted in K meanwhile; any left after a write is NO_STORAGE. */
  #unwritten = new Map<string, Event[]>();
  /** Writes to K under way. */
  #writing = new Set<Promise<void>>();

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
   * finish or stop. Without Web Locks there is no Follow, so nothing to wait for.
   */
  async exclusive<T>(pubkey: string, work: () => T | Promise<T>): Promise<T> {
    if (!this.#locks) return work();
    return this.#locks.request(`sofa-live-follow:${pubkey}`, { mode: 'exclusive' }, async () => work()) as Promise<T>;
  }

  /** Change K under its lock: read (StorageBroken if unreadable), change, write, read back. */
  async #update<T>(kind: number, pubkey: string, change: (k: Known | null) => { next: Known | null; done: T }): Promise<T> {
    const { storage } = this.#host;
    const verify = (e: Event) => this.#host.verify(e);
    const run = () => {
      const { next, done } = change(loadKnown(storage, kind, pubkey, verify));
      if (next) {
        saveKnown(storage, kind, pubkey, next, verify);
        if (kind === FOLLOW_LIST_KIND) this.#host.knownChanged(pubkey, next);
      }
      return done;
    };
    if (!this.#locks) return run();
    return this.#locks.request(`sofa-live-known:${pubkey}`, { mode: 'exclusive' }, async () => run()) as Promise<T>;
  }

  /**
   * A list arrived (from any read): if it is a checked list of `kind` by `pubkey`, it counts in K
   * at once (in memory) and is written to K as soon as its lock allows. Never lost to a stop.
   */
  see(kind: number, pubkey: string, e: Event): void {
    if (e.kind !== kind || e.pubkey !== pubkey || !this.#host.verify(e)) return;
    const key = `${kind}:${pubkey}`;
    const list = this.#unwritten.get(key) ?? [];
    if (list.some((x) => x.id === e.id)) return;
    this.#unwritten.set(key, [...list, e]);
    this.#flush(kind, pubkey);
  }

  /** Write what is seen and unwritten into K (all of it, under the lock); what fails stays, to be tried again. */
  #flush(kind: number, pubkey: string): void {
    const key = `${kind}:${pubkey}`;
    const write = this.#update(kind, pubkey, (k) => {
      const these = this.#unwritten.get(key) ?? [];
      let next = k, changed = false;
      for (const e of these) { const n = observeKnown(next, e); if (n) { next = n; changed = true; } }
      return { next: changed ? next : null, done: these };
    }).then((done) => {
      const left = (this.#unwritten.get(key) ?? []).filter((x) => !done.includes(x));
      if (left.length) this.#unwritten.set(key, left); else this.#unwritten.delete(key);
    }, () => { /* stays unwritten: tried again, or NO_STORAGE when next asked */ });
    this.#writing.add(write);
    void write.finally(() => this.#writing.delete(write));
  }

  /** Every list seen so far is written (or has failed to be). */
  async settle(): Promise<void> {
    while (this.#writing.size) await Promise.allSettled([...this.#writing]);
  }

  /** K now: what storage holds, with anything seen and not yet written taken in. StorageBroken if storage can't be read. */
  known(kind: number, pubkey: string): Known | null {
    let k = loadKnown(this.#host.storage, kind, pubkey, (e) => this.#host.verify(e));
    for (const e of this.#unwritten.get(`${kind}:${pubkey}`) ?? []) k = observeKnown(k, e) ?? k;
    return k;
  }

  /** K, once everything seen is written: NO_STORAGE if any of it couldn't be (or storage can't be read). */
  async #knownWritten(kind: number, pubkey: string): Promise<Known | null> {
    await this.settle();
    if (this.#unwritten.has(`${kind}:${pubkey}`)) { this.#flush(kind, pubkey); await this.settle(); }
    if (this.#unwritten.has(`${kind}:${pubkey}`)) throw new FollowRefused(NO_STORAGE);
    try { return this.known(kind, pubkey); } catch { throw new FollowRefused(NO_STORAGE); }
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

  /** Ask each relay on its own; every list that arrives goes into K, even if the read is then stopped. */
  async #each(relays: string[], kind: number, pubkey: string, signal: AbortSignal): Promise<RelayRead[]> {
    const filters = kind === FOLLOW_LIST_KIND ? followFilter(pubkey) : [{ kinds: [kind], authors: [pubkey], limit: 2 }];
    const onEvent = (e: Event) => this.see(kind, pubkey, e);
    const reads = await Promise.allSettled(relays.map((r) => this.#host.reader.query([r], filters, { ...FOLLOW_READ, signal, onEvent })));
    for (const r of reads) if (r.status === 'fulfilled') for (const e of r.value.events) this.see(kind, pubkey, e); // (a reader that doesn't tell as they arrive)
    await this.settle();
    if (signal.aborted) throw new FollowCancelled('Cancelled');
    return reads.map((r, i) => (r.status === 'fulfilled'
      ? { relay: relays[i]!, answered: r.value.eose > 0, dropped: r.value.dropped > 0, auth: (r.value.closed ?? []).some((c) => c.startsWith('auth-required')) }
      : { relay: relays[i]!, answered: false, dropped: false, auth: false }));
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

  /** The write relays a relay list names: refused if one can't be used, or too many. */
  #writes(relayList: Known | null): string[] {
    const w = writeRelays(relayList?.list ?? null);
    if (w.refused !== null) throw new FollowRefused(relayNotUsed(w.refused));
    if (w.tooMany) throw new FollowRefused(TOO_MANY_WRITE_RELAYS);
    return w.relays;
  }

  /** Look for newer lists (relay list, then follow list) everywhere they might be; K is then the base. */
  async #read(account: Paired, signal: AbortSignal): Promise<Read> {
    const pk = account.pubkey;
    const home = uniqueRelays(this.#host.relays(), account.session.bunker.relays);
    if (!home.length) throw new FollowRefused(NO_FOLLOW_LIST);
    // The relay list: from the configured and signer's relays, then from those K's names (and so on).
    let rk: Known | null = null;
    let writes: string[] = [];
    const rl: RelayRead[] = [];
    for (let round = 0; ; round++) {
      const asked = new Set(rl.map((r) => normalizeURL(r.relay)));
      const ask = uniqueRelays(round === 0 ? home : [], writes).filter((r) => !asked.has(normalizeURL(r)));
      if (!ask.length) break;
      if (round > 3) throw new FollowRefused(RELAYS_CHANGED);
      rl.push(...await this.#each(ask, RELAY_LIST_KIND, pk, signal));
      rk = await this.#knownWritten(RELAY_LIST_KIND, pk);
      if (rl.some((r) => r.dropped)) throw new FollowRefused(RELAY_LIST_NOT_IN_FULL);
      writes = this.#writes(rk);
    }
    this.#enough(rl, home, writes, NO_RELAY_LIST);
    // The follow list, from all of them.
    const readFrom = uniqueRelays(home, writes);
    const sendTo = uniqueRelays(this.#host.relays(), writes);
    const fl = await this.#each(readFrom, FOLLOW_LIST_KIND, pk, signal);
    const known = await this.#knownWritten(FOLLOW_LIST_KIND, pk);
    if (fl.some((r) => r.dropped)) throw new FollowRefused(NOT_IN_FULL);
    this.#enough(fl, home, writes, NO_FOLLOW_LIST);
    if (!known) throw new FollowRefused(NO_FOLLOW_LIST); // never a list from nothing
    if (known.conflict) throw new FollowRefused(CONFLICT);
    return { known, relayListId: rk?.list.id ?? null, readFrom, sendTo };
  }

  /**
   * Step one: read, and work out the change from K (to show in the confirmation). Nothing is
   * signed or sent. A list too big to sign, or dated too far ahead, is refused here.
   */
  async prepare(pubkey: string, action: FollowAction, pairing: string | null, signal?: AbortSignal): Promise<FollowPlan> {
    const account = this.#account(pairing);
    const stop = this.#guard(account.pubkey, signal);
    try {
      const { known, readFrom } = await this.#read(account, stop.signal);
      if (stop.signal.aborted || !this.#host.accountFor(pairing)) throw new FollowCancelled('Signed-in account changed');
      const base = known.list;
      const tags = changedTags(base, pubkey, action);
      if (tags) this.#template(base, tags, account.pubkey);
      return { pubkey, action, pairing, base, tags, resend: !tags && resendable(known, pubkey), count: followCount(base), readFrom };
    } finally { stop.done(); }
  }

  /** The list to sign: K with the change, dated max(now, K + 1); refused if too big or too far ahead. */
  #template(base: Event, tags: string[][], pubkey: string): EventTemplate {
    const now = this.#host.now();
    const template = followListTemplate(base, tags, now);
    if (template.created_at > now + MAX_AHEAD_S) throw new FollowRefused(FUTURE_DATED);
    if (!fitsPhoneSigning(template, pubkey)) throw new FollowRefused(TOO_BIG);
    return template;
  }

  /**
   * Step two, once confirmed: under the lock, read again (K must be the list confirmed), work out
   * the change from K, sign it on the phone (or, for this TV's own unconfirmed change, take it as
   * it is), read once more, make it K (kept before it is sent), and send, G checked before each
   * send. Only who and what (`plan.pubkey`, `plan.action`) and the list confirmed come from the plan.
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
    const pk = account.pubkey;
    const { pubkey: who, action } = plan;
    const stillHere = () => !signal.aborted && !!this.#host.accountFor(plan.pairing);
    const first = await this.#read(account, signal);
    if (!stillHere()) throw new FollowCancelled('Signed-in account changed');
    if (first.known.list.id !== plan.base.id) throw new FollowRefused(CHANGED_BEFORE);
    if (!coversRelays(first.readFrom, plan.readFrom)) throw new FollowRefused(RELAYS_CHANGED);
    // G, with K as it is now (another window may have moved it), and the relay list unchanged.
    const kNow = (): Known | null => { try { return this.known(FOLLOW_LIST_KIND, pk); } catch { return null; } };
    const relaysNow = (): boolean => { try { return (this.known(RELAY_LIST_KIND, pk)?.list.id ?? null) === first.relayListId; } catch { return false; } };
    const tags = changedTags(first.known.list, who, action);
    let event: VerifiedEvent, parent: Event;
    if (!tags) {
      // Already in K: only this TV's own unconfirmed change is sent again, from its own parent.
      if (!resendable(first.known, who)) throw new FollowRefused(NOTHING_TO_CHANGE);
      event = first.known.list as VerifiedEvent;
      parent = first.known.parent!;
    } else {
      parent = first.known.list;
      const template = this.#template(parent, tags, pk);
      if (!mayGo(kNow(), template, parent, who, action) || !relaysNow()) throw new FollowRefused(CHANGED_MEANWHILE);
      try {
        event = await this.#host.signOnPhone(template, plan.pairing, signal);
      } catch (e) {
        if (signal.aborted || !this.#host.accountFor(plan.pairing)) throw new FollowCancelled('Signed-in account changed');
        if (e instanceof PairingCancelled || e instanceof PairingOverBudget || e instanceof SignatureRefused || e instanceof FollowCancelled) throw e;
        throw new FollowRefused(PHONE_REFUSED);
      }
      if (!signedAsAsked(event, template, pk)) throw new FollowRefused('Your phone signed something other than what was asked, so nothing was sent');
    }
    // Anything newer, anywhere? (The read takes it into K; G then says no.)
    const again = await this.#read(account, signal).catch((e: unknown) => {
      if (e instanceof FollowRefused && e.message === CONFLICT) throw new FollowRefused(CHANGED_MEANWHILE);
      throw e;
    });
    if (!coversRelays(again.readFrom, first.readFrom) || again.relayListId !== first.relayListId) throw new FollowRefused(RELAYS_CHANGED);
    if (!stillHere()) throw new FollowCancelled('Signed-in account changed');
    // I2, with G: a new change becomes K (kept, read back) before anything is sent, only if K is still its parent.
    if (tags) {
      try {
        await this.#update(FOLLOW_LIST_KIND, pk, (k) => {
          if (!mayGo(k, event, parent, who, action)) throw new FollowRefused(CHANGED_MEANWHILE);
          return { next: adoptKnown(k, event, parent), done: null };
        });
      } catch (e) {
        if (e instanceof FollowRefused) throw e;
        throw new FollowRefused(NO_STORAGE);
      }
    }
    // G and the account, right before each send.
    const go = () => mayGo(kNow(), event, parent, who, action) && relaysNow();
    const mayPublish = () => !signal.aborted && samePairing(loadAccount(this.#host.storage), account) && go();
    const sendTo = uniqueRelays(first.sendTo, again.sendTo);
    let result: PublishResult;
    try {
      result = await this.#host.publish(event, sendTo, { signal, mayPublish });
    } catch {
      throw new FollowRefused(MAYBE_SAVED);
    }
    const refused = new Set((result.rejected ?? []).map((r) => normalizeURL(r)));
    const rejected = !result.ok.length && result.sent.length > 0 && result.sent.every((r) => refused.has(normalizeURL(r)));
    const gone = rejected || !result.sent.length;
    const stillGo = go();
    // Settle K: confirmed by an OK; a new change that certainly never reached a relay is undone.
    if (result.ok.length || (gone && tags)) {
      await this.#update(FOLLOW_LIST_KIND, pk, (k) => ({ next: settleKnown(k, event, result.ok.length ? 'ok' : 'gone'), done: null })).catch(() => undefined);
    }
    if (!stillGo) {
      if (result.sent.length && !rejected) throw new FollowRefused(CHANGED_WHILE_SENDING);
      throw new FollowRefused(relaysNow() ? CHANGED_MEANWHILE : RELAYS_CHANGED);
    }
    if (!stillHere()) {
      if (result.sent.length && !rejected) throw new FollowRefused(MAYBE_SAVED);
      throw new FollowCancelled('Signed-in account changed');
    }
    if (!result.ok.length) throw new FollowRefused(rejected ? REJECTED : result.sent.length ? MAYBE_SAVED : NOT_SENT);
    return action === 'follow' ? 'followed' : 'unfollowed';
  }
}

