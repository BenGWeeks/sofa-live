import type { HlsFactory, HlsLike } from '../src/lib/player/live-player.svelte.ts';

/** A stand-in for hls.js: records what the player asks, and lets the test fire its events. */
export class FakeHls implements HlsLike {
  static made: FakeHls[] = [];
  handlers = new Map<string, ((e: string, data: unknown) => void)[]>();
  source = '';
  destroyed = false;
  recovered = 0;
  liveSyncPosition: number | null = 100;
  constructor() { FakeHls.made.push(this); }
  loadSource(url: string) { this.source = url; }
  attachMedia() {}
  on(event: string, handler: (e: string, data: unknown) => void) { this.handlers.set(event, [...(this.handlers.get(event) ?? []), handler]); }
  emit(event: string, data: unknown) { for (const h of this.handlers.get(event) ?? []) h(event, data); }
  recoverMediaError() { this.recovered++; }
  startLoad() {}
  stopLoad() {}
  destroy() { this.destroyed = true; }
}
export const fakeFactory: HlsFactory = { isSupported: () => true, create: () => new FakeHls() };
