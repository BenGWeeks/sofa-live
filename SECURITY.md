# Security Policy

Sofa Live is a web app for the living-room TV. A small local server on the TV PC serves the page, and
the page reads Nostr live streams (NIP-53) from public relays and plays them from stream hosts it
does not control. Everything it reads is untrusted. We take security reports seriously and appreciate
responsible disclosure.

## Supported versions

Security fixes are made against:

| Version                                                                        | Supported |
| ------------------------------------------------------------------------------ | --------- |
| `main` branch                                                                  | Yes       |
| Older commits                                                                  | No        |

Please update to the latest `main` before reporting, and check whether the issue still reproduces. The
version is shown in **Settings → About**.

## Reporting a vulnerability

**Please do not open a public issue, pull request or discussion for a security problem.**

Report it privately:

1. Go to the [Security tab](https://github.com/BenGWeeks/sofa-live/security) of this repository and
   choose **Report a vulnerability** (GitHub private vulnerability reporting).
2. Describe the issue, the affected version or commit, the steps to reproduce, and the impact you expect.

**Never include secrets in a report.** Do not paste a Nostr private key (`nsec`), a `bunker://` or
`nostrconnect://` string with its secret, the contents of a `.env` file, or the contents of a browser
profile. If you need to demonstrate an issue, use a throwaway Nostr key and your own test relay or
stream. If you have accidentally exposed a real secret, revoke or rotate it first (for example, revoke
the app's connection in your signer app), then tell us.

## What is in scope

- The Sofa Live app in this repository: the local server (`server/`), the page (`src/`) and the code
  they share (`shared/`).
- The local server's guards: listening on 127.0.0.1 only, the Host check (DNS rebinding), and the Origin
  and `x-sofa-live` header checks on `GET /api/config`.
- Handling of untrusted Nostr events: signature checks, size and count budgets, and how titles, names,
  topics and chat are shown (plain text only).
- The https-only URL rules (no IP addresses, local names or credentials in the URL): the hls.js loader
  enforces them for stream playlists, segments and keys, and pictures are checked before they are shown.
- The relay rules: `wss://` only, only the relays the server's config names, and failing closed when the
  config can't be read.
- Sign-in over NIP-46 (`nostrconnect://`, `get_public_key` the only permission asked), its pairing relay
  pool and its limits, and what is kept in the browser's storage.
- Follow / Unfollow (on in this version): the only thing it signs, on the phone, after a confirmation on
  the TV; the list is read in full first and changed by exactly one entry (see the README's Follow section).
- The family filter: streams marked for adults (NIP-36 `content-warning`, an `nsfw`-style tag, or 🔞 in
  the title) are left out.
- The Content Security Policy and the systemd user unit in `deploy/`.

## What is out of scope

- What streams show or say. Stream content comes from strangers; report abusive streams to their host
  (zap.stream, for example) or to the relays that carry them.
- Vulnerabilities in Nostr relays, stream hosts, signer apps (Amber, for example), hls.js, the browser
  or Electron that opens the page, or Sofa Launcher itself. Report those to their maintainers; Sofa
  Launcher has [its own policy](https://github.com/BenGWeeks/sofa-launcher/security).
- Issues that need physical access to an unlocked PC, root on the machine, or malware already running as
  the same user.
- Anyone in the room with the remote being able to use the TV. That's the intended design.
- Social engineering, spam, or denial of service through volume.
- Findings from automated scanners without a demonstrated, realistic impact.

## What to expect

- We aim to **acknowledge your report within a few days**.
- We will investigate, keep you updated, and tell you whether we consider it a vulnerability.
- We follow **coordinated disclosure**: please give us reasonable time to ship a fix before you disclose
  publicly. We will agree a disclosure timeline with you, and credit you in the advisory and release notes if
  you wish.
- This is a small, volunteer-run project and we cannot offer a bug bounty.

## How Sofa Live protects itself

- **Your private key stays on the phone:** Sofa Live needs no secrets, and none are in the repository. Signing in is
  optional: the phone's signer app tells the TV your public key (`get_public_key` is the only
  permission asked), and the TV keeps that, with the session to your phone (a throwaway client key that
  only identifies the TV to your phone, and your signer's public key and relays), in this app's browser
  storage. Your private key never leaves the phone. That throwaway client key is the TV's own, made for
  the pairing: it only encrypts the messages to your phone and is forgotten on sign-out. Up to 4
  accounts can be paired, each kept the same way; switching between them needs no phone, and
  signing out of one forgets only its pairing. The pairing
  relay pool is closed as a whole when pairing ends, and each signing request uses a pool of its own.
- **Only Follow signs, and only when you ask:** chat posting and zaps are built but locked off in this
  version (the build is scanned for them), and reactions are not built. The chat is read-only. Follow and
  Unfollow change your public follow list: each change is confirmed on the TV and approved on your phone,
  and is refused rather than made to a list that couldn't be read in full. Every change is made to K,
  the newest follow list this TV knows for you (kept in full, never expired: every checked list it has
  been sent counts the moment it arrives, and every list it has sent), never to an older one. One change
  at a time (a Web Lock across windows, also taken by sign-out and by switching accounts; K is
  kept per person, and a change is never sent once another account is active), worked out from K under that lock, never
  from what the question showed. The signed list is stored (and read back) before it is sent, and right
  before signing and before each send it must still be K with exactly that one change, and your relay
  list unchanged; else nothing more is sent. Storage that can't be read refuses the change. K, and the
  newest relay list seen for you, stay in this TV's storage after sign-out: they are public data (no key
  or secret), kept so a later sign-in never builds on an older list. A write relay this TV won't use (not
  public `wss://`; a bare host is taken as `wss://`) refuses the change rather than being left out. A new
  follow list is dated by the relays' time, not this TV's clock: the median date of things from at least three
  other people, each within 10 minutes of this TV's clock (else refused). It is never dated past that,
  except one second after a list dated later; anything more than 10 minutes past it is refused, checked
  again just before sending (then never later than it, or one second after the list replaced). Every
  relay read (configured, the signer's, every relay asked for the account before (a set that never
  shrinks), every relay K's saved relay list names, and every relay any relay list seen names, whatever
  its marker; at most 100 not chosen to be skipped, counted before any is asked; the set only grows
  while a change is under way, and is checked again right before each relay is sent the change, with
  every skip it made (still chosen, still in no current list); a skip the question didn't name refuses
  the change; an earlier version's Stop record is turned back into relays asked; none is skipped,
  except one the person chose to skip when down (confirmed under the follow lock, offered only for an
  unreachable or log-in relay no current list, configuration or signer names, and ended for good,
  by the one check every use (and every write) of it goes through, before any refusal, the moment the
  configuration or a stored account's signer relays change (every account with a skip), and however a
  read, question or change ends (busy too) (a question's skips checked again after its clock check), "names"
  meaning any `r` entry at that normal address, whatever its marker or host, once configuration, the signer,
  the newest relay list, or any relay list of theirs sorting after the one kept when it was chosen names it), and only if it never connects in that read or wants a log-in, and still
  no current list, configuration or signer names it) must answer both reads in full, at the one normal address it is then
  sent to; one that doesn't is asked once more, then the change is refused, naming it. Anything a
  relay sent that couldn't be read, on any attempt (their list with a bad signature too), refuses it.
- **Local server only:** the server listens on 127.0.0.1 only, serves the built page and
  `GET /api/config` (the relay list) and nothing else, and fetches nothing itself. It refuses any Host
  header but its own, for files as well as the API. The API also needs the page's own Origin (if one is
  sent) and the `x-sofa-live` header, which another site cannot add without a CORS preflight that is
  never answered. GET only.
- **Relays fail closed:** `wss://` only, at most 8, and only the ones the server's config names. The one
  exception is Follow, only when you choose it: it also reads from (and sends your new list to) your
  signer's relays and the relays your relay list says you write to (`wss://` on a public host only, at most
  20). If the config can't be read, the page contacts no relay at all. A `NOSTR_RELAYS` that is blank or has no
  usable relay, or a `.env` that exists but can't be read, stops the server from starting.
- **Untrusted events, checked and budgeted:** every event's signature is checked before it is used. Reads
  are capped (events per relay, characters, time, size of one message), chat and profiles are capped, and
  everything shown is plain text with control and bidi characters removed.
- **https only, no local addresses in URLs:** a stream must be an `https://` HLS playlist and pictures must be
  `https://`; URLs naming an IP address, a local name (such as `.local` or `localhost`) or carrying
  credentials are refused. The check is on the URL as written: it does not resolve DNS or follow redirects. Every playlist, segment and
  key goes through an hls.js loader that refuses anything else, and the browser's own HLS is never used.
- **Content Security Policy:** scripts only from the app itself; pictures from the app, `https:` and `data:`; connections to the app
  itself (its own `/api/config`), `https:` and `wss:`; the page can't be framed, and plugins are blocked.
- **Family TV:** streams marked for adults are always left out; there is no setting to turn this off.
- **Sandboxed service:** the systemd user unit runs with `NoNewPrivileges`, `PrivateTmp` and a read-only
  home directory.
- **Pinned CI:** every GitHub Action is pinned to a full commit SHA, each job gets only the permissions
  it needs, and gitleaks scans the full history on every push and pull request.
