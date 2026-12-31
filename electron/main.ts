import { app, BrowserWindow, dialog, ipcMain, Notification, Tray, Menu, powerMonitor, session } from 'electron'
import { fileURLToPath, pathToFileURL } from 'node:url'
import path from 'node:path'
import { initializeDatabase, processRecurringTransactions, processSavingsInterest, getDueReminders, openDatabase, rekeyDatabase, isUnlocked, lockDatabase, hasPlaintextDbWithData, setAsidePlaintextDb, getSessionPassword, DatabaseUnavailableError, WrongPasswordError } from './db'
import { registerIpcHandlers } from './ipc'
import { checkAndRunBackup, loadSettings } from './backup'
import { loadPreferences, savePreferences, AppPreferences } from './preferences'
import { applyOpenAtLogin, refreshLinuxEntry } from './autostart'
import { loadSecurity, readSecurity, saveSecurity, clearSecurity, SecurityConfig } from './security'
import { restrictFiles, restrictNavigation } from './navigation'
import { canRemember, isKeychainSilent, openWithKeychain, sealWithKeychain } from './keychain'
import { matchesVerifier, openWithPassword, passwordExists } from './auth'
import { createVerifier, verifyPassword } from './crypto'
import { computeExpiry, isRememberValid } from './rememberPolicy'
import type { RememberPolicy } from '@/types'
import { wrapExport, readImport, NewerExportError } from './secureExport'
import { writeFileAtomic } from './atomicFile'
import { reportSaveFailure, SETTINGS_NOT_SAVED } from './saveFailure'
import fs from 'fs'


const __dirname = path.dirname(fileURLToPath(import.meta.url));

// The built directory structure
//
// ├─┬─┬ dist
// │ │ └── index.html
// │ │
// │ ├─┬ dist-electron
// │ │ ├── main.js
// │ │ └── preload.mjs
// │
process.env.APP_ROOT = path.join(__dirname, '..');

// 🚧 Use ['ENV_NAME'] avoid vite:define plugin - Vite@2.x
export const VITE_DEV_SERVER_URL = process.env['VITE_DEV_SERVER_URL'];
export const MAIN_DIST = path.join(process.env.APP_ROOT, 'dist-electron');
export const RENDERER_DIST = path.join(process.env.APP_ROOT, 'dist');

process.env.VITE_PUBLIC = VITE_DEV_SERVER_URL ? path.join(process.env.APP_ROOT, 'public') : RENDERER_DIST;

// App icon for the window, tray, and reminder notifications. Tray/Notification
// use nativeImage (raster only — PNG/ICO, not SVG): Windows uses the square win
// icon, macOS and Linux use the square mac icon (the rasterized brand logo).
// Resolves from <root>/assets in dev and inside the asar when packaged (included
// via electron-builder `files`).
const APP_ICON = path.join(
  process.env.APP_ROOT,
  'assets',
  process.platform === 'win32'
    ? 'onefinance_icon_win_light.png'
    : 'onefinance_icon_mac_light.png',
);

let win: BrowserWindow | null;
let tray: Tray | null = null;
// Set to true by the tray "Quit" item so the window's close handler lets the app exit.
let isQuitting = false;
let appPreferences: AppPreferences = { minimizeToTray: false, openAtLogin: false, autoLockMinutes: 0, reminderLocale: 'en-US', reminderCurrency: 'USD' };

function showWindow() {
  if (!win) {
    createWindow();
    return;
  }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function createTray() {
  if (tray) return;
  tray = new Tray(APP_ICON);
  tray.setToolTip('OneFinance');
  const contextMenu = Menu.buildFromTemplate([
    { label: 'Open OneFinance', click: () => showWindow() },
    { type: 'separator' },
    {
      label: 'Quit',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);
  tray.setContextMenu(contextMenu);
  tray.on('click', () => showWindow());
}

function createWindow() {
  // Without languages, Chromium doesn't download a word list from Google on Windows and Linux.
  // Turning the spell checker off isn't enough, and this must happen before the window opens.
  session.defaultSession.setSpellCheckerLanguages([]);

  win = new BrowserWindow({
    icon: APP_ICON,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      spellcheck: false,
    },
    width: 1400,
    height: 1000,
    minWidth: 1280,
    minHeight: 720,
  });

  win.maximize();

  // Hide to the system tray instead of quitting when that preference is on.
  win.on('close', (event) => {
    if (!isQuitting && appPreferences.minimizeToTray) {
      event.preventDefault();
      win?.hide();
    }
  });

  // Test active push message to Renderer-process.
  win.webContents.on('did-finish-load', () => {
    win?.webContents.send('main-process-message', (new Date).toLocaleString());
  });

  if (app.isPackaged) win.setMenu(null);
  const appUrl = !app.isPackaged && VITE_DEV_SERVER_URL
    ? VITE_DEV_SERVER_URL
    : pathToFileURL(path.join(RENDERER_DIST, "index.html")).href;
  restrictNavigation(win.webContents, appUrl);
  restrictFiles(win.webContents.session, RENDERER_DIST);
  win.webContents.on('dom-ready', () => {
    windowZoom = null;
    updateZoom();
  });
  win.on('resize', updateZoom);
  win.loadURL(appUrl);
}

// Everything is 10% larger in a large window, such as a maximized one at 2560x1440. From this
// width on, the enlarged page is still 2200px wide, which the widest layouts need.
const LARGE_WINDOW_WIDTH = 2420;
let windowZoom: number | null = null;

function updateZoom() {
  if (!win) return;
  const zoom = win.getContentSize()[0] >= LARGE_WINDOW_WIDTH ? 1.1 : 1;
  // Resizing within the same range keeps a zoom chosen in the macOS menu.
  if (zoom === windowZoom) return;
  windowZoom = zoom;
  win.webContents.setZoomFactor(zoom);
}

// Since Electron 43, file dialogs open in Downloads unless they are given a folder.
let lastFolder: string | null = null;

function dialogFolder(preferBackups = false): string {
  const backups = loadSettings().folder;
  const folders = preferBackups ? [backups, lastFolder] : [lastFolder, backups];
  // A folder that is gone, as on an unplugged drive, confuses the dialog on Windows.
  return folders.find((folder) => folder && fs.existsSync(folder)) ?? app.getPath('documents');
}

ipcMain.handle('save-file', async (_event, {data, defaultName}) => {
  const { canceled, filePath } = await dialog.showSaveDialog({
    title: 'Save File',
    defaultPath: path.join(dialogFolder(), defaultName ?? "data.json"),
    filters:[
      {name: 'JSON Files', extensions: ['json']},
      {name: 'All Files', extensions:['*']}
    ]
  })

  if (canceled || !filePath){
    return{success:false}
  }
  lastFolder = path.dirname(filePath);

  // Exports are encrypted with the master password so the JSON file isn't a
  // plaintext hole around the encrypted database.
  const password = getSessionPassword();
  if (!password) {
    return { success: false }
  }

  try {
    writeFileAtomic(filePath, wrapExport(data, password))
  } catch (err) {
    reportSaveFailure("The export couldn't be saved. Check that the folder is writable and the disk isn't full, then try again.", err)
    return { success: false }
  }

  return { success: true, path: filePath}
  }
);

ipcMain.handle('backup:selectFolder', async () => {
  const { canceled, filePaths } = await dialog.showOpenDialog({
    title: 'Select Backup Folder',
    defaultPath: dialogFolder(true),
    properties: ['openDirectory', 'createDirectory'],
  });

  if (canceled || filePaths.length === 0) {
    return { canceled: true };
  }

  return { folder: filePaths[0] };
});

ipcMain.handle('import-file', async() => {
  const { canceled, filePaths } = await dialog.showOpenDialog({
    title: "Import Data",
    defaultPath: dialogFolder(),
    properties: ['openFile'],
    filters: [
      { name: 'JSON Files', extensions: ['json']},
      { name: 'All Files', extensions: ['*']}
    ]
  })

  if (canceled || filePaths.length === 0){
    return {success: false}
  }

  const filePath = filePaths[0]
  lastFolder = path.dirname(filePath)
  const contents = fs.readFileSync(filePath, 'utf-8')

  const password = getSessionPassword();
  if (!password) {
    return { success: false, error: 'The database is locked.' }
  }

  try {
    // Decrypts an encrypted OneFinance export; legacy plaintext exports pass through.
    const data = readImport(contents, password)
    return { success: true, path: filePath, data }
  } catch (err) {
    return {
      success: false,
      error: err instanceof NewerExportError
        ? err.message
        : 'Could not read this file. It may be encrypted with a different master password, or it is not a valid OneFinance export.',
    }
  }

});

// Re-encrypts selected backup/export files from the old password to a new one.
// Used by the change-password flow so backups made with the old password stay
// usable after the master password changes.
ipcMain.handle('backups:reencrypt', async (_event, oldPassword: string, newPassword: string) => {
  const { canceled, filePaths } = await dialog.showOpenDialog({
    title: 'Select backups to re-encrypt with your new password',
    defaultPath: dialogFolder(true),
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: 'JSON Files', extensions: ['json'] },
      { name: 'All Files', extensions: ['*'] },
    ],
  });

  if (canceled || filePaths.length === 0) {
    return { canceled: true, updated: 0, failed: 0, failures: [] };
  }

  let updated = 0;
  const failures: string[] = [];
  for (const fp of filePaths) {
    try {
      // Decrypt with the old password (legacy plaintext passes straight through),
      // then re-encrypt the same data with the new password.
      const data = readImport(fs.readFileSync(fp, 'utf-8'), oldPassword);
      writeFileAtomic(fp, wrapExport(JSON.stringify(data), newPassword));
      updated++;
    } catch {
      failures.push(path.basename(fp));
    }
  }

  return { canceled: false, updated, failed: failures.length, failures };
});

app.on('before-quit', () => {
  isQuitting = true;
});

// Quit when all windows are closed, except on macOS. There, it's common
// for applications and their menu bar to stay active until the user quits
// explicitly with Cmd + Q. When "keep running in tray" is on, the window
// hides rather than closes, so this won't fire — but guard anyway.
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' && !appPreferences.minimizeToTray) {
    app.quit();
    win = null;
  }
});

// Keeps the change for this session even if it can't be saved.
function updatePreferences(partial: Partial<AppPreferences>): void {
  appPreferences = { ...appPreferences, ...partial };
  try {
    savePreferences(appPreferences);
  } catch (err) {
    reportSaveFailure(SETTINGS_NOT_SAVED, err);
  }
}

ipcMain.handle('prefs:get', () => appPreferences);

ipcMain.handle('prefs:set', (_event, partial: Partial<AppPreferences>) => {
  updatePreferences(partial);
  if (partial.openAtLogin !== undefined) {
    applyOpenAtLogin(partial.openAtLogin);
  }
  return appPreferences;
});

// Explicit full quit — bypasses the close-to-tray handler (used e.g. after
// deleting the database, where the app must actually exit, not hide to tray).
ipcMain.handle('app:quit', () => {
  isQuitting = true;
  app.quit();
});

app.on('activate', () => {
  // On OS X it's common to re-create a window in the app when the
  // dock icon is clicked and there are no other windows open.
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
});

const isDev = !app.isPackaged;

if (isDev) {
  // Use a different userData path for development to prevent database conflicts
  const devUserDataPath = path.join(app.getPath('appData'), 'one-finance-dev');
  app.setPath('userData', devUserDataPath);
  console.log(`[Main] Running in dev mode. UserData: ${devUserDataPath}`);
}

// Region/currency mirrored from the renderer so notifications match the user's
// locale (the renderer owns these settings; the main process can't read them).
// Defaults keep cold-start notifications sensible before the renderer reports in.
ipcMain.handle('reminders:setLocale', (_event, locale: string, currency: string) => {
  // Persist so the next launch's startup catch-up formats amounts the same way
  // (before the renderer has reported in), keeping notifications consistent.
  updatePreferences({
    reminderLocale: locale || appPreferences.reminderLocale,
    reminderCurrency: currency || appPreferences.reminderCurrency,
  });
});

function formatReminderAmount(amount: number): string {
  try {
    return new Intl.NumberFormat(appPreferences.reminderLocale, {
      style: 'currency',
      currency: appPreferences.reminderCurrency,
      currencyDisplay: 'narrowSymbol',
    }).format(amount);
  } catch {
    return String(amount);
  }
}

function formatLongDate(dateStr: string): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
}

// Whole-day difference between today and an ISO date. Uses UTC date-only values
// so DST transitions (23/25-hour local days) don't cause off-by-one phrases.
function daysUntil(dateStr: string): number {
  const [y, m, d] = dateStr.split('-').map(Number);
  const target = Date.UTC(y, m - 1, d);
  const now = new Date();
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((target - today) / (24 * 60 * 60 * 1000));
}

function formatDuePhrase(dateStr: string): string {
  const n = daysUntil(dateStr);
  if (n < 0) return `${-n} day${-n === 1 ? '' : 's'} overdue`;
  if (n === 0) return 'due today';
  if (n === 1) return 'due tomorrow';
  if (n === 7) return 'due in a week';
  if (n === 14) return 'due in 2 weeks';
  return `due in ${n} days`;
}

interface PriceAlertPayload {
  symbol: string;
  timeframe: 'daily' | 'weekly' | 'monthly';
  pct: number;
  fromPrice: number;
  toPrice: number;
}

const TIMEFRAME_LABEL: Record<PriceAlertPayload['timeframe'], string> = {
  daily: 'past day',
  weekly: 'past week',
  monthly: 'past month',
};

// Kept here until they are done, or a click does nothing once the object is cleaned up.
const openNotifications = new Set<Notification>();

// Clicking the notification opens the window at the matching view.
function showNotification(title: string, body: string, navigateChannel: string) {
  const notification = new Notification({ title, body, icon: APP_ICON });
  openNotifications.add(notification);
  const done = () => openNotifications.delete(notification);
  notification.on('close', done);
  notification.on('click', () => {
    done();
    if (win) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
      win.webContents.send(navigateChannel);
    }
  });
  // macOS refuses notifications from apps that aren't code-signed.
  notification.on('failed', (_event, error) => {
    done();
    console.error('[Notifications] Not shown:', error);
  });
  notification.show();
}

// Shows a native notification per investment price-change alert. The renderer
// (refreshInvestmentPrices) computes crossings and hands them off here so the
// notification + click-to-navigate stays consistent with payment reminders.
ipcMain.handle('notifications:showPriceAlerts', (_event, alerts: PriceAlertPayload[]) => {
  if (!Array.isArray(alerts) || alerts.length === 0) return;

  for (const a of alerts) {
    const arrow = a.pct >= 0 ? '▲' : '▼';
    const verb = a.pct >= 0 ? 'Rose' : 'Fell';
    showNotification(
      `${a.symbol} ${arrow} ${Math.abs(a.pct).toFixed(1)}% (${TIMEFRAME_LABEL[a.timeframe]})`,
      `${verb} from ${formatReminderAmount(a.fromPrice)} to ${formatReminderAmount(a.toPrice)}`,
      'navigate-investments',
    );
  }
});

// Fires native desktop notifications for any payment reminders that are due.
// Runs before processRecurringTransactions so a "0 days before" (due-date)
// reminder fires before the same heartbeat advances nextRunDate.
function runReminderCheck() {
  const due = getDueReminders();
  if (due.length === 0) return;

  for (const rec of due) {
    showNotification(
      `Upcoming payment: ${rec.title}`,
      `${formatReminderAmount(rec.amount)} ${formatDuePhrase(rec.nextRunDate)} on ${formatLongDate(rec.nextRunDate)}`,
      'navigate-reminders',
    );
  }

  BrowserWindow.getAllWindows().forEach(w => w.webContents.send('reminder-notified'));
}

// Background task to check for due recurring transactions, savings interest, and automated backups
function startRecurringTransactionsTask() {
  // Check every 1 minute
  setInterval(() => {
    // Skip all DB-backed work while the session is locked (getDb() would throw).
    if (!isUnlocked()) return;
    runReminderCheck();
    if (processRecurringTransactions()) {
      BrowserWindow.getAllWindows().forEach(w => w.webContents.send('recurring-processed'));
    }
    if (processSavingsInterest()) {
      BrowserWindow.getAllWindows().forEach(w => w.webContents.send('savings-interest-processed'));
    }
    if (checkAndRunBackup()) {
      BrowserWindow.getAllWindows().forEach(w => w.webContents.send('silent-backup-complete'));
    }
  }, 60 * 1000);
}

// Re-lock the database when the OS suspends or the screen locks, so an unlocked
// session isn't left exposed while the user is away. The renderer is told via
// 'app-locked' to show the master-password gate. NOTE: 'lock-screen' is
// macOS/Windows only — on Linux a plain screen-lock fires no Electron event, so
// there it relies on 'suspend' (sleep) plus the renderer's idle auto-lock.
function registerPowerMonitorLock() {
  const lockIfUnlocked = () => { if (isUnlocked()) lockFromMain(); };
  powerMonitor.on('suspend', lockIfUnlocked);
  powerMonitor.on('lock-screen', lockIfUnlocked);
}

function lockFromMain() {
  lockSession();
  BrowserWindow.getAllWindows().forEach(w => w.webContents.send('app-locked'));
}

// Background tasks (the 1-minute heartbeat) must start exactly once, and only
// after the database has been unlocked.
let tasksStarted = false;

// Brings the app to life once the database is open: runs migrations, starts the
// background heartbeat once, and performs the startup catch-up checks.
function startSession(): void {
  try {
    initializeDatabase();
  } catch (err) {
    lockDatabase();
    throw err;
  }

  if (!tasksStarted) {
    startRecurringTransactionsTask();
    tasksStarted = true;
  }

  // Catch-up checks: run now in case anything was missed while the app was closed. The
  // database is open, so a failure here must not look like a failed unlock.
  try {
    runReminderCheck();
  } catch (err) {
    console.error('[Reminders] Startup check failed:', err);
  }
  if (checkAndRunBackup()) {
    BrowserWindow.getAllWindows().forEach(w => w.webContents.send('silent-backup-complete'));
  }
}

// Encrypting for Stay Unlocked waits for the OS keychain. Locking, changing the
// password or picking another policy in the meantime makes an earlier request outdated,
// so it must not be saved: it could bring back a key that a lock just cleared.
let rememberRequest = 0;

// Forget the persisted key but keep the user's standing policy intent (re-armed on
// the next manual unlock). Used on lock and once a window has expired. Returns false
// if the key is still on disk.
function clearRemembered(): boolean {
  try {
    if (readSecurity().rememberedKey !== null) {
      saveSecurity({ rememberedKey: null, rememberExpiry: null });
    }
    return true;
  } catch {
    // Deleting works even on a full disk. The next unlock recreates the file.
    try {
      clearSecurity();
      return true;
    } catch (err) {
      console.error('[Security] Failed to clear the remembered key:', err);
      return false;
    }
  }
}

// Re-lock the session: drop the in-memory passphrase + close the DB, and clear any
// remembered key. Clearing the key means a deliberate lock also defeats launch-time
// auto-unlock — a restart then requires the password even within a still-valid
// 'stay unlocked' window. Re-typing the password on unlock re-arms the window.
function lockSession(): void {
  lockDatabase();
  rememberRequest++;
  if (!clearRemembered()) {
    reportSaveFailure("OneFinance is locked, but Stay Unlocked couldn't be turned off. If you restart the app, it may open without your password.");
  }
}

type Remembered = Pick<SecurityConfig, 'rememberPolicy' | 'rememberedKey' | 'rememberExpiry'>;

// What security.json should hold for a policy: the password encrypted with the OS
// keychain and an absolute expiry, or nothing for 'session'. Becomes 'session' when the
// keychain can't be used, so stored state never claims to remember a password it can't
// protect. If it only didn't answer, the choice is kept for the next unlock, without a key.
// NEVER returns plaintext.
async function rememberedFor(password: string, policy: RememberPolicy): Promise<Remembered> {
  const rememberedKey = policy === 'session' ? null : await sealWithKeychain(password);
  return rememberedKey === null
    ? { rememberPolicy: isKeychainSilent() ? policy : 'session', rememberedKey: null, rememberExpiry: null }
    : { rememberPolicy: policy, rememberedKey, rememberExpiry: computeExpiry(policy) };
}

async function applyRememberPolicy(password: string, policy: RememberPolicy): Promise<void> {
  const request = ++rememberRequest;
  const remembered = await rememberedFor(password, policy);
  if (request !== rememberRequest || !isUnlocked()) return;
  saveSecurity(remembered);
}

// The database is already open, so unlocking doesn't wait for this, and a failure here
// must not look like a failed unlock.
async function rememberAfterUnlock(password: string, policy: RememberPolicy, newVerifier: boolean): Promise<void> {
  try {
    // Saved right away, because a newer request may overtake the rest. Clears the key in
    // the same write, so the file never mixes two passwords.
    if (newVerifier) {
      saveSecurity({ verifier: createVerifier(password), rememberedKey: null, rememberExpiry: null });
    }
    await applyRememberPolicy(password, policy);
  } catch (err) {
    reportSaveFailure("OneFinance is unlocked, but your security settings couldn't be saved. Stay Unlocked may not work until this is fixed. Check that your disk isn't full.", err);
  }
}

const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

ipcMain.handle('auth:getStatus', async () => {
  const remember = await canRemember();
  return {
    hasMasterPassword: passwordExists(),
    isUnlocked: isUnlocked(),
    rememberPolicy: loadSecurity().rememberPolicy,
    canRemember: remember,
  };
});

// Launch-time auto-unlock: if a still-valid remembered key exists, decrypt it and
// open the database without prompting. Any failure (no key, expired, keychain
// unavailable, blob from another OS user, password changed elsewhere) falls back
// to the manual unlock screen — it must never throw at the gate.
ipcMain.handle('auth:tryAutoUnlock', async () => {
  const { verifier, rememberedKey, rememberExpiry } = loadSecurity();
  if (!verifier || !rememberedKey) {
    return { success: false };
  }
  if (!isRememberValid(rememberExpiry)) {
    clearRemembered();
    return { success: false };
  }
  if (!(await canRemember())) {
    return { success: false };
  }
  try {
    const password = await openWithKeychain(rememberedKey);
    // The keychain may have waited for the user, so check that the key still counts.
    const current = loadSecurity();
    if (current.rememberedKey !== rememberedKey || !isRememberValid(current.rememberExpiry)) {
      return { success: false };
    }
    // Defense in depth: never feed an untrusted blob straight into the DB key.
    if (!verifyPassword(verifier, password)) throw new WrongPasswordError();
    openDatabase(password);
  } catch (err) {
    // The key is still good if only the data file couldn't be opened, as on a full disk.
    if (!(err instanceof DatabaseUnavailableError)) clearRemembered();
    return { success: false };
  }
  try {
    startSession();
    return { success: true };
  } catch (err) {
    console.error('[Auth] Could not start after unlocking automatically:', err);
    return { success: false };
  }
});

ipcMain.handle('auth:create', (_event, password: string, policy: RememberPolicy = 'session') => {
  if (passwordExists()) {
    return { success: false, error: 'A master password already exists. Restart OneFinance to unlock it.' };
  }
  if (!password) {
    return { success: false, error: 'Password cannot be empty.' };
  }
  try {
    // Preserve any pre-existing plaintext database before creating a fresh
    // encrypted one (data is recovered via export/import).
    if (hasPlaintextDbWithData()) {
      setAsidePlaintextDb();
    }
    openDatabase(password);
    startSession();
    void rememberAfterUnlock(password, policy, true);
    return { success: true };
  } catch (err) {
    return { success: false, error: messageOf(err) };
  }
});

ipcMain.handle('auth:unlock', (_event, password: string, policy: RememberPolicy = 'session') => {
  try {
    const result = openWithPassword(password);
    if (result === 'wrong-password') {
      return {
        success: false,
        error: matchesVerifier(password)
          ? "This password no longer opens your data. If you changed it recently, use the new one. Otherwise the data file may be damaged, and you can restore a backup."
          : 'Incorrect master password.',
      };
    }
    startSession();
    void rememberAfterUnlock(password, policy, result === 'opened-verifier-outdated');
    return { success: true };
  } catch (err) {
    return { success: false, error: messageOf(err) };
  }
});

// Change the remember policy from Settings (only reachable while unlocked, so the
// session password is in memory — no need to re-type it to re-arm a new window).
ipcMain.handle('auth:setRememberPolicy', async (_event, policy: RememberPolicy) => {
  const password = getSessionPassword();
  if (!password) {
    return { success: false, error: 'The database is locked.' };
  }
  try {
    await applyRememberPolicy(password, policy);
    return { success: true };
  } catch (err) {
    reportSaveFailure("Stay Unlocked couldn't be changed, so the previous setting still applies. Check that your disk isn't full.", err);
    return { success: false, error: messageOf(err) };
  }
});

ipcMain.handle('auth:changePassword', async (_event, oldPassword: string, newPassword: string) => {
  if (!isUnlocked()) {
    return { success: false, error: 'The database is locked.' };
  }
  if (oldPassword !== getSessionPassword()) {
    return { success: false, error: 'Current password is incorrect.' };
  }
  if (!newPassword) {
    return { success: false, error: 'New password cannot be empty.' };
  }
  // Keep any active remember-window working by encrypting the new password too (resets
  // the window from now). Done first, so nothing waits once the database is changed.
  const request = ++rememberRequest;
  const remembered = await rememberedFor(newPassword, loadSecurity().rememberPolicy);
  if (request !== rememberRequest || oldPassword !== getSessionPassword()) {
    return { success: false, error: 'Your password was not changed, because OneFinance was locked or its settings changed. Try again.' };
  }
  // Checked before touching the database, so a full disk leaves everything as it was.
  try {
    saveSecurity({});
  } catch (err) {
    console.error('[Security] security.json is not writable:', err);
    return { success: false, error: "Your password was not changed, because OneFinance can't save its settings. Check that your disk isn't full." };
  }
  try {
    rekeyDatabase(newPassword);
  } catch (err) {
    console.error('[Security] Password change failed:', err);
    const error = `Your password was not changed. Check that your disk isn't full, then try again. (${messageOf(err)})`;
    if (!isUnlocked()) {
      lockFromMain();
      // Locking closes the password window, and its message with it.
      reportSaveFailure(error);
    }
    return { success: false, error };
  }
  // The database now needs the new password, so this counts as success even if the
  // rest can't be saved: the next unlock repairs security.json.
  try {
    saveSecurity({ verifier: createVerifier(newPassword), ...remembered });
  } catch (err) {
    reportSaveFailure("Your master password was changed and the new one works, but your security settings couldn't be saved. Check that your disk isn't full.", err);
  }
  if (!isUnlocked()) {
    lockFromMain();
    reportSaveFailure("Your master password was changed, but your data file couldn't be opened again. Unlock with the new password.");
  }
  return { success: true };
});

// Manual / idle lock from the renderer: clear the in-memory passphrase and re-lock
// the DB so getDb() throws again. The renderer shows the gate; re-unlock goes
// through auth:unlock (no auto-unlock, so the lock isn't immediately undone).
ipcMain.handle('auth:lock', () => {
  lockSession();
  return { success: true };
});

if (app.isPackaged) {
  const gotTheLock = app.requestSingleInstanceLock()

  if (!gotTheLock) {
    app.quit()
  } else {
    app.on('second-instance', (_event, _commandLine, _workingDirectory) => {
      // Someone tried to run a second instance, we should reveal our window
      // (it may be hidden in the tray).
      showWindow()
    })

    app.whenReady().then(() => {
      // Required for Windows toast notifications to render with the correct app identity
      app.setAppUserModelId(app.getName());

      appPreferences = loadPreferences();
      if (appPreferences.openAtLogin) refreshLinuxEntry();

      // The database stays locked until the renderer collects the master password
      // and calls auth:create / auth:unlock — only then do we open it and start the
      // background tasks (see startSession). Handlers register now; their DB calls
      // throw until unlocked.
      registerIpcHandlers();

      createWindow();
      createTray();
      registerPowerMonitorLock();
    });
  }
} else {
  // Development mode: No single instance lock, just start
  app.whenReady().then(() => {
    app.setAppUserModelId(app.getName());

    appPreferences = loadPreferences();

    // DB stays locked until the renderer unlocks it via auth:create/auth:unlock
    // (see startSession). Handlers register now; their DB calls throw until then.
    registerIpcHandlers();

    createWindow();
    createTray();
    registerPowerMonitorLock();
  });
}
