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
  - **Live now:** the live streams, at most 80 (the 80 most-watched): when you have signed in,
    those from people you follow come first, then the rest, the most-watched first.
  - **Radio:** streams tagged music or radio (in any of their tags), and any stream found to
    carry sound only (until it shows pictures, or its playlist address changes).
  - **From people you follow:** only when you have signed in, and someone you follow is live:
    they signed the stream's announcement, or are named as its host with NIP-53's host proof.
    Anyone can name anyone as host, so a stream naming a followed person without a proof shows
    only in Live now.
- **Player:** full screen, HLS (with [hls.js](https://github.com/video-dev/hls.js), because
  Electron's Chromium has no HLS of its own).
  - Live only: there is no seeking. Pausing and playing again goes back to live.
  - Any key shows the title, host, viewers and a LIVE badge for 4 seconds, except that Back and
    Stop leave the player, and an error (or an open dialog) keeps them on screen until it is
    dealt with.
  - Up and Down change stream. Radio shows the stream's picture large, with a gentle equaliser.
  - A stream starts (from a tile, or Up and Down) only if its newest announcement says it is
    live now: a tile that has aged out or ended since says "This stream has ended" and goes, and
    Up and Down skip such streams. Once playing, it plays on (even after this TV stops keeping
    its announcement) until a newer announcement ends it, marks it for adults while they are
    hidden, or leaves it with no usable playlist: then it goes back to Home and says so. A new
    playlist in a newer announcement is loaded as it comes, paused if you had paused.
- **Stream pictures** (tiles, and the player for radio): the announcement's `image`; if it has
  none, or it won't load, its `thumb` (zap.stream's snapshot); else a gradient with the title
  (also shown while a picture loads). A picture that gives an error isn't tried again while it
  stays the announcement's image or thumb, or until the TV is back online: a newer announcement
  gives a fresh try only to the pictures it changes. One that is merely slow (nothing of it 6
  seconds after it comes in sight; a tile scrolled out of its shelf isn't in sight) steps aside
  for the next, but keeps loading out of sight and takes its place if it arrives. Elsewhere on
  screen later (the player, after the tile), one found slow or failed doesn't make you wait again.
- **Chat:** the player's Chat button shows the stream's live chat beside it, read-only in this
  version (see Posting and zaps).
- **Sign in (optional):** top right. Scan a `nostrconnect://` QR code with your phone's signer
  app (Amber, for example). The TV gets your public key, to read your follow list, and keeps the
  session with your phone (as Sofa Podcasts does), so a build with posting unlocked can ask your
  phone to sign. It never holds a private key.
- **Accounts (up to 4, as in Sofa Podcasts and Sofa Market):** the account button opens a menu of
  every account paired on this TV, with its picture and name, the active one tagged **Signed
  in**. Choose another to switch to it at once (no phone needed): what this TV already knows of
  their follows shows straight away, and the relays are asked for the latest. **Add account**
  pairs another and makes it active; with 4 paired it says so (sign out of one first: none is
  dropped to make room). **Sign out** on a row (asked first) forgets only that account's pairing
  and approval. Signing out of an account that isn't active is done at once, even while a Follow
  is waiting on your phone; signing out of the active one signs in the account you used before
  it ("Signed out of X. Signed in as Y"; none left: signed out). If something has to finish
  first, it says "Signing out…" or "Switching…" meanwhile, and the last account you chose is the
  one signed in. If the accounts changed since a question was asked (in another window, say), it
  does nothing and says "Accounts changed on this TV. Try again." Settings → **Accounts** opens
  the same menu.

  How it works: a switch is a sign-out and a sign-in without forgetting anyone. The old
  account's follow change, any signing waiting on its phone and any dialog acting for it all
  stop. Other windows follow the stored active account. A Sign out question, and Add account or
  Pair again, are bound to the account that was active when they opened (Pair again and Sign
  out also to the account they act on). They record a count of the changes to the accounts on
  this TV; if it has moved by the time you confirm or the phone's answer is saved, whatever
  happened meanwhile (even a switch undone since), nothing is done. The "Phone not answering"
  mark isn't counted: it changes no pairing. A request refused like this stops nothing: a Follow
  under way goes on. One window's requests are taken one at a time, each checked only once the
  one before is done. Switching and signing out of the active account wait for its follow
  change (under its lock); signing out of another account takes no lock, as it touches nothing
  a follow change uses. Add account and Pair again also close (and their code is cancelled) at
  the first change they see; Try again counts from then.
- **Phone not answering:** if a signature asked of your phone isn't answered in time (as when
  you removed Sofa from your signer), it says "Your phone didn't answer. If you removed Sofa
  from your signer, pair again.", and the menu marks the account **Phone not answering**, with
  **Pair again**. Pairing again as the same person replaces the session and keeps the account's
  data; a different person is added as a new account (with 4 paired, refused: the used code
  goes, and Try again shows a fresh one for the same account). The next signature the phone
  answers clears the mark.
- **Follow / Unfollow:** signed in, the player's **Follow** button (**Unfollow** if you follow
  them) changes your Nostr follow list for the stream's host. Only for a proven host (the one who
  signed the announcement, or a named host with NIP-53's proof, as zaps), and never yourself. See
  Follow below for how it keeps the rest of your list safe.
- **Settings → Hide adult streams:** on unless you switch it off (it asks first). Off, streams
  marked for adults are listed with an 18+ tag. Kept on this TV only. Switched on while the
  player is open (here or in another window), Channel Up and Down skip the hidden streams, going
  by each stream's newest announcement (so one marked for adults, or ended, since the player
  opened is skipped too), and if the one playing is for adults the player stops it and goes
  straight back to Home, closing any dialog on the way. If this TV's storage
  won't take the change, nothing changes and it says "Couldn't save this setting".

## Posting and zaps (locked off in this version; Follow is on)

Both are built, and both are off: `CHAT_POSTING` and `ZAPS` in `shared/features.ts` are `false`,
as constants, so nothing at run time (no `.env`, storage or link) can switch them on. The build
leaves out their screens, and the server their routes. `npm run check` scans the built page
(`scripts/check-build.ts`): none of their API paths, screens or words may be in it. That scan
checks strings, not every line of code: the app's general signing code is still in the build,
so it refuses on its own any kind whose flag is off (chat 1311, zap requests 9734), even for a
session approved by a test build. Ben approves
turning each on, in a release of its own. `npm run build:unlocked` builds a test copy with both
on, into `dist-unlocked/` (for screenshots and trying it; never installed).

**Follow is on** in this version: `FOLLOWING` in `shared/features.ts` is `true` (Ben approved
it). The signer is still asked for `get_public_key` only: no standing permission to sign
anything, so your phone asks about each change. The app's general signing code refuses kind 3
(follow lists) as it refuses 1311 and 9734; only the Follow path below signs a follow list.
`npm run check` fails a build where `FOLLOWING` isn't `true` or Follow's code is missing, as well
as one holding any chat or zap string.

### Follow

A follow list (kind 3) is one event holding everyone you follow, so a change replaces the whole
list. Other apps that get this wrong wipe people's lists. Sofa Live builds every change on one
thing, and checks one thing before anything goes out (`src/lib/follow-change.ts`):

- **K, the known list:** this TV keeps, in full, the newest follow list it knows for you: the
  newest (by `created_at`, then the lower id) of every signed follow list it has been sent (by
  the From people you follow row, by any Follow read, even one then stopped or refused) and
  every one it has sent, confirmed or not. Each list counts the moment it arrives, before the
  read finishes. K only ever moves to a newer list, and never expires. Your relay list (NIP-65)
  is kept the same way. Storage that can't be read is an error (Follow refuses), never "no list".
- **Every change is made to K.** Reads only look for a newer list (which becomes K first). If
  the relays no longer hold K (lost, or only an older list left), the change is still made to
  K: a relay that missed your last change can't undo it.
- **G, the guard:** right before your phone is asked, and right before each relay is sent the
  list, it is checked against K as it is then: it must be K with exactly the one change (or K
  itself, when K is this TV's own change being sent again), and your relay list must be the one
  read. If K has moved on (another app's change, seen by this or another window), nothing more
  is sent ("Your follow list changed while this was under way").
- **Kept before it is sent:** the list your phone signed becomes K (read back) before the first
  relay is sent it. If this TV's storage won't keep it, nothing is sent.

The steps:

1. **Reads your relay list, then your follow list, in full, relay by relay.** The relays
   asked, and why:
   - **The configured relays** (this TV's own) and **your signer's relays** (from your
     pairing): where Sofa reads and sends, and where your phone's apps are likely to have put
     your lists.
   - **Every relay asked for your lists before**, kept on this TV for each account
     (`sofa-live:follow-relays:<pubkey>`): kept before a relay is asked, so a change that is
     refused never asks fewer next time. This set only grows: nothing ever takes a relay out
     of it.
   - **Every relay your relay lists (NIP-65, kind 10002) name**: K's relay list as saved on
     this TV (asked from the start), and every relay list with your signature a relay sends in
     this read, newer or older (their relays asked in turn): where other apps may have put your
     follow list. Every `r` entry counts, whatever its marker (read, write or none). An entry
     this TV won't use (`ws://`, a local or IP address, a user name or password, not a relay
     address) is skipped on its own; the rest of that list still counts, however many it names
     (up to 100 relays asked in all, by one change, counted before any is asked: more, and
     nothing is changed: "More than 100 relays would need checking, so nothing was changed. In
     Settings, mark ones you no longer use as skipped when down"; relays you chose to
     skip when down are still asked, but not counted). Where the list is *sent* is
     stricter (step 2 and step 8).

   **The relays asked only grow** while a change is under way: every relay an earlier read of
   it asked (for the question, before signing, before sending) is asked again, and every relay
   asked for your relay list is asked for your follow list too, even if a newer relay list no
   longer names it. None is ever skipped on its own.

   **Skip when down, by choice.** When a change is refused because a relay couldn't be reached
   or wants a log-in, and that relay isn't configured, your signer's, or named by the newest
   relay list seen, the refusal says so ("Couldn't reach <relay>" or "<relay> wants a log-in":
   "Nothing was changed. It isn't in your current relay list, so you can try again later or
   skip it when it can't be reached or read.") with **Close** and **Skip when down…**. A relay that connects but
   doesn't answer isn't offered: skipping wouldn't help, so the refusal is a plain message. That
   asks first: "Skip <relay> when it can't be reached or read? It's not in your current relay
   list. If your newest follow list is only there, people on it could be dropped the next time
   you follow or unfollow here while it's unavailable." On **Skip when down** it is checked
   again, under your account's follow lock: the same account still signed in, the relay still
   not configured, your signer's or in the newest relay list this TV keeps, and no change of
   yours under way ("A change to your follow list is in progress. Try again when it's done").
   If any of that changed, nothing is. Otherwise the relay is added to the relays skipped when
   down (`sofa-live:follow-skips-v2:<pubkey>`; a skip kept by a branch build under the earlier key is ignored); nothing else changes, and no Follow
   runs. Such a relay is **still asked every time**. It is skipped only if, in that read, it
   never connects (for either question, on any attempt) or wants a log-in, and at that moment
   it isn't configured, your signer's, or named by the newest relay list seen in that read.
   Then the question says so ("Skipped <relay>: it couldn't be reached and you chose to skip
   it", or "...: it wants a log-in and you chose to skip it"). If it connects, it must answer
   both questions in full, as any relay must. A relay that is configured, your signer's or in
   your current relay list is never offered: fix it there. Each skip is kept with
   the newest relay list this TV kept when you chose it. It ends for good, at once, whenever
   anything checks it (a relay list arriving, each read's start and rounds, the last check of a
   read, before adopting and before each send, Skip when down, Always wait for it, Settings, and
   whenever this TV's configuration or a stored account (its signer's relays) changes, for every
   account that has had a skip, signed in or not, with no Follow running; and however a read, a
   question or a change ends: refused as busy, stopped or failed; a question whose
   skips no longer hold once its clock check is done is refused, "relays changed"), and before
   any refusal or answer, if the relay is configured, your signer's, named by the newest relay list kept, or
   named by any of your relay lists that sorts after the one it was chosen against (by date, then
   the lower id), whatever order they arrive in. "Named" here means any `r` entry, whatever its
   marker or host (a local name or IP address too, though such a relay is never used to find
   lists), at the same normal address. Lists from before then never end it. A skip kept
   by an earlier build (no list kept with it) ends on any list naming it. **Settings** lists, when there are any, the older relays checked for your
   follow list (Skip when down…) and the relays skipped when down (**Always wait for it**, also
   under the follow lock, only when no change is under way: "Follow will wait for <relay> every
   time"). A read after the question that skips a relay the question didn't name isn't sent
   ("relays changed"), so the next question names it. Right before each relay is sent the
   change, the last read must still have asked every relay checked for you (another read may
   have added one), and each relay it skipped must still be skipped when down and in no current
   list; otherwise nothing more is sent ("relays changed"). A Stop record kept by an earlier
   version (`sofa-live:follow-relays-stopped:<pubkey>`) is read once: its relays are checked
   again, and it is deleted.

   Each relay's address is put in one normal form first (as nostr-tools' pool writes it:
   `wss://host/tenant/` and `wss://host/tenant` are one relay), and that same address is read,
   counted and sent to. Your relay list is asked of all of them, then your follow list (kind
   3). A relay has answered only if it says it has sent everything (EOSE). Every list that
   arrives counts in K, whatever happens next, from every attempt. **Every relay asked must
   answer both questions in full**; none is let off, as any of them may hold your newest list:
   - **Not reached** (no connection in time), or **reached but no EOSE in time**: asked once
     more, waiting longer (12 seconds). **Closed the question** (rate-limited, say): asked once
     more after a short pause. Still not: "Couldn't reach <relay>" (never connected) or "The
     relay <relay> didn't answer" (for one you write to: "Your relay <relay> didn't answer"),
     "so nothing was changed". One that wants a log-in first, which this TV can't do, is named
     as such.
   - **Anything a relay sent that couldn't be read**, on any attempt (too big for the caps, up
     to about 2 MB and 30,000 tags for either list, a bad signature, not JSON, or cut off part
     way): "The relay <relay> sent a follow list (or relay list) this TV couldn't read, so
     nothing was changed". It isn't asked again: an older answer the second time can't hide it.
   - Relays need not agree or hold a list: empty ones don't outvote the one that has it.
2. **Only relays it can use:** every relay your relay list says you write to must be `wss://`
   on a public host. One written without a scheme (`relay.example.org`) is taken as
   `wss://relay.example.org`, as other apps do. One that isn't usable (`ws://`, an IP address,
   `localhost` or a local name such as `.local` or `.lan`, one with a user name or password in
   it, or anything that isn't a relay address) refuses the change, naming it: none is quietly
   left out. More than 20 is refused too.
3. **Builds on K:** never on an older list, and never on nothing (no list known: "Couldn't load
   your follow list").
4. **Asks you, showing what it read:** "Follow <name>? This updates your public Nostr follow
   list. Your list: N people, last changed <when>.", with Follow and Cancel (the same for
   Unfollow), so a wrong list would show. The first time on this TV it also says that follow
   lists on Nostr are public. The question is bound to the pairing (a sign-out or another
   account closes it) and to the stream: leave it, or switch to another stream (even the same
   host's), while your list is read, and no question opens. Following someone K already has,
   or unfollowing someone it doesn't, says so and asks nothing, except when that is only so in
   a change this TV sent that no relay has confirmed: then the button still offers it, and
   pressing it sends that change again (step 8). A list too big to sign (step 6), or dated too
   far ahead, is refused here, before the question.
5. **One change at a time, then reads again:** on Follow, it takes a lock on changing your list
   (Web Locks: across this TV's windows, and let go if a window closes) and holds it until the
   sending is done; another window trying meanwhile gets "A follow change is already under way".
   Without Web Locks there is no Follow. Holding the lock, it reads again (as in step 1): if K is
   no longer the list you confirmed, or a relay read before is gone, nothing is changed.
6. **Makes one change, worked out there and then:** from K, never from what the question
   showed. Follow adds one `p` tag at the end; Unfollow takes out that person's `p` tag (if your
   list names them more than once, every one: the one approved exception). Keys are compared
   without regard to upper or lower case. Every other tag stays exactly as it was, in order, and
   so does the content. **The clock: dated by the relays, not by this TV.** Before your phone is
   asked, the relays' time is taken: things with a good signature from at least three people
   other than whoever is signed in, each dated no more than 10 minutes before this TV's clock
   and no more than 10 minutes after it (each person's newest), and the middle of their dates
   (the median; with an even number, the earlier middle one). So one person's clock, or one
   note dated ahead, can't decide it. Things seen this session (live streams, chat) are enough
   if that median is within a minute of this TV's clock; otherwise the configured relays are
   asked for notes (kind 1) too: up to 100 from each, each person counted once, so one busy
   person can't crowd out the others; with fewer than three people, each relay is asked once
   more, for up to 100 notes older than the oldest it sent. Still fewer than three people: "Couldn't check this TV's clock against the relays"
   (so a TV more than 10 minutes out is refused). The new list is dated now, but never later
   than the relays' time (a TV a few minutes fast dates it at the relays' time), and always
   one second after K if K is dated later (another device's clock ahead). If that is more than
   10 minutes past the relays' time, it is refused ("Your follow list is dated ahead of this
   TV's clock"): a list dated far in the future could not be replaced by any other app until
   then. How old K is doesn't matter. The question (step 4) is prepared by the relays' time
   too, never this TV's clock alone. The relays' time is taken again just before sending (this
   TV's clock may have been changed while the phone was signing): nothing is sent dated later
   than it, or than one second after the list it replaces (if that is later), and never more
   than 10 minutes past it. A change of this TV's own, unconfirmed and dated so (made while the
   clock was fast, or by an older version), isn't sent, but stays K (it may have reached a
   relay, and holds your change): "Couldn't send your last change yet; it's kept and will be
   included next time" (or, more than 10 minutes ahead, "dated ahead"). The next change builds
   on it, dated one second after it; one that would be more than 10 minutes past the relays'
   time waits until it isn't.
7. **Your phone signs it:** the request and answer must each fit in 60,000 bytes (NIP-44 carries
   65,535; the rest is room for what a signer adds): about 770 people, about 580 if every entry
   carries a relay hint, fewer with petnames. Whether that fits in practice also depends on your
   signer's relays, which may take less. What comes back must be exactly that list, from you, or
   it is not sent. It needs no "Allow posting": the question in step 4, and your phone's own
   prompt, are the consent, each time.
8. **Reads again, keeps it, then sends:** it reads once more (a newer list, a newer relay list,
   or a relay gone, and nothing is sent; every relay must answer in full again, as in step 1),
   checks the relays' time again (step 6), makes the signed list K (see above), and sends it to
   the configured relays and the relays you write to, **only those that answered both questions
   (relay list and follow list) in full in that last read**, at the very address read, each send
   checking first that the same
   account is still signed in, and G. Then:
   - **A relay said OK** (or "duplicate:", it has it already)**:** done (confirmed); the button
     and the From people you follow row show it, as do other windows. A change a relay has sent
     back (confirmed) is never undone, whatever the sending says after.
   - **Every relay refused it (OK false), or it never reached one:** "Every relay refused your
     change" or "No relay could be reached", and K goes back to what it was, so it can be tried
     again with a fresh signature. K goes back to what it would be without this change, with
     every list seen meanwhile taken in (the newest wins). A change this TV sent before and is
     still unconfirmed is never lost this way: K goes back to it, with anything seen about it
     meanwhile (a relay confirming it, or another app's list crossing it).
   - **Sent, but no relay answered** (or it was stopped after sending): "Your change may not have
     been saved"; it stays K, unconfirmed, so your next change builds on it, and pressing the
     same button again sends it again (no new signature) until a relay has it.
   - **K moved on while it was being sent:** sending stops, and it says so ("check it in another
     app before trying again"): part of it may have gone out.
   - **Storage won't keep how it went** (or the signed list was written but couldn't be read
     back, so it may be K: then it isn't sent): "Your change may not have been saved". This
     window takes K as it should be, and the next change waits until storage keeps it ("This
     TV's storage won't keep what Follow needs"). Asked to send again, and a relay confirmed it
     before you pressed: "Already saved".

**When two changes cross.** If, while a change from this TV is unconfirmed, a list from another
app turns up dated between that change and the list it was made from, either could be the one
you meant, and keeping either would drop the other's change. Follow then refuses ("Your follow
list was changed in another app while a change from this TV was unconfirmed") and changes
nothing until a newer list settles it ("Make any follow change in another app, then try
again"), or a relay is seen to hold this TV's change (then the relays keep it, and the other is
already lost). Nothing is sent from this TV meanwhile, not even the unconfirmed change. The
same holds for a second unconfirmed change on top of a first: a list crossing the first counts,
until a relay is seen to hold the first. At most 8 of this TV's changes can wait unconfirmed in
a row, each of which can be gone back from; a ninth is refused ("Your last few changes haven't
been confirmed by any relay yet") until a relay confirms one.

Sign-out, switching accounts, and signing in as someone else, take the same lock first (the
lock of whoever is active then): in any window, a change under way is told to stop, and the sign-out waits until it has (or has finished sending); a
sign-in that finds someone else signed in by its turn lets that lock go and waits for theirs
(never holding one lock while waiting for another). A sign-out at any point stops the change:
nothing more is sent, and nothing is said about it for the old account, except that a change
already sent may not have been saved. Leaving the player after you confirm doesn't stop it: the
change you confirmed is finished, and how it went is always said. The From people you follow
row shows K. K is kept per person (each account's own, never another's), and stays on this TV
after sign-out (it is your public list; signing in again starts from it). A change worked out
for one account is never sent once another is active: each send checks the stored active
account, and a switch stops the change first.

What this can't protect against (accepted as it is):

- **Every relay counts.** Every relay asked (the configured ones, your signer's, and every one
  your relay lists name) must answer both questions in full. If one is down, slow,
  rate-limiting or wants a log-in to read, Follow names it and changes nothing until it
  answers (or, for one of yours, you take it out of your relay list in another app). That is
  the safe way round, but Follow can refuse more often than you'd expect, and one dead
  configured relay stops it until it is back (or taken out of this TV's config).
- **The clock needs other people.** Follow needs things from three people, dated within 10
  minutes of this TV's clock, from the relays or seen this session. On quiet relays, or with
  this TV's clock more than 10 minutes out, it refuses ("Couldn't check this TV's clock").
- **Relays never asked.** Follow reads only the relays above. A newer list that reached only
  some other relay is not seen: the change is made to the newest list those hold.
- **One relay, two addresses.** Relay addresses are compared in nostr-tools' normal form, so
  `wss://host/tenant/` and `wss://host/tenant` are one relay. A relay that serves *different*
  lists at addresses that differ only so is read and written at one of them.
- **Two windows in the same instant.** If a second window of the app checks a newer list (made
  in another app) in the very moment before this window sends its change, and has not yet
  written it to K, this window can't see it, and sends: the same as two apps changing your list
  in the same few seconds, which no Nostr app can prevent. The other window then sees K move
  under it and says so.
- **Storage that refuses.** If this TV's storage won't keep K or the signed list, nothing is
  sent ("This TV's storage won't keep what Follow needs", or "may not have been saved"); a
  storage that loses what it said it kept can't be caught.
- **Relays that lie.** A relay that withholds your newest list on purpose (while saying it sent
  everything), or other people's notes dated to mislead the clock check, can't be told from an
  honest one. Lists themselves must carry your signature, so a relay can't make one up.

Chat posting and zaps (in a build that has them) need you signed in, and **Allow posting** said
once on the TV (Settings, or the first time): posts on Nostr are public and permanent. Follow
needs no Allow posting (its own question is the consent, step 3 above). That approval belongs to the pairing (switching away and back keeps it): a new
pairing, Pair again too, asks again, and **Sign out** forgets the session, the approval and your key. A dialog
acting for your account (Allow posting, Sign out, a post, a zap) is bound to that pairing and
closes if it changes while it is open. What this TV has stored is the truth, across windows and
after a suspend: approving, signing and signing out read it first (signing reads it again after
the phone answers), and a sign-out is never undone by an older window writing its account back.
A sign-in, sign-out or approval this TV's storage won't take is said plainly as that (not as
"no answer" or "account changed"), never shown as done. Your
phone approves each signature, and what it signs must be exactly what was asked, or it is not
used.

- **Chat:** with the chat open, **Say something** opens the on-screen keyboard (copied from Sofa
  Podcasts; a plugged-in keyboard and paste work too). Your message is cleaned to one plain line
  of at most 280 characters, then shown exactly as it will be posted, with **Post** and
  **Cancel**. Post signs a kind 1311 with the stream's `a` tag on your phone and sends it to the
  configured relays.
- **Zap** (NIP-57), from the player, and only for a host who proved they host the stream
  (NIP-53's host proof, or the announcement's own author). A stream naming a host without the
  proof has no Zap button, only "Can't confirm who's streaming".
  1. When Zap is pressed (never before), the host's Lightning address (`lud16`) is read afresh
     from their profile. The local server
     asks it for its LNURL-pay details: it must say `allowsNostr: true` and give a `nostrPubkey`,
     with an https callback, and metadata naming that address. If not: "This streamer can't
     receive zaps", and nothing else is offered (never a plain payment instead).
  2. Choose 21, 100, 500 or 1,000 sats (or type another amount the address takes), and add a
     comment if you like.
  3. Your phone signs the zap request (kind 9734): the stream's `a` tag, the host's `p` tag, the
     amount in millisats and the relays for the receipt, with your comment as its content. Only
     the configured relays that are plain public addresses (`wss://host[:port]`, no path, query
     or credentials) are named, and the dialog says which: the request goes to the Lightning
     address's server and can end up public in the receipt. A private relay on an ordinary
     public-looking name (`relay.mycompany.com`) can't be told apart from a public one, so it is
     named too (accepted): keep such relays out of `NOSTR_RELAYS` on a TV that zaps.
  4. The server checks it (signed, one stream, one host, the amount chosen, made in the last ten
     minutes) and asks the callback for an invoice with `nostr=` (that zap request, exactly) and
     `amount`. The invoice is checked in full (`shared/bolt11.ts`, from Sofa Podcasts):
     its amount must be exactly the one asked, and its description hash must be the SHA-256 of
     exactly that zap request. Every request is https, redirects included, to public hosts only
     (`server/safe-fetch.ts`).
  5. The invoice is shown as a QR code for your phone's wallet. The TV pays nothing.
  6. **Zapped ⚡** shows only when the receipt (kind 9735) arrives: signed by the address's
     `nostrPubkey`, with exactly this invoice as its `bolt11` (decoded in full, its description
     hash the SHA-256 of the receipt's `description` exactly), and that description our own
     signed zap request (the same id).

  The QR code follows Sofa Podcasts' QR boost rules, simplified: it is made only when this PC's
  clock is set automatically (NTP), and the server refuses an invoice with under 30 seconds left
  or dated in the future. It is timed on the PC's monotonic clock from when it was asked for:
  ten minutes at most (on both clocks), never past what the server worked out. It is hidden at
  once when the two clocks disagree by more than five seconds, on Back and on Home. **Hide
  code** hides it. When it goes, the TV says only "Code hidden. If you haven't paid it, check
  your phone before making a new code."
- **Zaps in chat:** shown as "⚡ 100 sats from Ben" (and the comment), only from receipts signed
  by the key the host's Lightning address names, whose invoice decodes in full and was made for
  exactly the zap request inside. That key is known only once Zap has been pressed for the host
  (the chat never asks the host's address itself), so zaps show in chat from then on.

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
`npm run check` runs svelte-check, the tests (vitest), the build, and the scan of the built page
(`scripts/check-build.ts`): run it before every commit.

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

Back is one step each press, however it arrives: the top dialog closes, else the top screen, and
on Home Sofa is asked for its home screen. Screens and dialogs are kept in the app only; the
browser's history holds just a guard entry and one entry above it, to catch the browser's own
Back (Alt+Left, BrowserBack). So it never grows, and two Backs the browser delivers as one are
one Back. A browser Back already on its way when the player leaves by itself (the stream ended,
or was hidden) counts as a Back on Home: it can't be told from one pressed just after.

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
  be read, or its relay list isn't usable (missing, empty, more than 8, or any relay not
  `wss://`), Sofa Live contacts no relay at all and says "Couldn't load settings" with Retry. A
  usable relay list is used even without the config's `version` (that is only shown). The built-in relays are used only when the server says so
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
  fetches nothing. (With zaps unlocked, it also has `GET /api/zap/info` and `POST
  /api/zap/invoice`, the only things it fetches: see Posting and zaps. Locked, those paths are
  unknown to it.)
  - It listens on 127.0.0.1 only.
  - It refuses any Host header but its own, for files as well as the API (no DNS rebinding).
  - The API needs the page's own Origin, if one is sent, plus the `x-sofa-live` header, which
    another site cannot add without a CORS preflight that is never answered. GET only (and the
    zap invoice, POST, JSON, at most 32 KB, when unlocked).
- **No secrets:** none in the repo, and none needed. Signing in keeps, in this app's browser
  storage, for each paired account (at most 4): your public key, a throwaway client key made for
  that pairing (it only identifies the TV to your phone), your signer's public key and relays,
  whether posting is allowed, when it was last the active one, and whether its phone stopped
  answering. The active account is `sofa-live:account` (as it always was: an account signed in
  before there were several is account 1, unchanged); all of them are `sofa-live:accounts`;
  `sofa-live:accounts-rev` counts the changes to them (a number, raised before each; not for
  the Phone not answering mark).
  Also whether this TV has told you follow lists are public, and two Follow records per person: K, the newest
  follow list it knows for you, in full (`sofa-live:follow-known:<key>`, with, while a change of
  this TV's is unconfirmed, the list it was made from and what K was before it), and the newest
  relay list (`sofa-live:relays-known:<key>`). Both stay after you sign out of that account
  (signing out forgets the pairing, never the known follow list, K): they are public data, and
  keep a later sign-in from building on an older list. The locks on changing your list
  and on K are Web Locks, not stored. The
  pairing's one-time secret is dropped. Never a private key of yours.
- **Posting is off in this version:** chat posting and zaps are locked off (see Posting and
  zaps). The one thing this version can sign is your follow list, when you choose Follow or
  Unfollow and confirm it on the TV and the phone.
- **Privacy of Follow:** follow lists on Nostr are public: anyone can see who you follow, and
  when you follow someone from this TV they can see it too. To change it, the TV reads your
  relay list (NIP-65) and your follow list from the configured relays, your signer's relays and
  the relays you write to (only your public key is sent in those questions), and sends the new
  list to the configured relays and the relays you write to (at most 20 of yours, `wss://` on
  a public host only).
- **Family TV:** streams marked for adults are left out. That means a NIP-36 `content-warning`, an
  `nsfw`-style tag (any of the event's tags, not only the few shown), or 🔞 in the title.

## What counts as live

From the kind 30311 events the relays send (looked for from the last 25 hours):

1. **One stream per address:** its author's pubkey plus its `d` tag. The newest validly signed
   event wins, before anything else is checked, so a newer `ended` (or a newer mark for adults)
   replaces an older `live`. That newest one is kept from read to read until it is too old to be
   live, even through reads that leave the address out (one relay finishing is enough to call a
   read complete), so a later read that brings only an older copy (a relay behind the others)
   can't bring the stream back while the newer one is kept. It goes once it is too old to be live
   (and any older copy is too old by then too), or past the 2,000-address limit below, after
   which an older copy could show again. One dated more than 5 minutes ahead is never kept, so it can't
   stand over correctly dated ones (a broadcaster's clock, corrected). At most 2,000 addresses
   are kept, each with its newest announcement (a whole address goes, never just its newest):
   past that, the streams on Home now (with this TV's Hide adult streams setting) stay first,
   then the rest by their newest announcement, newest first. So a new announcement for an
   address (an `ended`, say) is never dropped for older ones. A forged
   or damaged copy with the same id can't hide the real one (each copy is checked). Two
   addresses that give the same playlist are two streams, each with its own host and chat.
2. **`status` is `live`.**
3. **Fresh:**
   - updated (`created_at`) in the last 2 hours; or
   - a long-running 24/7 stream (its `starts` at least 12 hours before that announcement was
     made: the announcement's own dates, not the clock moving on) that has been updated in the
     last 24 hours.

   So each announcement counts for one unbroken stretch: a stream that has aged out stays out
   until a new announcement comes.

   Never dated more than 5 minutes in the future.
4. **Playable:** a `streaming` tag that is an https `.m3u8` URL passing the checks above. The first such tag is used;
   `moq://` and other kinds are skipped.
5. **Not marked for adults.**

**The host** is the `p` tag with the Host role (any case), because services such as zap.stream
sign events with their own key, but only with NIP-53's proof (their signature over the stream's
address): anyone can name anyone. Without the proof, the named person is never shown, nor
counts as "someone you follow", and nobody is shown as the host: its tile (in every row, Radio
included) and the player say "Announced by" the event's author (who signed it) instead. Hosts' names and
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

## Known limitations

- **Two windows writing at the same moment.** What this TV has stored is the truth, but browser
  storage has no transactions. If a second window of the app signs out in the instant between
  this window's last read and its write of an approval, or signs in between this window's
  pairing check and its sign-out, the later write wins. Likewise the list of accounts: two
  windows changing it in the same instant (signing out of an account that isn't active, or
  marking a phone not answering) keep the later write. Signing in, switching and signing out of
  the active account are taken in turn (the active account's lock). The TV runs one window, so
  this is accepted.
- **A stream the relays stop sending** stays on Home until it ages out (2 hours, or 24 for a
  long-running one), unless a newer announcement ends it.

## Not yet

- **Reactions.** Chat posting and zaps are built but locked off (see Posting and zaps).
- **Dictation for chat** (Sofa's voice input, as Sofa Podcasts' search has): it needs Sofa to
  know this app's id, a change to Sofa itself.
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
| `server/zaps.ts`, `server/payments/`, `safe-fetch.ts` | Zaps (unlocked builds only): LNURL-pay, the zap request and invoice checks, BOLT 11 decoding, the NTP check, guarded fetches |
| `shared/features.ts` | What this build can post or pay: `CHAT_POSTING` and `ZAPS`, both off |
| `scripts/check-build.ts` | The scan `npm run check` runs on the built page |
| `src/lib/live/streams.ts` | NIP-53 parsing, dedupe, freshness, URL and tag rules, Home's rows |
| `src/lib/live/chat.ts`, `profiles.ts`, `follows.ts` | Live chat (kind 1311), profiles (kind 0), follow lists (kind 3) |
| `src/lib/nostr/reader.ts` | Reading relays within budgets (one-shot and live) |
| `src/lib/nostr/account.ts` | Sign-in (NIP-46 `nostrconnect://`), the kept sessions (the active account and the list of up to 4), signing on the phone, sending, all over bounded pools |
| `src/ui/accounts.ts`, `src/ui/dialogs/AccountMenu.svelte` | The account menu: switch, Add account, Pair again, Sign out of one |
| `src/lib/zaps.ts` | Zap requests and receipts (NIP-57) |
| `src/lib/settings.ts` | The TV's own settings (Hide adult streams) |
| `src/lib/player/live-player.svelte.ts` | hls.js, the https-only loader, plain error messages |
| `src/lib/nav/` | Remote focus and the screen stack (copied from Sofa Podcasts) |
| `src/ui/` | Svelte 5 screens, parts and dialogs |
| `tests/` | vitest: stream rules, tags and URLs, chat, profiles and follows, relay budgets, pairing, the player, the server guards, zaps, the feature locks and build scan, posting and zaps as the unlocked build has them, and the whole app driven by remote keys |

## Contributing and security

See [CONTRIBUTING.md](CONTRIBUTING.md) for how to contribute. This is a public repository, so **never commit secrets or personal details**. To report a vulnerability, see [SECURITY.md](SECURITY.md).

## License

MIT, see [LICENSE](LICENSE).

Stream titles, pictures and names shown in the screenshots belong to their streams' hosts; they are not covered by the MIT licence.
