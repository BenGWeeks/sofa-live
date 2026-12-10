/**
 * Live chat: NIP-53 live chat messages (kind 1311) whose `a` tag points at the stream
 * (`30311:<pubkey>:<d>`). Posting one (CHAT_POSTING, locked off by default) makes exactly the
 * message the preview showed: chatTemplate, signed on the phone.
 *
 * Every message is untrusted: it must point at this stream, not be from the future, and be
 * signed. Its text is cut down to short plain text (it is only ever shown as text, never as
 * HTML). At most MAX_MESSAGES are kept, the newest.
 */
import type { Filter } from 'nostr-tools/filter';
import type { Event } from 'nostr-tools/pure';
import { plainText } from '../nostr/text.ts';

export const CHAT_KIND = 1311;
/** Messages kept and shown. */
export const MAX_MESSAGES = 80;
/** Characters of one message shown. */
export const MAX_CHAT_TEXT = 280;
export const MAX_CHAT_LINES = 4;
/** Earlier messages asked for when the panel opens. */
export const CHAT_BACKLOG = 50;
const FUTURE_SLACK_S = 5 * 60;

export interface ChatMessage {
  id: string;
  /** Who wrote it (for a zap: who sent it). */
  pubkey: string;
  at: number;
  text: string;
  /** A zap (ZAPS): how many sats; the text is its comment. */
  zapSats?: number;
}

/**
 * What a typed message becomes: one plain line, no control or invisible (bidi) characters, at
 * most MAX_CHAT_TEXT characters. '' if nothing is left. Cleaning it again changes nothing.
 */
export const cleanPost = (raw: string): string =>
  [...raw.replace(/[\p{Cc}\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\uFEFF]/gu, ' ').replace(/\s+/g, ' ').trim()].slice(0, MAX_CHAT_TEXT).join('').trim();

/**
 * The chat message to sign: kind 1311 pointing at the stream (its `a` tag, as NIP-53 says).
 * `text` must already be what the preview showed (cleanPost's result), or it is refused.
 */
export function chatTemplate(address: string, text: string, now: number): { kind: number; created_at: number; tags: string[][]; content: string } {
  if (!/^30311:[0-9a-f]{64}:/.test(address)) throw new Error('Not a stream address');
  if (!text || cleanPost(text) !== text) throw new Error('That message can’t be posted as it is');
  return { kind: CHAT_KIND, created_at: now, tags: [['a', address, '', 'root']], content: text };
}

export const chatFilters = (address: string, limit = CHAT_BACKLOG): Filter[] => [{ kinds: [CHAT_KIND], '#a': [address], limit }];

/** A message for this stream, or null. */
export function parseChat(event: Event, address: string, now: number, verify: (e: Event) => boolean): ChatMessage | null {
  if (event.kind !== CHAT_KIND) return null;
  if (!event.tags.some((t) => t[0] === 'a' && t[1] === address)) return null;
  if (event.created_at > now + FUTURE_SLACK_S) return null;
  const text = plainText(event.content, MAX_CHAT_TEXT, MAX_CHAT_LINES);
  if (!text) return null;
  if (!verify(event)) return null;
  return { id: event.id, pubkey: event.pubkey, at: event.created_at, text };
}

/** Add a message to the log: no repeats, oldest first, at most MAX_MESSAGES (the newest). */
export function addMessage(log: ChatMessage[], message: ChatMessage, max = MAX_MESSAGES): ChatMessage[] {
  if (log.some((m) => m.id === message.id)) return log;
  const next = [...log, message].sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
  return next.length > max ? next.slice(next.length - max) : next;
}
