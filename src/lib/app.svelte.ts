/**
 * The app's state, in one place: the relays (from the server's config), the live streams, the
 * hosts' profiles, the signed-in account and its follow list, and the toasts. Everything from
 * relays is read through a RelayReader, whose budgets cap what is taken in; tests give a fake.
 *
 * No relay is contacted until the server's config has been read: if it can't be, the app says
 * "Couldn't load settings" and offers Retry. Built-in relays are never used instead (the owner may
 * have chosen private ones, and the signed-in key would be asked about on the wrong relays).
 */
import type { Event } from 'nostr-tools/pure';
import { SvelteMap } from 'svelte/reactivity';
import type { ServerConfig } from '../../shared/api.ts';
import { fetchConfig } from './api.ts';
import { followFilter, parseFollows } from './live/follows.ts';
import { newestProfiles, profileFilters, type Profile } from './live/profiles.ts';
import { buildRows, FRESH_S, LIVE_KIND, LONG_RUNNING_FRESH_S, streamsOf, updateLatest, type LiveStream, type Row } from './live/streams.ts';
import { Router } from './nav/router.svelte.ts';
import { loadAccount, saveAccount, type Account } from './nostr/account.ts';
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
  /** Who the signed-in person follows; null until read (or signed out). */
  follows = $state<Set<string> | null>(null);
  toasts = $state<Toast[]>([]);
  player: LivePlayer;
  rows = $derived<Row[]>(buildRows(this.streams, { follows: this.account ? this.follows : null, audioOnly: this.audioOnly }));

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
  #latest = new Map<string, Event>();
  #toastId = 0;

  constructor(deps: AppDeps = {}) {
    this.reader = deps.reader ?? new SocketReader();
    this.storage = deps.storage ?? globalThis.localStorage;
    this.now = deps.now ?? (() => Math.floor(Date.now() / 1000));
    this.verify = deps.verify ?? signedEvent;
    this.#config = deps.config ?? fetchConfig;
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
      // bring back a stream that has ended or was marked for adults since. Cut short, nothing is
      // dropped for not being sent (but it must still be live by the clock).
      this.#latest = updateLatest(this.#latest, events, this.verify, { complete, now: at });
      this.streams = streamsOf(this.#latest.values(), at);
      if (complete) this.confirmed = true;
      this.partial = !complete;
      this.error = '';
      this.#forgetChangedSound();
      void this.wantProfiles(this.streams.map((s) => s.host));
    } catch {
      // Keep what is already shown, but only what is still live by the clock.
      this.streams = streamsOf(this.#latest.values(), this.now());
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

  /** The signed-in person's profile and follow list. */
  async loadAccountData(): Promise<void> {
    const account = this.account;
    if (!account) return;
    if (!this.config) return;
    void this.wantProfiles([account.pubkey]);
    try {
      const { events } = await this.reader.query(this.relays, followFilter(account.pubkey), { maxEventsPerRelay: 4, maxChars: 4_000_000 });
      if (this.account !== account) return;
      this.follows = parseFollows(events, account.pubkey, this.now(), this.verify) ?? new Set();
    } catch { /* no follows row this time */ }
  }

  signIn(pubkey: string): void {
    this.account = { pubkey, pairedAt: this.now() };
    saveAccount(this.storage, this.account);
    this.follows = null;
    void this.loadAccountData();
  }

  signOut(): void {
    this.account = null;
    this.follows = null;
    saveAccount(this.storage, null);
  }

  toast(text: string, tone: Toast['tone'] = 'info'): void {
    const id = ++this.#toastId;
    this.toasts = [...this.toasts.slice(-2), { id, text, tone }];
    setTimeout(() => { this.toasts = this.toasts.filter((t) => t.id !== id); }, 4000);
  }

  /** The streams of a Home row (the player goes along it). */
  rowStreams(id: Row['id']): LiveStream[] {
    return this.rows.find((r) => r.id === id)?.streams ?? this.streams;
  }
}

export let app = new LiveApp();

/** Tests: a fresh app with fakes. */
export function resetApp(deps: AppDeps): LiveApp {
  app.stop();
  app = new LiveApp(deps);
  return app;
}
