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
  /** Set while home()'s step back through history is on its way; what is asked meanwhile waits for it. */
  #settling = false;
  #waiting: (() => void)[] = [];

  /** True, and `action` kept for later, while home()'s step back is on its way. */
  #later(action: () => void): boolean {
    if (!this.#settling) return false;
    this.#waiting.push(action);
    return true;
  }

  start(win: Window = window): void {
    win.history.replaceState({ [GUARD]: true }, '');
    win.history.pushState({ depth: 1, dialogs: 0 }, '');
    win.addEventListener('popstate', (e) => this.#onPop(e.state as Record<string, unknown> | null, win));
  }

  #remember(): void {
    const active = document.activeElement as HTMLElement | null;
    this.stack[this.stack.length - 1]!.focusKey = active?.dataset?.key ?? null;
  }

  push(screen: Screen): void {
    if (this.#later(() => this.push(screen))) return;
    this.dialogs = [];
    this.#remember();
    this.stack.push({ screen });
    this.restoreKey = null;
    history.pushState({ depth: this.stack.length, dialogs: 0 }, '');
  }

  /** Change the top screen in place (the player moving to the next stream): no new history entry. */
  replace(screen: Screen): void {
    if (this.#later(() => this.replace(screen))) return;
    this.stack[this.stack.length - 1] = { ...this.current, screen };
  }

  openDialog(dialog: Dialog): void {
    if (this.#later(() => this.openDialog(dialog))) return;
    this.dialogs.push({ dialog, returnFocus: document.activeElement as HTMLElement | null });
    history.pushState({ depth: this.stack.length, dialogs: this.dialogs.length }, '');
  }

  /** Close the top dialog (as Back would); `after` runs once it has gone and the focus is back. */
  /** Close the dialog at `index` and every one above it. */
  closeDialogsFrom(index: number): void {
    if (this.#later(() => this.closeDialogsFrom(index))) return;
    const n = this.dialogs.length - index;
    if (n > 0) history.go(-n);
  }

  closeDialog(after?: () => void): void {
    if (this.#later(() => this.closeDialog(after))) return;
    if (!this.dialogs.length) { after?.(); return; }
    this.#afterClose = after ?? null;
    history.back();
  }

  back(): void {
    if (this.#later(() => this.back())) return;
    history.back();
  }

  /**
   * Straight to Home, closing any dialogs, in one step: the screens change now, and history goes
   * back past every entry at once, so no dialog's entry can take the step instead.
   */
  home(): void {
    if (this.#later(() => this.home())) return;
    const steps = this.stack.length - 1 + this.dialogs.length;
    this.#afterClose = null;
    this.dialogs = [];
    if (this.stack.length > 1) this.#popTo(1);
    if (steps > 0) { this.#settling = true; history.go(-steps); }
  }

  #onPop(state: Record<string, unknown> | null, win: Window): void {
    if (this.#settling) {
      // home()'s step back has landed (the screens already show Home): now what waited.
      this.#settling = false;
      if (!state?.[GUARD]) {
        for (const action of this.#waiting.splice(0)) action();
        return;
      }
      this.#waiting = [];
    }
    if (state?.[GUARD]) {
      win.history.pushState({ depth: 1, dialogs: 0 }, '');
      this.dialogs = [];
      if (this.stack.length > 1) this.#popTo(1);
      else this.askSofaForHome();
      return;
    }
    const depth = typeof state?.depth === 'number' ? state.depth : 1;
    const dialogs = typeof state?.dialogs === 'number' ? state.dialogs : 0;
    if (dialogs < this.dialogs.length) {
      const closing = this.dialogs[dialogs];
      this.dialogs = this.dialogs.slice(0, dialogs);
      if (depth >= this.stack.length) {
        const back = closing?.returnFocus;
        const after = this.#afterClose;
        this.#afterClose = null;
        queueMicrotask(() => { if (back?.isConnected) back.focus({ preventScroll: true }); after?.(); });
        return;
      }
    }
    if (depth < this.stack.length) this.#popTo(depth);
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
