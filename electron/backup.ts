import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from './atomicFile';
import {
  getDatabaseVersion,
  getAccounts,
  getAllTransactions,
  getCategories,
  getAccountTypes,
  getLedgerYears,
  getRecurringTransactions,
  getInvestmentHoldings,
  getAllInvestmentTransactions,
  getGlobalInvestmentHistory,
  getInvestmentAdjustments,
  getInvestmentDividends,
  getBudgets,
  getSavingsGoals,
  getCategorizationRules,
  getHiddenSymbols,
  getSessionPassword,
} from './db';
import { wrapExport } from './secureExport';

export type BackupFrequency = 'daily' | 'weekly';

export interface BackupSettings {
  enabled: boolean;
  folder: string | null;
  frequency: BackupFrequency;
  lastBackupDate: string | null;
  hasSeenBackupPrompt: boolean;
}

const DEFAULTS: BackupSettings = {
  enabled: false,
  folder: null,
  frequency: 'daily',
  lastBackupDate: null,
  hasSeenBackupPrompt: false,
};

const AUTO_MAX = 5;

// Kept in memory too: if the date can't be saved, the next check a minute later would
// back up again, and soon every older backup would be rotated out.
let lastBackupThisSession: string | null = null;

function getSettingsPath(): string {
  return path.join(app.getPath('userData'), 'backup-settings.json');
}

export function loadSettings(): BackupSettings {
  try {
    const raw = fs.readFileSync(getSettingsPath(), 'utf-8');
    const parsed = JSON.parse(raw);
    if (!['daily', 'weekly'].includes(parsed.frequency)) parsed.frequency = DEFAULTS.frequency;
    return { ...DEFAULTS, ...parsed };
  } catch {
    return { ...DEFAULTS };
  }
}

/** Throws if the file can't be written. */
export function saveSettings(partial: Partial<BackupSettings>): BackupSettings {
  const merged = { ...loadSettings(), ...partial };
  writeFileAtomic(getSettingsPath(), JSON.stringify(merged, null, 2));
  return merged;
}

function buildFilename(type: 'auto' | 'manual'): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  const hour = String(now.getHours()).padStart(2, '0');
  const minute = String(now.getMinutes()).padStart(2, '0');
  const second = String(now.getSeconds()).padStart(2, '0');
  return `one-finance-${type}-${year}-${month}-${day}_${hour}-${minute}-${second}.json`;
}

function listBackupFiles(folder: string, type: 'auto' | 'manual'): string[] {
  const prefix = `one-finance-${type}-`;
  try {
    return fs.readdirSync(folder)
      .filter(f => f.startsWith(prefix) && f.endsWith('.json'))
      .sort(); // lexicographic = chronological given YYYY-MM-DD_HH-MM format
  } catch {
    return [];
  }
}

function buildExportPayload(): object {
  return {
    databaseVersion: getDatabaseVersion(),
    accounts: getAccounts(),
    transactions: getAllTransactions(),
    categories: getCategories(),
    accountTypes: getAccountTypes(),
    ledgerYears: getLedgerYears(),
    recurringTransactions: getRecurringTransactions(),
    investmentHoldings: getInvestmentHoldings(),
    investmentTransactions: getAllInvestmentTransactions(),
    investmentHistory: getGlobalInvestmentHistory(),
    investmentAdjustments: getInvestmentAdjustments(),
    dividends: getInvestmentDividends(),
    budgets: getBudgets(),
    goals: getSavingsGoals(),
    categorizationRules: getCategorizationRules(),
    hiddenSymbols: getHiddenSymbols(),
  };
}

export function getLatestManualBackup(folder: string): { exists: boolean; filename: string | null } {
  const files = listBackupFiles(folder, 'manual');
  if (files.length === 0) return { exists: false, filename: null };
  return { exists: true, filename: files[files.length - 1] };
}

export function runBackup(type: 'auto' | 'manual', override = false): { success: boolean; error?: string } {
  try {
    const settings = loadSettings();

    if (!settings.folder) {
      return { success: false, error: 'no folder configured' };
    }

    try {
      fs.accessSync(settings.folder, fs.constants.W_OK);
    } catch {
      console.error('[Backup] Folder is missing or not writable:', settings.folder);
      return { success: false, error: 'folder not writable' };
    }

    // Backups are encrypted with the master password; bail before touching any
    // files if the database is somehow locked.
    const password = getSessionPassword();
    if (!password) {
      return { success: false, error: 'database is locked' };
    }

    const filename = buildFilename(type);
    const backupPath = path.join(settings.folder, filename);
    writeFileAtomic(backupPath, wrapExport(JSON.stringify(buildExportPayload()), password));

    // Older backups are deleted only now that the new one is safely written.
    const older = listBackupFiles(settings.folder, type).filter(f => f !== filename);
    let outdated: string[] = [];
    if (type === 'auto') outdated = older.slice(0, Math.max(0, older.length - (AUTO_MAX - 1)));
    else if (override) outdated = older.slice(-1);
    for (const file of outdated) {
      try { fs.unlinkSync(path.join(settings.folder, file)); } catch { /* silent */ }
    }

    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    lastBackupThisSession = today;
    try {
      saveSettings({ lastBackupDate: today });
    } catch (err) {
      console.error('[Backup] Failed to save the last backup date:', err);
    }

    console.log('[Backup] Written:', backupPath);
    return { success: true };
  } catch (err) {
    console.error('[Backup] Unexpected error:', err);
    return { success: false, error: String(err) };
  }
}

export function checkAndRunBackup(): boolean {
  try {
    const settings = loadSettings();

    if (!settings.enabled || !settings.folder) return false;

    const d = new Date();
    const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const last = lastBackupThisSession ?? settings.lastBackupDate;

    // A date in the future means that the clock was wrong back then, so it doesn't count.
    let isDue = false;
    if (!last) {
      isDue = true;
    } else if (settings.frequency === 'daily') {
      isDue = last !== today;
    } else if (settings.frequency === 'weekly') {
      const diffMs = new Date(today).getTime() - new Date(last).getTime();
      isDue = diffMs >= 7 * 24 * 60 * 60 * 1000 || last > today;
    }

    if (!isDue) return false;

    const result = runBackup('auto');
    return result.success;
  } catch (err) {
    console.error('[Backup] Error in checkAndRunBackup:', err);
    return false;
  }
}
