import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from './atomicFile';

export interface AppPreferences {
  // Hide to the system tray on window close instead of quitting, so background
  // tasks (payment reminders, recurring transactions, backups) keep running.
  minimizeToTray: boolean;
  // Launch OneFinance automatically when the user logs in.
  openAtLogin: boolean;
  // Minutes of inactivity before the app auto-locks the database (0 = never).
  autoLockMinutes: number;
  // Formatting locale + currency for reminder notifications, mirrored from the
  // renderer. Persisted so the startup catch-up formats amounts the same way the
  // UI does before the renderer has reported its locale.
  reminderLocale: string;
  reminderCurrency: string;
}

const DEFAULTS: AppPreferences = {
  minimizeToTray: false,
  openAtLogin: false,
  autoLockMinutes: 0,
  reminderLocale: 'en-US',
  reminderCurrency: 'USD',
};

function getPreferencesPath(): string {
  return path.join(app.getPath('userData'), 'app-preferences.json');
}

export function loadPreferences(): AppPreferences {
  try {
    const raw = fs.readFileSync(getPreferencesPath(), 'utf-8');
    return { ...DEFAULTS, ...JSON.parse(raw) };
  } catch {
    return { ...DEFAULTS };
  }
}

/** Throws if the file can't be written. */
export function savePreferences(preferences: AppPreferences): void {
  writeFileAtomic(getPreferencesPath(), JSON.stringify(preferences, null, 2));
}
