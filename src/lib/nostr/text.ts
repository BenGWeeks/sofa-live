/**
 * Turning strangers' words and addresses into something safe to show. Everything here is only
 * ever shown as text (never as HTML), and pictures and streams only from public https addresses.
 * (The rules follow Sofa Podcasts' comments and account profile.)
 */
import { nip19 } from 'nostr-tools';

/** Invisible characters that reorder or hide text (bidi controls and the like). */
const HIDDEN = /[­؜᠎​‎‏‪-‮⁠-⁤⁦-⁯﻿￹-￻]/g;
/** Control characters other than line breaks and tabs. */
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;
/** nostr:npub1…, nostr:nevent1… and so on: long codes, shortened. */
const NOSTR_REF = /nostr:((?:npub|nprofile|note|nevent|naddr)1)([02-9ac-hj-np-z]{6,})/gi;

/** At most `max` characters (counting emoji as one), with an ellipsis if cut. */
export const shorten = (s: string, max: number): string => {
  const chars = [...s];
  return chars.length > max ? `${chars.slice(0, max - 1).join('').trimEnd()}…` : s;
};

/** A one-line text (a title, a name): plain, short. */
export function plainLine(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  return shorten(value.slice(0, max * 8).replace(CONTROL, ' ').replace(HIDDEN, '').replace(/\s+/g, ' ').trim(), max);
}

/** Someone's name: one plain line of at most 40 characters. */
export const plainName = (value: unknown): string => plainLine(value, 40);

/**
 * A message's text as plain, short text: no control or hidden characters, nostr: codes
 * shortened, at most `maxLines` lines and `max` characters. A link in it is just words.
 */
export function plainText(content: string, max: number, maxLines: number): string {
  let text = content.slice(0, max * 4)
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, ' ')
    .replace(CONTROL, '')
    .replace(HIDDEN, '')
    .replace(NOSTR_REF, (_, prefix: string, rest: string) => `${prefix}${rest.slice(0, 6)}…`)
    .replace(/[  ]{3,}/g, '  ')
    .replace(/\n[ \t]+\n/g, '\n\n')
    .replace(/\n{2,}/g, '\n')
    .trim();
  const lines = text.split('\n');
  if (lines.length > maxLines) text = `${lines.slice(0, maxLines).join('\n').trimEnd()}…`;
  return shorten(text, max);
}

/** A host that is somebody's own network (or a name that spells out any address): never asked. */
export function isPublicHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/\.$/, '');
  if (!h.includes('.') || h.startsWith('[') || /^[\d.]+$/.test(h) || /^0x/.test(h)) return false;
  if (/(^|\.)((nip|sslip|xip)\.io|(localtest|lvh)\.me|localhost)$/.test(h)) return false;
  return !/\.(local|localhost|lan|home|internal|intranet|private|corp|arpa|test|invalid|onion|example)$/.test(h);
}

/** A public https address (no credentials, no IP literals, no local names), or '' for anything else. */
export function publicHttpsUrl(value: unknown, maxLength = 2048): string {
  if (typeof value !== 'string' || !value || value.length > maxLength) return '';
  try {
    const u = new URL(value.trim());
    return u.protocol === 'https:' && !u.username && !u.password && isPublicHost(u.hostname) ? u.href : '';
  } catch {
    return '';
  }
}

/** npub1abcd…wxyz: enough to recognise someone with no name. */
export function shortNpub(pubkey: string): string {
  try {
    const n = nip19.npubEncode(pubkey);
    return `${n.slice(0, 10)}…${n.slice(-4)}`;
  } catch {
    return 'Someone';
  }
}
