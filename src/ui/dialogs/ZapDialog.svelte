<script lang="ts">
  /**
   * Zap the streamer (ZAPS), paid by QR code with the phone's wallet. The host's Lightning address
   * comes from their profile, read afresh; the local server checks it takes zaps (allowsNostr and
   * a nostrPubkey), else "This streamer can't receive zaps" and nothing else is offered. The zap
   * request is signed on the phone, the server gets the invoice and checks it in full, and the
   * QR code is shown. "Zapped" only when the receipt arrives: signed by the address's key, for
   * exactly this invoice.
   *
   * The code's rules are Sofa Podcasts' QR boost rules, simplified: it is timed on this PC's
   * monotonic clock from when it was asked for, for at most ten minutes (on both clocks) and never
   * past what the server worked out; it goes at once when the two clocks disagree (a sleep, or the
   * clock set), on Back and on Home. When it goes, the TV says only "check your phone": the phone
   * may still pay it.
   */
  import { onMount, untrack } from 'svelte';
  import { CANT_ZAP, MAX_ZAP_SATS, ZAP_AMOUNTS, type ZapInfo, type ZapInvoice } from '../../../shared/zaps.ts';
  import { app } from '../../lib/app.svelte.ts';
  import { displayName, newestProfiles } from '../../lib/live/profiles.ts';
  import type { Dialog } from '../../lib/nav/router.svelte.ts';
  import { ApiError, zapApi } from '../../lib/zap-api.ts';
  import { NO_RECEIPT_RELAY, parseZapReceipt, receiptFilters, receiptRelays, UNPROVEN, zapRequestTemplate } from '../../lib/zaps.ts';
  import { whenCanPost } from '../social.ts';
  import QrCode from '../parts/QrCode.svelte';
  import Frame from './Frame.svelte';

  let { dialog }: { dialog: Extract<Dialog, { kind: 'zap' }> } = $props();
  const { stream } = untrack(() => dialog);
  const host = $derived(displayName(stream.host, app.profiles.get(stream.host)));

  const DISPLAY_CAP_MS = 10 * 60_000;
  const CLOCKS_DISAGREE_MS = 5000;
  const HIDDEN = 'Code hidden. If you haven’t paid it, check your phone before making a new code.';
  const TOO_LITTLE = 'That code had too little time left. Make a new one.';

  let step = $state<'checking' | 'unproven' | 'cant' | 'failed' | 'choose' | 'signing' | 'fetching' | 'qr' | 'zapped'>('checking');
  let info = $state.raw<ZapInfo | null>(null);
  let cantWhy = $state('Their Nostr profile has no Lightning address that takes zaps.');
  let amount = $state(100);
  let comment = $state('');
  let invoice = $state.raw<ZapInvoice | null>(null);
  let error = $state('');
  /** A code that was on screen has gone: the phone may still have it. Stays until the dialog closes. */
  let phoneWarning = $state('');
  let showUntil = 0, askedMono = 0, askedWall = 0;
  let now = $state(performance.now());
  let gone = false;
  const abort = new AbortController();
  let stopWatching: (() => void) | null = null;

  const left = $derived(invoice ? Math.max(0, Math.ceil((showUntil - now) / 1000)) : 0);
  const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  const sats = (n: number) => `${n.toLocaleString('en')} ${n === 1 ? 'sat' : 'sats'}`;
  const amounts = $derived(info ? ZAP_AMOUNTS.filter((a) => a >= info!.minSats && a <= info!.maxSats) : ZAP_AMOUNTS);

  /** Where the receipt will be posted (named in the zap request): shown before it is signed. */
  const receiptTo = receiptRelays(app.relays).map((r) => r.slice('wss://'.length));

  async function check() {
    step = 'checking';
    error = '';
    // Only a host who proved they host this stream gets zapped; and not without a public relay for the receipt.
    if (!stream.hostProven) { step = 'unproven'; return; }
    if (!receiptTo.length) { cantWhy = NO_RECEIPT_RELAY; step = 'cant'; return; }
    // The host's Lightning address, from their profile as it is now.
    let lud16 = '';
    try {
      const { events } = await app.reader.query(app.relays, [{ kinds: [0], authors: [stream.host], limit: 4 }], { maxEventsPerRelay: 8, signal: abort.signal });
      lud16 = newestProfiles(events, new Set([stream.host]), app.now(), app.verify).get(stream.host)?.lud16 ?? '';
    } catch { /* no profile: no address */ }
    if (gone) return;
    if (!lud16) { step = 'cant'; return; }
    try {
      info = await zapApi.info(lud16);
      if (gone) return;
      app.zapSigners.set(stream.host, info.nostrPubkey);
      if (!amounts.includes(amount)) amount = amounts[0] ?? info.minSats;
      step = 'choose';
    } catch (e) {
      if (gone) return;
      // Refused (no zaps there): said plainly. Not reached: Try again.
      if (e instanceof ApiError && e.status === 422) step = 'cant';
      else { error = (e as Error).message; step = 'failed'; }
    }
  }

  function otherAmount() {
    app.router.openDialog({
      kind: 'keyboard', title: 'How many sats?', value: '', submitLabel: 'Done',
      hint: info ? `A whole number, ${sats(info.minSats)} to ${sats(info.maxSats)}.` : 'A whole number.',
      onSubmit: (v) => {
        const n = Number(v.trim());
        if (!/^\d{1,7}$/.test(v.trim()) || !info || n < info.minSats || n > Math.min(info.maxSats, MAX_ZAP_SATS)) { app.toast(info ? `Type a number from ${info.minSats} to ${info.maxSats}` : 'Type a number', 'error'); return; }
        amount = n;
        app.router.closeDialog();
      },
    });
  }

  function editComment() {
    app.router.openDialog({
      kind: 'keyboard', title: 'Zap comment', value: comment, submitLabel: 'Done', hint: 'Optional. It shows in the stream’s chat with your zap.',
      onSubmit: (v) => { comment = v.replace(/\s+/g, ' ').trim().slice(0, 140); app.router.closeDialog(); },
    });
  }

  function zap() {
    if (step !== 'choose' || !info) return;
    whenCanPost((pairing) => void make(pairing));
  }

  /** Sign the zap request on the phone, get the invoice, show it. The amount and comment can't change meanwhile. */
  async function make(pairing: string) {
    if (gone || step !== 'choose' || !info) return;
    error = '';
    const asked = { amount, comment, address: info.address };
    step = 'signing';
    try {
      const template = zapRequestTemplate({ address: stream.address, host: stream.host, sats: asked.amount, relays: app.relays, comment: asked.comment, now: app.now() });
      const request = await app.sign(template, pairing, abort.signal);
      if (gone) return;
      step = 'fetching';
      // Timed from when it was asked for, not when the answer came: time on the way only shortens it.
      const askedAt = performance.now(), askedAtWall = Date.now();
      const got = await zapApi.invoice({ address: asked.address, sats: asked.amount, zapRequest: request });
      if (gone) return;
      const at = performance.now();
      if (got.nostrPubkey !== info.nostrPubkey) throw new Error('That code was for someone other than the one shown. Try again.');
      askedMono = askedAt;
      askedWall = askedAtWall;
      showUntil = askedAt + Math.min(got.showForMs, got.expiresInMs, DISPLAY_CAP_MS);
      const leftOnWall = askedAtWall + DISPLAY_CAP_MS - Date.now();
      if (Math.min(showUntil - at, leftOnWall) <= 1000 || clocksDisagree()) throw new Error(TOO_LITTLE);
      now = at;
      invoice = got;
      step = 'qr';
      watch(got, request.id);
    } catch (e) {
      if (gone) return;
      error = (e as Error).message || 'That didn’t work. Try again.';
      step = 'choose';
    }
  }

  /** The receipt for exactly this invoice and our own request, signed by the address's key: then it is zapped. */
  function watch(got: ZapInvoice, requestId: string) {
    stopWatching?.();
    stopWatching = app.reader.subscribe(app.relays, receiptFilters(stream.host, app.now() - 120), {
      onEvent: (event) => {
        const receipt = parseZapReceipt(event, { address: stream.address, host: stream.host, nostrPubkey: got.nostrPubkey, verify: app.verify, invoice: got.invoice, requestId });
        if (!receipt || invoice?.id !== got.id) return;
        invoice = null;
        step = 'zapped';
        stopWatching?.();
        stopWatching = null;
      },
    }, { maxEventsPerRelay: 500, maxChars: 4_000_000 });
  }

  function clocksDisagree(): boolean {
    return Math.abs((Date.now() - askedWall) - (performance.now() - askedMono)) > CLOCKS_DISAGREE_MS;
  }

  /** Time up, Hide code, Back or Home: the code is not shown again. */
  function hideCode() {
    if (!invoice) return;
    invoice = null;
    stopWatching?.();
    stopWatching = null;
    if (step === 'qr') step = 'choose';
    phoneWarning ||= HIDDEN;
  }

  onMount(() => {
    void check();
    // Home on the remote hides the app: the code goes with it.
    const hidden = () => { if (document.visibilityState === 'hidden') { hideCode(); app.router.closeDialog(); } };
    const timeUp = () => {
      now = performance.now();
      if (!invoice) return;
      const capped = now - askedMono >= DISPLAY_CAP_MS || Date.now() - askedWall >= DISPLAY_CAP_MS;
      if (now >= showUntil || capped || clocksDisagree()) hideCode();
    };
    const resumed = () => { if (document.visibilityState !== 'hidden') timeUp(); };
    document.addEventListener('visibilitychange', hidden);
    document.addEventListener('visibilitychange', resumed);
    window.addEventListener('focus', resumed);
    window.addEventListener('pageshow', resumed);
    const timer = setInterval(timeUp, 1000);
    return () => {
      gone = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', hidden);
      document.removeEventListener('visibilitychange', resumed);
      window.removeEventListener('focus', resumed);
      window.removeEventListener('pageshow', resumed);
      abort.abort(new Error('Closed'));
      stopWatching?.();
      invoice = null;
    };
  });
</script>

<Frame title="Zap {host}" wide>
  {#if phoneWarning}<p class="warn" role="status" data-key="zap-phone">{phoneWarning}</p>{/if}
  {#if step === 'checking'}
    <p class="muted" aria-busy="true">Checking whether {host} can receive zaps…</p>
    <div class="row"><button class="btn" data-focusable data-autofocus onclick={() => app.router.closeDialog()}>Cancel</button></div>
  {:else if step === 'unproven'}
    <p data-key="zap-unproven">{UNPROVEN}</p>
    <p class="muted small">The stream names a host who hasn’t confirmed it, so there is no one to zap.</p>
    <div class="row"><button class="btn" data-focusable data-autofocus onclick={() => app.router.closeDialog()}>OK</button></div>
  {:else if step === 'cant'}
    <p data-key="zap-cant">{CANT_ZAP}.</p>
    <p class="muted small">{cantWhy}</p>
    <div class="row"><button class="btn" data-focusable data-autofocus onclick={() => app.router.closeDialog()}>OK</button></div>
  {:else if step === 'failed'}
    <p role="alert">{error}</p>
    <div class="row">
      <button class="btn" data-focusable data-autofocus onclick={check}>Try again</button>
      <button class="btn" data-focusable onclick={() => app.router.closeDialog()}>Cancel</button>
    </div>
  {:else if step === 'choose' || step === 'signing' || step === 'fetching'}
    <div class="amounts" data-focus-row role="group" aria-label="Amount">
      {#each amounts as a (a)}
        <button class="btn amount" class:on={amount === a} aria-pressed={amount === a} data-focusable data-autofocus={amount === a ? '' : undefined} data-key="zap-amt-{a}" disabled={step !== 'choose'} onclick={() => (amount = a)}>{a.toLocaleString('en')}</button>
      {/each}
      <button class="btn amount" class:on={!amounts.includes(amount)} aria-pressed={!amounts.includes(amount)} data-focusable data-key="zap-amt-other" disabled={step !== 'choose'} onclick={otherAmount}>{amounts.includes(amount) ? 'Other' : amount.toLocaleString('en')}</button>
    </div>
    <div class="row" data-focus-row>
      <button class="btn" data-focusable data-key="zap-comment" disabled={step !== 'choose'} onclick={editComment}>{comment ? 'Edit comment' : 'Add a comment'}</button>
      {#if comment}<p class="comment">“{comment}”</p>{/if}
    </div>
    {#if error}<p class="error" role="alert">{error}</p>{/if}
    {#if step === 'signing'}<p role="status">Approve the zap on your phone…</p>{:else if step === 'fetching'}<p role="status" class="muted">Getting the invoice…</p>{/if}
    <div class="row" data-focus-row>
      <button class="btn" data-focusable data-key="zap-send" disabled={step !== 'choose'} onclick={zap}>Zap {sats(amount)}</button>
      <button class="btn" data-focusable onclick={() => app.router.closeDialog()}>Cancel</button>
    </div>
    <p class="muted small">Your phone signs the zap, then shows a code for your Lightning wallet to pay. Zaps are public: the receipt goes to {receiptTo.join(', ')}.</p>
  {:else if step === 'qr' && invoice}
    <div class="pay">
      <QrCode text={`lightning:${invoice.invoice}`.toUpperCase()} />
      <div class="side">
        <p>Zap <b>{host}</b>: <b class="amt">{sats(invoice.sats)}</b></p>
        <p class="muted">Scan it with your phone’s wallet and approve it there.</p>
        <p class="muted small">This screen will say when the zap arrives. The code goes in {clock(left)}.</p>
        <!-- Hiding the code cancels nothing: a phone that scanned it may still pay it. -->
        <button class="btn" data-focusable data-autofocus data-key="zap-hide" onclick={hideCode}>Hide code</button>
      </div>
    </div>
  {:else if step === 'zapped'}
    <p class="zapped" role="status">Zapped ⚡</p>
    <p class="muted">{sats(amount)} to {host}. Thank you!</p>
    <div class="row"><button class="btn" data-focusable data-autofocus onclick={() => app.router.closeDialog()}>Done</button></div>
  {/if}
</Frame>

<style>
  .amounts { display: flex; gap: 1rem; flex-wrap: wrap; }
  .amount { min-width: 9rem; justify-content: center; }
  .amount.on:not(:focus) { background: var(--surface-3); box-shadow: inset 0 0 0 0.2rem var(--fg); }
  .comment { color: var(--muted); overflow-wrap: anywhere; }
  .error { color: var(--danger); }
  .warn { padding: 1rem 1.4rem; border-radius: var(--radius); background: var(--surface-2); }
  .pay { display: grid; grid-template-columns: 34rem 1fr; gap: 3rem; align-items: center; }
  .side { display: grid; gap: 1.2rem; justify-items: start; }
  .amt { font-size: 2.4rem; }
  .zapped { font-size: 3.2rem; font-weight: 900; }
</style>
