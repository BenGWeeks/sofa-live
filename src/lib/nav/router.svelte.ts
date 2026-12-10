/**
 * Screens as a stack, mirrored in the browser history, so the remote's Back works the way Sofa
 * sends it to web apps (Alt+Left or BrowserBack = history back) as well as Escape/Backspace.
 * Dialogs sit over the current screen and are history entries too, so Back closes them first.
 * (Trimmed from Sofa Podcasts' router.)
 *
 * The history holds one guard entry below the app. Going back onto it means "Back with nowhere
 * left to go": from the player or Settings we return to Home; on Home we ask Sofa for its home screen by
 * putting "[sofa:home]" at the start of the window title for a moment (Sofa reads the title just
 * after sending Back), and re-arm the guard.
 */
import type { LiveStream, Row } from '../live/streams.ts';

/**
 * A dialog with `pairing` acts for the signed-in account it was opened for (app.pairing: an id,
 * never anything secret). If the account changes while it is open (signed out, or in as someone
 * else), it is closed, and it acts for nobody else.
 */
export type Dialog =
  | { kind: 'pair' }
  | { kind: 'account' }
  | { kind: 'confirm'; title: string; body: string; confirmLabel: string; danger?: boolean; onConfirm: () => void; pairing?: string | null }
  | { kind: 'keyboard'; title: string; value?: string; submitLabel?: string; hint?: string; onSubmit: (value: string) => void; pairing?: string | null }
  /** The exact chat message, before it is posted (CHAT_POSTING). */
  | { kind: 'post'; address: string; text: string; pairing: string | null }
  /** Zap a stream's host (ZAPS). */
  | { kind: 'zap'; stream: LiveStream; pairing?: string | null };

interface OpenDialog {
  dialog: Dialog;
  returnFocus: HTMLElement | null;
}

export type Screen =
  | { name: 'home' }
  /** Relays, account and About. */
  | { name: 'settings' }
  /** Playing `key`, opened from Home's row `row` (Up and Down go along that row). */
  | { name: 'player'; row: Row['id']; key: string };

interface Entry {
  screen: Screen;
  /** data-key of the element focused when we left it, to restore on return. */
  focusKey?: string | null;
}

export const HOME_MARKER = '[sofa:home]';

let routers = 0;

const sameScreen = (a: Screen, b: Screen): boolean =>
  a.name === b.name && (a.name !== 'player' || (b.name === 'player' && a.key === b.key && a.row === b.row));
const GUARD = 'sofa-live:guard';

export class Router {
  stack = $state<Entry[]>([{ screen: { name: 'home' } }]);
  dialogs = $state<OpenDialog[]>([]);
  current = $derived(this.stack[this.stack.length - 1]!);
  /** The focus key to restore after the last navigation (consumed by the App). */
  restoreKey: string | null = null;
  #baseTitle = 'Sofa Live';
  #titleTimer: ReturnType<typeof setTimeout> | null = null;
  #afterClose: (() => void) | null = null;
  /**
   * The router's own record of the history entries it made, by index (each entry's state is
   * `{ idx }`; 0 is the guard): what each shows (how many screens, how many dialogs), and whether
   * it is dead (left behind by home(), stepped over). Every popstate is read from this record by
   * the entry it lands on, never as "the one expected next".
   */
  #entries: { screens: number; dialogs: number; dead: boolean }[] = [];
  /** This router's mark on its entries (another router's, an earlier page's, are not read). */
  #id = ++routers;
  /** The entry history is on, as far as the last popstate or push says. */
  #at = 1;
  /** Steps this router asked for that haven't landed yet (the browser's own Back is not counted). */
  #inFlight = 0;
  /** Of those, the ones already on their way when home() ran: they land on dead entries, and come back to Home's. */
  #subsumed = 0;
  /** The entry home() made Home's. */
  #homeAt = 1;
  /** What was asked while a step from before home() is still landing: done once it is back on Home's entry. */
  #waiting: (() => void)[] = [];

  get #settling(): boolean {
    return this.#subsumed > 0;
  }

  /** True, and `action` kept for later, while a step from before home() is still landing. */
  #later(action: () => void): boolean {
    if (!this.#settling) return false;
    this.#waiting.push(action);
    return true;
  }

  #stamp(win: Pick<Window, 'history'>, idx: number, method: 'push' | 'replace' = 'push'): void {
    this.#entries.length = idx;
    this.#entries[idx] = { screens: this.stack.length, dialogs: this.dialogs.length, dead: false };
    this.#at = idx;
    win.history[method === 'push' ? 'pushState' : 'replaceState']({ idx, router: this.#id }, '');
  }

  #step(delta: number): void {
    this.#inFlight++;
    history.go(delta);
  }

  start(win: Window = window): void {
    win.history.replaceState({ [GUARD]: this.#id }, '');
    this.#entries = [{ screens: 0, dialogs: 0, dead: false }];
    this.#stamp(win, 1);
    win.addEventListener('popstate', (e) => this.#onPop(e.state as Record<string, unknown> | null, win));
  }

  #remember(): void {
    const active = document.activeElement as HTMLElement | null;
    this.stack[this.stack.length - 1]!.focusKey = active?.dataset?.key ?? null;
  }

  push(screen: Screen): void {
    if (this.#later(() => this.push(screen))) return;
    // Asked twice before it showed (two presses while home() stepped back): once is enough.
    if (!this.dialogs.length && sameScreen(this.current.screen, screen)) return;
    this.dialogs = [];
    this.#remember();
    this.stack.push({ screen });
    this.restoreKey = null;
    this.#stamp(window, this.#at + 1);
  }

  /** Change the top screen in place (the player moving to the next stream): no new history entry. */
  replace(screen: Screen): void {
    if (this.#later(() => this.replace(screen))) return;
    this.stack[this.stack.length - 1] = { ...this.current, screen };
  }

  openDialog(dialog: Dialog): void {
    if (this.#later(() => this.openDialog(dialog))) return;
    this.dialogs.push({ dialog, returnFocus: document.activeElement as HTMLElement | null });
    this.#stamp(window, this.#at + 1);
  }

  /** Close the dialog at `index` and every one above it. */
  closeDialogsFrom(index: number): void {
    const n = this.dialogs.length - index;
    if (n > 0) this.#step(-n);
  }

  /** Close the top dialog (as Back would); `after` runs once it has gone and the focus is back. */
  closeDialog(after?: () => void): void {
    if (!this.dialogs.length) { after?.(); return; }
    this.#afterClose = after ?? null;
    this.#step(-1);
  }

  back(): void {
    if (this.#later(() => this.back())) return;
    this.#step(-1);
  }

  /**
   * Straight to Home, closing any dialogs, with no step through history to race with: the entry
   * history is on becomes Home's, and every other one is dead. Back from it lands on dead
   * entries, which are stepped over (see #onPop) to the guard: Sofa's home screen, in one Back.
   */
  home(): void {
    this.#afterClose = null;
    this.dialogs = [];
    if (this.stack.length > 1) this.#popTo(1);
    this.#entries.forEach((e, i) => { if (i > 0) e.dead = true; });
    this.#entries[this.#at] = { screens: 1, dialogs: 0, dead: false };
    this.#homeAt = this.#at;
    // A step already on its way (a dialog's Back) will land on a dead entry: it comes back here.
    this.#subsumed = this.#inFlight;
    history.replaceState({ idx: this.#at, router: this.#id }, '');
  }

  #onPop(state: Record<string, unknown> | null, win: Window): void {
    if (state?.[GUARD] !== this.#id && state?.router !== this.#id) return;
    const subsumed = this.#subsumed > 0;
    if (subsumed) this.#subsumed--;
    if (this.#inFlight > 0) this.#inFlight--;
    if (state[GUARD] === this.#id) {
      // Back with nowhere left: from another screen to Home, from Home to Sofa's home screen.
      this.#inFlight = 0;
      this.#subsumed = 0;
      const wasHome = this.stack.length === 1;
      this.dialogs = [];
      if (!wasHome) this.#popTo(1);
      this.#stamp(win, 1);
      if (wasHome) this.askSofaForHome();
      this.#settle();
      return;
    }
    const idx = typeof state?.idx === 'number' ? state.idx : 1;
    const entry = this.#entries[idx];
    this.#at = idx;
    if (!entry || entry.dead) {
      // Left behind by home(). A step from before it: back to Home's entry. The viewer's Back
      // (ours, or the browser's own): on toward the guard, unless a step is already on its way.
      if (subsumed) this.#step(this.#homeAt - idx);
      else if (this.#inFlight === 0) this.#step(-1);
      return;
    }
    // Forward, onto dialogs that are gone: back to where we were.
    if (entry.dialogs > this.dialogs.length || entry.screens > this.stack.length) { this.#step(-1); return; }
    if (entry.dialogs < this.dialogs.length) {
      const closing = this.dialogs[entry.dialogs];
      this.dialogs = this.dialogs.slice(0, entry.dialogs);
      if (entry.screens >= this.stack.length) {
        const back = closing?.returnFocus;
        const after = this.#afterClose;
        this.#afterClose = null;
        queueMicrotask(() => { if (back?.isConnected) back.focus({ preventScroll: true }); after?.(); });
      }
    }
    if (entry.screens < this.stack.length) this.#popTo(entry.screens);
    if (this.#inFlight === 0 && this.#subsumed === 0) this.#settle();
  }

  /** On a live entry with nothing on its way: what waited now happens, in order. */
  #settle(): void {
    for (const action of this.#waiting.splice(0)) action();
  }

  #popTo(depth: number): void {
    this.stack = this.stack.slice(0, Math.max(1, depth));
    this.restoreKey = this.current.focusKey ?? null;
  }

  askSofaForHome(): void {
    if (this.#titleTimer) clearTimeout(this.#titleTimer);
    document.title = `${HOME_MARKER} ${this.#baseTitle}`;
    this.#titleTimer = setTimeout(() => {
      this.#titleTimer = null;
      document.title = this.#baseTitle;
    }, 1500);
  }
}
