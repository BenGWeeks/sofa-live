/**
 * The app's state, in one place: the relays (from the server's config), the live streams, the
 * hosts' profiles, the signed-in account and its follow list, and the toasts. Everything from
 * relays is read through a RelayReader, whose budgets cap what is taken in; tests give a fake.
 */
import type { Event } from 'nostr-tools/pure';
import { SvelteMap, SvelteSet } from 'svelte/reactivity';
import { DEFAULT_RELAYS, type ServerConfig } from '../../shared/api.ts';
import { fetchConfig } from './api.ts';
import { followFilter, parseFollows } from './live/follows.ts';
import { newestProfiles, profileFilters, type Profile } from './live/profiles.ts';
import { buildRows, collectLiveStreams, FRESH_S, LIVE_KIND, LONG_RUNNING_FRESH_S, type LiveStream, type Row } from './live/streams.ts';
import { Router } from './nav/router.svelte.ts';
import { loadAccount, saveAccount, type Account } from './nostr/account.ts';
import { signedEvent, SocketReader, type RelayReader } from './nostr/reader.ts';
import { LivePlayer, realHls, type HlsFactory } from './player/live-player.svelte.ts';

/** How often Home asks the relays again. */
export const REFRESH_MS = 60_000;
/** The most announcements asked of each relay. */
const LIVE_LIMIT = 300;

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
  config = $state<ServerConfig>({ relays: [...DEFAULT_RELAYS], version: '' });
  streams = $state<LiveStream[]>([]);
  /** The first read of the relays has not finished yet. */
  loading = $state(true);
  /** The last read failed (nothing could be reached), in plain words; '' if fine. */
  error = $state('');
  profiles = new SvelteMap<string, Profile>();
  /** Streams found to carry sound only, by key. */
  audioOnly = new SvelteSet<string>();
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
  #asked = new Set<string>();
  #refreshing: Promise<void> | null = null;
  #toastId = 0;

  constructor(deps: AppDeps = {}) {
    this.reader = deps.reader ?? new SocketReader();
    this.storage = deps.storage ?? globalThis.localStorage;
    this.now = deps.now ?? (() => Math.floor(Date.now() / 1000));
    this.verify = deps.verify ?? signedEvent;
    this.#config = deps.config ?? fetchConfig;
    this.player = new LivePlayer(deps.hls ?? realHls, (url) => {
      const s = this.streams.find((x) => x.streamUrl === url);
      if (s) this.audioOnly.add(s.key);
    });
  }

  async start(): Promise<void> {
    this.config = await this.#config();
    this.account = loadAccount(this.storage);
    await this.refresh();
    if (this.account) void this.loadAccountData();
    this.#timer ??= setInterval(() => { if (this.router.current.screen.name === 'home') void this.refresh(); }, REFRESH_MS);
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
    const now = this.now();
    try {
      const since = now - Math.max(FRESH_S, LONG_RUNNING_FRESH_S) - 3600;
      const { events } = await this.reader.query(this.config.relays, [{ kinds: [LIVE_KIND], since, limit: LIVE_LIMIT }]);
      this.streams = collectLiveStreams(events, this.now(), this.verify);
      this.error = '';
      void this.wantProfiles(this.streams.map((s) => s.host));
    } catch {
      // Keep what is already shown; say so only if there is nothing.
      this.error = 'Couldn’t reach the Nostr relays. Check the TV’s internet connection, then try again.';
    } finally {
      this.loading = false;
    }
  }

  /** Look up the profiles of these keys (once a session each). */
  async wantProfiles(pubkeys: string[]): Promise<void> {
    const wanted = [...new Set(pubkeys)].filter((p) => !this.#asked.has(p)).slice(0, 300);
    if (!wanted.length) return;
    for (const p of wanted) this.#asked.add(p);
    try {
      const { events } = await this.reader.query(this.config.relays, profileFilters(wanted), { maxEventsPerRelay: wanted.length * 2 + 10 });
      for (const [pubkey, profile] of newestProfiles(events, new Set(wanted), this.now(), this.verify)) this.profiles.set(pubkey, profile);
    } catch { /* names stay as short keys */ }
  }

  /** The signed-in person's profile and follow list. */
  async loadAccountData(): Promise<void> {
    const account = this.account;
    if (!account) return;
    void this.wantProfiles([account.pubkey]);
    try {
      const { events } = await this.reader.query(this.config.relays, followFilter(account.pubkey), { maxEventsPerRelay: 4, maxChars: 4_000_000 });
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
