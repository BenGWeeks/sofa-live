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
import { FOLLOW_IN_PROGRESS, FollowCancelled, FollowEditor, stillListed, type FollowDone, type FollowPlan } from './follow-change.ts';
import { SvelteMap } from 'svelte/reactivity';
import type { ServerConfig } from '../../shared/api.ts';
import { fetchConfig } from './api.ts';
import { followFilter, followsOf } from './live/follows.ts';
import { displayName, newestProfiles, profileFilters, type Profile } from './live/profiles.ts';
import { buildRows, describeLiveEvent, FRESH_S, LIVE_KIND, liveAt, LONG_RUNNING_FRESH_S, streamsOf, updateLatest, type Described, type LiveStream, type Row } from './live/streams.ts';
import { Router } from './nav/router.svelte.ts';
import { ACCOUNT_KEY, ACCOUNTS_KEY, bumpAccountsRev, loadAccount, loadAccountsRev, loadAccounts, MAX_ACCOUNTS, pairingId, PhoneSilent, publishToRelays, samePairing, saveAccount, saveAccounts, signedAsAsked, signOnPhone, type Account, type PairedAccount, type Paired, type PhoneSigner, type Publisher, type PublishResult } from './nostr/account.ts';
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
  BUSY, CHANGED_BEFORE, CHANGED_MEANWHILE, CHANGED_WHILE_SENDING, CLOCK_UNCHECKED, CONFLICT, KEPT_FOR_NEXT, MAX_NAMED_RELAYS, consultedKey, toleratedKey, SKIPS_FOR_KEY, RelayRefused, shortRelay, FOLLOW_IN_PROGRESS, stillListed, skipOfferTitle, SKIP_OFFER_BODY, SKIP_LABEL, SKIP_CONFIRM_LABEL, ALWAYS_WAIT_LABEL, alwaysWaiting, skipConfirmTitle, SKIP_CONFIRM_BODY, skipping, skippedRelay, type Skipped, TOO_MANY_NAMED_RELAYS, relayUnreachable, relaySilent, relayUnreadable, RETRY_WAIT_MS, CLOSED_RETRY_MS, WITNESS_NOTES, TOO_MANY_WAITING, FollowCancelled, FollowRefused, FUTURE_DATED, MAYBE_SAVED, NO_FOLLOW_LIST, NO_LOCKS, NO_STORAGE,
  NOT_SENT, NOTHING_TO_CHANGE, PHONE_REFUSED, REJECTED, RELAYS_CHANGED, relayNotUsed, TOO_BIG, TOO_MANY_WRITE_RELAYS, writeRelayAuth, writeRelaySilent,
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
  else app.toast(result === 'changed' ? ACCOUNTS_CHANGED : SAVE_FAILED, 'error');
  return result === 'approved';
}
/** A question asked for an account, refused because the accounts changed since it was asked (here or in another window). */
export const ACCOUNTS_CHANGED = 'Accounts changed on this TV. Try again.';
/** A setting (or "Allow posting") this TV couldn't write to its storage. */
export const SAVE_FAILED = 'Couldn’t save this setting. Try again.';
export const SIGN_IN_FAILED = 'Couldn’t sign in: this TV couldn’t save your sign-in. Try again.';
/** Adding a fifth account: nobody is dropped to make room. */
export const ACCOUNTS_FULL = 'This TV keeps 4 accounts at most. Sign out of one to add another.';
/** Switching accounts, when this TV's storage wouldn't keep it. */
export const SWITCH_FAILED = 'Couldn’t switch: this TV couldn’t save it. Try again.';

/** Signing out, when this TV's storage wouldn't forget the sign-in. */
export const SIGN_OUT_FAILED = 'Couldn’t sign out: this TV couldn’t forget your sign-in. Try again.';

/** A sign-out or switch not done by then is waiting its turn (a follow change, or one of ours): "Signing out…" or "Switching…" is said. */
export const SLOW_ACCOUNT_MS = 250;

/**
 * The toast for signing out of `name`, however it went (and, if that was the active account,
 * who is signed in now).
 */
export async function sayHowSignOutWent(going: SignOutResult | Promise<SignOutResult>, name: string): Promise<void> {
  const before = app.account?.pubkey;
  let result: SignOutResult;
  // Waiting its turn (a follow change under way finishes first): said, so the remote isn't pressed again.
  const slow = setTimeout(() => app.toast('Signing out…'), SLOW_ACCOUNT_MS);
  try { result = await going; } catch { result = 'not-forgotten'; } finally { clearTimeout(slow); }
  const now = app.account?.pubkey;
  if (result === 'signed-out') app.toast(now && now !== before ? `Signed out of ${name}. Signed in as ${displayName(now, app.profiles.get(now))}` : `Signed out of ${name}`);
  else if (result === 'changed') app.toast(ACCOUNTS_CHANGED, 'error');
  else app.toast(SIGN_OUT_FAILED, 'error');
}

/** What #changeAccounts writes: the accounts to keep, and the one made active (null: none). */
interface AccountsChange { list: PairedAccount[]; active: Account | null }
const isChange = (v: unknown): v is AccountsChange => typeof v === 'object' && v !== null && 'list' in v;
/**
 * What a dialog was opened for: the active pairing then (null: none), if any the pairing it acts
 * on, and the accounts' change count then (see ACCOUNTS_REV_KEY).
 */
export interface PairingBound { active: string | null; target?: string; rev: number }
/** Still so: the same active pairing, and the target still paired (as it was). */
export const holds = (bound: PairingBound, active: Account | null, list: Account[]): boolean =>
  (active ? pairingId(active) : null) === bound.active && (bound.target === undefined || list.some((a) => pairingId(a) === bound.target));
/** A dry run of a change of accounts found nothing to refuse: it goes ahead. */
const GO = Symbol('go');
/** Someone else was made active while a change of accounts waited its turn. */
const AGAIN = Symbol('again');
/** The account alone, as ACCOUNT_KEY holds it (no list fields). */
const accountOf = ({ pubkey, pairedAt, session, approvedAt }: Account): Account => ({ pubkey, pairedAt, session, approvedAt });

export class LiveApp {
  router = new Router();
  /** The server's config; null until it has been read (and then no relay is contacted). */
  #serverConfig = $state<ServerConfig | null>(null);
  /** The server's config (its relays). A change ends, at once, every skip (when down) a relay it names had. */
  get config(): ServerConfig | null { return this.#serverConfig; }
  // Never assign it inside $derived or $effect: it writes storage (skips ended) as it is set.
  set config(next: ServerConfig | null) {
    this.#serverConfig = next;
    this.#skipsMayHaveEnded();
  }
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
  /** Every account paired on this TV, the active one among them (the account menu), as stored. */
  accounts = $state.raw<PairedAccount[]>([]);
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
      recentFromOthers: (pubkey, since, until) => this.#recent.filter((r) => r.pubkey !== pubkey && r.at >= since && r.at <= until).map((r) => ({ ...r })),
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
    this.#showAccounts();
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

  /** Keep the eight newest people seen (Follow's clock check needs three, other than whoever is signed in by then). */
  #sawAt(pubkey: string, at: number): void {
    if (at > this.now() + 600) return;
    const mine = this.#recent.find((r) => r.pubkey === pubkey);
    if (mine) { if (at > mine.at) mine.at = at; } else this.#recent.push({ pubkey, at });
    this.#recent.sort((a, b) => b.at - a.at);
    this.#recent.length = Math.min(this.#recent.length, 8);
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
   * Signed in with this pairing, once it is saved: added to the accounts (or, for someone already
   * paired, in place of their old pairing: Pair again) and made the active one. False if this
   * TV's storage wouldn't take it (or `wanted` says no by then): then nobody new is shown as
   * signed in (whoever is stored stays, as a restart would find). 'full': MAX_ACCOUNTS are paired
   * already, and this is someone new (nobody is dropped to make room). `bound`, from the pairing
   * dialog: the active pairing when it opened (null: none) and, for Pair again, the pairing it
   * replaces; if storage holds another active pairing by then, or that one isn't paired any more,
   * the answer is dropped ('changed'). Whoever is signed in first: any follow change of theirs
   * finishes or stops before this.
   */
  async signIn({ pubkey, session }: Paired, wanted: () => boolean = () => true, bound?: PairingBound): Promise<boolean | 'full' | 'changed'> {
    this.reconcileAccount();
    const done = await this.#changeAccounts<false | 'full' | 'changed'>((active, list) => {
      if (!wanted()) return false;
      if (bound && !this.#unchanged(bound, active, list)) return 'changed'; // the guard: storage, under the lock
      const i = list.findIndex((a) => a.pubkey === pubkey);
      if (i < 0 && list.length >= MAX_ACCOUNTS) return 'full' as const;
      const account: Account = { pubkey, pairedAt: this.now(), session, approvedAt: null };
      const entry: PairedAccount = { ...account, usedAt: this.#nextUse(list), silent: false };
      return { list: i < 0 ? [...list, entry] : list.map((a, j) => (j === i ? entry : a)), active: account };
    });
    return done === 'done' ? true : done === 'not-saved' ? false : done;
  }

  /**
   * Switch to another paired account, with no phone needed: as signing out of the active one and
   * in as them, without forgetting anyone (the same lock, stops and checks as those). 'already':
   * it was the active one by its turn (nothing done, nothing stopped). 'gone': not paired by now
   * (signed out of in another window); 'not-saved': storage wouldn't take it, and nothing changed.
   */
  async switchTo(pubkey: string): Promise<'switched' | 'already' | 'gone' | 'not-saved'> {
    this.reconcileAccount();
    const done = await this.#changeAccounts<'gone' | 'already'>((active, list) => {
      const to = list.find((a) => a.pubkey === pubkey);
      if (!to) return 'gone' as const;
      if (active?.pubkey === pubkey) return 'already' as const; // the active one when its turn came
      const entry: PairedAccount = { ...to, usedAt: this.#nextUse(list) };
      return { list: list.map((a) => (a === to ? entry : a)), active: accountOf(entry) };
    });
    return done === 'done' ? 'switched' : done;
  }

  /** Ask every window to stop `pubkey`'s follow change, then run `work` once none is under way. */
  #waitForFollow<T>(pubkey: string, work: () => T): Promise<T> {
    try { this.#channel?.postMessage({ stopFollow: pubkey }); } catch { /* closed */ }
    this.#follow.stop(pubkey);
    return this.#follow.exclusive(pubkey, work);
  }

  /**
   * Change the accounts, in turn. Whoever is active when it is this change's turn has any follow
   * change of theirs (in any window) stopped, and finished, first; someone else made active
   * meanwhile: that lock is let go, and theirs is waited for in turn (never one lock held while
   * waiting for another). `decide` then runs on what storage holds, and what it says is written
   * with nothing awaited in between: the accounts to keep and the one to make active (null:
   * none), or a result given back as it is. 'not-saved' if storage wouldn't take it: then
   * nothing has changed (the list is put back if the active account couldn't be written).
   * `decide` is run first on what is stored, before anything is stopped or waited for: a request
   * it refuses stops nothing (each time round, too). This window's requests wait for each other
   * before that, so a refusal is never caused by one of its own still waiting its turn. `lock`
   * false (the active account stays as it is: signing out of another): no lock is taken and
   * nothing is stopped or waited for, as nothing a follow change uses is touched. Every change
   * of accounts goes this way, except the "Phone not answering" mark (#markSilent), which is
   * written while a follow change may hold the lock (it is asking the phone), and which changes
   * no pairing.
   */
  #changeAccounts<R>(decide: (active: Account | null, list: PairedAccount[]) => AccountsChange | R, options: { lock?: boolean } = {}): Promise<R | 'done' | 'not-saved'> {
    // This window's changes of accounts one at a time: each is checked (and stops anything) only
    // once the one before has finished, so it sees what that one did (another window's are
    // caught by the checks themselves).
    const run = this.#accountsQueue.then(() => this.#changeAccountsNow(decide, options));
    this.#accountsQueue = run.then(() => undefined, () => undefined);
    return run;
  }

  /** This window's changes of accounts, in turn (see #changeAccounts). */
  #accountsQueue: Promise<void> = Promise.resolve();

  async #changeAccountsNow<R>(decide: (active: Account | null, list: PairedAccount[]) => AccountsChange | R, { lock = true }: { lock?: boolean }): Promise<R | 'done' | 'not-saved'> {
    /** `decide` on what is stored now, written nowhere: a refusal (stale, gone, full...) is given back before anything is stopped. */
    const dryRun = (): R | 'not-saved' | typeof GO => {
      let list: PairedAccount[];
      try { list = loadAccounts(this.storage); } catch { return 'not-saved'; }
      const next = decide(loadAccount(this.storage), list);
      return isChange(next) ? GO : next as R;
    };
    const work = (expected: string | undefined): R | 'done' | 'not-saved' | typeof AGAIN => {
      const active = loadAccount(this.storage);
      if (active?.pubkey !== expected) return AGAIN;
      let list: PairedAccount[];
      try { list = loadAccounts(this.storage); } catch { return 'not-saved'; }
      const next = decide(active, list);
      if (!isChange(next)) return next as R;
      // Counted first: a change that then fails only makes open questions ask again.
      if (!bumpAccountsRev(this.storage)) return 'not-saved';
      if (!saveAccounts(this.storage, next.list)) return 'not-saved';
      if (!saveAccount(this.storage, next.active)) { saveAccounts(this.storage, list); this.#skipsMayHaveEnded(); return 'not-saved'; }
      this.#skipsMayHaveEnded(); // an account (its signer's relays) may be new
      this.#take(next.active);
      this.accounts = next.list;
      return 'done';
    };
    for (let tries = 0; tries < 6; tries++) {
      const expected = loadAccount(this.storage)?.pubkey;
      const dry = dryRun();
      if (dry !== GO) return dry; // refused: nothing stopped (a Follow under way goes on)
      if (!lock || !expected) { const done = work(expected); if (done !== AGAIN) return done; continue; }
      this.#stopSigning(); // the active account's signing waiting on the phone stops at once
      const done = await this.#waitForFollow(expected, () => work(expected));
      if (done !== AGAIN) return done;
    }
    return 'not-saved';
  }

  /** The accounts' change count as stored, for a question to record when it opens (NaN: unreadable). */
  accountsRev(): number {
    return loadAccountsRev(this.storage);
  }

  /** Nothing has changed since `bound` was taken: the same pairings, and the change count not moved (even by a change undone since). */
  #unchanged(bound: PairingBound, active: Account | null, list: Account[]): boolean {
    return holds(bound, active, list) && loadAccountsRev(this.storage) === bound.rev;
  }

  /** Larger than any account's, so the one made active now is the most recently used. */
  #nextUse(list: PairedAccount[]): number {
    return Math.max(this.now(), ...list.map((a) => a.usedAt + 1));
  }

  /** `next` is active now. Another pairing (or none): everything for the old one stops, and the new one's follows are read. */
  #take(next: Account | null): void {
    if (samePairing(this.account, next)) {
      if (next && this.account && next.approvedAt !== this.account.approvedAt) this.account = next;
      return;
    }
    this.#stopSigning();
    this.account = next;
    this.follows = null;
    this.followsUnsent = new Set();
    if (!next) return;
    // What this TV already knows of their list (K) at once, until the relays answer: shown only.
    try { const known = this.#follow.known(FOLLOW_LIST_KIND, next.pubkey); if (known) this.#showKnown(known); } catch { /* unreadable: read from the relays */ }
    void this.loadAccountData();
  }

  /** The accounts as stored, for the menu (storage that can't be read: the active one only). */
  #showAccounts(): void {
    let list: PairedAccount[];
    try { list = loadAccounts(this.storage); } catch { list = this.account ? [{ ...this.account, usedAt: 0, silent: false }] : []; }
    if (JSON.stringify(list) !== JSON.stringify(this.accounts)) this.accounts = list;
  }

  /**
   * Sign out of the active account: its session, its approval and its key are forgotten, and
   * anything waiting on the phone is stopped. The most recently used of the other accounts is
   * made active (none left: signed out). `pairing` and `rev`: the active pairing and the
   * accounts' change count when the confirmation was shown; if either has changed by now
   * (signed in again elsewhere, switched, anything since), nothing is done ('changed'). 'not-forgotten' if this TV's storage couldn't forget it: then nothing is said to
   * be signed out (a restart would sign back in), and the account stays as it is. Signing out
   * always wins: it is never undone by an older write.
   */
  async signOut(pairing: string | null, rev: number): Promise<SignOutResult> {
    this.reconcileAccount();
    // A follow change under way (in any window) finishes or stops before the account is forgotten
    // (unless this is refused: then nothing is stopped).
    const done = await this.#changeAccounts<'changed'>((active, list) => {
      if (!active || pairingId(active) !== pairing) return 'changed' as const;
      if (loadAccountsRev(this.storage) !== rev) return 'changed' as const; // anything since the question opened
      const rest = list.filter((a) => a.pubkey !== active.pubkey);
      const next = rest.reduce<PairedAccount | null>((m, a) => (!m || a.usedAt > m.usedAt ? a : m), null);
      const entry = next && { ...next, usedAt: this.#nextUse(list) };
      return { list: rest.map((a) => (a === next ? entry! : a)), active: entry && accountOf(entry) };
    });
    return done === 'done' ? 'signed-out' : done === 'not-saved' ? 'not-forgotten' : done;
  }

  /**
   * Sign out of a paired account, as its confirmation asked: `pairing` is that account's,
   * `opening` the active pairing when it was shown (null: none), and `rev` the accounts' change
   * count then. Any change since (another window switched, signed out, or paired it again, even
   * if undone since): nothing is done ('changed'). The active one goes as signOut does; another
   * is only taken off the list, in turn with this window's other account changes, but without
   * the active account's lock: a follow change at the phone is neither stopped nor waited for.
   */
  async forgetAccount(pairing: string, opening: string | null, rev: number): Promise<SignOutResult> {
    this.reconcileAccount(); // what is stored is shown, whatever is decided
    if (pairing === opening) return this.signOut(pairing, rev); // checks the active pairing is still it, and the count
    const done = await this.#changeAccounts<'changed'>((active, list) => {
      if ((active ? pairingId(active) : null) !== opening) return 'changed';
      if (loadAccountsRev(this.storage) !== rev) return 'changed'; // anything since the question opened, even undone
      const gone = list.find((a) => pairingId(a) === pairing);
      if (!gone) return 'changed';
      return { list: list.filter((a) => a !== gone), active };
    }, { lock: false });
    return done === 'done' ? 'signed-out' : done === 'not-saved' ? 'not-forgotten' : done;
  }

  /** Mark a pairing "Phone not answering" (a signature timed out), or clear it (one was signed). */
  #markSilent(account: Account, silent: boolean): void {
    try {
      const list = loadAccounts(this.storage);
      const i = list.findIndex((a) => samePairing(a, account));
      if (i < 0 || list[i]!.silent === silent) return;
      const next = list.map((a, j) => (j === i ? { ...a, silent } : a));
      // Not counted: the mark changes no pairing and nobody's turn (Pair again checks its target's
      // pairing itself), so a question open meanwhile isn't made to ask again for it.
      if (saveAccounts(this.storage, next)) this.accounts = next;
    } catch { /* storage can't be read: the message still says it */ }
  }

  /**
   * What is stored is the truth: another window of this app may have signed out or in (or this
   * one was away, suspended). Another pairing, or none: everything for the old one stops (any
   * signing waiting on the phone, its follows) and the stored one is taken up. The same pairing:
   * only its approval is taken from storage.
   */
  reconcileAccount(): void {
    this.#take(loadAccount(this.storage));
    this.#showAccounts();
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
      if (e.key === ACCOUNT_KEY || e.key === ACCOUNTS_KEY || e.key === null) this.reconcileAccount();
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
   * "Allow posting", for the pairing it was asked for only (a new pairing asks again). Storage is
   * read first: 'changed' if it no longer holds this pairing (signed out, or switched, here or in
   * another window), and nothing is written; 'not-saved' if storage refused the write. Only the
   * approval is changed in what was read, so an old account is never written back.
   */
  approve(pairing: string | null): ApproveResult {
    this.reconcileAccount();
    const stored = loadAccount(this.storage);
    if (!stored?.session || !this.stillSignedIn(pairing) || !samePairing(stored, this.account)) return 'changed';
    const next: Account = { ...stored, approvedAt: this.now() };
    if (!saveAccount(this.storage, next)) return 'not-saved';
    this.account = next;
    this.#showAccounts(); // the list takes it from ACCOUNT_KEY while it is active, and keeps it on a switch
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
    if (!account || !this.stillSignedIn(pairing)) throw new PairingChanged(ACCOUNTS_CHANGED);
    if (needsApproval && !this.approved) throw new NotAllowed('Posting isn’t allowed yet');
    const mine = new AbortController();
    const stop = () => mine.abort(signal?.reason);
    if (signal?.aborted) stop(); else signal?.addEventListener('abort', stop, { once: true });
    this.#signing.add(mine);
    try {
      let event: VerifiedEvent;
      try {
        event = await this.#phone(account, template, { relays: this.relays, signal: mine.signal });
      } catch (e) {
        if (e instanceof PhoneSilent) this.#markSilent(account, true);
        throw e;
      }
      this.#markSilent(account, false);
      this.reconcileAccount();
      if (!this.stillSignedIn(pairing) || (needsApproval && !this.approved) || mine.signal.aborted) throw new PairingChanged(ACCOUNTS_CHANGED);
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
    // As Follow's: stopped by a sign-out or switch (here, or stored by another window) before each send.
    const account = this.account!;
    const mine = new AbortController();
    const stop = () => mine.abort(signal?.reason);
    if (signal?.aborted) stop(); else signal?.addEventListener('abort', stop, { once: true });
    this.#signing.add(mine);
    try {
      return await this.#publish(event, this.relays, { signal: mine.signal, mayPublish: () => !mine.signal.aborted && samePairing(loadAccount(this.storage), account) });
    } finally {
      this.#signing.delete(mine);
      signal?.removeEventListener('abort', stop);
    }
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

  /**
   * Skip `relay` when it's down, for the account of `pairing` (the one the question was asked
   * for), checked again now (FollowEditor.skipWhenDown). Says what went wrong; true if done.
   */
  async skipRelayWhenDown(pairing: string | null, relay: string): Promise<boolean> {
    const how = await this.#follow.skipWhenDown(pairing, relay);
    this.#relaysRev++;
    if (how === 'skipping') return true;
    if (how === 'busy') this.toast(FOLLOW_IN_PROGRESS, 'error');
    else if (how === 'listed') this.toast(stillListed(relay), 'error');
    else if (how === 'changed') this.toast(ACCOUNTS_CHANGED, 'error');
    else this.toast('This TV’s storage won’t keep that, so nothing was changed', 'error');
    return false;
  }

  /** Always wait for a relay skipped when down (Settings), checked again now (FollowEditor.alwaysWait). Says what went wrong; true if done. */
  async alwaysWaitFor(pairing: string | null, relay: string): Promise<boolean> {
    const how = await this.#follow.alwaysWait(pairing, relay);
    this.#relaysRev++;
    if (how === 'waiting') return true;
    if (how === 'busy') this.toast(FOLLOW_IN_PROGRESS, 'error');
    else if (how === 'changed') this.toast(ACCOUNTS_CHANGED, 'error');
    else this.toast('This TV’s storage won’t keep that, so nothing was changed', 'error');
    return false;
  }

  #relaysRev = $state(0);
  /** The configuration or a stored account changed: skips (when down) that no longer hold end now, for every account. */
  #skipsMayHaveEnded(): void {
    if (!this.#follow) return; // (not yet made: nothing has been read)
    const accounts: { pubkey: string; signer: string[] }[] = [];
    try { for (const a of [...loadAccounts(this.storage), loadAccount(this.storage)]) if (a) accounts.push({ pubkey: a.pubkey, signer: a.session?.bunker.relays ?? [] }); } catch { /* each read checks again */ }
    this.#follow.endStaleSkipsEverywhere(accounts);
    this.#relaysRev++;
  }

  /** The signed-in account's relays for Settings: those that may be skipped when down, and those that are. Null if none, or storage can't be read. */
  get followRelays(): { skippable: string[]; skipped: string[] } | null {
    void this.#relaysRev;
    const account = this.account;
    if (!account?.session) return null;
    return this.#follow.relaysChecked(account.pubkey, account.session.bunker.relays);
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
