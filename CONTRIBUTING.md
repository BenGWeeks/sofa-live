# Contributing to Sofa Live

Thanks for helping make Sofa Live better! Sofa Live is a 10-foot web app for watching and listening to
Nostr live streams (NIP-53) on a living-room TV PC, driven entirely by a TV remote. It is one of the web
apps that [Sofa Launcher](https://github.com/BenGWeeks/sofa-launcher) opens as tiles. Bug reports,
ideas, docs and code are all welcome.

**Found a security problem?** Please do not open a public issue. See [SECURITY.md](SECURITY.md).

## Write everything as if it were public

**This repository is public.** Anything you commit, including old commits, branches, issues, PR descriptions
and screenshots, can be read by anyone and stays in the history.

- **Never commit secrets.** That means no Nostr private keys (`nsec`), `bunker://` or `nostrconnect://`
  strings with their secrets, API keys, passwords, SSH keys, Wi-Fi details, `.env` files, or anything
  copied from a browser profile. Sofa Live needs no secrets; keep it that way. Tests use throwaway keys
  made for the test.
- **Use placeholders for anything personal or site-specific.** Prefer `example.com`, `192.0.2.10` (a
  documentation address), `wss://relay.example.com` and `my-tv-pc` over real domains, IP addresses,
  hostnames, usernames, npubs or family members' names. Real values go in your local `.env`, not in the
  repo.
  A detail the maintainer has made public on purpose is let through by exact phrase, from the
  `PRIVACY_ALLOWLIST` repository variable. Only the phrase standing on its own passes: a part of it, or a
  longer name or address containing it, is still caught.
- **Check screenshots and recordings before committing.** Take them on a fresh browser profile, never
  signed in. Live streams are strangers' content: skip anything adult or offensive, and anything that
  shows a private person, a personal npub, a QR code you can't vouch for, or chat with people's names.
- **If a secret is ever committed, treat it as leaked**, even if you delete it in a later commit, because it
  stays in the history. Rotate or revoke it first, then tell the maintainer privately (see
  [SECURITY.md](SECURITY.md)).
- **Keep third-party assets licence-clean.** Logos and artwork must be ones we're allowed to redistribute,
  with their source noted. If in doubt, leave them out.

## Ways to contribute

- **Report a bug or suggest a feature** by opening an issue. Search existing issues first. Include the
  Sofa Live version (Settings → About), how you open it (Sofa Launcher or a browser), and what you saw.
  Never paste keys or secrets.
- **Pick up an issue.** Comment on it first so work isn't duplicated.
- **Improve the docs**, starting with the [README](README.md).

## Development setup

You need Node.js 24.x (24.15.0 or newer) and npm, the same as CI. (The server alone runs on Node 22.18 or later, but
the test tools need a newer Node.)

```sh
git clone https://github.com/BenGWeeks/sofa-live.git
cd sofa-live
npm ci
npm run build
npm start            # http://127.0.0.1:5178
```

`npm run dev` runs Vite with the same `/api` on its own port, for working on the UI. Settings live in
`.env` (copy `.env.example`): the port and the relays. Drive the app with the keyboard as the remote
would: arrows, Enter, Escape.

## Checks that must pass

CI runs these on every pull request. Run them locally before you push:

```sh
npm run check        # svelte-check (zero warnings) + Vitest tests + production build
```

The parts on their own are `npm run typecheck`, `npm test` and `npm run build`.

## Code conventions

- **TypeScript strict mode**, Svelte 5 runes, and no new runtime dependencies without discussion.
- **Everything from a relay or stream host is untrusted.** Check signatures before use, keep every read
  within its budget, show text as text (never HTML), and keep the https-only URL rules (no IP addresses, local names or credentials) for
  streams and pictures.
- **Watch and listen only.** Nothing may post, zap or react. Posting needs the maintainer's approval
  before it is built.
- **Family TV.** Streams marked for adults stay out, with no way to turn that off.
- **Remote-only UX.** Every feature must be fully usable with arrows, OK, Back and the media keys.
- **10-foot UI.** Keep text readable from the sofa, and give every focusable element the shared focus
  style (`--focus*` in `src/app.css`).
- **No site-specific values in code.** Relays and the port belong in `.env`, never hard-coded beyond the
  documented defaults.

## Testing

- **Tests** use Vitest, in `tests/`. Add tests for every behaviour change, especially stream rules,
  relay budgets, URL checks, the server's guards and remote-key navigation.
- Tests must not need the network: use the fixtures and fakes in `tests/`.

## Pull requests

1. Branch from `main`, and keep each PR **small and focused** on one change.
2. Use a [Conventional Commits](https://www.conventionalcommits.org/) style title in the imperative, e.g.
   `fix(player): go back to live after a pause`.
3. Describe **what changed, why, and how you verified it**, including what you couldn't test (e.g. "not tried
   on a physical remote").
4. **Include before/after screenshots for any UI change**, taken on a fresh profile (see above).
5. Make sure the checks above pass, then address review comments until no threads are unresolved.
