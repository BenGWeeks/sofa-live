import { describe, expect, it, vi } from 'vitest';
import { addMessage, chatFilters, MAX_CHAT_TEXT, MAX_MESSAGES, parseChat } from '../src/lib/live/chat.ts';
import { signedEvent } from '../src/lib/nostr/reader.ts';
import { chatEvent, forged, NOW, person } from './fixtures.ts';

const host = person(), viewer = person();
const address = `30311:${host.pk}:stream-1`;
const parse = (e: Parameters<typeof parseChat>[0]) => parseChat(e, address, NOW, signedEvent);

describe('live chat (kind 1311), read-only', () => {
  it('asks only for messages pointing at this stream', () => {
    expect(chatFilters(address)).toEqual([{ kinds: [1311], '#a': [address], limit: 50 }]);
  });

  it('reads a signed message for this stream', () => {
    const m = parse(chatEvent(viewer, address, 'Hello from the sofa!'))!;
    expect(m).toMatchObject({ pubkey: viewer.pk, text: 'Hello from the sofa!', at: NOW - 30 });
  });

  it('refuses messages for another stream, of another kind, from the future, or badly signed', () => {
    expect(parse(chatEvent(viewer, `30311:${host.pk}:other`, 'hi'))).toBeNull();
    expect(parse({ ...chatEvent(viewer, address, 'hi'), kind: 1 })).toBeNull();
    expect(parse(chatEvent(viewer, address, 'hi', NOW + 3600))).toBeNull();
    expect(parse(forged(chatEvent(viewer, address, 'hi'), { content: 'changed after signing' }))).toBeNull();
  });

  it('is plain text: markup stays as words, hidden and control characters go, length and lines capped', () => {
    expect(parse(chatEvent(viewer, address, '<img src=x onerror=alert(1)> hi'))!.text).toBe('<img src=x onerror=alert(1)> hi');
    expect(parse(chatEvent(viewer, address, 'a‮b\u0000c​d'))!.text).toBe('abcd');
    const long = parse(chatEvent(viewer, address, 'y'.repeat(5000)))!;
    expect([...long.text].length).toBeLessThanOrEqual(MAX_CHAT_TEXT);
    expect(long.text.endsWith('…')).toBe(true);
    expect(parse(chatEvent(viewer, address, '1\n2\n3\n4\n5\n6\n7'))!.text.split('\n')).toHaveLength(4);
    expect(parse(chatEvent(viewer, address, 'see nostr:npub1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq'))!.text).toBe('see npub1qqqqqq…');
  });

  it('an empty message is not shown', () => {
    expect(parse(chatEvent(viewer, address, '  ​ '))).toBeNull();
  });

  it('checks the signature last, after the cheap checks', () => {
    const verify = vi.fn(() => true);
    parseChat(chatEvent(viewer, `30311:${host.pk}:other`, 'hi'), address, NOW, verify);
    expect(verify).not.toHaveBeenCalled();
  });

  it('keeps the newest messages, oldest first, without repeats', () => {
    let log = addMessage([], parse(chatEvent(viewer, address, 'second', NOW - 10))!);
    log = addMessage(log, parse(chatEvent(viewer, address, 'first', NOW - 20))!);
    log = addMessage(log, log[0]!);
    expect(log.map((m) => m.text)).toEqual(['first', 'second']);
    let big: typeof log = [];
    for (let i = 0; i < MAX_MESSAGES + 15; i++) big = addMessage(big, { id: `id${String(i).padStart(4, '0')}`, pubkey: viewer.pk, at: NOW - 1000 + i, text: String(i) });
    expect(big).toHaveLength(MAX_MESSAGES);
    expect(big.at(-1)!.text).toBe(String(MAX_MESSAGES + 14));
  });
});
