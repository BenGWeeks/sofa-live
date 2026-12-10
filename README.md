<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo.svg">
    <source media="(prefers-color-scheme: light)" srcset="assets/logo.svg">
    <img alt="Sofa Live" src="assets/logo.svg" width="100%">
  </picture>
</p>

Sofa Live puts **Nostr live streams on the living-room TV**, driven entirely by a TV remote:
arrows, OK, Back and the media keys. It is a [KnowAll AI](https://knowall.ai) app, and one of the
web apps that [Sofa Launcher](https://github.com/BenGWeeks/sofa-launcher) opens as tiles.

**Nostr live streams (NIP-53)** | **Remote controlled** | **Live radio** | **Read-only live chat** | **Sign in with your phone (NIP-46)** | **Hides streams marked adult** | **Svelte 5 + hls.js**

![Platform](https://img.shields.io/badge/platform-Linux%20%7C%20Sofa%20web%20app-lightgrey.svg)
![Svelte](https://img.shields.io/badge/svelte-5-ff3e00.svg)
![TypeScript](https://img.shields.io/badge/typescript-strict-3178c6.svg)
![License](https://img.shields.io/badge/license-MIT-blue.svg)
![Nostr](https://img.shields.io/badge/nostr-NIP--53%20live-8e30eb.svg)

![Sofa Live home screen: live streams from public Nostr relays](docs/screenshots/home.jpg)

## Features

Sofa Live plays the same live streams that [zap.stream](https://zap.stream) and other Nostr live
clients show: NIP-53 live events (kind 30311), read from Nostr relays. It is watch-and-listen
only. Nothing is posted, zapped or reacted to from the TV.

- **Home:** large tiles in rows.
  - **Live now:** every live stream, the most-watched first.
  - **Radio:** streams tagged music or radio (in any of their tags), and any stream found to
    carry sound only (until it shows pictures, or its playlist address changes).
  - **From people you follow:** only when you have signed in, and someone you follow is live:
    they signed the stream's announcement, or are named as its host with NIP-53's host proof.
    Anyone can name anyone as host, so a stream naming a followed person without a proof shows
    only in Live now.
- **Player:** full screen, HLS (with [hls.js](https://github.com/video-dev/hls.js), because
  Electron's Chromium has no HLS of its own).
  - Live only: there is no seeking. Pausing and playing again goes back to live.
  - Any key shows the title, host, viewers and a LIVE badge for 4 seconds.
  - Up and Down change stream. Radio shows the stream's picture large, with a gentle equaliser.
- **Chat:** the player's Chat button shows the stream's live chat beside it, read-only.
- **Sign in (optional):** top right. Scan a `nostrconnect://` QR code with your phone's signer
  app (Amber, for example). The TV asks only for your public key, to read your follow list. Your
  private key stays on the phone; the TV only makes a throwaway key for the pairing itself.

## Screenshots

Taken from the real app on a fresh profile (not signed in), with live streams from public relays
at the time.

| Radio row | Playing a stream |
|---|---|
| ![The Radio row: streams tagged music or radio, and sound-only streams](docs/screenshots/radio.jpg) | ![A stream playing full screen](docs/screenshots/player.jpg) |
| Streams tagged music or radio, and any stream found to carry sound only. | A stream playing full screen through hls.js. |

| Stream info | Sign in |
|---|---|
| ![The player's overlay: LIVE, title, host, viewers, Pause and Chat](docs/screenshots/player-info.jpg) | ![Sign in with Nostr: a nostrconnect QR code for a phone signer](docs/screenshots/sign-in.png) |
| The player overlay shows the title, host, viewer count and a LIVE badge. | Scan the `nostrconnect://` code with a phone signer; the TV only ever gets your public key. |

## Run it

Needs Node 22.18 or later (the server runs its TypeScript directly).

```bash
npm install
npm run build
npm start            # http://127.0.0.1:5178
```

`npm run dev` runs Vite with the same `/api` on its own port, for working on the UI.
`npm run check` runs svelte-check, the tests (vitest) and the build: run it before every commit.

Settings live in `.env` (copy `.env.example`). Sofa Live needs no keys or secrets:

| Setting | Default | What |
|---|---|---|
| `PORT` | `5178` | The port on 127.0.0.1 |
| `NOSTR_RELAYS` | `wss://relay.damus.io,wss://nos.lol,wss://relay.primal.net,wss://relay.snort.social` | Relays to read from (wss:// only, at most 8) |

On the TV PC, `deploy/sofa-live.service` is a systemd user unit for the server. In Sofa, add a
web app tile for `http://127.0.0.1:5178` with the picture `tile/sofa-live.jpg` (1280×800).

<img src="tile/sofa-live.jpg" alt="Sofa Live's launcher tile: a lime sofa with a TV showing LIVE" width="320">

## Remote keys

| Key | Home | Player |
|---|---|---|
| Arrows | Move between tiles (Left/Right along a row, Up/Down between rows and to the header) | Up/Down: previous/next stream in the row; Left/Right: between Pause and Chat |
| OK (Enter) | Play the stream | Pause/play (the overlay's focused button while it shows) |
| Back (Escape, Backspace, BrowserBack, Alt+Left) | Close a dialog; on Home, back to Sofa | Back to Home |
| Play, Pause | | Play / pause |
| Stop | | Back to Home |
| Rewind / Fast-forward | | Nothing: it's live (shows the overlay) |
| Channel up / down (PageUp / PageDown) | | Previous / next stream |

Sofa sends the remote's Play, Pause and Stop through MPRIS: Sofa Live takes them as Media
Session actions (a keyboard's media keys work too). Sofa's Info button opens Sofa's own guide, so
the chat is opened with the player's Chat button. (Info or F9 on a keyboard also toggles it.)

Every key in the player shows the overlay for 4 seconds. A stream that fails shows a plain message
with Retry (focused, so OK tries again) and Back to Home.

## Safety rules

Everything from a relay or a stream host is untrusted.

- **Signatures:** every event is checked (Schnorr, on a fresh copy of its own fields) before it is
  used: live events, profiles, follow lists and chat. A forged "newer" event cannot hide or change
  a stream; it fails its signature and the older one counts.
- **Budgets on everything read:**
  - **One question:** at most 300 events per relay, 3 million characters from all relays, and
    6 seconds.
  - **One message:** at most 64,000 characters. A longer message, or one that is not text, is
    dropped unparsed.
  - **Chat:** the subscription stops itself at its own budget. At most 80 messages are kept, each
    at most 280 characters and 4 lines.
  - **Shown on Home:** at most 80 streams. Follow lists are capped at 10,000 keys.
- **Plain text only:** titles, names and chat are shown as text, never HTML. Control and invisible
  (bidi) characters are removed, and everything is length-capped.
- **HTTPS URLs only; IP literals, recognised local names and credentials are rejected:** a stream must be an `https://` HLS playlist (`.m3u8`), and
  pictures must be `https://`. Anything else is left out, including:
  - IP addresses and local names (`.local`, `.lan`, `localhost`…);
  - credentials in the URL;
  - `http:`, `data:`, `moq://` and `rtmp://` addresses.

  Every playlist, segment and key hls.js fetches goes through a loader that refuses anything else,
  whatever a playlist points at. Streams play through hls.js only: never the browser's own HLS,
  whose requests would not go through that loader.
- **Relays:** `wss://` only, and only the ones the server's config names. If the config can't
  be read, or isn't what the server sends, Sofa Live contacts no relay at all and says "Couldn't
  load settings" with Retry. The built-in relays are used only when the server says so
  (`NOSTR_RELAYS` not set at all). A `NOSTR_RELAYS` that is blank or has no usable relay stops
  the server from starting, rather than quietly reading from public relays instead, and so does
  a `.env` that is there but can't be read.
- **Pairing** (Sign in) talks to the phone over a pool of its own, held to the same kind of
  limits: only the first three configured relays (relay switching is off, and any other relay is
  refused), at most 200 messages and 400,000 characters, 64,000 per message, and 5 minutes. When
  it ends (signed in, Cancel, Back, the time limit, a failure, or too much from the relays) the
  whole pool is closed at once.
- **Names and pictures:** at most 500 profiles are remembered (the least recently wanted go
  first), at most 2 lookups run at once, and closing the chat stops its lookups.
- **When relays fail:** a read that no relay finished keeps what was shown, checked again by the
  clock (anything no longer fresh goes), adds what did arrive, and says "Some relays didn't
  answer". A read that fails outright also drops what is no longer fresh. "Nobody's live" is said
  only after a read that a relay finished.
- **Content security policy:**
  - scripts only from the app itself;
  - pictures `https:`;
  - connections `https:` (streams) and `wss:` (relays) only.
- **The server** serves the built page and `GET /api/config` (the relays), and nothing else. It
  fetches nothing.
  - It listens on 127.0.0.1 only.
  - It refuses any Host header but its own, for files as well as the API (no DNS rebinding).
  - The API needs the page's own Origin, if one is sent, plus the `x-sofa-live` header, which
    another site cannot add without a CORS preflight that is never answered. GET only.
- **No secrets:** none in the repo, and none needed. Signing in keeps only your public key and when you paired (in
  this app's browser storage). The pairing key is thrown away once the phone has answered.
- **Posting is off:** nothing in the app can post. Chat, zaps and reactions need Ben's approval
  before they are built (see Not yet).
- **Family TV:** streams marked for adults are left out. That means a NIP-36 `content-warning`, an
  `nsfw`-style tag (any of the event's tags, not only the few shown), or 🔞 in the title.

## What counts as live

From the kind 30311 events the relays send (looked for from the last 25 hours):

1. **One stream per address:** its author's pubkey plus its `d` tag. The newest validly signed
   event wins, before anything else is checked, so a newer `ended` (or a newer mark for adults)
   replaces an older `live`. That newest one is kept from read to read, so a later read that
   brings only an older copy (a relay behind the others) can't bring the stream back. A forged
   or damaged copy with the same id can't hide the real one (each copy is checked). Two
   addresses that give the same playlist are two streams, each with its own host and chat.
2. **`status` is `live`.**
3. **Fresh:**
   - updated (`created_at`) in the last 2 hours; or
   - a long-running 24/7 stream (its `starts` at least 12 hours ago) that has been updated in the
     last 24 hours.

   Never dated more than 5 minutes in the future.
4. **Playable:** a `streaming` tag that is an https `.m3u8` URL passing the checks above. The first such tag is used;
   `moq://` and other kinds are skipped.
5. **Not marked for adults.**

**The host** is the `p` tag with the Host role (any case), because services such as zap.stream
sign events with their own key, but only with NIP-53's proof (their signature over the stream's
address): anyone can name anyone. Without the proof, the event's author is shown as the host,
and the named person is never shown, nor counts as "someone you follow". Hosts' names and
pictures come from their kind 0 profiles.

**Topic tags** are shown in lower case, without zap.stream's category prefixes
(`internal:music`), and only as short words.

## Look and brand

Sofa Live is a KnowAll AI app and uses KnowAll's brand, as Sofa Podcasts and Sofa Market do.
- **Lime `#9dfe0a`:** for focus and the logo only, with ink `#0d1013` text on it.
- **Other colours:**
  - charcoal `#0f1216`;
  - the panel greys `#1a2027` / `#232b34` / `#2d3641`;
  - text `#f1f5f8` and mist `#b6c1cc`.
- **Tokens:** all set in `src/app.css`, with the whole focus style (`--focus*`) beside them.
- **Surfaces:** told apart by shade, not lines.
- **LIVE badge:** the only other colour is its small red, the universal on-air signal.
- **Font:** Mulish, bundled from `@fontsource-variable/mulish` and served by the app itself. The
  TV never calls a font host.

The app's own mark is a sofa with a TV aerial sending out a signal, in lime on charcoal. Its edges
sit on a 16-unit grid, so it stays clear at 32 pixels.

| File | What |
|---|---|
| `assets/logo.svg` | The README's ASCII-art title (ANSI Shadow, in the Sofa repos' green and orange) |
| `assets/brand/logo.svg` | The mark (copied to `public/icon.svg`: the favicon, the header and Settings → About) |
| `assets/brand/logo-512.png` | The mark, 512×512 (`rsvg-convert -w 512 -h 512 assets/brand/logo.svg -o assets/brand/logo-512.png`) |
| `tile/sofa-live.jpg` | Sofa's launcher tile, 1280×800, in the style of the Sofa Podcasts and Sofa Market tiles |
| `public/brand/knowall*.png` | KnowAll AI's own logo, for the "by KnowAll AI" credit (header, Settings → About) |

## Not yet

- **Chat posting, zaps and reactions.** The chat is read-only. Anything that posts stays off
  until Ben approves it. It would then ask to pair again with signing permissions.
- **Signing in with a `bunker://` string** (only the QR code for now).
- **Choosing relays on the TV.** They are set in `.env` and shown in Settings.
- **Recordings** of past streams (NIP-53 `recording`), and planned streams (`status=planned`).
- **Live-updating Home:** it asks the relays again every minute while Home is open, rather than
  keeping a subscription.
- **Voice search through Sofa,** as Sofa Podcasts has.

## Code

| Path | What |
|---|---|
| `server/` | The local server: static files and `/api/config`, with the Host and Origin checks |
| `src/lib/live/streams.ts` | NIP-53 parsing, dedupe, freshness, URL and tag rules, Home's rows |
| `src/lib/live/chat.ts`, `profiles.ts`, `follows.ts` | Live chat (kind 1311), profiles (kind 0), follow lists (kind 3) |
| `src/lib/nostr/reader.ts` | Reading relays within budgets (one-shot and live) |
| `src/lib/nostr/account.ts` | Read-only sign-in (NIP-46 `nostrconnect://`, `get_public_key` only) |
| `src/lib/player/live-player.svelte.ts` | hls.js, the https-only loader, plain error messages |
| `src/lib/nav/` | Remote focus and the screen stack (copied from Sofa Podcasts) |
| `src/ui/` | Svelte 5 screens, parts and dialogs |
| `tests/` | vitest: stream rules, tags and URLs, chat, profiles and follows, relay budgets, the player, the server guards, and the whole app driven by remote keys |

## Contributing and security

See [CONTRIBUTING.md](CONTRIBUTING.md) for how to contribute. This is a public repository, so **never commit secrets or personal details**. To report a vulnerability, see [SECURITY.md](SECURITY.md).

## License

MIT, see [LICENSE](LICENSE).

Stream titles, pictures and names shown in the screenshots belong to their streams' hosts; they are not covered by the MIT licence.
