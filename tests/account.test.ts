import { describe, expect, it } from 'vitest';
import { generateSecretKey } from 'nostr-tools/pure';
import { ACCOUNT_KEY, loadAccount, pairingUri, PERMISSIONS, saveAccount } from '../src/lib/nostr/account.ts';

function memory() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), m };
}

describe('signing in', () => {
  it('with posting and zaps locked, asks the signer for the public key and, for Follow, to sign follow lists (kind 3) only', () => {
    expect(PERMISSIONS).toEqual(['get_public_key', 'sign_event:3']);
    const uri = pairingUri(generateSecretKey(), 'abc', { relays: ['wss://relay.damus.io', 'wss://nos.lol', 'wss://relay.primal.net', 'wss://relay.snort.social'], appName: 'Sofa Live' });
    expect(uri.startsWith('nostrconnect://')).toBe(true);
    const params = new URL(uri).searchParams;
    expect(params.get('perms')).toBe('get_public_key,sign_event:3');
    expect(params.getAll('relay')).toHaveLength(3);
    expect(uri).not.toContain('sign_event:1311');
    expect(uri).not.toContain('sign_event:9734');
  });

  it('keeps the key, the session (no secret of the person’s) and the approval; reads back nothing else', () => {
    const s = memory();
    const session = { clientSecret: 'c'.repeat(64), bunker: { pubkey: 'b'.repeat(64), relays: ['wss://relay.example.org'] } };
    saveAccount(s, { pubkey: 'a'.repeat(64), pairedAt: 5, session, approvedAt: 9 });
    expect(JSON.parse(s.m.get(ACCOUNT_KEY)!)).toEqual({ pubkey: 'a'.repeat(64), pairedAt: 5, session, approvedAt: 9 });
    expect(loadAccount(s)).toEqual({ pubkey: 'a'.repeat(64), pairedAt: 5, session, approvedAt: 9 });
    // An older version's key-only account: signed in, but it can't post (no session, so no approval).
    s.setItem(ACCOUNT_KEY, JSON.stringify({ pubkey: 'a'.repeat(64), pairedAt: 1, approvedAt: 3 }));
    expect(loadAccount(s)).toEqual({ pubkey: 'a'.repeat(64), pairedAt: 1, session: null, approvedAt: null });
    // A session with a bad key, or with no usable relay, is no session.
    for (const bad of [{ ...session, clientSecret: 'nsec1xyz' }, { ...session, bunker: { pubkey: 'b'.repeat(64), relays: ['ws://plain.example.org'] } }]) {
      s.setItem(ACCOUNT_KEY, JSON.stringify({ pubkey: 'a'.repeat(64), pairedAt: 1, session: bad, approvedAt: 3 }));
      expect(loadAccount(s)!.session).toBeNull();
    }
    s.setItem(ACCOUNT_KEY, JSON.stringify({ pubkey: 'nsec1xyz', pairedAt: 1 }));
    expect(loadAccount(s)).toBeNull();
    s.setItem(ACCOUNT_KEY, '{bad');
    expect(loadAccount(s)).toBeNull();
    saveAccount(s, null);
    expect(s.m.has(ACCOUNT_KEY)).toBe(false);
  });
});
