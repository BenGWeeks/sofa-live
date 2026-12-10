/**
 * Signing in, read-only: the person scans a NIP-46 `nostrconnect://` QR code with their signer app
 * (Amber, for example), which tells the TV their public key. That is all the TV asks for
 * (`get_public_key`) and all it keeps. The TV never holds an nsec, signs nothing, and drops the
 * connection to the signer as soon as it has the key. Posting (chat, zaps) is not built; when it
 * is, it will ask to pair again with more permissions, after Ben's approval.
 *
 * What is kept (localStorage): the public key, and when it was paired.
 */
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import { BunkerSigner, createNostrConnectURI } from 'nostr-tools/nip46';
import { bytesToHex } from 'nostr-tools/utils';

export interface Account {
  pubkey: string;
  pairedAt: number;
}

export const ACCOUNT_KEY = 'sofa-live:account';
/** The only thing asked of the signer. */
export const PERMISSIONS = ['get_public_key'];
const HEX64 = /^[0-9a-f]{64}$/;

export function loadAccount(storage: Pick<Storage, 'getItem'>): Account | null {
  try {
    const raw = JSON.parse(storage.getItem(ACCOUNT_KEY) ?? 'null') as Partial<Account> | null;
    if (!raw || typeof raw.pubkey !== 'string' || !HEX64.test(raw.pubkey)) return null;
    return { pubkey: raw.pubkey, pairedAt: Number(raw.pairedAt) || 0 };
  } catch {
    return null;
  }
}

export function saveAccount(storage: Pick<Storage, 'setItem' | 'removeItem'>, account: Account | null): void {
  try {
    if (account) storage.setItem(ACCOUNT_KEY, JSON.stringify({ pubkey: account.pubkey, pairedAt: account.pairedAt }));
    else storage.removeItem(ACCOUNT_KEY);
  } catch { /* storage full or unwritable: signed in for this session only */ }
}

/** Given up before it was done: the phone may still answer, but nobody is listening. */
export class PairingCancelled extends Error {}

export interface Pairing {
  /** Show this as a QR code. */
  uri: string;
  /** The person's public key, once the signer app has accepted. */
  pubkey: Promise<string>;
  cancel(): void;
}

export interface PairingOptions {
  relays: string[];
  appName: string;
  /** How long to wait for the phone, in ms. */
  timeoutMs?: number;
}

export function pairingUri(clientSecret: Uint8Array, secret: string, options: PairingOptions): string {
  return createNostrConnectURI({
    clientPubkey: getPublicKey(clientSecret),
    relays: options.relays.slice(0, 3),
    secret,
    perms: PERMISSIONS,
    name: options.appName,
  });
}

/** Show a QR code; resolve with the public key the signer app gives, then hang up. */
export function startPairing(options: PairingOptions): Pairing {
  // A throwaway key for this one conversation with the phone: never saved.
  const clientSecret = generateSecretKey();
  const secret = bytesToHex(generateSecretKey()).slice(0, 16);
  const uri = pairingUri(clientSecret, secret, options);
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), options.timeoutMs ?? 5 * 60_000);
  const pubkey = (async () => {
    const signer = await BunkerSigner.fromURI(clientSecret, uri, {}, abort.signal);
    try {
      if (abort.signal.aborted) throw new PairingCancelled('Pairing was cancelled');
      const key = await signer.getPublicKey();
      if (!HEX64.test(key)) throw new Error('The signer sent something that is not a public key');
      if (abort.signal.aborted) throw new PairingCancelled('Pairing was cancelled');
      return key;
    } finally {
      try { await signer.close(); } catch { /* already closed */ }
    }
  })().finally(() => clearTimeout(timer));
  return { uri, pubkey, cancel: () => { clearTimeout(timer); abort.abort(); } };
}
