import { createRequire } from "node:module";
import path from "node:path";
import fs from "node:fs";
import { app } from "electron";
import { Account, AccountType, Budget, SavingsGoal, CategorizationRule, Category, CreateTransactionInput, LedgerMonth, SearchOptions, Transaction, TransactionWithCategory, MonthlyTrend, DailyTransactionSum, RecurringTransaction, InvestmentHolding, InvestmentTransaction, InvestmentDividend, InvestmentHistory, isProtectedCategoryName, isProtectedAccountTypeName } from "@/types";
import { toIsoDateString } from "@/utils";
import { migrateDatabase } from "./migration";
import { flushToDisk, realFile, replaceFile } from "./atomicFile";

export const databaseVersion = 2.0;

// Use createRequire for native module (better-sqlite3-multiple-ciphers — a
// drop-in better-sqlite3 build with SQLCipher whole-database encryption support).
const require = createRequire(import.meta.url);
const Database = require("better-sqlite3-multiple-ciphers");

// Database file path - stored in user data directory
export const getDbPath = () => path.join(app.getPath("userData"), "one-finance.db");
export const getDbDir = () => app.getPath("userData");

// Database instance — opened only after the master password unlocks it (SQLCipher).
let _db: ReturnType<typeof Database> | null = null;
// Master password for the unlocked session. Kept in memory only (never written to
// disk); used to open the DB, rekey on change-password, and encrypt exports/backups.
let _passphrase: string | null = null;

// PRAGMA key/rekey take a single-quoted string literal and don't support bound
// parameters, so any quote in the password must be doubled before interpolation.
function escapeSqlString(value: string): string {
  return value.replace(/'/g, "''");
}

export class WrongPasswordError extends Error {
  constructor() {
    super("Incorrect master password");
  }
}

/** The file couldn't be opened for a reason that says nothing about the password, such as a full disk. */
export class DatabaseUnavailableError extends Error {
  constructor(cause: unknown) {
    const { code } = cause as { code?: string };
    super(`OneFinance couldn't open your data file. Check that your disk isn't full and that no other program is using the file, then try again. (${code ?? cause})`);
  }
}

function removeDatabaseFile(file: string): void {
  for (const suffix of ["", "-journal", "-wal", "-shm"]) fs.rmSync(file + suffix, { force: true });
}

/** Opens a database file with SQLCipher. Closes it again if the password doesn't fit or it can't be read. */
function openEncrypted(file: string, password: string, fileMustExist: boolean): ReturnType<typeof Database> {
  let handle: ReturnType<typeof Database> | null = null;
  try {
    handle = new Database(file, { fileMustExist });
    handle.pragma("cipher='sqlcipher'");
    handle.pragma(`key='${escapeSqlString(password)}'`);
    // Probe read: with the wrong key SQLCipher cannot read the schema and throws.
    handle.prepare("SELECT count(*) FROM sqlite_master").get();
    return handle;
  } catch (err) {
    try { handle?.close(); } catch { /* the first error matters more */ }
    if ((err as { code?: string }).code === "SQLITE_NOTADB") throw new WrongPasswordError();
    // Not the whole error: SQLite can quote part of a statement, and so of the password.
    console.error("[DB] Could not open the database:", (err as { code?: string }).code);
    throw new DatabaseUnavailableError(err);
  }
}

/**
 * Open and unlock the encrypted database with the given master password. Throws a
 * WrongPasswordError if the password can't decrypt an existing database, and a
 * DatabaseUnavailableError if the file can't be opened for any other reason.
 * For a brand-new database file this initializes the encryption with the password.
 */
export function openDatabase(password: string, fileMustExist = false): void {
  if (_db) return; // already unlocked

  if (!fs.existsSync(getDbDir())) {
    fs.mkdirSync(getDbDir(), { recursive: true });
  }

  const handle = openEncrypted(getDbPath(), password, fileMustExist);
  try {
    handle.pragma("journal_mode = WAL");
    handle.pragma("foreign_keys = ON");
  } catch (err) {
    try { handle.close(); } catch { /* the first error matters more */ }
    throw new DatabaseUnavailableError(err);
  }

  _db = handle;
  _passphrase = password;

  // Left behind if the app stopped in the middle of a password change.
  try {
    removeDatabaseFile(`${realFile(getDbPath())}.rekey`);
  } catch (err) {
    console.error("[DB] Could not remove an unfinished copy:", err);
  }
}

/**
 * Get the open database instance. Throws if still locked — nothing should touch
 * the database before the master password unlocks it.
 */
export function getDb(): ReturnType<typeof Database> {
  if (!_db) {
    throw new Error("Database is locked. Unlock with the master password first.");
  }
  return _db;
}

export function isUnlocked(): boolean {
  return _db !== null;
}

/** The current session's master password, or null when locked. */
export function getSessionPassword(): string | null {
  return _passphrase;
}

/**
 * Close the database connection and reset the instance. Leaves the session
 * passphrase intact (used by flows that delete/replace the database file).
 */
export function closeDb(): void {
  if (_db) {
    try {
      _db.close();
    } catch (e) {
      console.error("[DB] Error closing database:", e);
    }
    _db = null;
  }
}

/** Close the connection and forget the master password (re-locks the app). */
export function lockDatabase(): void {
  closeDb();
  _passphrase = null;
}

/**
 * Change the master password. A rekey rewrites the whole file, and a crash or a full
 * disk halfway leaves a file that no password opens. So it is done on a copy, which only
 * replaces the original once it is complete and opens with the new password.
 *
 * Throws if the password was not changed. Check isUnlocked() after either outcome: the
 * database stays closed if it can't be opened again.
 */
export function rekeyDatabase(newPassword: string): void {
  const database = getDb();
  const oldPassword = _passphrase!;
  const dbPath = realFile(getDbPath());
  const copy = `${dbPath}.rekey`;

  // Leaves everything in the main file. Fails if something else has the database open.
  if (database.pragma("journal_mode = DELETE", { simple: true }) !== "delete") {
    throw new Error("The database is in use.");
  }
  const size = database.pragma("page_count", { simple: true }) * database.pragma("page_size", { simple: true });
  closeDb();

  let password = oldPassword;
  try {
    removeDatabaseFile(copy);
    fs.copyFileSync(dbPath, copy);
    let handle = openEncrypted(copy, oldPassword, true);
    try {
      handle.pragma(`rekey='${escapeSqlString(newPassword)}'`);
    } finally {
      handle.close();
    }

    handle = openEncrypted(copy, newPassword, true);
    try {
      const result = handle.pragma("quick_check", { simple: true });
      if (result !== "ok") throw new Error(`The re-encrypted copy is damaged: ${result}`);
    } finally {
      handle.close();
    }

    const fd = fs.openSync(copy, "r+");
    try {
      flushToDisk(fd);
      // If something else emptied the copy, SQLite took it for a new database and the checks
      // above passed. Compared last, so that nothing slow happens before the swap.
      if (fs.fstatSync(fd).size < size) throw new Error("The re-encrypted copy is incomplete.");
    } finally {
      fs.closeSync(fd);
    }
    replaceFile(copy, dbPath);
    password = newPassword;
  } catch (err) {
    try { removeDatabaseFile(copy); } catch { /* removed at the next unlock */ }
    throw err;
  } finally {
    try {
      openDatabase(password, true);
    } catch (err) {
      console.error("[DB] Could not reopen the database after a password change:", err);
      lockDatabase();
    }
  }
}

/**
 * True if there is a database file that needs a password. Checked without opening it.
 */
export function hasEncryptedDatabase(): boolean {
  const dbPath = getDbPath();
  if (!fs.existsSync(dbPath) || fs.statSync(dbPath).size === 0) return false;
  try {
    const header = Buffer.alloc(16);
    const fd = fs.openSync(dbPath, "r");
    try {
      fs.readSync(fd, header, 0, header.length, 0);
    } finally {
      fs.closeSync(fd);
    }
    return header.toString("latin1") !== "SQLite format 3\0";
  } catch {
    // Unreadable is not the same as missing: never offer to replace it.
    return true;
  }
}

/**
 * True if an existing database file is unencrypted plaintext that already holds
 * app tables — i.e. data that must be set aside before enabling encryption.
 */
export function hasPlaintextDbWithData(): boolean {
  if (!fs.existsSync(getDbPath())) return false;
  let probe: ReturnType<typeof Database> | null = null;
  try {
    probe = new Database(getDbPath()); // opened without a key
    const row = probe.prepare(
      "SELECT count(*) AS count FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"
    ).get() as { count: number };
    return row.count > 0;
  } catch {
    // An encrypted database can't be read without the key — so it isn't plaintext.
    return false;
  } finally {
    try { probe?.close(); } catch { /* ignore */ }
  }
}

/**
 * Preserve an existing plaintext database by renaming it aside (never deleted), so
 * a fresh encrypted database can take its place. Data is recovered via export/import.
 */
export function setAsidePlaintextDb(): void {
  const dbPath = getDbPath();
  if (!fs.existsSync(dbPath)) return;

  // Fold any WAL contents into the main file so the preserved copy is complete.
  try {
    const probe = new Database(dbPath);
    probe.pragma("wal_checkpoint(TRUNCATE)");
    probe.close();
  } catch (e) {
    console.error("[DB] Checkpoint before set-aside failed:", e);
  }

  const base = dbPath.replace(/\.db$/, "");
  let backupPath = base + ".pre-encryption.bak";
  if (fs.existsSync(backupPath)) {
    // Never overwrite an earlier preserved copy.
    backupPath = `${base}.pre-encryption-${Date.now()}.bak`;
  }
  fs.renameSync(dbPath, backupPath);

  for (const suffix of ["-wal", "-shm"]) {
    try { fs.rmSync(dbPath + suffix, { force: true }); } catch { /* ignore */ }
  }
}

// Export db as a getter for backward compatibility
export const db = new Proxy({} as ReturnType<typeof Database>, {
  get(_target, prop) {
    return getDb()[prop];
  },
});

/**
 * Initialize the database schema
 * Creates all tables if they don't exist
 */
export function initializeDatabase(): void {
  let currentDbVersion = databaseVersion;

  try {
    const tableCheck = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='version'").get();
    if (tableCheck) {
      const versionRow = db.prepare("SELECT version FROM version LIMIT 1").get() as { version: number } | undefined;
      currentDbVersion = versionRow?.version || 1.0;
    } else {
      const accountsCheck = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='accounts'").get();
      if (accountsCheck) {
        currentDbVersion = 1.0;
      } else {
        currentDbVersion = databaseVersion;
      }
    }
  } catch (e) {
    console.error("[DB] Error checking version:", e);
    currentDbVersion = 1.0;
  }

  if (currentDbVersion < databaseVersion) {
    migrateDatabase(db, currentDbVersion, databaseVersion);
  }

  // Ensure version table exists for fresh installs or after migrations
  db.exec(`
    CREATE TABLE IF NOT EXISTS version (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      version REAL NOT NULL
    )
  `);
  
  const versionCount = db.prepare("SELECT COUNT(*) as count FROM version").get() as { count: number };
  if (versionCount.count === 0) {
    db.prepare("INSERT INTO version (version) VALUES (?)").run(databaseVersion);
  } else {
    db.prepare("UPDATE version SET version = ?").run(databaseVersion);
  }

  // Ledger Years - Primary key is the year itself
  db.exec(`
    CREATE TABLE IF NOT EXISTS ledger_years (
      year INTEGER PRIMARY KEY
    )
  `);

  // Categories - For organizing transactions
  db.exec(`
    CREATE TABLE IF NOT EXISTS categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      colorCode TEXT NOT NULL DEFAULT '#6366f1',
      icon TEXT NOT NULL DEFAULT 'pi-tag',
      type TEXT NOT NULL DEFAULT 'expense'
    )
  `);
  
  // Account Type
  db.exec(`
    CREATE TABLE IF NOT EXISTS accountType (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      type TEXT NOT NULL,
      classification TEXT NOT NULL DEFAULT 'liquid' CHECK(classification IN ('liquid', 'asset', 'liability', 'investment'))
    )
  `);

  // Accounts
  db.exec(`
    CREATE TABLE IF NOT EXISTS accounts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      accountName TEXT NOT NULL,
      institutionName TEXT,
      startingBalance REAL NOT NULL,
      accountTypeId INTEGER,
      isDefault BOOLEAN NOT NULL,
      interestRate REAL DEFAULT NULL,
      interestCompounding TEXT DEFAULT NULL,
      nextInterestDate TEXT DEFAULT NULL,
      FOREIGN KEY (accountTypeId) REFERENCES accountType(id) ON DELETE SET NULL
    )
  `);

  // Recurring Transactions - Templates for automated cash flows
  db.exec(`
    CREATE TABLE IF NOT EXISTS recurring_transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      amount REAL NOT NULL,
      type TEXT NOT NULL CHECK (type IN ('income', 'expense', 'transfer')),
      categoryId INTEGER,
      accountId INTEGER NOT NULL,
      transferAccountId INTEGER,
      frequency TEXT NOT NULL CHECK (frequency IN ('weekly', 'bi-weekly', 'monthly', 'yearly')),
      startDate TEXT NOT NULL,
      nextRunDate TEXT NOT NULL,
      isActive BOOLEAN NOT NULL DEFAULT 1,
      isExpenseTransfer BOOLEAN DEFAULT 0,
      isIncomeTransfer BOOLEAN DEFAULT 0,
      reminderEnabled BOOLEAN DEFAULT 0,
      reminderDaysBefore INTEGER DEFAULT 1,
      lastNotifiedDate TEXT DEFAULT NULL,
      FOREIGN KEY (categoryId) REFERENCES categories(id) ON DELETE SET NULL,
      FOREIGN KEY (accountId) REFERENCES accounts(id) ON DELETE CASCADE,
      FOREIGN KEY (transferAccountId) REFERENCES accounts(id) ON DELETE CASCADE
    )
  `);

  // Transactions - The main data
  db.exec(`
    CREATE TABLE IF NOT EXISTS transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      amount REAL NOT NULL,
      date TEXT NOT NULL,
      type TEXT NOT NULL CHECK (type IN ('income', 'expense', 'transfer')),
      notes TEXT,
      categoryId INTEGER,
      accountId INTEGER NOT NULL,
      transferAccountId INTEGER,
      recurringId INTEGER,
      isExpenseTransfer BOOLEAN DEFAULT 0,
      isIncomeTransfer BOOLEAN DEFAULT 0,
      FOREIGN KEY (categoryId) REFERENCES categories(id) ON DELETE SET NULL,
      FOREIGN KEY (accountId) REFERENCES accounts(id) ON DELETE CASCADE,
      FOREIGN KEY (transferAccountId) REFERENCES accounts(id) ON DELETE CASCADE,
      FOREIGN KEY (recurringId) REFERENCES recurring_transactions(id) ON DELETE SET NULL
    )
  `);

  // Investment Holdings - Track individual assets within an investment account
  db.exec(`
    CREATE TABLE IF NOT EXISTS investment_holdings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      accountId INTEGER NOT NULL,
      symbol TEXT NOT NULL,
      name TEXT,
      quantity REAL NOT NULL,
      lastPrice REAL,
      lastUpdated TEXT,
      currency TEXT DEFAULT NULL,
      sectorWeightings TEXT,
      alertDailyPct REAL DEFAULT NULL,
      alertWeeklyPct REAL DEFAULT NULL,
      alertMonthlyPct REAL DEFAULT NULL,
      refClose1w REAL DEFAULT NULL,
      refClose1m REAL DEFAULT NULL,
      refDate TEXT DEFAULT NULL,
      alertDailyNotified TEXT DEFAULT NULL,
      alertWeeklyNotified TEXT DEFAULT NULL,
      alertMonthlyNotified TEXT DEFAULT NULL,
      divSyncedThrough TEXT DEFAULT NULL,
      FOREIGN KEY (accountId) REFERENCES accounts(id) ON DELETE CASCADE
    )
  `);

  // Investment Transactions - Track buys and sells
  db.exec(`
    CREATE TABLE IF NOT EXISTS investment_transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      holdingId INTEGER NOT NULL,
      date TEXT NOT NULL,
      type TEXT NOT NULL CHECK (type IN ('buy', 'sell')),
      quantity REAL NOT NULL,
      price REAL NOT NULL,
      fees REAL DEFAULT 0,
      currency TEXT DEFAULT NULL,
      fxRate REAL DEFAULT NULL,
      FOREIGN KEY (holdingId) REFERENCES investment_holdings(id) ON DELETE CASCADE
    )
  `);

  // Investment Dividends - Income received per holding (auto-synced from Yahoo
  // chart() events or entered manually). amount/perShare are native currency;
  // fxRate converts to user currency at the pay date (null = 1, same convention
  // as investment_transactions).
  db.exec(`
    CREATE TABLE IF NOT EXISTS investment_dividends (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      holdingId INTEGER NOT NULL,
      date TEXT NOT NULL,
      amount REAL NOT NULL,
      perShare REAL DEFAULT NULL,
      currency TEXT DEFAULT NULL,
      fxRate REAL DEFAULT NULL,
      source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('auto', 'manual')),
      FOREIGN KEY (holdingId) REFERENCES investment_holdings(id) ON DELETE CASCADE
    )
  `);

  // Investment History - Track total account value over time
  db.exec(`
    CREATE TABLE IF NOT EXISTS investment_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      accountId INTEGER NOT NULL,
      date TEXT NOT NULL,
      totalValue REAL NOT NULL,
      FOREIGN KEY (accountId) REFERENCES accounts(id) ON DELETE CASCADE
    )
  `);

  // App Metadata - small key/value facts about the data itself (e.g. which user
  // currency the stored trade fxRates target)
  db.exec(`
    CREATE TABLE IF NOT EXISTS app_meta (
      key TEXT PRIMARY KEY,
      value TEXT
    )
  `);

  // Investment Cash Adjustments - Private ledger for investment account cash adjustments
  db.exec(`
    CREATE TABLE IF NOT EXISTS investment_adjustments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      accountId INTEGER NOT NULL,
      date TEXT NOT NULL,
      amount REAL NOT NULL,
      type TEXT NOT NULL CHECK (type IN ('income', 'expense')),
      notes TEXT,
      FOREIGN KEY (accountId) REFERENCES accounts(id) ON DELETE CASCADE
    )
  `);

  // Budgets - Monthly spending limit per category
  db.exec(`
    CREATE TABLE IF NOT EXISTS budgets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      categoryId INTEGER NOT NULL UNIQUE,
      amount REAL NOT NULL,
      period TEXT NOT NULL DEFAULT 'monthly',
      FOREIGN KEY (categoryId) REFERENCES categories(id) ON DELETE CASCADE
    )
  `);

  // Savings goals - target amount/date with optional account-linked progress
  db.exec(`
    CREATE TABLE IF NOT EXISTS savings_goals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      targetAmount REAL NOT NULL,
      targetDate TEXT,
      accountId INTEGER,
      currentAmount REAL NOT NULL DEFAULT 0,
      startingAmount REAL NOT NULL DEFAULT 0,
      createdDate TEXT NOT NULL,
      FOREIGN KEY (accountId) REFERENCES accounts(id) ON DELETE SET NULL
    )
  `);

  // Auto-categorization rules - suggest a category from the transaction title
  db.exec(`
    CREATE TABLE IF NOT EXISTS categorization_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      pattern TEXT NOT NULL,
      matchType TEXT NOT NULL DEFAULT 'contains' CHECK (matchType IN ('contains', 'startsWith', 'equals')),
      categoryId INTEGER NOT NULL,
      priority INTEGER NOT NULL DEFAULT 0,
      isActive BOOLEAN NOT NULL DEFAULT 1,
      FOREIGN KEY (categoryId) REFERENCES categories(id) ON DELETE CASCADE
    )
  `);

  // Seed default categories if none exist
  const categoryCount = db
    .prepare("SELECT COUNT(*) as count FROM categories")
    .get() as { count: number };
  if (categoryCount.count === 0) {
    seedDefaultCategories();
  }

  // Seed default account types if none exist
  const accountTypesCount = db
    .prepare("SELECT COUNT(*) as count FROM accountType")
    .get() as { count: number };
  if (accountTypesCount.count === 0) {
    seedDefaultAccountData();
  }

  // Create indexes for better query performance
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_transactions_category ON transactions(categoryId);
    CREATE INDEX IF NOT EXISTS idx_transactions_account ON transactions(accountId);
    CREATE INDEX IF NOT EXISTS idx_transactions_date ON transactions(date);
  `);

  processRecurringTransactions();
  processSavingsInterest();

  console.log(`[DB] Database initialized at: ${getDbPath()}`);
}

/**
 * Calculates the next occurrence date based on frequency
 */
function calculateNextDate(currentDateStr: string, frequency: string): string {
  const parts = currentDateStr.split('-');
  const year = parseInt(parts[0], 10);
  const month = parseInt(parts[1], 10) - 1;
  const day = parseInt(parts[2], 10);
  
  const nextDate = new Date(year, month, day);

  if (frequency === 'weekly') {
    nextDate.setDate(nextDate.getDate() + 7);
  } else if (frequency === 'bi-weekly') {
    nextDate.setDate(nextDate.getDate() + 14);
  } else if (frequency === 'monthly') {
    const targetMonth = nextDate.getMonth() + 1;
    nextDate.setMonth(targetMonth);
    // Handle end-of-month snap (e.g. Jan 31 -> Feb 28)
    if (nextDate.getMonth() !== targetMonth % 12) {
      nextDate.setDate(0);
    }
  } else if (frequency === 'yearly') {
    nextDate.setFullYear(nextDate.getFullYear() + 1);
  }

  return nextDate.getFullYear() + '-' + 
         String(nextDate.getMonth() + 1).padStart(2, '0') + '-' + 
         String(nextDate.getDate()).padStart(2, '0');
}

/**
 * Processes any due recurring transactions and generates transactions
 * @returns boolean - true if any transactions were generated, false otherwise
 */
export function processRecurringTransactions(): boolean {
  try {
    const today = new Date();
    const todayStr = today.getFullYear() + '-' + String(today.getMonth() + 1).padStart(2, '0') + '-' + String(today.getDate()).padStart(2, '0');

    const dueRecurrings = db.prepare(`
      SELECT * FROM recurring_transactions 
      WHERE isActive = 1 AND nextRunDate <= ?
    `).all(todayStr) as RecurringTransaction[];

    if (dueRecurrings.length === 0) return false;

    db.exec('BEGIN TRANSACTION');

    const insertTx = db.prepare(`
      INSERT INTO transactions (title, amount, date, type, categoryId, accountId, transferAccountId, recurringId, isExpenseTransfer, isIncomeTransfer)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const updateRecurring = db.prepare(`
      UPDATE recurring_transactions SET nextRunDate = ? WHERE id = ?
    `);

    for (const rec of dueRecurrings) {
      let currentDateStr = rec.nextRunDate;

      while (currentDateStr <= todayStr) {
        insertTx.run(
          rec.title,
          rec.amount,
          currentDateStr,
          rec.type,
          rec.categoryId,
          rec.accountId,
          rec.transferAccountId,
          rec.id,
          rec.isExpenseTransfer ? 1 : 0,
          rec.isIncomeTransfer ? 1 : 0
        );
        currentDateStr = calculateNextDate(currentDateStr, rec.frequency);
      }

      updateRecurring.run(currentDateStr, rec.id);
    }

    db.exec('COMMIT');
    console.log(`[DB] Processed ${dueRecurrings.length} recurring transactions.`);
    return true;
  } catch (e) {
    if (db.inTransaction) db.exec('ROLLBACK');
    console.error('[DB] Error processing recurring transactions:', e);
    return false;
  }
}

/**
 * Subtracts a number of days from an ISO date string, using local-time
 * construction to avoid UTC off-by-one errors.
 */
function subtractDays(dateStr: string, days: number): string {
  const parts = dateStr.split('-');
  const date = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10));
  date.setDate(date.getDate() - days);
  return date.getFullYear() + '-' +
    String(date.getMonth() + 1).padStart(2, '0') + '-' +
    String(date.getDate()).padStart(2, '0');
}

/**
 * Returns active recurring schedules whose payment reminder is due to fire
 * (today is within the per-schedule lead time before nextRunDate, and we have
 * not already notified for this cycle). Stamps lastNotifiedDate so each cycle
 * notifies at most once; the schedule becomes eligible again once
 * processRecurringTransactions advances nextRunDate to the next cycle.
 */
export function getDueReminders(): RecurringTransaction[] {
  const today = new Date();
  const todayStr = today.getFullYear() + '-' + String(today.getMonth() + 1).padStart(2, '0') + '-' + String(today.getDate()).padStart(2, '0');

  const candidates = db.prepare(`
    SELECT * FROM recurring_transactions
    WHERE isActive = 1 AND reminderEnabled = 1
  `).all() as RecurringTransaction[];

  const due = candidates.filter(rec => {
    const remindDate = subtractDays(rec.nextRunDate, rec.reminderDaysBefore ?? 0);
    return todayStr >= remindDate && rec.lastNotifiedDate !== rec.nextRunDate;
  });

  if (due.length > 0) {
    const stamp = db.prepare("UPDATE recurring_transactions SET lastNotifiedDate = ? WHERE id = ?");
    for (const rec of due) {
      stamp.run(rec.nextRunDate, rec.id);
    }
  }

  return due;
}

function advanceInterestDate(dateStr: string, compounding: string): string {
  const parts = dateStr.split('-');
  const year = parseInt(parts[0], 10);
  const month = parseInt(parts[1], 10) - 1;
  const day = parseInt(parts[2], 10);
  const date = new Date(year, month, day);

  const monthsMap: Record<string, number> = {
    monthly: 1,
    quarterly: 3,
    'semi-annually': 6,
    annually: 12,
  };
  const monthsToAdd = monthsMap[compounding] ?? 1;
  const targetMonth = date.getMonth() + monthsToAdd;
  date.setMonth(targetMonth);
  if (date.getMonth() !== targetMonth % 12) {
    date.setDate(0);
  }

  return date.getFullYear() + '-' +
    String(date.getMonth() + 1).padStart(2, '0') + '-' +
    String(date.getDate()).padStart(2, '0');
}

function periodsPerYear(compounding: string): number {
  if (compounding === 'monthly') return 12;
  if (compounding === 'quarterly') return 4;
  if (compounding === 'semi-annually') return 2;
  if (compounding === 'annually') return 1;
  return 12;
}

/**
 * Processes savings interest for all eligible accounts.
 * Calculates balance as-of each period date so compounding is accurate,
 * and backfills all missed periods (same catch-up pattern as recurring transactions).
 * @returns boolean - true if any interest transactions were created
 */
export function processSavingsInterest(): boolean {
  try {
    const today = new Date();
    const todayStr = today.getFullYear() + '-' + String(today.getMonth() + 1).padStart(2, '0') + '-' + String(today.getDate()).padStart(2, '0');

    const dueAccounts = db.prepare(`
      SELECT * FROM accounts
      WHERE interestRate IS NOT NULL AND interestRate > 0
        AND interestCompounding IS NOT NULL
        AND nextInterestDate IS NOT NULL
        AND nextInterestDate <= ?
    `).all(todayStr) as Account[];

    if (dueAccounts.length === 0) return false;

    const otherCat = db.prepare("SELECT id FROM categories WHERE name = 'Other' LIMIT 1").get() as { id: number } | undefined;
    const interestCategoryId: number | null = otherCat?.id ?? null;

    db.exec('BEGIN TRANSACTION');

    const getBalanceAsOf = db.prepare(`
      SELECT a.startingBalance + COALESCE(SUM(
        CASE
          WHEN t.type = 'income' THEN t.amount
          WHEN t.type = 'expense' THEN -t.amount
          WHEN t.type = 'transfer' AND t.accountId = a.id THEN -t.amount
          WHEN t.type = 'transfer' AND t.transferAccountId = a.id THEN t.amount
          ELSE 0
        END
      ), 0) AS balance
      FROM accounts a
      LEFT JOIN transactions t ON (t.accountId = a.id OR t.transferAccountId = a.id) AND t.date <= ?
      WHERE a.id = ?
    `);

    const insertTx = db.prepare(`
      INSERT INTO transactions (title, amount, date, type, notes, categoryId, accountId, transferAccountId, recurringId, isExpenseTransfer, isIncomeTransfer)
      VALUES ('Interest', ?, ?, 'income', 'Savings interest', ?, ?, NULL, NULL, 0, 0)
    `);

    const updateAccount = db.prepare(`
      UPDATE accounts SET nextInterestDate = ? WHERE id = ?
    `);

    let anyCreated = false;

    for (const account of dueAccounts) {
      let currentDateStr = account.nextInterestDate!;
      const periods = periodsPerYear(account.interestCompounding!);
      const periodRate = account.interestRate! / periods;

      while (currentDateStr <= todayStr) {
        const row = getBalanceAsOf.get(currentDateStr, account.id) as { balance: number };
        const balance = row?.balance ?? 0;

        if (balance > 0) {
          const interest = Math.round(balance * periodRate * 100) / 100;
          if (interest >= 0.01) {
            insertTx.run(interest, currentDateStr, interestCategoryId, account.id);
            anyCreated = true;
          }
        }

        currentDateStr = advanceInterestDate(currentDateStr, account.interestCompounding!);
      }

      updateAccount.run(currentDateStr, account.id);
    }

    db.exec('COMMIT');
    if (anyCreated) console.log('[DB] Processed savings interest.');
    return anyCreated;
  } catch (e) {
    if (db.inTransaction) db.exec('ROLLBACK');
    console.error('[DB] Error processing savings interest:', e);
    return false;
  }
}

/**
 * Seed default categories
 */
function seedDefaultCategories(): void {
  const defaultCategories = [
    { name: "Salary", colorCode: "#22c55e", icon: "pi-wallet", type: "income" },
    { name: "Food & Dining", colorCode: "#f97316", icon: "pi-shopping-cart", type: "expense" },
    { name: "Transportation", colorCode: "#3b82f6", icon: "pi-car", type: "expense" },
    { name: "Entertainment", colorCode: "#a855f7", icon: "pi-ticket", type: "expense" },
    { name: "Shopping", colorCode: "#ec4899", icon: "pi-shopping-bag", type: "expense" },
    { name: "Bills & Utilities", colorCode: "#eab308", icon: "pi-bolt", type: "expense" },
    { name: "Healthcare", colorCode: "#14b8a6", icon: "pi-heart", type: "expense" },
    { name: "Other", colorCode: "#6b7280", icon: "pi-ellipsis-h", type: "both" },
  ];

  const insert = db.prepare(
    "INSERT INTO categories (name, colorCode, icon, type) VALUES (?, ?, ?, ?)"
  );
  for (const cat of defaultCategories) {
    insert.run(cat.name, cat.colorCode, cat.icon, cat.type);
  }
  console.log("[DB] Default categories seeded");
}

function seedDefaultAccountData(): void{
  
  const defaultAccountTypes = [
    {type: "Cash", classification: "liquid"},
    {type: "Chequing", classification: "liquid"},
    {type: "Savings", classification: "liquid"},
    {type: "Credit Card", classification: "liability"},
    {type: "Loan", classification: "liability"},
    {type: "Mortgage", classification: "liability"},
    {type: "Vehicle", classification: "asset"},
    {type: "House", classification: "asset"},
    {type: "Non-Registered", classification: "investment"},
    {type: "Registered", classification: "investment"},
  ];

  const defaultAccounts = [
    {accountName: "OneFinance", institutionName: null, startingBalance: 0, accountTypeId: 0, isDefault: true},
  ];

  const insertAccountType = db.prepare(
    "INSERT INTO accountType (type, classification) VALUES (?, ?)"
  );

  let result = null;
  let savingsId = 0;
  for (const accType of defaultAccountTypes){
    result = insertAccountType.run(accType.type, accType.classification);
    if (accType.type === "Savings") {
      savingsId = Number(result.lastInsertRowid);
    }
  }

  const insertAccount = db.prepare(
    "INSERT INTO accounts (accountName, institutionName, startingBalance, accountTypeId, isDefault) VALUES (?,?,?,?,?)"
  );

  for (const acc of defaultAccounts){
    insertAccount.run(acc.accountName, acc.institutionName, acc.startingBalance, savingsId, Number(acc.isDefault));
  }
  console.log("Account Data Seeded")
}

export function deleteAllDataFromTables(): void{
  const tables = [
    "transactions",
    "recurring_transactions",
    "investment_transactions",
    "investment_dividends",
    "investment_holdings",
    "investment_history",
    "investment_adjustments",
    "budgets",
    "savings_goals",
    "categorization_rules",
    "accounts",
    "accountType",
    "categories",
    "ledger_years"
  ];
  for (const table of tables){
    db.prepare(`DELETE FROM ${table}`).run();
  }
}

// ============================================
// LEDGER YEARS OPERATIONS
// ============================================

export function getLedgerYears(): number[] {
  const rows = db
    .prepare("SELECT year FROM ledger_years ORDER BY year DESC")
    .all() as { year: number }[];
  return rows.map((r) => r.year);
}

export function createLedgerYear(year: number): number {
  const stmt = db.prepare(
    "INSERT OR IGNORE INTO ledger_years (year) VALUES (?)"
  );
  stmt.run(year);
  return year;
}

export function createLedgerYearWithId(year: number, id: number): number {
  const stmt = db.prepare(
    "INSERT OR IGNORE INTO ledger_years (id, year) VALUES (?,?)"
  );
  stmt.run(id, year);
  return year;
}

export function deleteLedgerYear(year: number, deleteTransactions: boolean = false): boolean {
  const database = getDb();

  const deleteOp = database.transaction(() => {
    if (deleteTransactions) {
      // Delete transactions for that year (dates starting with "YYYY-")
      database.prepare("DELETE FROM transactions WHERE date LIKE ?").run(`${year}-%`);
    }
    // Delete the year from ledger_years
    database.prepare("DELETE FROM ledger_years WHERE year = ?").run(year);
  });

  try {
    deleteOp();
    return true;
  } catch (error) {
    console.error("Delete year failed:", error);
    return false;
  }
}

// ============================================
// ACCOUNT OPERATIONS
// ============================================

export function getAccounts(): Account[]{
  return db.prepare("SELECT * FROM accounts ORDER BY accountName").all() as Account[];
}

export function getAccountTypes(): AccountType[]{
  return db.prepare("SELECT * FROM accountType ORDER BY type").all() as AccountType[];
}

export function getAccountById(id: number): Account | undefined{
  return db.prepare("SELECT  * FROM accounts WHERE id = ?").get(id) as Account | undefined;
}

export function getAccountTypeById(id: number): AccountType | undefined{
  return db.prepare("SELECT  * FROM accountType WHERE id = ?").get(id) as AccountType | undefined;
}

export function insertAccount(account: Account): number | null{

  try {
    if (account.isDefault){
      resetDefault();
    }
  
    const insert = db.prepare("INSERT INTO accounts (accountName, institutionName, startingBalance, accountTypeId, isDefault, interestRate, interestCompounding, nextInterestDate) VALUES (?,?,?,?,?,?,?,?)");
    const result = insert.run(account.accountName, account.institutionName, account.startingBalance, account.accountTypeId, Number(account.isDefault), account.interestRate ?? null, account.interestCompounding ?? null, account.nextInterestDate ?? null);

    const newId = Number(result.lastInsertRowid);
    processSavingsInterest();
    return newId;
  } catch {
    return null;
  }
}

export function insertAccountType(accountType: AccountType): number | null {
  try {
    const result = db
      .prepare("INSERT INTO accountType (type, classification) VALUES (?, ?)")
      .run(accountType.type, accountType.classification || 'liquid');

    return Number(result.lastInsertRowid);
  } catch {
    return null;
  }
}

export async function resetDefault(): Promise<void> {
  db.prepare("UPDATE accounts SET isDefault = false WHERE isDefault = true").run();
}

export function editAccount(account: Account): void {

  try{

    const accountInDatabase = getAccountById(account.id);

    if(accountInDatabase === undefined){
      throw new Error("Account being edited not found in database")
    }

    if (account.isDefault){
      resetDefault();
    }

    db.prepare(`
      UPDATE accounts
      SET
        accountName = ?,
        institutionName = ?,
        startingBalance = ?,
        accountTypeId = ?,
        isDefault = ?,
        interestRate = ?,
        interestCompounding = ?,
        nextInterestDate = ?
      WHERE id = ?
    `).run(
      account.accountName,
      account.institutionName,
      account.startingBalance,
      account.accountTypeId,
      account.isDefault ? 1 : 0,
      account.interestRate ?? null,
      account.interestCompounding ?? null,
      account.nextInterestDate ?? null,
      account.id
    );
    processSavingsInterest();
  } catch(e){
    console.log(e);
  }
}

export function editAccountType(accountType: AccountType): AccountType | undefined {
  // Protected account types can't be renamed; keep the existing type name.
  const existing = getAccountTypeById(accountType.id);
  const finalType = existing && isProtectedAccountTypeName(existing.type) ? existing.type : accountType.type;
  const stmt = db.prepare(
    "UPDATE accountType SET type = ?, classification = ? WHERE id = ?"
  );
  stmt.run(finalType, accountType.classification || 'liquid', accountType.id);
  return getAccountTypeById(accountType.id);
}

export function deleteAccountById(
  accountId: number,
  strategy: "transfer" | "delete",
  transferToAccountId?: number
): void {
  const accounts = getAccounts();
  const account = accounts.find((a) => a.id === accountId);

  if (account === undefined) return;

  // Requirement: An account will always exist.
  if (accounts.length <= 1) {
    throw new Error("Cannot delete the only remaining account.");
  }

  if (strategy === "transfer") {
    if (!transferToAccountId) {
      throw new Error("Transfer target account ID is required.");
    }
    // Transfer transactions
    db.prepare("UPDATE transactions SET accountId = ? WHERE accountId = ?").run(
      transferToAccountId,
      accountId
    );
  } else {
    // Delete transactions associated with this account
    db.prepare("DELETE FROM transactions WHERE accountId = ?").run(accountId);
  }

  // Now delete the account
  db.prepare("DELETE FROM accounts WHERE id = ?").run(accountId);

  // If we deleted the default account, ensure a new default is set
  if (account.isDefault) {
    if (strategy === "transfer" && transferToAccountId) {
      const target = accounts.find((a) => a.id === transferToAccountId);
      if (target) {
        target.isDefault = true;
        editAccount(target);
      }
    } else {
      // Pick first available
      const nextDefault = getAccounts()[0];
      if (nextDefault) {
        nextDefault.isDefault = true;
        editAccount(nextDefault);
      }
    }
  }
}

export function deleteAccount(account: Account): void {

  db.prepare("DELETE FROM accountType WHERE id = ?").run(account.id);

}

export function deleteAccountTypeById(id: number): boolean {
  const existing = getAccountTypeById(id);
  if (existing && isProtectedAccountTypeName(existing.type)) return false;
  const stmt = db.prepare("DELETE FROM accountType WHERE id = ?");
  const result = stmt.run(id);
  return result.changes > 0;
}




// ============================================
// CATEGORIES OPERATIONS
// ============================================



export function getCategories(): Category[] {
  return db
    .prepare("SELECT * FROM categories ORDER BY name")
    .all() as Category[];
}

export function getCategoryById(id: number): Category | undefined {
  return db.prepare("SELECT * FROM categories WHERE id = ?").get(id) as
    | Category
    | undefined;
}

export function createCategory(
  name: string,
  colorCode: string,
  icon: string,
  type: "income" | "expense"
): Category {
  const stmt = db.prepare(
    "INSERT INTO categories (name, colorCode, icon, type) VALUES (?, ?, ?, ?)"
  );
  const result = stmt.run(name, colorCode, icon, type);

  return {
    id: result.lastInsertRowid as number,
    name,
    colorCode,
    icon,
    type,
  };
}

export function insertCategoryWithId(category: Category): void{
  const insert = db.prepare("INSERT INTO categories (id, name, colorCode, icon, type) VALUES (?,?,?,?,?)");
  insert.run(category.id, category.name, category.colorCode, category.icon, category.type);
}

export function updateCategory(
  id: number,
  name: string,
  colorCode: string,
  icon: string,
  type: "income" | "expense" | "both"
): Category | undefined {
  // Protected categories can't be renamed; keep the existing name.
  const existing = getCategoryById(id);
  const finalName = existing && isProtectedCategoryName(existing.name) ? existing.name : name;
  const stmt = db.prepare(
    "UPDATE categories SET name = ?, colorCode = ?, icon = ?, type = ? WHERE id = ?"
  );
  stmt.run(finalName, colorCode, icon, type, id);
  return getCategoryById(id);
}

export function deleteCategory(id: number): boolean {
  const existing = getCategoryById(id);
  if (existing && isProtectedCategoryName(existing.name)) return false;
  const stmt = db.prepare("DELETE FROM categories WHERE id = ?");
  const result = stmt.run(id);
  return result.changes > 0;
}

// ============================================
// BUDGETS OPERATIONS
// ============================================

export function getBudgets(): Budget[] {
  return db.prepare("SELECT * FROM budgets").all() as Budget[];
}

export function upsertBudget(categoryId: number, amount: number, period: string = "monthly"): Budget {
  db.prepare(`
    INSERT INTO budgets (categoryId, amount, period) VALUES (?, ?, ?)
    ON CONFLICT(categoryId) DO UPDATE SET amount = excluded.amount, period = excluded.period
  `).run(categoryId, amount, period);
  return db.prepare("SELECT * FROM budgets WHERE categoryId = ?").get(categoryId) as Budget;
}

export function deleteBudget(categoryId: number): boolean {
  const result = db.prepare("DELETE FROM budgets WHERE categoryId = ?").run(categoryId);
  return result.changes > 0;
}

// ============================================
// SAVINGS GOALS OPERATIONS
// ============================================

export function getSavingsGoals(): SavingsGoal[] {
  return db.prepare("SELECT * FROM savings_goals ORDER BY createdDate ASC").all() as SavingsGoal[];
}

export function upsertSavingsGoal(goal: Omit<SavingsGoal, "id"> & { id?: number }): SavingsGoal {
  if (goal.id != null) {
    db.prepare(`
      UPDATE savings_goals
      SET name = ?, targetAmount = ?, targetDate = ?, accountId = ?, currentAmount = ?, startingAmount = ?, createdDate = ?
      WHERE id = ?
    `).run(
      goal.name, goal.targetAmount, goal.targetDate ?? null, goal.accountId ?? null,
      goal.currentAmount, goal.startingAmount, goal.createdDate, goal.id
    );
    return db.prepare("SELECT * FROM savings_goals WHERE id = ?").get(goal.id) as SavingsGoal;
  }
  const result = db.prepare(`
    INSERT INTO savings_goals (name, targetAmount, targetDate, accountId, currentAmount, startingAmount, createdDate)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    goal.name, goal.targetAmount, goal.targetDate ?? null, goal.accountId ?? null,
    goal.currentAmount, goal.startingAmount, goal.createdDate
  );
  return db.prepare("SELECT * FROM savings_goals WHERE id = ?").get(result.lastInsertRowid) as SavingsGoal;
}

export function deleteSavingsGoal(id: number): boolean {
  const result = db.prepare("DELETE FROM savings_goals WHERE id = ?").run(id);
  return result.changes > 0;
}

// ============================================
// CATEGORIZATION RULES OPERATIONS
// ============================================

export function getCategorizationRules(): CategorizationRule[] {
  return db.prepare("SELECT * FROM categorization_rules ORDER BY priority ASC, id ASC").all() as CategorizationRule[];
}

export function upsertCategorizationRule(rule: Omit<CategorizationRule, "id"> & { id?: number }): CategorizationRule {
  if (rule.id != null) {
    db.prepare(`
      UPDATE categorization_rules
      SET pattern = ?, matchType = ?, categoryId = ?, priority = ?, isActive = ?
      WHERE id = ?
    `).run(rule.pattern, rule.matchType, rule.categoryId, rule.priority, rule.isActive ? 1 : 0, rule.id);
    return db.prepare("SELECT * FROM categorization_rules WHERE id = ?").get(rule.id) as CategorizationRule;
  }
  const result = db.prepare(`
    INSERT INTO categorization_rules (pattern, matchType, categoryId, priority, isActive)
    VALUES (?, ?, ?, ?, ?)
  `).run(rule.pattern, rule.matchType, rule.categoryId, rule.priority, rule.isActive ? 1 : 0);
  return db.prepare("SELECT * FROM categorization_rules WHERE id = ?").get(result.lastInsertRowid) as CategorizationRule;
}

export function deleteCategorizationRule(id: number): boolean {
  const result = db.prepare("DELETE FROM categorization_rules WHERE id = ?").run(id);
  return result.changes > 0;
}

// Rewrites priorities to the given order (0..n-1) in one transaction — keeps them
// dense and self-heals gaps left by category-CASCADE deletes.
export function setCategorizationRulePriorities(ids: number[]): void {
  const update = db.prepare("UPDATE categorization_rules SET priority = ? WHERE id = ?");
  const apply = db.transaction((ordered: number[]) => {
    ordered.forEach((id, index) => update.run(index, id));
  });
  apply(ids);
}

// ============================================
// TRANSACTIONS OPERATIONS
// ============================================

export function searchTransactions(
  options: SearchOptions,
  limit?: number
): TransactionWithCategory[] {
  const { text = "", categoryIds = [], uncategorized = false, accountIds = [], recurringId, fromDate, toDate, minAmount, maxAmount, type, sortOrder = 'desc' } = options;
  const searchTerm = `%${text.trim()}%`;

  let sql = `
    SELECT
      t.*,
      c.name as categoryName,
      c.colorCode as categoryColor,
      c.icon as categoryIcon
    FROM transactions t
    LEFT JOIN categories c ON t.categoryId = c.id
    WHERE 1=1
  `;

  const params: (string | number)[] = [];

  // Add type filter
  if (type) {
    if (type === 'expense') {
      sql += " AND (t.type = 'expense' OR (t.type = 'transfer' AND t.isExpenseTransfer = 1))";
    } else if (type === 'income') {
      sql += " AND (t.type = 'income' OR (t.type = 'transfer' AND t.isIncomeTransfer = 1))";
    } else {
      sql += " AND t.type = ?";
      params.push(type);
    }
  }

  // Add recurring filter
  if (recurringId !== undefined) {
    sql += " AND t.recurringId = ?";
    params.push(recurringId);
  }
  // Add category filters
  const categoryConditions: string[] = [];
  if (categoryIds.length > 0) {
    categoryConditions.push(`t.categoryId IN (${categoryIds.map(() => "?").join(",")})`);
    params.push(...categoryIds);
  }
  if (uncategorized) {
    // Plain transfers never have a category, so they aren't missing one
    categoryConditions.push("(t.categoryId IS NULL AND (t.type != 'transfer' OR t.isExpenseTransfer = 1 OR t.isIncomeTransfer = 1))");
  }
  if (categoryConditions.length > 0) {
    sql += ` AND (${categoryConditions.join(" OR ")})`;
  }

  // Add account filters
  if (accountIds.length > 0) {
    const placeholders = accountIds.map(() => "?").join(",");
    sql += ` AND (t.accountId IN (${placeholders}) OR t.transferAccountId IN (${placeholders}))`;
    params.push(...accountIds);
    params.push(...accountIds);
  }

  // Add date filters
  if (fromDate) {
    if (toDate) {
      sql += " AND t.date BETWEEN ? AND ?";
      params.push(fromDate, toDate);
    } else {
      // From date to today
      const today = toIsoDateString(new Date());
      sql += " AND t.date BETWEEN ? AND ?";
      params.push(fromDate, today);
    }
  }

  // Add amount filters
  if (minAmount !== undefined && minAmount !== null) {
    sql += " AND t.amount >= ?";
    params.push(minAmount);
  }
  if (maxAmount !== undefined && maxAmount !== null) {
    sql += " AND t.amount <= ?";
    params.push(maxAmount);
  }

  // Add text search
  if (text.trim().length > 0) {
    sql += ` AND (
      t.title LIKE ? 
      OR COALESCE(t.notes, '') LIKE ?
      OR COALESCE(c.name, '') LIKE ?
    )`;
    params.push(searchTerm, searchTerm, searchTerm);
  }

  // Add sorting
  if (sortOrder === 'amount-desc') {
    sql += " ORDER BY t.amount DESC, t.date DESC";
  } else if (sortOrder === 'amount-asc') {
    sql += " ORDER BY t.amount ASC, t.date DESC";
  } else {
    const validSortOrder = sortOrder === 'asc' ? 'ASC' : 'DESC';
    sql += ` ORDER BY t.date ${validSortOrder}, t.id DESC`;
  }

  if (limit) {
    sql += " LIMIT ?";
    params.push(limit);
  }

  return db.prepare(sql).all(...params) as TransactionWithCategory[];
}

export function getTransactions(
  ledgerMonth?: LedgerMonth,
  limit?: number,
): TransactionWithCategory[] {
  const baseQuery = `
    SELECT 
      t.*,
      c.name as categoryName,
      c.colorCode as categoryColor,
      c.icon as categoryIcon
    FROM transactions t
    LEFT JOIN categories c ON t.categoryId = c.id
  `;

  let query = baseQuery;
  const params: (number | string)[] = [];

  if (ledgerMonth) {
    // Filter by year and month
    // SQLite strftime('%Y', date) returns 'YYYY', strftime('%m', date) returns 'MM'
    query += " WHERE strftime('%Y', t.date) = ? AND strftime('%m', t.date) = ?";
    // Ensure month is padded (e.g. 1 -> '01')
    const monthStr = ledgerMonth.month.toString().padStart(2, '0');
    params.push(ledgerMonth.year.toString(), monthStr);
  }

  query += " ORDER BY t.date DESC, t.id DESC";

  if (limit) {
    query += " LIMIT ?";
    params.push(limit);
  }

  return db.prepare(query).all(...params) as TransactionWithCategory[];
}

export function getAllTransactions(): TransactionWithCategory[] {
  const query = `
    SELECT 
      t.*,
      c.name as categoryName,
      c.colorCode as categoryColor,
      c.icon as categoryIcon
    FROM transactions t
    LEFT JOIN categories c ON t.categoryId = c.id
    ORDER BY t.date DESC, t.id DESC
  `;
  return db.prepare(query).all() as TransactionWithCategory[];
}

export function getMonthlyTrends(year: number): MonthlyTrend[] {
  const query = `
  SELECT 
    strftime('%m', date) as monthStr,
    SUM(CASE WHEN type = 'income' OR (type = 'transfer' AND isIncomeTransfer = 1) THEN amount ELSE 0 END) as totalIncome,
    SUM(CASE WHEN type = 'expense' OR (type = 'transfer' AND isExpenseTransfer = 1) THEN amount ELSE 0 END) as totalExpenses
  FROM transactions
  WHERE strftime('%Y', date) = ?
  GROUP BY monthStr
  ORDER BY monthStr ASC
  `;
  const rows = db.prepare(query).all(year.toString()) as { monthStr: string, totalIncome: number, totalExpenses: number }[];

  // Fill in missing months and format
  const trends: MonthlyTrend[] = [];
  for (let m = 1; m <= 12; m++) {
    const monthStr = m.toString().padStart(2, '0');
    const row = rows.find(r => r.monthStr === monthStr);
    const income = row ? row.totalIncome : 0;
    const expense = row ? row.totalExpenses : 0;
    
    trends.push({
      month: m,
      year: year,
      totalIncome: income,
      totalExpenses: expense,
      balance: income - expense
    });
  }
  
  return trends;
}

export function getDailyTransactionSum(year: number, month: number, type: 'income' | 'expense'): DailyTransactionSum[] {
  const query = `
    SELECT 
      strftime('%d', date) as dayStr,
      SUM(amount) as total
    FROM transactions 
    WHERE strftime('%Y', date) = ?
      AND strftime('%m', date) = ?
      AND (type = ? OR (? = 'expense' AND type = 'transfer' AND isExpenseTransfer = 1) OR (? = 'income' AND type = 'transfer' AND isIncomeTransfer = 1))
    GROUP BY dayStr
    ORDER BY dayStr
    `;

    const monthStr = month.toString().padStart(2, '0');
    const rows = db.prepare(query).all(year.toString(), monthStr, type, type, type) as { dayStr: string, total: number }[];
  return rows.map(r => ({
    day: parseInt(r.dayStr, 10),
    total: r.total
  }));
}

export function getTransactionById(
  id: number
): TransactionWithCategory | undefined {
  return db
    .prepare(
      `
    SELECT 
      t.*,
      c.name as categoryName,
      c.colorCode as categoryColor,
      c.icon as categoryIcon
    FROM transactions t
    LEFT JOIN categories c ON t.categoryId = c.id
    WHERE t.id = ?
  `
    )
    .get(id) as TransactionWithCategory | undefined;
}

export function createTransaction(
  input: CreateTransactionInput
): TransactionWithCategory {
  const stmt = db.prepare(`
    INSERT INTO transactions (title, amount, date, type, notes, categoryId, accountId, transferAccountId, recurringId, isExpenseTransfer, isIncomeTransfer)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const result = stmt.run(
    input.title,
    input.amount,
    input.date,
    input.type,
    input.notes || null,
    input.categoryId || null,
    input.accountId,
    input.transferAccountId || null,
    input.recurringId || null,
    input.isExpenseTransfer ? 1 : 0,
    input.isIncomeTransfer ? 1 : 0
  );

  return getTransactionById(result.lastInsertRowid as number)!;
}

export function insertTransactionWithId(transaction: Transaction): void{
  const insert = db.prepare(`
    INSERT INTO transactions (id, title, amount, date, type, notes, categoryId, accountId, transferAccountId, recurringId, isExpenseTransfer, isIncomeTransfer)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
  `);
  insert.run(
    transaction.id,
    transaction.title,
    transaction.amount,
    transaction.date,
    transaction.type,
    transaction.notes,
    transaction.categoryId,
    transaction.accountId,
    transaction.transferAccountId || null,
    transaction.recurringId || null,
    transaction.isExpenseTransfer ? 1 : 0,
    transaction.isIncomeTransfer ? 1 : 0
  );
}

export function updateTransaction(
  id: number,
  input: Partial<CreateTransactionInput>
): TransactionWithCategory | undefined {
  const current = getTransactionById(id);
  if (!current) return undefined;

  const stmt = db.prepare(`
    UPDATE transactions
    SET title = ?, amount = ?, date = ?, type = ?, notes = ?, categoryId = ?, accountId = ?, transferAccountId = ?, recurringId = ?, isExpenseTransfer = ?, isIncomeTransfer = ?
    WHERE id = ?
  `);

  stmt.run(
    input.title ?? current.title,
    input.amount ?? current.amount,
    input.date ?? current.date,
    input.type ?? current.type,
    input.notes !== undefined ? input.notes : current.notes,
    input.categoryId !== undefined ? input.categoryId : current.categoryId,
    input.accountId !== undefined ? input.accountId : current.accountId,
    input.transferAccountId !== undefined ? input.transferAccountId : current.transferAccountId,
    input.recurringId !== undefined ? input.recurringId : current.recurringId,
    input.isExpenseTransfer !== undefined ? (input.isExpenseTransfer ? 1 : 0) : (current.isExpenseTransfer ? 1 : 0),
    input.isIncomeTransfer !== undefined ? (input.isIncomeTransfer ? 1 : 0) : (current.isIncomeTransfer ? 1 : 0),
    id
  );

  return getTransactionById(id);
}

export function deleteTransaction(id: number): boolean {
  const stmt = db.prepare("DELETE FROM transactions WHERE id = ?");
  const result = stmt.run(id);
  return result.changes > 0;
}

export function deleteTransactions(ids: number[]): boolean {
  if (ids.length === 0) return false;
  const placeholders = ids.map(() => '?').join(',');
  const stmt = db.prepare(`DELETE FROM transactions WHERE id IN (${placeholders})`);
  stmt.run(...ids);
  return true;
}

export function updateTransactionsCategory(ids: number[], categoryId: number | null): boolean {
  if (ids.length === 0) return false;
  const placeholders = ids.map(() => '?').join(',');
  
  if (categoryId !== null) {
    const category = getCategoryById(categoryId);
    if (category && category.type !== 'both') {
      // Update both category and transaction type if the category is strictly income or expense
      const stmt = db.prepare(`UPDATE transactions SET categoryId = ?, type = ? WHERE id IN (${placeholders}) AND type != 'transfer'`);
      stmt.run(categoryId, category.type, ...ids);
      return true;
    }
  }

  // Only update category for non-transfer transactions
  const stmt = db.prepare(`UPDATE transactions SET categoryId = ? WHERE id IN (${placeholders}) AND type != 'transfer'`);
  stmt.run(categoryId, ...ids);
  return true;
}

export function updateTransactionsAccount(ids: number[], accountId: number): boolean {
  if (ids.length === 0) return false;
  const placeholders = ids.map(() => '?').join(',');
  // Only update account for non-transfer transactions to prevent complex logic bugs
  const stmt = db.prepare(`UPDATE transactions SET accountId = ? WHERE id IN (${placeholders}) AND type != 'transfer'`);
  stmt.run(accountId, ...ids);
  return true;
}

export function getRollingMonthlyTrends(): MonthlyTrend[] {
  const now = new Date();

  // 12 months including the current one
  const startDate = new Date(now.getFullYear(), now.getMonth() - 11, 1);
  // End Date: Last day of Current Month
  const endDate = new Date(now.getFullYear(), now.getMonth() + 1, 0);

  const toSqlDate = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

  const startStr = toSqlDate(startDate);
  const endStr = toSqlDate(endDate);

  const query = `
    SELECT
      strftime('%Y', date) as yearStr,
      strftime('%m', date) as monthStr,
      SUM(CASE WHEN type = 'income' OR (type = 'transfer' AND isIncomeTransfer = 1) THEN amount ELSE 0 END) as totalIncome,
      SUM(CASE WHEN type = 'expense' OR (type = 'transfer' AND isExpenseTransfer = 1) THEN amount ELSE 0 END) as totalExpenses
    FROM transactions
    WHERE date >= ? AND date <= ?
    GROUP BY yearStr, monthStr
    ORDER BY yearStr, monthStr
  `;  
  const rows = db.prepare(query).all(startStr, endStr) as { yearStr: string, monthStr: string, totalIncome: number, totalExpenses: number }[];
  
  const trends: MonthlyTrend[] = [];
  const ptr = new Date(startDate);
  
  for (let i = 0; i < 12; i++) {
     const y = ptr.getFullYear();
     const m = ptr.getMonth() + 1;
     const yearStr = y.toString();
     const monthStr = m.toString().padStart(2, '0');
     
     const row = rows.find(r => r.yearStr === yearStr && r.monthStr === monthStr);
     
     trends.push({
         year: y,
         month: m,
         totalIncome: row ? row.totalIncome : 0,
         totalExpenses: row ? row.totalExpenses : 0,
         balance: row ? row.totalIncome - row.totalExpenses : 0
     });
     
     ptr.setMonth(ptr.getMonth() + 1);
  }
  
  return trends;
}

export function getTotalMonthSpend(year: number, month: number): number {
    const query = `
        SELECT SUM(amount) as total
        FROM transactions
        WHERE strftime('%Y', date) = ? AND strftime('%m', date) = ? AND (type = 'expense' OR (type = 'transfer' AND isExpenseTransfer = 1))
    `;
    const monthStr = month.toString().padStart(2, '0');
    const result = db.prepare(query).get(year.toString(), monthStr) as { total: number };
    return result.total || 0;
}

export function getNetWorthTrend(fxRates?: Record<string, number>): { month: number, year: number, balance: number }[] {
    const accounts = getAccounts();
    const holdings = getInvestmentHoldings();

    // 1. Calculate the CURRENT absolute net worth correctly (Matches Dashboard)
    // Formula: Sum(Account Starting Balances) + Sum(All Cash Inflows) - Sum(All Cash Outflows) + Sum(Current Holdings Market Value)
    let currentNetWorth = 0;

    for (const acc of accounts) {
        currentNetWorth += acc.startingBalance;
    }

    // Net cash flow from all sources (transactions, adjustments, and the cost of trades)
    const cashFlow = db.prepare(`
        SELECT SUM(net) as total FROM (
            -- Standard transactions
            SELECT SUM(CASE WHEN type = 'income' THEN amount WHEN type = 'expense' THEN -amount ELSE 0 END) as net FROM transactions
            UNION ALL
            -- Investment adjustments (manual cash corrections, etc)
            SELECT SUM(CASE WHEN type = 'income' THEN amount WHEN type = 'expense' THEN -amount ELSE 0 END) as net FROM investment_adjustments
            UNION ALL
            -- Dividend income (native amount converted at pay-date FX)
            SELECT SUM(${dividendAmountSql()}) as net FROM investment_dividends
            UNION ALL
            -- Investment trades (cash impact of buying/selling, converted at trade-date FX)
            SELECT SUM(CASE
                WHEN type = 'buy' THEN -(quantity * price + fees) * COALESCE(fxRate, 1)
                WHEN type = 'sell' THEN (quantity * price - fees) * COALESCE(fxRate, 1)
                ELSE 0 END) as net
            FROM investment_transactions
        )
    `).get() as { total: number };

    currentNetWorth += (cashFlow.total || 0);

    // Current Market Value of Holdings, converted to the user's currency when a
    // rate is known (must match the renderer's converted account balances)
    for (const h of holdings) {
        const rate = (h.currency && fxRates?.[h.currency]) || 1;
        currentNetWorth += (h.quantity * (h.lastPrice || 0) * rate);
    }

    // 2. Fetch monthly changes that actually AFFECT net worth (Income, Expense, Fees, Adjustments)
    // We EXCLUDE trade principal because buying stock is just an exchange of cash for assets.
    // However, unrealized gains/losses (price changes) ARE changes to net worth. 
    // Since we don't have historical prices, we attribute the total unrealized gain to the months.
    const query = `
        SELECT 
            yearStr, 
            monthStr, 
            SUM(netChange) as netChangeTotal
        FROM (
            SELECT
                strftime('%Y', date) as yearStr,
                strftime('%m', date) as monthStr,
                CASE
                    WHEN type = 'income' THEN amount
                    WHEN type = 'expense' THEN -amount
                    ELSE 0
                END as netChange
            FROM transactions

            UNION ALL

            SELECT
                strftime('%Y', date) as yearStr,
                strftime('%m', date) as monthStr,
                CASE
                    WHEN type = 'income' THEN amount
                    WHEN type = 'expense' THEN -amount
                    ELSE 0
                END as netChange
            FROM investment_adjustments

            UNION ALL

            SELECT
                strftime('%Y', date) as yearStr,
                strftime('%m', date) as monthStr,
                ${dividendAmountSql()} as netChange
            FROM investment_dividends

            UNION ALL

            SELECT
                strftime('%Y', date) as yearStr,
                strftime('%m', date) as monthStr,
                -fees * COALESCE(fxRate, 1) as netChange
            FROM investment_transactions
            WHERE fees > 0
        )
        GROUP BY yearStr, monthStr
        ORDER BY yearStr DESC, monthStr DESC
    `;

    const rows = db.prepare(query).all() as { yearStr: string, monthStr: string, netChangeTotal: number }[];

    // 3. Build the trend line working BACKWARDS from today's total
    const trends: { month: number, year: number, balance: number }[] = [];
    let rollingBalance = currentNetWorth;

    for (const row of rows) {
        trends.push({
            year: parseInt(row.yearStr),
            month: parseInt(row.monthStr),
            balance: rollingBalance
        });

        // Subtract this month's net change to find the balance at the start of the month
        rollingBalance -= row.netChangeTotal;
    }

    // 4. Sort back to chronological order for the chart
    return trends.sort((a, b) => {
        if (a.year !== b.year) return a.year - b.year;
        return a.month - b.month;
    });
}

export function getMeta(key: string): string | null {
  const row = db.prepare("SELECT value FROM app_meta WHERE key = ?").get(key) as { value: string } | undefined;
  return row?.value ?? null;
}

export function setMeta(key: string, value: string): void {
  db.prepare("INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
}

/** Symbols the user hid from the dashboard's watchlist. */
export function getHiddenSymbols(): string[] {
  return JSON.parse(getMeta("hiddenSymbols") ?? "[]");
}

export function setHiddenSymbols(symbols: string[]): void {
  setMeta("hiddenSymbols", JSON.stringify(symbols));
}

export function getDatabaseVersion(): number {
  try {
    const row = db.prepare("SELECT version FROM version LIMIT 1").get() as { version: number } | undefined;
    return row?.version || databaseVersion;
  } catch {
    return databaseVersion;
  }
}

// ============================================
// RECURRING TRANSACTIONS OPERATIONS
// ============================================

export function getRecurringTransactions(): RecurringTransaction[] {
  return db.prepare("SELECT * FROM recurring_transactions ORDER BY nextRunDate ASC").all() as RecurringTransaction[];
}

export function createRecurringTransaction(data: Omit<RecurringTransaction, 'id'>): RecurringTransaction {
  const insert = db.prepare(`
    INSERT INTO recurring_transactions (title, amount, type, categoryId, accountId, transferAccountId, frequency, startDate, nextRunDate, isActive, isExpenseTransfer, isIncomeTransfer, reminderEnabled, reminderDaysBefore, lastNotifiedDate)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const result = insert.run(
    data.title, data.amount, data.type, data.categoryId, data.accountId, data.transferAccountId,
    data.frequency, data.startDate, data.nextRunDate, data.isActive ? 1 : 0, data.isExpenseTransfer ? 1 : 0, data.isIncomeTransfer ? 1 : 0,
    data.reminderEnabled ? 1 : 0, data.reminderDaysBefore ?? 1, data.lastNotifiedDate ?? null
  );

  // Process immediately in case the start date is in the past
  processRecurringTransactions();

  return db.prepare("SELECT * FROM recurring_transactions WHERE id = ?").get(result.lastInsertRowid) as RecurringTransaction;
}
export function updateRecurringTransaction(id: number, data: Partial<RecurringTransaction>): RecurringTransaction {
  const current = db.prepare("SELECT * FROM recurring_transactions WHERE id = ?").get(id) as RecurringTransaction | undefined;
  if (!current) throw new Error("Recurring transaction not found");

  const update = db.prepare(`
    UPDATE recurring_transactions
    SET title = ?, amount = ?, type = ?, categoryId = ?, accountId = ?, transferAccountId = ?, frequency = ?, startDate = ?, nextRunDate = ?, isActive = ?, isExpenseTransfer = ?, isIncomeTransfer = ?, reminderEnabled = ?, reminderDaysBefore = ?, lastNotifiedDate = ?
    WHERE id = ?
  `);

  update.run(
    data.title ?? current.title,
    data.amount ?? current.amount,
    data.type ?? current.type,
    data.categoryId !== undefined ? data.categoryId : current.categoryId,
    data.accountId ?? current.accountId,
    data.transferAccountId !== undefined ? data.transferAccountId : current.transferAccountId,
    data.frequency ?? current.frequency,
    data.startDate ?? current.startDate,
    data.nextRunDate ?? current.nextRunDate,
    data.isActive !== undefined ? (data.isActive ? 1 : 0) : current.isActive,
    data.isExpenseTransfer !== undefined ? (data.isExpenseTransfer ? 1 : 0) : (current.isExpenseTransfer ? 1 : 0),
    data.isIncomeTransfer !== undefined ? (data.isIncomeTransfer ? 1 : 0) : (current.isIncomeTransfer ? 1 : 0),
    data.reminderEnabled !== undefined ? (data.reminderEnabled ? 1 : 0) : (current.reminderEnabled ? 1 : 0),
    data.reminderDaysBefore !== undefined ? data.reminderDaysBefore : (current.reminderDaysBefore ?? 1),
    data.lastNotifiedDate !== undefined ? data.lastNotifiedDate : (current.lastNotifiedDate ?? null),
    id
  );
  // Process immediately in case the nextRunDate was changed to the past
  processRecurringTransactions();

  return db.prepare("SELECT * FROM recurring_transactions WHERE id = ?").get(id) as RecurringTransaction;
}

export function deleteRecurringTransaction(id: number): boolean {
  const result = db.prepare("DELETE FROM recurring_transactions WHERE id = ?").run(id);
  return result.changes > 0;
}

export function toggleRecurringTransactionActive(id: number, isActive: boolean): boolean {
  if (isActive) {
    const rec = db.prepare("SELECT * FROM recurring_transactions WHERE id = ?").get(id) as RecurringTransaction | undefined;
    if (rec) {
      const today = new Date();
      const todayStr = today.getFullYear() + '-' + String(today.getMonth() + 1).padStart(2, '0') + '-' + String(today.getDate()).padStart(2, '0');
      
      let nextRun = rec.nextRunDate;
      // Advance nextRunDate to today or future so we don't back-fill the paused period
      while (nextRun < todayStr) {
        nextRun = calculateNextDate(nextRun, rec.frequency);
      }
      
      if (nextRun !== rec.nextRunDate) {
        db.prepare("UPDATE recurring_transactions SET nextRunDate = ? WHERE id = ?").run(nextRun, id);
      }
    }
  }

  const result = db.prepare("UPDATE recurring_transactions SET isActive = ? WHERE id = ?").run(isActive ? 1 : 0, id);
  
  // If re-activated, process (this will create today's transaction if nextRun was advanced exactly to today)
  if (isActive) {
    processRecurringTransactions();
  }
  
  return result.changes > 0;
}

// ============================================
// INVESTMENT FUNCTIONS
// ============================================

export function getInvestmentHoldings(): InvestmentHolding[] {
  return db.prepare("SELECT * FROM investment_holdings").all() as InvestmentHolding[];
}

export function createInvestmentHolding(data: Omit<InvestmentHolding, 'id'>): InvestmentHolding {
  const insert = db.prepare(`
    INSERT INTO investment_holdings (accountId, symbol, name, quantity, lastPrice, lastUpdated, currency, sectorWeightings, alertDailyPct, alertWeeklyPct, alertMonthlyPct, refClose1w, refClose1m, refDate, alertDailyNotified, alertWeeklyNotified, alertMonthlyNotified, divSyncedThrough)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const result = insert.run(
    data.accountId,
    data.symbol,
    data.name,
    data.quantity,
    data.lastPrice,
    data.lastUpdated,
    data.currency ?? null,
    data.sectorWeightings || null,
    data.alertDailyPct ?? null,
    data.alertWeeklyPct ?? null,
    data.alertMonthlyPct ?? null,
    data.refClose1w ?? null,
    data.refClose1m ?? null,
    data.refDate ?? null,
    data.alertDailyNotified ?? null,
    data.alertWeeklyNotified ?? null,
    data.alertMonthlyNotified ?? null,
    data.divSyncedThrough ?? null
  );
  
  return db.prepare("SELECT * FROM investment_holdings WHERE id = ?").get(result.lastInsertRowid) as InvestmentHolding;
}

export function updateInvestmentHolding(id: number, data: Partial<InvestmentHolding>): InvestmentHolding {
  const current = db.prepare("SELECT * FROM investment_holdings WHERE id = ?").get(id) as InvestmentHolding;
  
  const update = db.prepare(`
    UPDATE investment_holdings
    SET symbol = ?, name = ?, quantity = ?, lastPrice = ?, lastUpdated = ?, currency = ?, sectorWeightings = ?,
        alertDailyPct = ?, alertWeeklyPct = ?, alertMonthlyPct = ?,
        refClose1w = ?, refClose1m = ?, refDate = ?,
        alertDailyNotified = ?, alertWeeklyNotified = ?, alertMonthlyNotified = ?,
        divSyncedThrough = ?
    WHERE id = ?
  `);

  update.run(
    data.symbol ?? current.symbol,
    data.name !== undefined ? data.name : current.name,
    data.quantity ?? current.quantity,
    data.lastPrice ?? current.lastPrice,
    data.lastUpdated ?? current.lastUpdated,
    data.currency !== undefined ? data.currency : current.currency,
    data.sectorWeightings !== undefined ? data.sectorWeightings : current.sectorWeightings,
    data.alertDailyPct !== undefined ? data.alertDailyPct : current.alertDailyPct,
    data.alertWeeklyPct !== undefined ? data.alertWeeklyPct : current.alertWeeklyPct,
    data.alertMonthlyPct !== undefined ? data.alertMonthlyPct : current.alertMonthlyPct,
    data.refClose1w !== undefined ? data.refClose1w : current.refClose1w,
    data.refClose1m !== undefined ? data.refClose1m : current.refClose1m,
    data.refDate !== undefined ? data.refDate : current.refDate,
    data.alertDailyNotified !== undefined ? data.alertDailyNotified : current.alertDailyNotified,
    data.alertWeeklyNotified !== undefined ? data.alertWeeklyNotified : current.alertWeeklyNotified,
    data.alertMonthlyNotified !== undefined ? data.alertMonthlyNotified : current.alertMonthlyNotified,
    data.divSyncedThrough !== undefined ? data.divSyncedThrough : current.divSyncedThrough,
    id
  );
  
  return db.prepare("SELECT * FROM investment_holdings WHERE id = ?").get(id) as InvestmentHolding;
}

export function deleteInvestmentHolding(id: number): boolean {
  const result = db.prepare("DELETE FROM investment_holdings WHERE id = ?").run(id);
  return result.changes > 0;
}

// SQL twin of tradeCashImpact (src/utils.ts): a trade's total in USER currency
// (price and fees are native, converted together at the trade-date rate).
// Single definition so the activity queries can't drift apart.
function tradeAmountSql(prefix = ""): string {
  const p = prefix;
  return `((${p}quantity * ${p}price) + (CASE WHEN ${p}type = 'buy' THEN ${p}fees ELSE -${p}fees END)) * COALESCE(${p}fxRate, 1)`;
}

// SQL twin of dividendCashImpact (src/utils.ts): a dividend's cash inflow in
// USER currency (amount is native, converted at the captured pay-date rate).
function dividendAmountSql(prefix = ""): string {
  const p = prefix;
  return `(${p}amount * COALESCE(${p}fxRate, 1))`;
}

export function getInvestmentTransactions(holdingId: number): any[] {
  return db.prepare(`
    SELECT
      *,
      'trade' as recordType,
      ${tradeAmountSql()} as amount
    FROM investment_transactions
    WHERE holdingId = ?
    ORDER BY date DESC
  `).all(holdingId) as any[];
}

export function getAllInvestmentTransactions(): InvestmentTransaction[] {
  return db.prepare("SELECT * FROM investment_transactions").all() as InvestmentTransaction[];
}

export function updateInvestmentTransactionFxRates(updates: { id: number; fxRate: number | null }[]): void {
  const update = db.prepare("UPDATE investment_transactions SET fxRate = ? WHERE id = ?");
  const run = db.transaction(() => {
    for (const u of updates) update.run(u.fxRate, u.id);
  });
  run();
}

// ============================================
// INVESTMENT DIVIDENDS
// ============================================

export function getInvestmentDividends(holdingId?: number): InvestmentDividend[] {
  if (holdingId) {
    return db.prepare("SELECT * FROM investment_dividends WHERE holdingId = ? ORDER BY date DESC").all(holdingId) as InvestmentDividend[];
  }
  return db.prepare("SELECT * FROM investment_dividends").all() as InvestmentDividend[];
}

export function createInvestmentDividend(data: Omit<InvestmentDividend, 'id'>): InvestmentDividend {
  const result = db.prepare(`
    INSERT INTO investment_dividends (holdingId, date, amount, perShare, currency, fxRate, source)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    data.holdingId,
    data.date,
    data.amount,
    data.perShare ?? null,
    data.currency ?? null,
    data.fxRate ?? null,
    data.source ?? 'manual'
  );
  return db.prepare("SELECT * FROM investment_dividends WHERE id = ?").get(result.lastInsertRowid) as InvestmentDividend;
}

export function updateInvestmentDividend(id: number, data: Partial<Omit<InvestmentDividend, 'id'>>): InvestmentDividend {
  const current = db.prepare("SELECT * FROM investment_dividends WHERE id = ?").get(id) as InvestmentDividend;
  db.prepare(`
    UPDATE investment_dividends
    SET date = ?, amount = ?, perShare = ?, currency = ?, fxRate = ?, source = ?
    WHERE id = ?
  `).run(
    data.date ?? current.date,
    data.amount !== undefined ? data.amount : current.amount,
    data.perShare !== undefined ? data.perShare : current.perShare,
    data.currency !== undefined ? data.currency : current.currency,
    data.fxRate !== undefined ? data.fxRate : current.fxRate,
    data.source ?? current.source,
    id
  );
  return db.prepare("SELECT * FROM investment_dividends WHERE id = ?").get(id) as InvestmentDividend;
}

export function deleteInvestmentDividend(id: number): boolean {
  const result = db.prepare("DELETE FROM investment_dividends WHERE id = ?").run(id);
  return result.changes > 0;
}

export function updateInvestmentDividendFxRates(updates: { id: number; fxRate: number | null }[]): void {
  const update = db.prepare("UPDATE investment_dividends SET fxRate = ? WHERE id = ?");
  const run = db.transaction(() => {
    for (const u of updates) update.run(u.fxRate, u.id);
  });
  run();
}

// Full per-holding ledger for the Activity History modal: trades + dividends.
// (getInvestmentTransactions stays trades-only — it also feeds export.)
export function getHoldingActivity(holdingId: number): any[] {
  return db.prepare(`
    SELECT
      id, date, type, quantity, price, fees, currency, fxRate,
      'trade' as recordType,
      ${tradeAmountSql()} as amount
    FROM investment_transactions
    WHERE holdingId = ?

    UNION ALL

    SELECT
      id, date, 'dividend' as type, NULL as quantity, perShare as price, NULL as fees, currency, fxRate,
      'dividend' as recordType,
      ${dividendAmountSql()} as amount
    FROM investment_dividends
    WHERE holdingId = ?

    ORDER BY date DESC
  `).all(holdingId, holdingId) as any[];
}

export function getAccountInvestmentTransactions(accountId: number): InvestmentTransaction[] {
  return db.prepare(`
    SELECT it.*, ih.symbol as holdingSymbol 
    FROM investment_transactions it
    JOIN investment_holdings ih ON it.holdingId = ih.id
    WHERE ih.accountId = ?
    ORDER BY it.date DESC
  `).all(accountId) as (InvestmentTransaction & { holdingSymbol: string })[];
}

export function getCombinedInvestmentHistory(accountId: number): any[] {
  return db.prepare(`
    SELECT
      'trade' as recordType,
      it.id,
      it.date,
      it.type,
      ih.symbol as asset,
      it.quantity,
      it.price,
      it.fees,
      it.currency,
      ${tradeAmountSql("it.")} as amount
    FROM investment_transactions it
    JOIN investment_holdings ih ON it.holdingId = ih.id
    WHERE ih.accountId = ?

    UNION ALL

    SELECT
      'dividend' as recordType,
      dv.id,
      dv.date,
      'dividend' as type,
      ih.symbol as asset,
      NULL as quantity,
      dv.perShare as price,
      NULL as fees,
      dv.currency,
      ${dividendAmountSql("dv.")} as amount
    FROM investment_dividends dv
    JOIN investment_holdings ih ON dv.holdingId = ih.id
    WHERE ih.accountId = ?

    UNION ALL

    SELECT
      'adjustment' as recordType,
      ia.id,
      ia.date,
      ia.type,
      ia.notes as asset,
      NULL as quantity,
      NULL as price,
      NULL as fees,
      NULL as currency,
      CASE WHEN ia.type = 'expense' THEN -ia.amount ELSE ia.amount END as amount
    FROM investment_adjustments ia
    WHERE ia.accountId = ?

    UNION ALL

    SELECT
      'cash' as recordType,
      t.id,
      t.date,
      t.type,
      t.title as asset,
      NULL as quantity,
      NULL as price,
      NULL as fees,
      NULL as currency,
      CASE
        WHEN t.accountId = ? THEN -t.amount -- Outflow from this account
        ELSE t.amount -- Inflow to this account (transferAccountId)
      END as amount
    FROM transactions t
    WHERE (t.accountId = ? OR t.transferAccountId = ?) AND t.type = 'transfer'

    ORDER BY date DESC
  `).all(accountId, accountId, accountId, accountId, accountId, accountId) as any[];
}

export function getAllCombinedInvestmentHistory(): any[] {
  return db.prepare(`
    SELECT
      'trade' as recordType,
      it.id,
      it.date,
      it.type,
      ih.symbol as asset,
      it.quantity,
      it.price,
      it.fees,
      it.currency,
      ${tradeAmountSql("it.")} as amount
    FROM investment_transactions it
    JOIN investment_holdings ih ON it.holdingId = ih.id

    UNION ALL

    SELECT
      'dividend' as recordType,
      dv.id,
      dv.date,
      'dividend' as type,
      ih.symbol as asset,
      NULL as quantity,
      dv.perShare as price,
      NULL as fees,
      dv.currency,
      ${dividendAmountSql("dv.")} as amount
    FROM investment_dividends dv
    JOIN investment_holdings ih ON dv.holdingId = ih.id

    UNION ALL

    SELECT
      'adjustment' as recordType,
      ia.id,
      ia.date,
      ia.type,
      ia.notes as asset,
      NULL as quantity,
      NULL as price,
      NULL as fees,
      NULL as currency,
      CASE WHEN ia.type = 'expense' THEN -ia.amount ELSE ia.amount END as amount
    FROM investment_adjustments ia

    UNION ALL

    SELECT
      'cash' as recordType,
      t.id,
      t.date,
      t.type,
      t.title as asset,
      NULL as quantity,
      NULL as price,
      NULL as fees,
      NULL as currency,
      -t.amount as amount
    FROM transactions t
    JOIN accounts a ON t.accountId = a.id
    JOIN accountType at ON a.accountTypeId = at.id
    WHERE t.type = 'transfer' AND at.classification = 'investment'

    UNION ALL

    SELECT
      'cash' as recordType,
      t.id,
      t.date,
      t.type,
      t.title as asset,
      NULL as quantity,
      NULL as price,
      NULL as fees,
      NULL as currency,
      t.amount as amount
    FROM transactions t
      JOIN accounts a ON t.transferAccountId = a.id
      JOIN accountType at ON a.accountTypeId = at.id
      WHERE t.type = 'transfer' AND at.classification = 'investment'

    ORDER BY date DESC
  `).all() as any[];
}

export function getAccountTransactions(accountId: number): TransactionWithCategory[] {
  return db.prepare(`
    SELECT t.*, c.name as categoryName, c.colorCode as categoryColor, c.icon as categoryIcon 
    FROM transactions t 
    LEFT JOIN categories c ON t.categoryId = c.id 
    WHERE t.accountId = ? OR t.transferAccountId = ?
    ORDER BY t.date DESC
  `).all(accountId, accountId) as TransactionWithCategory[];
}

export function createInvestmentTransaction(data: Omit<InvestmentTransaction, 'id'>): InvestmentTransaction {
  const insert = db.prepare(`
    INSERT INTO investment_transactions (holdingId, date, type, quantity, price, fees, currency, fxRate)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const result = insert.run(
    data.holdingId,
    data.date,
    data.type,
    data.quantity,
    data.price,
    data.fees,
    data.currency ?? null,
    data.fxRate ?? null
  );

  // Update the holding quantity automatically
  const holding = db.prepare("SELECT * FROM investment_holdings WHERE id = ?").get(data.holdingId) as InvestmentHolding;
  let newQuantity = holding.quantity;

  if (data.type === 'buy') {
    newQuantity += data.quantity;
  } else if (data.type === 'sell') {
    newQuantity -= data.quantity;
  }
  // 0.1 + 0.2 - 0.3 is not exactly 0, and a sold holding must not stay behind as 0.0%.
  if (Math.abs(newQuantity) < 1e-9) newQuantity = 0;

  db.prepare("UPDATE investment_holdings SET quantity = ? WHERE id = ?").run(newQuantity, data.holdingId);

  return db.prepare("SELECT * FROM investment_transactions WHERE id = ?").get(result.lastInsertRowid) as InvestmentTransaction;
}

export function getInvestmentHistory(accountId: number): InvestmentHistory[] {
  return db.prepare("SELECT * FROM investment_history WHERE accountId = ? ORDER BY date ASC").all(accountId) as InvestmentHistory[];
}

export function getGlobalInvestmentHistory(): InvestmentHistory[] {
  return db.prepare("SELECT * FROM investment_history ORDER BY date ASC").all() as InvestmentHistory[];
}

export function replaceInvestmentHistory(accountId: number, histories: {date: string, totalValue: number}[]): void {
  const transaction = db.transaction(() => {
    db.prepare("DELETE FROM investment_history WHERE accountId = ?").run(accountId);
    const insert = db.prepare("INSERT INTO investment_history (accountId, totalValue, date) VALUES (?, ?, ?)");
    for (const h of histories) {
      insert.run(accountId, h.totalValue, h.date);
    }
  });
  transaction();
}

export function bulkUpsertInvestmentHistory(accountId: number, histories: {date: string, totalValue: number}[]): void {
  const deleteStmt = db.prepare("DELETE FROM investment_history WHERE accountId = ? AND date = ?");
  const insertStmt = db.prepare("INSERT INTO investment_history (accountId, totalValue, date) VALUES (?, ?, ?)");

  const transaction = db.transaction((data: {date: string, totalValue: number}[]) => {
    for (const h of data) {
      deleteStmt.run(accountId, h.date);
      insertStmt.run(accountId, h.totalValue, h.date);
    }
  });

  transaction(histories);
}

export function createInvestmentHistoryEntry(accountId: number, totalValue: number, date: string): InvestmentHistory {
  const existing = db.prepare("SELECT * FROM investment_history WHERE accountId = ? AND date = ?").get(accountId, date) as InvestmentHistory | undefined;

  if (existing) {
    db.prepare("UPDATE investment_history SET totalValue = ? WHERE id = ?").run(totalValue, existing.id);
    return db.prepare("SELECT * FROM investment_history WHERE id = ?").get(existing.id) as InvestmentHistory;
  } else {
    const insert = db.prepare(`
      INSERT INTO investment_history (accountId, totalValue, date)
      VALUES (?, ?, ?)
    `);

    const result = insert.run(accountId, totalValue, date);
    return db.prepare("SELECT * FROM investment_history WHERE id = ?").get(result.lastInsertRowid) as InvestmentHistory;
  }
}

// `date` is only passed by an import, which keeps each adjustment's original day.
export function adjustAccountCash(accountId: number, amount: number, notes: string, date = toIsoDateString(new Date())): any {
  const type = amount >= 0 ? 'income' : 'expense';

  const stmt = db.prepare(`
    INSERT INTO investment_adjustments (accountId, date, amount, type, notes)
    VALUES (?, ?, ?, ?, ?)
  `);

  const result = stmt.run(
    accountId,
    date,
    Math.abs(amount),
    type,
    notes
  );

  return db.prepare("SELECT * FROM investment_adjustments WHERE id = ?").get(result.lastInsertRowid);
}

export function getInvestmentAdjustments(accountId?: number): any[] {
  if (accountId) {
    return db.prepare("SELECT * FROM investment_adjustments WHERE accountId = ?").all(accountId);
  }
  return db.prepare("SELECT * FROM investment_adjustments").all();
}

export function getCombinedCashHistory(accountId: number): any[] {
  return db.prepare(`
    SELECT
      'adjustment' as recordType,
      ia.id,
      ia.date,
      ia.type,
      ia.notes as title,
      CASE WHEN ia.type = 'expense' THEN -ia.amount ELSE ia.amount END as amount,
      NULL as accountId
    FROM investment_adjustments ia
    WHERE ia.accountId = ?

    UNION ALL

    SELECT
      'dividend' as recordType,
      dv.id,
      dv.date,
      'dividend' as type,
      ih.symbol || ' Dividend' as title,
      ${dividendAmountSql("dv.")} as amount,
      NULL as accountId
    FROM investment_dividends dv
    JOIN investment_holdings ih ON dv.holdingId = ih.id
    WHERE ih.accountId = ?

    UNION ALL

    SELECT 
      'transfer' as recordType,
      t.id,
      t.date,
      t.type,
      t.title,
      CASE 
        WHEN t.accountId = ? THEN -t.amount -- Outflow
        ELSE t.amount -- Inflow
      END as amount,
      t.accountId
    FROM transactions t
    WHERE (t.accountId = ? OR t.transferAccountId = ?) AND t.type = 'transfer'

    ORDER BY date DESC
  `).all(accountId, accountId, accountId, accountId, accountId) as any[];
}
// Export the database instance for advanced operations if needed
export default db;