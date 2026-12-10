/**
 * The keys Sofa's remote sends, by what they mean here.
 * Ctrl, Alt or Meta held: the key belongs to the browser or to Sofa, never to this app. Above all
 * Alt+Left: that is one way the remote's Back arrives, and the browser goes back only if no
 * handler cancels it.
 */
export const withModifier = (e: KeyboardEvent): boolean => e.altKey || e.ctrlKey || e.metaKey;

/** An arrow on its own: the remote's arrows. */
export const isArrow = (e: KeyboardEvent): boolean => e.key.startsWith('Arrow') && !withModifier(e);

/** The browser is about to go back because of this key, unless it is cancelled. */
export const isBrowserBack = (e: KeyboardEvent): boolean => (e.key === 'ArrowLeft' && e.altKey && !e.ctrlKey && !e.metaKey) || e.key === 'BrowserBack';

/** Back, as a keyboard sends it (the app goes back itself). */
export const isKeyboardBack = (e: KeyboardEvent): boolean => !withModifier(e) && (e.key === 'Escape' || e.key === 'Backspace' || e.key === 'GoBack');

/** OK on the remote. */
export const isOk = (e: KeyboardEvent): boolean => !withModifier(e) && (e.key === 'Enter' || e.key === ' ');

/** The remote's Channel buttons. */
export const isChannel = (e: KeyboardEvent): -1 | 1 | 0 => (withModifier(e) ? 0 : e.key === 'PageUp' || e.key === 'ChannelUp' ? -1 : e.key === 'PageDown' || e.key === 'ChannelDown' ? 1 : 0);

/** The remote's Info button (the chat panel). */
export const isInfo = (e: KeyboardEvent): boolean => !withModifier(e) && (e.key === 'Info' || e.key === 'F9');
