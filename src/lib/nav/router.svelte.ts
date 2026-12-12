/**
 * Screens and dialogs as a stack, kept in memory only. The remote's Back reaches the app the
 * way Sofa sends it to web apps (Alt+Left or BrowserBack = history back) or as Escape/Backspace;
 * both are one Back here: the top dialog closes, else the top screen, else (on Home) Sofa is
 * asked for its home screen. (Pattern from Sofa Podcasts' router, without its history mirror.)
 *
 * Browser history only catches the browser's own Back: it holds a guard entry and one sentinel
 * above it, and never more. Any Back lands on the guard; the router does one Back in memory and
 * puts the sentinel back. Nothing here waits on history, so there is nothing to race: Backs
 * that arrive together (one popstate) are one Back, and history can't grow past two entries.
 * On Home, Sofa is asked for its home screen by putting "[sofa:home]" at the start of the
 * window title for a moment (Sofa reads the title just after sending Back).
 */
import type { LiveStream, Row } from '../live/streams.ts';

/**
 * A dialog with `pairing` acts for the signed-in account it was opened for (app.pairing: an id,
 * never anything secret). If the account changes while it is open (signed out, or in as someone
 * else), it is closed, and it acts for nobody else.
 */
export type Dialog =
  /** Sign in (or Add account); `again`: Pair again, for that paired account whose phone stopped answering. */
  | { kind: 'pair'; again?: string }
  | { kind: 'account' }
  | { kind: 'confirm'; title: string; body: string; confirmLabel: string; dismissLabel?: string; danger?: boolean; onConfirm: () => void; pairing?: string | null }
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
const SENTINEL = 'sofa-live:sentinel';

export class Router {
  stack = $state<Entry[]>([{ screen: { name: 'home' } }]);
  dialogs = $state<OpenDialog[]>([]);
  current = $derived(this.stack[this.stack.length - 1]!);
  /** The focus key to restore after the last navigation (consumed by the App). */
  restoreKey: string | null = null;
  #baseTitle = 'Sofa Live';
  #titleTimer: ReturnType<typeof setTimeout> | null = null;
  /** This router's mark on its two history entries (another router's are not read). */
  #id = ++routers;

  start(win: Window = window): void {
    win.history.replaceState({ [GUARD]: this.#id }, '');
    win.history.pushState({ [SENTINEL]: this.#id }, '');
    win.addEventListener('popstate', (e) => {
      const state = e.state as Record<string, unknown> | null;
      if (state?.[GUARD] !== this.#id) return;
      // The browser's own Back (or ours): one Back, and the sentinel goes back on top.
      win.history.pushState({ [SENTINEL]: this.#id }, '');
      this.back();
    });
  }

  #remember(): void {
    const active = document.activeElement as HTMLElement | null;
    this.stack[this.stack.length - 1]!.focusKey = active?.dataset?.key ?? null;
  }

  push(screen: Screen): void {
    // Asked twice before it showed (two presses): once is enough.
    if (!this.dialogs.length && sameScreen(this.current.screen, screen)) return;
    this.dialogs = [];
    this.#remember();
    this.stack.push({ screen });
    this.restoreKey = null;
  }

  /** Change the top screen in place (the player moving to the next stream). */
  replace(screen: Screen): void {
    this.stack[this.stack.length - 1] = { ...this.current, screen };
  }

  openDialog(dialog: Dialog): void {
    this.dialogs.push({ dialog, returnFocus: document.activeElement as HTMLElement | null });
  }

  /** Close the dialog at `index` and every one above it; the focus goes back to where it was before it. */
  closeDialogsFrom(index: number, after?: () => void): void {
    if (index < 0 || index >= this.dialogs.length) { after?.(); return; }
    const back = this.dialogs[index]!.returnFocus;
    this.dialogs = this.dialogs.slice(0, index);
    queueMicrotask(() => { if (back?.isConnected) back.focus({ preventScroll: true }); after?.(); });
  }

  /** Close the top dialog (as Back would); `after` runs once it has gone and the focus is back. */
  closeDialog(after?: () => void): void {
    this.closeDialogsFrom(this.dialogs.length - 1, after);
  }

  /** Back: the top dialog, else the top screen; on Home with none, Sofa's home screen. */
  back(): void {
    if (this.dialogs.length) this.closeDialog();
    else if (this.stack.length > 1) this.#popTo(this.stack.length - 1);
    else this.askSofaForHome();
  }

  /** Straight to Home, closing any dialogs. */
  home(): void {
    this.dialogs = [];
    if (this.stack.length > 1) this.#popTo(1);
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
