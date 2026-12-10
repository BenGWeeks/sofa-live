/**
 * Plays one live HLS stream in the page's <video> element, with hls.js (Electron's Chromium has
 * no HLS of its own). Live only: no seeking. Pausing and playing again goes back to the live edge.
 *
 * Every playlist, segment and key is fetched through a loader that refuses anything but a public
 * https address, whatever a playlist points at. Failures become plain messages, with Retry.
 * Whether a stream has pictures is found out as it plays: one with sound only is "radio" (and
 * one found to have pictures after all is not).
 *
 * hls.js only: a browser's own HLS would fetch playlists and segments outside that loader, so
 * there is no fallback to it.
 */
import Hls, { type HlsConfig, type Loader, type LoaderCallbacks, type LoaderConfiguration, type LoaderContext } from 'hls.js';
import { allowedMediaUrl } from '../live/streams.ts';

export type PlayerState = 'idle' | 'loading' | 'playing' | 'paused' | 'error';

/** The part of hls.js used here (tests give a fake). */
export interface HlsLike {
  loadSource(url: string): void;
  attachMedia(media: HTMLMediaElement): void;
  on(event: string, handler: (event: string, data: any) => void): void; // eslint-disable-line @typescript-eslint/no-explicit-any
  recoverMediaError(): void;
  startLoad(position?: number): void;
  stopLoad(): void;
  destroy(): void;
  readonly liveSyncPosition: number | null;
}

export interface HlsFactory {
  isSupported(): boolean;
  create(config: Partial<HlsConfig>): HlsLike;
}

/** Nothing played yet after this long: the stream is not sending anything. */
export const START_TIMEOUT_MS = 25_000;
/** Behind the live edge by more than this when playing again: jump back to live. */
const LIVE_LAG_S = 8;

export const MESSAGES = {
  refused: 'This stream is not on a secure (https) address, so it can’t be played.',
  unreachable: 'This stream isn’t answering. It may have ended, or the connection dropped.',
  lost: 'Lost the connection to the stream.',
  media: 'This stream can’t be played on this TV.',
  silent: 'The stream isn’t sending anything right now.',
  unsupported: 'This TV can’t play live streams (no HLS support).',
  other: 'Something went wrong playing this stream.',
} as const;

const REFUSED = 'refused';

type LoaderClass = new (config: HlsConfig) => Loader<LoaderContext>;

/** hls.js's own loader, refusing anything but a public https address. */
export function httpsOnlyLoader(Base: LoaderClass): LoaderClass {
  return class HttpsOnlyLoader extends Base {
    load(context: LoaderContext, config: LoaderConfiguration, callbacks: LoaderCallbacks<LoaderContext>): void {
      if (!allowedMediaUrl(context.url)) {
        const stats = (this as unknown as { stats: Parameters<typeof callbacks.onError>[3] }).stats;
        callbacks.onError({ code: 0, text: REFUSED }, context, null, stats);
        return;
      }
      super.load(context, config, callbacks);
    }
  };
}

export const realHls: HlsFactory = {
  isSupported: () => Hls.isSupported(),
  create: (config) => new Hls(config) as unknown as HlsLike,
};

export function hlsConfig(): Partial<HlsConfig> {
  return {
    enableWorker: true,
    lowLatencyMode: false,
    liveDurationInfinity: true,
    backBufferLength: 30,
    maxBufferLength: 30,
    loader: httpsOnlyLoader(Hls.DefaultConfig.loader as unknown as LoaderClass) as unknown as HlsConfig['loader'],
  };
}

/** A fatal hls.js error, in plain words. */
export function errorMessage(data: { type?: string; details?: string; response?: { text?: string }; error?: { message?: string } }): string {
  if (data.response?.text === REFUSED || data.error?.message === REFUSED) return MESSAGES.refused;
  if (data.type === 'networkError') return /manifest/i.test(data.details ?? '') ? MESSAGES.unreachable : MESSAGES.lost;
  if (data.type === 'mediaError') return MESSAGES.media;
  return MESSAGES.other;
}

export class LivePlayer {
  state = $state<PlayerState>('idle');
  error = $state('');
  /** true: sound only; false: it has pictures; null: not known yet. */
  audioOnly = $state<boolean | null>(null);
  /** Waiting for more of the stream mid-play. */
  buffering = $state(false);
  url = $state('');
  #media: HTMLVideoElement | null = null;
  #hls: HlsLike | null = null;
  #factory: HlsFactory;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #recovered = false;
  /** Paused by the person: nothing (a playlist arriving late, say) plays it again but them. */
  #wantPaused = false;
  #onSound: ((url: string, soundOnly: boolean) => void) | null;
  #cleanup: (() => void) | null = null;

  /** `onSound`: told each time a stream is found to have sound only, or pictures. */
  constructor(factory: HlsFactory = realHls, onSound: ((url: string, soundOnly: boolean) => void) | null = null) {
    this.#factory = factory;
    this.#onSound = onSound;
  }

  attach(media: HTMLVideoElement): void {
    this.#media = media;
    const on = (name: string, fn: () => void) => { media.addEventListener(name, fn); return () => media.removeEventListener(name, fn); };
    const offs = [
      on('playing', () => {
        this.#started();
        this.buffering = false;
        // Paused before it got going: it stays paused.
        if (this.#wantPaused) { media.pause(); this.state = 'paused'; return; }
        if (this.state !== 'error') this.state = 'playing';
        this.#checkPictures();
      }),
      on('pause', () => { if (this.state === 'playing') this.state = 'paused'; }),
      on('waiting', () => { if (this.state === 'playing') this.buffering = true; }),
      on('loadedmetadata', () => this.#checkPictures()),
      on('resize', () => this.#checkPictures()),
    ];
    this.#cleanup = () => offs.forEach((off) => off());
  }

  detach(): void {
    this.stop();
    this.#cleanup?.();
    this.#cleanup = null;
    this.#media = null;
  }

  #checkPictures(): void {
    const m = this.#media;
    if (!m || m.readyState < 1) return;
    const sound = m.videoWidth === 0 && m.videoHeight === 0;
    if (this.audioOnly === sound) return;
    this.audioOnly = sound;
    this.#onSound?.(this.url, sound);
  }

  #started(): void {
    if (this.#timer) { clearTimeout(this.#timer); this.#timer = null; }
  }

  #fail(message: string): void {
    this.#started();
    this.error = message;
    this.state = 'error';
    this.buffering = false;
    this.#teardown();
  }

  #teardown(): void {
    this.#hls?.destroy();
    this.#hls = null;
    const m = this.#media;
    if (m) {
      m.pause();
      m.removeAttribute('src');
      try { m.load(); } catch { /* jsdom */ }
    }
  }

  /**
   * Play `url` from its live edge. `paused`: load it but stay paused (the same stream on a new
   * playlist, which the viewer had paused); Play starts it.
   */
  play(url: string, { paused = false }: { paused?: boolean } = {}): void {
    this.stop();
    this.url = url;
    this.error = '';
    this.audioOnly = null;
    this.buffering = false;
    this.#recovered = false;
    this.#wantPaused = false;
    const media = this.#media;
    if (!media) return;
    if (!allowedMediaUrl(url)) { this.#fail(MESSAGES.refused); return; }
    // hls.js only: never the browser's own HLS (its requests would not go through the loader).
    if (!this.#factory.isSupported()) { this.#fail(MESSAGES.unsupported); return; }
    this.state = 'loading';
    this.#deadline();
    if (paused) { this.#wantPaused = true; this.#started(); this.state = 'paused'; }
    const hls = this.#factory.create(hlsConfig());
    this.#hls = hls;
    hls.on(Hls.Events.MANIFEST_PARSED, (_e, data: { levels?: { videoCodec?: string; audioCodec?: string; width?: number }[] }) => {
      if (this.#hls !== hls) return;
      // The playlist says so: sound only, before a frame has played.
      const levels = data?.levels ?? [];
      if (levels.length && levels.every((l) => l.audioCodec && !l.videoCodec && !l.width)) {
        this.audioOnly = true;
        this.#onSound?.(url, true);
      }
      // Paused while the playlist was on its way: it stays paused.
      if (!this.#wantPaused) this.#resumeMedia(media, hls);
    });
    hls.on(Hls.Events.ERROR, (_e, data: { fatal?: boolean; type?: string; details?: string }) => {
      if (this.#hls !== hls || !data?.fatal) return;
      // A media hiccup is tried once more before giving up.
      if (data.type === 'mediaError' && !this.#recovered) { this.#recovered = true; hls.recoverMediaError(); return; }
      this.#fail(errorMessage(data));
    });
    hls.loadSource(url);
    hls.attachMedia(media);
  }

  /** Nothing playing yet after START_TIMEOUT_MS: say so, with Retry. */
  #deadline(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = setTimeout(() => { this.#timer = null; if (this.state === 'loading') this.#fail(MESSAGES.silent); }, START_TIMEOUT_MS);
  }

  /** media.play(), and a refusal (the media can't play now) goes to the Retry message. */
  #resumeMedia(media: HTMLVideoElement, hls: HlsLike | null): void {
    let started: Promise<void> | undefined;
    try { started = media.play(); } catch { started = Promise.reject(new Error('play')); }
    void started?.catch((e: unknown) => {
      // Paused again (or another stream) meanwhile: that is what the browser's refusal was about.
      if ((e as { name?: string })?.name === 'AbortError' || this.#wantPaused || this.#hls !== hls || this.#media !== media) return;
      if (this.state === 'loading' || this.state === 'playing') this.#fail(MESSAGES.other);
    });
  }

  /** OK or Play/Pause. Playing again goes back to live. */
  toggle(): void {
    if (this.state === 'playing' || this.state === 'loading') this.pause();
    else if (this.state === 'paused') this.resume();
  }

  /** Pause (also before it has started: it then stays paused until played). */
  pause(): void {
    const m = this.#media;
    if (!m || (this.state !== 'playing' && this.state !== 'loading')) return;
    this.#wantPaused = true;
    this.#started();
    m.pause();
    this.state = 'paused';
    this.buffering = false;
  }

  /** Play again, from the live edge. Not playing within START_TIMEOUT_MS, or refused: Retry. */
  resume(): void {
    const m = this.#media;
    if (!m || this.state !== 'paused') return;
    this.#wantPaused = false;
    const live = this.#hls?.liveSyncPosition;
    if (typeof live === 'number' && Number.isFinite(live) && m.currentTime < live - LIVE_LAG_S) m.currentTime = live;
    this.state = 'loading';
    this.#deadline();
    this.#resumeMedia(m, this.#hls);
  }

  retry(): void {
    if (this.url) this.play(this.url);
  }

  stop(): void {
    this.#started();
    this.#wantPaused = false;
    this.#teardown();
    this.state = 'idle';
    this.buffering = false;
  }
}
