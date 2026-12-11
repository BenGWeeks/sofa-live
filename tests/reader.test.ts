import { describe, expect, it } from 'vitest';
import { eventShaped, MAX_MESSAGE_CHARS, relayAllowed, SocketReader } from '../src/lib/nostr/reader.ts';
import { liveEvent, person } from './fixtures.ts';

/** A WebSocket stand-in: each relay answers with the messages the test scripts for it. */
function fakeSockets(script: Record<string, (sub: string) => unknown[]>) {
  const opened: string[] = [];
  const sent: string[] = [];
  class FakeWS {
    readyState = 0;
    onopen: (() => void) | null = null;
    onmessage: ((m: { data: unknown }) => void) | null = null;
    onerror: (() => void) | null = null;
    onclose: (() => void) | null = null;
    url: string;
    constructor(url: string) {
      this.url = url;
      opened.push(url);
      queueMicrotask(() => { this.readyState = 1; this.onopen?.(); });
    }
    send(data: string) {
      sent.push(data);
      const msg = JSON.parse(data) as unknown[];
      if (msg[0] !== 'REQ') return;
      const sub = msg[1] as string;
      for (const m of script[this.url]?.(sub) ?? []) queueMicrotask(() => this.onmessage?.({ data: typeof m === 'string' ? m : JSON.stringify(m) }));
    }
    close() { this.readyState = 3; }
  }
  return { WS: FakeWS as unknown as typeof WebSocket, opened, sent };
}

const alice = person();

describe('reading relays, within budgets', () => {
  it('collects events until EOSE, then closes', async () => {
    const e = liveEvent(alice);
    const { WS, sent } = fakeSockets({ 'wss://one.example.org': (sub) => [['EVENT', sub, e], ['EOSE', sub]] });
    const got = await new SocketReader(WS).query(['wss://one.example.org'], [{ kinds: [30311] }], { maxWaitMs: 1000 });
    expect(got.complete).toBe(true);
    expect(got.events.map((x) => x.id)).toEqual([e.id]);
    expect(sent.some((s) => s.startsWith('["CLOSE"'))).toBe(true);
  });

  it('caps events per relay', async () => {
    const e = liveEvent(alice);
    const { WS } = fakeSockets({ 'wss://one.example.org': (sub) => Array.from({ length: 50 }, () => ['EVENT', sub, e]) });
    const got = await new SocketReader(WS).query(['wss://one.example.org'], [{}], { maxWaitMs: 1000, maxEventsPerRelay: 5 });
    expect(got.events).toHaveLength(5);
  });

  it('stops at the character budget', async () => {
    const e = liveEvent(alice);
    const { WS } = fakeSockets({ 'wss://one.example.org': (sub) => Array.from({ length: 50 }, () => ['EVENT', sub, e]) });
    const got = await new SocketReader(WS).query(['wss://one.example.org'], [{}], { maxWaitMs: 1000, maxChars: JSON.stringify(['EVENT', 'x', e]).length * 3 });
    expect(got.events.length).toBeLessThanOrEqual(3);
  });

  it('drops oversized messages unparsed, other subscriptions’ events, and non-events', async () => {
    const e = liveEvent(alice);
    const huge = JSON.stringify(['EVENT', 'x', { ...e, content: 'z'.repeat(MAX_MESSAGE_CHARS) }]);
    const { WS } = fakeSockets({ 'wss://one.example.org': (sub) => [huge.replace('"x"', JSON.stringify(sub)), ['EVENT', 'someone-else', e], ['EVENT', sub, { id: 'nope' }], 'not json', ['EOSE', sub]] });
    const got = await new SocketReader(WS).query(['wss://one.example.org'], [{}], { maxWaitMs: 1000 });
    expect(got.events).toEqual([]);
  });

  it('gives up after the time allowed', async () => {
    const { WS } = fakeSockets({ 'wss://slow.example.org': () => [] });
    const started = Date.now();
    const got = await new SocketReader(WS).query(['wss://slow.example.org'], [{}], { maxWaitMs: 50 });
    expect(got.complete).toBe(false);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('connects to wss:// relays only', async () => {
    expect(relayAllowed('wss://relay.damus.io')).toBe(true);
    expect(relayAllowed('ws://relay.damus.io')).toBe(false);
    expect(relayAllowed('https://relay.damus.io')).toBe(false);
    const { WS, opened } = fakeSockets({});
    await expect(new SocketReader(WS).query(['ws://plain.example.org'], [{}], { maxWaitMs: 50 })).rejects.toThrow();
    expect(opened).toEqual([]);
  });

  it('a live subscription stops itself at its budget', async () => {
    const e = liveEvent(alice);
    const { WS } = fakeSockets({ 'wss://one.example.org': (sub) => Array.from({ length: 20 }, () => ['EVENT', sub, e]) });
    const got: unknown[] = [];
    const stopped = await new Promise((resolve) => {
      new SocketReader(WS).subscribe(['wss://one.example.org'], [{}], { onEvent: (x) => got.push(x), onStopped: resolve }, { maxChars: JSON.stringify(['EVENT', 'x', e]).length * 4 });
    });
    expect(stopped).toBe('budget');
    expect(got.length).toBeLessThanOrEqual(4);
  });

  it('event shape: hex ids and keys, integer times, string tags', () => {
    const e = liveEvent(alice);
    expect(eventShaped(e)).toBe(true);
    expect(eventShaped({ ...e, id: 'x' })).toBe(false);
    expect(eventShaped({ ...e, created_at: 1.5 })).toBe(false);
    expect(eventShaped({ ...e, tags: [[1]] })).toBe(false);
    expect(eventShaped(null)).toBe(false);
  });

  it('counts what it drops (not an event, too many tags), and only a real EOSE as one', async () => {
    const e = liveEvent(alice);
    const manyTags = { ...e, tags: Array.from({ length: 2500 }, () => ['t', 'x']) };
    const run = (msgs: (sub: string) => unknown[], options = {}) => {
      const { WS } = fakeSockets({ 'wss://one.example.org': msgs });
      return new SocketReader(WS).query(['wss://one.example.org'], [{}], { maxWaitMs: 1000, ...options });
    };
    expect(await run((sub) => [['EVENT', sub, { not: 'an event' }], ['EOSE', sub]])).toMatchObject({ dropped: 1, eose: 1, events: [] });
    // Over the tag cap: dropped and counted; within a cap raised for the question, taken.
    expect(await run((sub) => [['EVENT', sub, manyTags], ['EOSE', sub]])).toMatchObject({ dropped: 1, events: [] });
    expect((await run((sub) => [['EVENT', sub, manyTags], ['EOSE', sub]], { maxTags: 30_000 })).events).toHaveLength(1);
    // Its event budget reached: finished, but that is not the relay saying it has sent everything.
    const cut = await run((sub) => [['EVENT', sub, e], ['EVENT', sub, e], ['EVENT', sub, e]], { maxEventsPerRelay: 2 });
    expect(cut).toMatchObject({ complete: true, eose: 0 });
  });
});
