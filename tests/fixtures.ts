/** Signed test events (real signatures, from throwaway keys) and a fake relay reader. */
import type { Filter } from 'nostr-tools/filter';
import { finalizeEvent, generateSecretKey, getPublicKey, type Event } from 'nostr-tools/pure';
import type { QueryOptions, QueryResult, RelayReader, SubscribeHandlers } from '../src/lib/nostr/reader.ts';

export const NOW = 1_800_000_000;

export interface Person { sk: Uint8Array; pk: string }
export const person = (): Person => { const sk = generateSecretKey(); return { sk, pk: getPublicKey(sk) }; };

export interface LiveOptions {
  d?: string;
  title?: string;
  status?: string;
  streaming?: string | string[];
  image?: string;
  viewers?: number;
  topics?: string[];
  starts?: number;
  at?: number;
  host?: string;
  extra?: string[][];
}

export function liveEvent(by: Person, o: LiveOptions = {}): Event {
  const tags: string[][] = [['d', o.d ?? 'stream-1'], ['title', o.title ?? 'A live stream'], ['status', o.status ?? 'live']];
  for (const url of [o.streaming ?? 'https://video.example.org/hls/live.m3u8'].flat()) tags.push(['streaming', url]);
  if (o.image !== undefined) tags.push(['image', o.image]);
  if (o.viewers !== undefined) tags.push(['current_participants', String(o.viewers)]);
  for (const t of o.topics ?? []) tags.push(['t', t]);
  if (o.starts !== undefined) tags.push(['starts', String(o.starts)]);
  if (o.host) tags.push(['p', o.host, '', 'Host']);
  tags.push(...(o.extra ?? []));
  return finalizeEvent({ kind: 30311, created_at: o.at ?? NOW - 60, tags, content: '' }, by.sk);
}

export const profileEvent = (by: Person, content: Record<string, unknown> | string, at = NOW - 1000): Event =>
  finalizeEvent({ kind: 0, created_at: at, tags: [], content: typeof content === 'string' ? content : JSON.stringify(content) }, by.sk);

export const followsEvent = (by: Person, follows: string[], at = NOW - 1000): Event =>
  finalizeEvent({ kind: 3, created_at: at, tags: follows.map((p) => ['p', p]), content: '' }, by.sk);

export const chatEvent = (by: Person, address: string, content: string, at = NOW - 30): Event =>
  finalizeEvent({ kind: 1311, created_at: at, tags: [['a', address, '', 'root']], content }, by.sk);

/** The same event with its content changed after signing: its signature no longer matches. */
export const forged = (e: Event, change: Partial<Event>): Event => ({ ...e, ...change });

/** Answers each query from a list of events, as a relay would (matching kinds and authors). */
export class FakeReader implements RelayReader {
  events: Event[];
  queries: Filter[][] = [];
  subscriptions: { filters: Filter[]; handlers: SubscribeHandlers; closed: boolean }[] = [];
  fail = false;
  /** false: no relay finished the read (it was cut short). */
  complete = true;
  /** Hold every query until a test releases it (how many run at once, and stopping them). */
  hold = false;
  held: { filters: Filter[]; release: () => void; aborted: boolean }[] = [];
  constructor(events: Event[] = []) { this.events = events; }
  async query(_relays: string[], filters: Filter[], options?: QueryOptions): Promise<QueryResult> {
    this.queries.push(filters);
    if (options?.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    if (this.hold) {
      await new Promise<void>((resolve, reject) => {
        const h = { filters, release: resolve, aborted: false };
        this.held.push(h);
        options?.signal?.addEventListener('abort', () => { h.aborted = true; reject(new DOMException('Aborted', 'AbortError')); }, { once: true });
      });
    }
    if (this.fail) throw new Error('No relay answered');
    const match = (e: Event) => filters.some((f) => (!f.kinds || f.kinds.includes(e.kind)) && (!f.authors || f.authors.includes(e.pubkey)));
    return { events: this.events.filter(match), complete: this.complete, eose: this.complete ? _relays.length : 0, dropped: 0 };
  }
  subscribe(_relays: string[], filters: Filter[], handlers: SubscribeHandlers): () => void {
    const sub = { filters, handlers, closed: false };
    this.subscriptions.push(sub);
    return () => { sub.closed = true; };
  }
}
