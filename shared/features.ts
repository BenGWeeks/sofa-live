/**
 * What this build can do that posts or pays. Chat posting and zaps are off; Follow is on (Ben
 * approved it). Ben approves turning each on, in a release of its own. They are constants in the code, so nothing at run time (no .env, no
 * storage, no link) can switch them on, and the build leaves out what they guard:
 * `npm run check` scans the built page to be sure (scripts/check-build.ts).
 *
 * `npm run build:unlocked` builds a test copy with both on (shared/features.unlocked.ts), into
 * dist-unlocked/, for screenshots and trying it out. It is never what is installed.
 */

/** Chat: "Say something" posts a kind 1311 message to the stream's chat, signed on the phone. */
export const CHAT_POSTING = false as boolean;

/** Zaps (NIP-57): zap the streamer by QR code, paid with the phone's wallet; zaps shown in chat. */
export const ZAPS = false as boolean;

/**
 * Follow and Unfollow a stream's (proven) host: one change to the person's public follow list
 * (kind 3), made to the newest list the relays hold, confirmed on the TV and signed on the phone.
 */
export const FOLLOWING = true as boolean;
