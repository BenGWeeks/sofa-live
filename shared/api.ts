/** The contract between the TV page and its small local server (server/api.ts). */

/**
 * Every request from the page carries this header. A page on another site cannot add it
 * without a CORS preflight, which the server never answers, so other sites cannot use the server.
 */
export const CLIENT_HEADER = 'x-sofa-live';

/** The relays used when NOSTR_RELAYS is not set. */
export const DEFAULT_RELAYS = ['wss://relay.damus.io', 'wss://nos.lol', 'wss://relay.primal.net', 'wss://relay.snort.social'];

/** The most relays the app will talk to at once. */
export const MAX_RELAYS = 8;

export interface ServerConfig {
  /** Relays to read live streams, profiles, follows and chat from (wss:// only). */
  relays: string[];
  version: string;
}
