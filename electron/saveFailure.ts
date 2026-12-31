import { BrowserWindow } from 'electron';

export const SETTINGS_NOT_SAVED =
  "Your settings couldn't be saved, so this change may be lost when you close OneFinance. Check that your disk isn't full.";

/** Tells the user that something couldn't be saved, without stopping what the app was doing. */
export function reportSaveFailure(message: string, err?: unknown): void {
  console.error('[Save]', message, err ?? '');
  BrowserWindow.getAllWindows().forEach(w => w.webContents.send('save-failed', message));
}
