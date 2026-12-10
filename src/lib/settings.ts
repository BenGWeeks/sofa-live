/**
 * The TV's own settings, kept in this app's browser storage. One for now: "Hide adult streams",
 * on unless it has been switched off here (a missing, unreadable or odd value means on).
 */
export const SETTINGS_KEY = 'sofa-live:settings';

export interface Settings {
  hideAdult: boolean;
}

export const DEFAULT_SETTINGS: Settings = { hideAdult: true };

export function loadSettings(storage: Pick<Storage, 'getItem'>): Settings {
  try {
    const raw = JSON.parse(storage.getItem(SETTINGS_KEY) ?? 'null') as Partial<Settings> | null;
    // Only an explicit false turns the filter off.
    return { hideAdult: raw?.hideAdult !== false };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

/** False if storage refused it (full, or blocked): then the setting is not changed. */
export function saveSettings(storage: Pick<Storage, 'setItem'>, settings: Settings): boolean {
  try { storage.setItem(SETTINGS_KEY, JSON.stringify({ hideAdult: settings.hideAdult })); return true; } catch { return false; }
}
