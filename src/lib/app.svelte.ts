/**
 * The app's state, in one place: the relays (from the server's config), the live streams, the
 * hosts' profiles, the signed-in account and its follow list, and the toasts. Everything from
 * relays is read through a RelayReader, whose budgets cap what is taken in; tests give a fake.
 *
 * No relay is contacted until the server's config has been read: if it can't be, the app says
 * "Couldn't load settings" and offers Retry. Built-in relays are never used instead (the owner may
 * have chosen private ones, and the signed-in key would be asked about on the wrong relays).
 */
import type { Event, EventTemplate, VerifiedEvent } from 'nostr-tools/pure';
import { CHAT_POSTING, FOLLOWING, ZAPS } from '../../shared/features.ts';
import { FOLLOW_LIST_KIND, FOLLOW_READ, knownKey, unconfirmed, type FollowAction, type Known } from './live/follow-edit.ts';
import { FollowCancelled, FollowEditor, type FollowDone, type FollowPlan } from './follow-change.ts';
import { SvelteMap } from 'svelte/reactivity';
import type { ServerConfig } from '../../shared/api.ts';
import { fetchConfig } from './api.ts';
import { followFilter, followsOf } from './live/follows.ts';
import { newestProfiles, profileFilters, type Profile } from './live/profiles.ts';
import { buildRows, describeLiveEvent, FRESH_S, LIVE_KIND, liveAt, LONG_RUNNING_FRESH_S, streamsOf, updateLatest, type Described, type LiveStream, type Row } from './live/streams.ts';
import { Router } from './nav/router.svelte.ts';
import { ACCOUNT_KEY, loadAccount, pairingId, publishToRelays, samePairing, saveAccount, signedAsAsked, signOnPhone, type Account, type Paired, type PhoneSigner, type Publisher, type PublishResult } from './nostr/account.ts';
import { chatTemplate } from './live/chat.ts';
import { loadSettings, saveSettings, SETTINGS_KEY, type Settings } from './settings.ts';
import { signedEvent, SocketReader, type RelayReader } from './nostr/reader.ts';
import { LivePlayer, realHls, type HlsFactory } from './player/live-player.svelte.ts';

/** How often Home asks the relays again. */
export const REFRESH_MS = 60_000;
/** The most announcements asked of each relay. */
const LIVE_LIMIT = 300;
/** Profiles (and keys asked about) remembered: the least recently wanted go first. */
export const PROFILE_CACHE = 500;
/** Profile lookups under way at once; more wait their turn. */
export const MAX_LOOKUPS = 2;
/** Keys asked about in one lookup. */
const LOOKUP_KEYS = 300;

export const CONFIG_FAILED = 'Couldn’t load settings';
export const SOME_RELAYS = 'Some relays didn’t answer';
const UNREACHABLE = 'Couldn’t reach the Nostr relays. Check the TV’s internet connection, then try again.';

interface Lookup { pubkeys: string[]; signal?: AbortSignal; done: () => void }

export interface Toast { id: number; text: string; tone: 'info' | 'ok' | 'error' }

export interface AppDeps {
  reader?: RelayReader;
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  now?: () => number;
  config?: () => Promise<ServerConfig>;
  hls?: HlsFactory;
  verify?: (e: Event) => boolean;
  /** Signing on the phone, and sending to relays (tests give fakes). */
  phone?: PhoneSigner;
  publish?: Publisher;
  /** Web Locks (one follow change at a time across windows): the browser's, or a test's. None: no Follow. */
  locks?: LockManager | null;
  /** How windows tell each other to stop a follow change (sign-out): the browser's, or a test's. */
  channel?: Pick<BroadcastChannel, 'postMessage' | 'addEventListener' | 'close'> | null;
}

/** The pairing changed (signed out, or in as someone else) while something was under way for it. */
export class PairingChanged extends Error {}
/** Posting hasn't been allowed (Settings, or the first post, asks). */
export class NotAllowed extends Error {}
/** The kinds this build may ask the phone to sign: chat (1311) and zap requests (9734), each only if unlocked. */
// Follow lists (kind 3) are never in here: only commitFollow signs one, on its own checked path.
const SIGNABLE: ReadonlySet<number> = new Set([...(CHAT_POSTING ? [1311] : []), ...(ZAPS ? [9734] : [])]);

export {
  BUSY, CHANGED_BEFORE, CHANGED_MEANWHILE, CHANGED_WHILE_SENDING, CLOCK_UNCHECKED, CONFLICT, TOO_MANY_WAITING, FollowCancelled, FollowRefused, FUTURE_DATED, MAYBE_SAVED, NO_FOLLOW_LIST, NO_LOCKS, NO_RELAY_LIST, NO_STORAGE, NOT_IN_FULL,
  NOT_SENT, NOTHING_TO_CHANGE, PHONE_REFUSED, REJECTED, RELAY_LIST_NOT_IN_FULL, RELAYS_CHANGED, relayNotUsed, TOO_BIG, TOO_MANY_WRITE_RELAYS, writeRelayAuth, writeRelaySilent,
  type FollowDone, type FollowPlan,
} from './follow-change.ts';
/** Set once the viewer has been told, the first time, that follow lists are public. */
export const FOLLOW_EXPLAINED_KEY = 'sofa-live:follow-explained';

/** How a sign-out went: done; storage wouldn't forget it; or another account is signed in by now. */
export type SignOutResult = 'signed-out' | 'not-forgotten' | 'changed';

/** Signing in, when this TV's storage wouldn't keep it. */
export const ADULT_HIDDEN = 'Adult streams are hidden on this TV now';
export const STREAM_ENDED = 'This stream has ended';
/** See LiveApp.current. */
export interface Current { stream: LiveStream | null; playable: LiveStream | null; adult: boolean; ended: boolean; at: number | null; id: string | null }
export type ApproveResult = 'approved' | 'changed' | 'not-saved';
/** Tell the viewer how "Allow posting" went; true if it was allowed. */
export function sayHowApprovalWent(result: ApproveResult): boolean {
  if (result === 'approved') app.toast('Posting allowed', 'ok');
  else app.toast(result === 'changed' ? 'Signed-in account changed' : SAVE_FAILED, 'error');
  return result === 'approved';
}
/** A setting (or "Allow posting") this TV couldn't write to its storage. */
export const SAVE_FAILED = 'Couldn’t save this setting. Try again.';
export const SIGN_IN_FAILED = 'Couldn’t sign in: this TV couldn’t save your sign-in. Try again.';

/** Signing out, when this TV's storage wouldn't forget the sign-in. */
export const SIGN_OUT_FAILED = 'Couldn’t sign out: this TV couldn’t forget your sign-in. Try again.';

/** The toast for a sign-out, however it went. */
export async function sayHowSignOutWent(going: SignOutResult | Promise<SignOutResult>): Promise<void> {
  let result: SignOutResult;
  try { result = await going; } catch { result = 'not-forgotten'; }
  if (result === 'signed-out') app.toast('Signed out');
  else if (result === 'changed') app.toast('Signed-in account changed', 'error');
  else app.toast(SIGN_OUT_FAILED, 'error');
}

export class LiveApp {
  router = new Router();
  /** The server's config; null until it has been read (and then no relay is contacted). */
  config = $state<ServerConfig | null>(null);
  /** The config couldn't be read: CONFIG_FAILED, with Retry. */
  configError = $state('');
  streams = $state<LiveStream[]>([]);
  /** The first read of the relays has not finished yet. */
  loading = $state(true);
  /** The last read failed (nothing could be reached), in plain words; '' if fine. */
  error = $state('');
  /** The last read was cut short (no relay finished it): what is shown may be missing some. */
  partial = $state(false);
  /** A read has finished on at least one relay: only then can "nobody's live" be said. */
  confirmed = $state(false);
  /** Names and pictures, the PROFILE_CACHE most recently wanted. */
  profiles = new SvelteMap<string, Profile>();
  /** Streams found to carry sound only: key → the playlist address it was found on. */
  audioOnly = new SvelteMap<string, string>();
  account = $state<Account | null>(null);
  /**
   * The key each host's Lightning address signs zap receipts with: learned only when Zap is
   * pressed (nothing is asked of a host's address before), then used for zaps in their chat.
   */
  zapSigners = new SvelteMap<string, string>();
  /** The TV's own settings (Hide adult streams). */
  settings = $state<Settings>({ hideAdult: true });
  /** The streams shown: without those marked for adults, unless Settings says otherwise. */
  /** What may be shown: `streams` is made with the setting already; this holds to it whatever happens. */
  visible = $derived<LiveStream[]>(this.settings.hideAdult ? this.streams.filter((s) => !s.adult) : this.streams);
  /** Who the signed-in person follows (K, the newest list this TV knows); null until read (or signed out). */
  follows = $state<Set<string> | null>(null);
  /** People whose follow is this TV's own change, not yet confirmed by a relay: their button sends it again. */
  followsUnsent = $state<Set<string>>(new Set());
  toasts = $state<Toast[]>([]);
  player: LivePlayer;
  rows = $derived<Row[]>(buildRows(this.visible, { follows: this.account ? this.follows : null, audioOnly: this.audioOnly }));

  reader: RelayReader;
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  now: () => number;
  verify: (e: Event) => boolean;
  #config: () => Promise<ServerConfig>;
  #timer: ReturnType<typeof setInterval> | null = null;
  /** Keys asked about (or being asked about), least recently wanted first. */
  #asked = new Map<string, true>();
  #lookups: Lookup[] = [];
  #running = 0;
  #refreshing: Promise<void> | null = null;
  /** The newest signed announcement for each address, from read to read (see updateLatest). */
  #latest = $state.raw(new Map<string, Event>());
  /** Addresses playing now (see pin): kept whatever their age or the limit, so the player always sees their newest. */
  #pinned = new Map<string, number>();
  /** What each kept announcement says, by event id: worked out (host proof checked) once, as it is kept. */
  #described = new Map<string, Described>();
  #toastId = 0;
  /** The newest checked events (no more than 10 minutes ahead of this TV's clock when seen), by two different people at most. */
  #recent: { pubkey: string; at: number }[] = [];
  #phone: PhoneSigner;
  #publish: Publisher;
  /** Signatures being asked of the phone: stopped at once on sign out. */
  #signing = new Set<AbortController>();
  /** Follow and Unfollow (see follow-change.ts). */
  #follow: FollowEditor;
  #channel: AppDeps['channel'];

  constructor(deps: AppDeps = {}) {
    this.#phone = deps.phone ?? signOnPhone;
    this.#publish = deps.publish ?? publishToRelays;
    this.reader = deps.reader ?? new SocketReader();
    this.storage = deps.storage ?? globalThis.localStorage;
    this.now = deps.now ?? (() => Math.floor(Date.now() / 1000));
    // Every event checked also says how late it is out there, by this TV's clock (Follow's clock check).
    const check = deps.verify ?? signedEvent;
    this.verify = (e) => {
      const good = check(e);
      if (good) this.#sawAt(e.pubkey, e.created_at);
      return good;
    };
    this.#config = deps.config ?? fetchConfig;
    this.settings = loadSettings(this.storage);
    this.#follow = new FollowEditor({
      reader: this.reader, storage: this.storage, now: () => this.now(), verify: (e) => this.verify(e),
      relays: () => this.relays,
      accountFor: (pairing) => { this.reconcileAccount(); return this.stillSignedIn(pairing) ? this.account : null; },
      signOnPhone: async (template, pairing, signal) => {
        try { return await this.#signOnPhone(template, pairing, signal, false); }
        catch (e) { if (e instanceof PairingChanged) throw new FollowCancelled(e.message); throw e; }
      },
      publish: (event, relays, options) => this.#publish(event, relays, options),
      knownChanged: (pubkey, known) => { if (this.account?.pubkey === pubkey) this.#showKnown(known); },
      seenFromOthers: (pubkey, since, until) => this.#recent.some((r) => r.pubkey !== pubkey && r.at >= since && r.at <= until),
    }, deps.locks !== undefined ? deps.locks : (globalThis.navigator?.locks ?? null));
    // Another window signing out (or in as someone else) asks this one to stop its follow change.
    this.#channel = deps.channel !== undefined ? deps.channel : (typeof BroadcastChannel === 'function' ? new BroadcastChannel('sofa-live-follow') : null);
    (this.#channel as { unref?: () => void } | null)?.unref?.(); // Node (tests): never what keeps it running
    this.#channel?.addEventListener('message', (m: MessageEvent) => {
      const stop = m.data as { stopFollow?: unknown } | null;
      if (typeof stop?.stopFollow === 'string') this.#follow.stop(stop.stopFollow);
    });
    this.player = new LivePlayer(deps.hls ?? realHls, (url, soundOnly) => {
      // Both ways: a stream that turns out to have pictures leaves Radio again.
      for (const s of this.streams.filter((x) => x.streamUrl === url)) {
        if (soundOnly) this.audioOnly.set(s.key, url); else this.audioOnly.delete(s.key);
      }
    });
  }

  /** The relays to use: none until the server's config has been read. */
  get relays(): string[] {
    return this.config?.relays ?? [];
  }

  async start(): Promise<void> {
    this.account = loadAccount(this.storage);
    if (!(await this.loadConfig())) return;
    await this.refresh();
    if (this.account) void this.loadAccountData();
    this.#timer ??= setInterval(() => { if (this.router.current.screen.name === 'home') void this.refresh(); }, REFRESH_MS);
  }

  /** Read the server's config. Fails closed: no relays, and CONFIG_FAILED to show. */
  async loadConfig(): Promise<boolean> {
    try {
      this.config = await this.#config();
      this.configError = '';
      return true;
    } catch {
      this.config = null;
      this.configError = CONFIG_FAILED;
      this.loading = false;
      return false;
    }
  }

  /** Retry on Home: the config first if it failed, else the streams. */
  async retry(): Promise<void> {
    if (this.config) return this.refresh();
    this.loading = true;
    await this.start();
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
    this.#channel?.close();
    this.#channel = null;
  }



  /** Ask the relays for live streams again. Concurrent calls share one read. */
  refresh(): Promise<void> {
    this.#refreshing ??= this.#refresh().finally(() => { this.#refreshing = null; });
    return this.#refreshing;
  }

  async #refresh(): Promise<void> {
    if (!this.config) return;
    const now = this.now();
    try {
      const since = now - Math.max(FRESH_S, LONG_RUNNING_FRESH_S) - 3600;
      const { events, complete } = await this.reader.query(this.relays, [{ kinds: [LIVE_KIND], since, limit: LIVE_LIMIT }]);
      const at = this.now();
      // The newest announcement per address wins, whichever read brought it: an older copy can't
      // bring back a stream that has ended or was marked for adults since. Nothing is dropped
      // for not being sent (but it must still be live by the clock).
      this.#keep(updateLatest(this.#latest, events, this.verify, { now: at, hideAdult: this.settings.hideAdult, describe: this.#describe, pinned: new Set(this.#pinned.keys()) }));
      this.#showLatest(at);
      if (complete) this.confirmed = true;
      this.partial = !complete;
      this.error = '';
      this.#forgetChangedSound();
      void this.wantProfiles(this.visible.map((s) => s.host));
    } catch {
      // Keep what is already shown, but only what is still live by the clock.
      this.#showLatest(this.now());
      this.error = UNREACHABLE;
    } finally {
      this.loading = false;
    }
  }

  /** A stream whose playlist has changed is no longer known to be sound only. */
  #forgetChangedSound(): void {
    const urls = new Map(this.streams.map((s) => [s.key, s.streamUrl]));
    for (const [key, url] of this.audioOnly) if (urls.get(key) !== url) this.audioOnly.delete(key);
  }

  /** Most recently wanted last; the oldest go once there are more than PROFILE_CACHE. */
  #touch(pubkey: string): void {
    this.#asked.delete(pubkey);
    this.#asked.set(pubkey, true);
    const profile = this.profiles.get(pubkey);
    if (profile) { this.profiles.delete(pubkey); this.profiles.set(pubkey, profile); }
    this.#trim();
  }

  #trim(): void {
    for (const key of this.#asked.keys()) { if (this.#asked.size <= PROFILE_CACHE) break; this.#asked.delete(key); }
    for (const key of this.profiles.keys()) { if (this.profiles.size <= PROFILE_CACHE) break; this.profiles.delete(key); }
  }

  /**
   * Look up the profiles of these keys (each once, while it is remembered). At most MAX_LOOKUPS
   * run at once; the rest wait. `signal` (the chat closing): waiting lookups are dropped and one
   * under way is stopped, and those keys may be asked about again later.
   */
  wantProfiles(pubkeys: string[], signal?: AbortSignal): Promise<void> {
    const unique = [...new Set(pubkeys)];
    const wanted = unique.filter((p) => !this.#asked.has(p));
    for (const p of unique) this.#touch(p);
    if (!wanted.length || signal?.aborted || !this.config) return Promise.resolve();
    const lookups: Promise<void>[] = [];
    for (let i = 0; i < wanted.length; i += LOOKUP_KEYS) {
      const chunk = wanted.slice(i, i + LOOKUP_KEYS);
      lookups.push(new Promise<void>((done) => this.#lookups.push({ pubkeys: chunk, signal, done })));
    }
    this.#pump();
    return Promise.all(lookups).then(() => undefined);
  }

  #pump(): void {
    while (this.#running < MAX_LOOKUPS && this.#lookups.length) {
      const job = this.#lookups.shift()!;
      if (job.signal?.aborted) { for (const p of job.pubkeys) this.#asked.delete(p); job.done(); continue; }
      this.#running++;
      void this.#lookup(job).finally(() => { this.#running--; job.done(); this.#pump(); });
    }
  }

  async #lookup({ pubkeys, signal }: Lookup): Promise<void> {
    try {
      const { events } = await this.reader.query(this.relays, profileFilters(pubkeys), { maxEventsPerRelay: pubkeys.length * 2 + 10, signal });
      for (const [pubkey, profile] of newestProfiles(events, new Set(pubkeys), this.now(), this.verify)) {
        if (this.#asked.has(pubkey)) this.profiles.set(pubkey, profile);
      }
      this.#trim();
    } catch {
      // Stopped (the chat closed): may be asked about again. Otherwise names stay as short keys.
      if (signal?.aborted) for (const p of pubkeys) this.#asked.delete(p);
    }
  }

  /** Lookups waiting or under way (tests). */
  get lookups(): { waiting: number; running: number } {
    return { waiting: this.#lookups.length, running: this.#running };
  }

  /** Keep the two newest people seen (so at least one is someone other than whoever is signed in by then). */
  #sawAt(pubkey: string, at: number): void {
    if (at > this.now() + 600) return;
    const mine = this.#recent.find((r) => r.pubkey === pubkey);
    if (mine) { if (at > mine.at) mine.at = at; } else this.#recent.push({ pubkey, at });
    this.#recent.sort((a, b) => b.at - a.at);
    this.#recent.length = Math.min(this.#recent.length, 2);
  }

  /** The signed-in person's profile and follow list. */
  async loadAccountData(): Promise<void> {
    const account = this.account;
    if (!account) return;
    if (!this.config) return;
    void this.wantProfiles([account.pubkey]);
    const pk = account.pubkey;
    // Each list goes into K (the newest this TV knows) as it arrives: nothing seen is lost to a stop.
    const see = (e: Event) => this.#follow.see(FOLLOW_LIST_KIND, pk, e);
    try {
      const { events } = await this.reader.query(this.relays, followFilter(pk), { ...FOLLOW_READ, onEvent: see });
      for (const e of events) see(e);
    } catch { /* what arrived is in K */ }
    await this.#follow.settle();
    if (!samePairing(this.account, account)) return; // the same pairing, even if its approval changed meanwhile
    this.#showKnownFor(pk);
  }

  /** The follows row from K (storage that can't be read: the row stays as it is). */
  #showKnownFor(pubkey: string): void {
    let known: Known | null;
    try { known = this.#follow.known(FOLLOW_LIST_KIND, pubkey); } catch { this.follows ??= new Set(); return; }
    if (known) this.#showKnown(known); else this.follows ??= new Set();
  }

  #showKnown(known: Known): void {
    const now = followsOf(known.list);
    this.follows = now;
    const before = unconfirmed(known) ? followsOf(known.parent!) : now;
    this.followsUnsent = new Set([...now].filter((p) => !before.has(p)).concat([...before].filter((p) => !now.has(p))));
  }

  /**
   * Which pairing this is: the same while it is unchanged, null when signed out. A dialog that
   * acts for the account (Allow posting, a post, a zap) is bound to it, and closes if it changes.
   */
  get pairing(): string | null {
    return this.account ? pairingId(this.account) : null;
  }

  /** Is this still the pairing a dialog was opened for? */
  stillSignedIn(pairing: string | null | undefined): boolean {
    return !!pairing && pairing === this.pairing;
  }

  /** Posting allowed for this pairing ("Allow posting", said once on the TV). */
  get approved(): boolean {
    return !!this.account?.session && this.account.approvedAt !== null;
  }

  /**
   * Signed in with this pairing, once it is saved. False if this TV's storage wouldn't take it
   * (or `wanted` says no by then): then nobody new is shown as signed in (whoever is stored
   * stays, as a restart would find). Whoever is signed in first: any follow change of theirs
   * finishes or stops before this.
   */
  async signIn({ pubkey, session }: Paired, wanted: () => boolean = () => true): Promise<boolean> {
    this.#stopSigning();
    this.reconcileAccount();
    // Whoever is signed in when it is its turn: any follow change of theirs (in any window)
    // finishes or stops first. Someone else signed in while it waited: their lock is let go,
    // and theirs is waited for in turn (never one lock held while asking for another).
    const save = (expected: string | undefined): boolean | 'again' => {
      if (!wanted()) return false;
      if (loadAccount(this.storage)?.pubkey !== expected) return 'again';
      const account: Account = { pubkey, pairedAt: this.now(), session, approvedAt: null };
      if (!saveAccount(this.storage, account)) return false;
      this.#stopSigning();
      this.account = account;
      this.follows = null;
      this.followsUnsent = new Set();
      void this.loadAccountData();
      return true;
    };
    for (let tries = 0; tries < 6; tries++) {
      const expected = loadAccount(this.storage)?.pubkey;
      const done = expected ? await this.#waitForFollow(expected, () => save(expected)) : save(expected);
      if (done !== 'again') return done;
    }
    return false;
  }

  /** Ask every window to stop `pubkey`'s follow change, then run `work` once none is under way. */
  #waitForFollow<T>(pubkey: string, work: () => T): Promise<T> {
    try { this.#channel?.postMessage({ stopFollow: pubkey }); } catch { /* closed */ }
    this.#follow.stop(pubkey);
    return this.#follow.exclusive(pubkey, work);
  }

  /**
   * Sign out: the session, the approval and the key are forgotten, and anything waiting on the
   * phone is stopped. `pairing`: the one the confirmation was shown for; if what is stored is
   * another by now (signed in again elsewhere), nothing is done ('changed'). 'not-forgotten' if
   * this TV's storage couldn't forget it: then nothing is said to be signed out (a restart would
   * sign back in), and the account stays as it is. Signing out always wins: it is never undone
   * by an older write.
   */
  async signOut(pairing?: string | null): Promise<SignOutResult> {
    this.#stopSigning();
    this.reconcileAccount();
    if (pairing !== undefined && !this.stillSignedIn(pairing)) return 'changed';
    const forget = (): SignOutResult => {
      this.reconcileAccount();
      if (pairing !== undefined && !this.stillSignedIn(pairing)) return 'changed';
      if (!saveAccount(this.storage, null)) return 'not-forgotten';
      this.account = null;
      this.follows = null;
      this.followsUnsent = new Set();
      return 'signed-out';
    };
    // A follow change under way (in any window) finishes or stops before the account is forgotten.
    const pubkey = this.account?.pubkey;
    return pubkey ? this.#waitForFollow(pubkey, forget) : forget();
  }

  /**
   * What is stored is the truth: another window of this app may have signed out or in (or this
   * one was away, suspended). Another pairing, or none: everything for the old one stops (any
   * signing waiting on the phone, its follows) and the stored one is taken up. The same pairing:
   * only its approval is taken from storage.
   */
  reconcileAccount(): void {
    const stored = loadAccount(this.storage);
    const mine = this.account;
    if (samePairing(stored, mine)) {
      if (stored && mine && stored.approvedAt !== mine.approvedAt) this.account = stored;
      return;
    }
    this.#stopSigning();
    this.account = stored;
    this.follows = null;
    this.followsUnsent = new Set();
    if (stored) void this.loadAccountData();
  }

  /** The settings, as stored: another window may have changed them (Hide adult streams). */
  reconcileSettings(): void {
    const stored = loadSettings(this.storage);
    if (stored.hideAdult === this.settings.hideAdult) return;
    this.settings = stored;
    this.#rerank();
  }

  /** Reconcile the account and settings on a change from another window, and on coming back (shown again, resumed). */
  watchAccount(win: Window = window): () => void {
    const onStorage = (e: StorageEvent) => {
      if (e.key === ACCOUNT_KEY || e.key === null) this.reconcileAccount();
      if (e.key === SETTINGS_KEY || e.key === null) this.reconcileSettings();
      // Another window changed K (sent, or saw a newer follow list): the follows row shows it.
      if (this.account && e.key === knownKey(FOLLOW_LIST_KIND, this.account.pubkey)) this.#showKnownFor(this.account.pubkey);
    };
    const onShown = () => { if (win.document.visibilityState !== 'hidden') { this.reconcileAccount(); this.reconcileSettings(); } };
    win.addEventListener('storage', onStorage);
    win.addEventListener('pageshow', onShown);
    win.addEventListener('focus', onShown);
    win.document.addEventListener('visibilitychange', onShown);
    win.document.addEventListener('resume', onShown);
    return () => {
      win.removeEventListener('storage', onStorage);
      win.removeEventListener('pageshow', onShown);
      win.removeEventListener('focus', onShown);
      win.document.removeEventListener('visibilitychange', onShown);
      win.document.removeEventListener('resume', onShown);
    };
  }

  /**
   * "Allow posting": for this pairing only (a new pairing asks again). Storage is read first: if
   * it no longer holds this pairing (signed out, or in as someone else, in another window), the
   * approval is refused and nothing is written. Only the approval is changed in what was read,
   * so an old account is never written back over a sign-out.
   */
  /**
   * "Allow posting", for the pairing it was asked for: 'changed' if this TV signed out or in as
   * someone else meanwhile (in another window, too), 'not-saved' if storage refused the write.
   */
  approve(pairing: string | null): ApproveResult {
    this.reconcileAccount();
    const stored = loadAccount(this.storage);
    if (!stored?.session || !this.stillSignedIn(pairing) || !samePairing(stored, this.account)) return 'changed';
    const next: Account = { ...stored, approvedAt: this.now() };
    if (!saveAccount(this.storage, next)) return 'not-saved';
    this.account = next;
    return 'approved';
  }

  #stopSigning(): void {
    for (const c of this.#signing) c.abort(new PairingChanged('Signed out'));
    this.#signing.clear();
    this.#follow?.stop();
  }

  /**
   * Ask the phone to sign, for the pairing a dialog was opened with. Refused if posting isn't
   * allowed, or if the pairing has changed (before or while the phone was asked). Chat and zap
   * requests only (whichever this build has): never a follow list (see commitFollow).
   */
  async sign(template: EventTemplate, pairing: string | null, signal?: AbortSignal): Promise<VerifiedEvent> {
    // Only what this build can post, whatever was approved before (a session from an unlocked build).
    if (!SIGNABLE.has(template.kind)) throw new NotAllowed('This version can’t post that');
    return this.#signOnPhone(template, pairing, signal, true);
  }

  /** The phone signs, for `pairing`: storage is read before and after (another window may have signed out). */
  async #signOnPhone(template: EventTemplate, pairing: string | null, signal: AbortSignal | undefined, needsApproval: boolean): Promise<VerifiedEvent> {
    this.reconcileAccount();
    const account = this.account;
    if (!account || !this.stillSignedIn(pairing)) throw new PairingChanged('Signed-in account changed');
    if (needsApproval && !this.approved) throw new NotAllowed('Posting isn’t allowed yet');
    const mine = new AbortController();
    const stop = () => mine.abort(signal?.reason);
    if (signal?.aborted) stop(); else signal?.addEventListener('abort', stop, { once: true });
    this.#signing.add(mine);
    try {
      const event = await this.#phone(account, template, { relays: this.relays, signal: mine.signal });
      this.reconcileAccount();
      if (!this.stillSignedIn(pairing) || (needsApproval && !this.approved) || mine.signal.aborted) throw new PairingChanged('Signed-in account changed');
      return event;
    } finally {
      this.#signing.delete(mine);
      signal?.removeEventListener('abort', stop);
    }
  }

  /** Post `text` to a stream's chat (CHAT_POSTING only): exactly what the preview showed, signed on the phone. */
  async postChat(address: string, text: string, pairing: string | null, signal?: AbortSignal): Promise<PublishResult> {
    if (!CHAT_POSTING) throw new NotAllowed('Posting to chat is not in this version');
    const template = chatTemplate(address, text, this.now());
    const event = await this.sign(template, pairing, signal);
    if (signal?.aborted || !this.stillSignedIn(pairing)) throw new PairingChanged('Cancelled');
    return this.#publish(event, this.relays);
  }

  /** Follow or Unfollow, step one (FOLLOWING): read in full and work out the change; nothing is signed or sent. */
  prepareFollow(pubkey: string, action: FollowAction, pairing: string | null, signal?: AbortSignal): Promise<FollowPlan> {
    if (!FOLLOWING) return Promise.reject(new NotAllowed('Following is not in this version'));
    return this.#follow.prepare(pubkey, action, pairing, signal);
  }

  /** Follow or Unfollow, step two, once confirmed: the change, signed on the phone and sent (see follow-change.ts). */
  commitFollow(plan: FollowPlan, signal?: AbortSignal): Promise<FollowDone> {
    if (!FOLLOWING) return Promise.reject(new NotAllowed('Following is not in this version'));
    return this.#follow.commit(plan, signal);
  }

  /** Has this TV told the viewer, once, that follow lists are public? */
  get followExplained(): boolean {
    try { return this.storage.getItem(FOLLOW_EXPLAINED_KEY) === '1'; } catch { return false; }
  }

  followIsExplained(): void {
    try { this.storage.setItem(FOLLOW_EXPLAINED_KEY, '1'); } catch { /* told again next time */ }
  }

  /** Settings → Hide adult streams. */
  /**
   * Hide adult streams, or show them: false, and nothing changes, if storage refused the write
   * (storage is the truth, so an unsaved value would only be undone by the next focus).
   */
  setHideAdult(hide: boolean): boolean {
    const next = { ...this.settings, hideAdult: hide };
    if (!saveSettings(this.storage, next)) return false;
    this.settings = next;
    this.#rerank();
    if (!hide) void this.wantProfiles(this.visible.map((s) => s.host));
    return true;
  }

  /** The kept announcements ranked again with the current setting (see updateLatest), then shown. */
  #rerank(): void {
    const now = this.now();
    this.#keep(updateLatest(this.#latest, [], this.verify, { now, hideAdult: this.settings.hideAdult, describe: this.#describe, pinned: new Set(this.#pinned.keys()) }));
    this.#showLatest(now);
  }

  /**
   * The streams to show, from the newest announcements kept: hidden ones (marked for adults,
   * while hiding them) are left out before the cut to MAX_STREAMS, so they never take a place.
   */
  #showLatest(now: number): void {
    this.streams = streamsOf(this.#latest.values(), now, { hideAdult: this.settings.hideAdult }, this.#describe);
  }

  /** What an announcement says (kept per event id while it is kept: see #keep). */
  #describe = (e: Event): Described => {
    let d = this.#described.get(e.id);
    if (!d) { d = describeLiveEvent(e); this.#described.set(e.id, d); }
    return d;
  };

  /** The kept announcements, from now on: each described as it comes in, the ones gone forgotten. */
  #keep(next: Map<string, Event>): void {
    const described = new Map<string, Described>();
    for (const e of next.values()) described.set(e.id, this.#describe(e));
    this.#described = described;
    this.#latest = next;
  }

  toast(text: string, tone: Toast['tone'] = 'info'): void {
    const id = ++this.#toastId;
    this.toasts = [...this.toasts.slice(-2), { id, text, tone }];
    setTimeout(() => { this.toasts = this.toasts.filter((t) => t.id !== id); }, 4000);
  }

  /** The streams of a Home row (the player goes along it). */
  /**
   * An address as its newest kept announcement has it at `now` (the one source of truth for the
   * player): `stream`, if it is live, playable and fresh, whatever this TV's family setting;
   * `playable`, the same but whatever the clock; `adult`, its newest mark for adults, even on
   * an announcement with no playable URL; `ended`, if it says so; `at` and `id`, which one it is.
   * Nothing kept (never, or no longer): all empty.
   * Cheap: the announcement was described (and its host proof checked) when it was kept.
   */
  current(key: string, now: number = this.now()): Current {
    const e = this.#latest.get(key);
    if (!e) return { stream: null, playable: null, adult: false, ended: false, at: null, id: null };
    const d = this.#describe(e);
    return { stream: liveAt(d, now, { hideAdult: false }), playable: d.stream, adult: d.adult, ended: d.ended, at: d.at, id: d.id };
  }

  /**
   * May a stream be tuned to now (from a tile, or Up and Down)? Null if so, else why not: it must
   * be live and fresh by its newest kept announcement, and not hidden here.
   */
  whyNotTune(key: string, now: number = this.now()): string | null {
    const c = this.current(key, now);
    if (c.adult && this.settings.hideAdult) return ADULT_HIDDEN;
    return c.stream ? null : STREAM_ENDED;
  }

  /**
   * Keep an address's newest announcement while it plays, whatever its age or the limit, so a
   * newer one (an end, a mark for adults) always reaches the player. Returns the unpin.
   */
  pin(key: string): () => void {
    this.#pinned.set(key, (this.#pinned.get(key) ?? 0) + 1);
    let done = false;
    return () => {
      if (done) return;
      done = true;
      const n = (this.#pinned.get(key) ?? 1) - 1;
      if (n > 0) this.#pinned.set(key, n); else this.#pinned.delete(key);
    };
  }

  /** Home's streams again, by the clock now (a tile that has aged out goes). */
  showNow(): void {
    this.#showLatest(this.now());
  }

  rowStreams(id: Row['id']): LiveStream[] {
    return this.rows.find((r) => r.id === id)?.streams ?? this.visible;
  }
}

export let app = new LiveApp();

/** Tests: a fresh app with fakes. */
export function resetApp(deps: AppDeps): LiveApp {
  app.stop();
  app = new LiveApp(deps);
  return app;
}
