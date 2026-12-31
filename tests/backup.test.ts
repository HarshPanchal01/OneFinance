import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import fs from "node:fs";
import path from "node:path";

const { root } = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const [nodeFs, os, nodePath] = [require("node:fs"), require("node:os"), require("node:path")];
  return { root: nodeFs.mkdtempSync(nodePath.join(os.tmpdir(), "onefinance-backup-")) as string };
});

vi.mock("electron", () => ({ app: { getPath: () => root } }));
vi.mock("../electron/db", () => {
  const none = () => [];
  return {
    getSessionPassword: () => "password",
    getDatabaseVersion: () => 2,
    getAccounts: none, getAllTransactions: none, getCategories: none, getAccountTypes: none,
    getLedgerYears: none, getRecurringTransactions: none, getInvestmentHoldings: none,
    getAllInvestmentTransactions: none, getGlobalInvestmentHistory: none, getInvestmentAdjustments: none,
    getInvestmentDividends: none, getBudgets: none, getSavingsGoals: none, getCategorizationRules: none,
    getHiddenSymbols: () => ["TSLA"],
  };
});

import { readImport } from "../electron/secureExport";

const folder = path.join(root, "backups");
const settingsFile = path.join(root, "backup-settings.json");
const list = () => fs.readdirSync(folder).sort();
const autoFile = (day: number) => `one-finance-auto-2026-01-0${day}_10-00-00.json`;

let backup: typeof import("../electron/backup");

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 0, 20, 9, 30, 0) });
  vi.spyOn(console, "error").mockImplementation(() => {});
  fs.rmSync(folder, { recursive: true, force: true });
  fs.mkdirSync(folder);
  fs.writeFileSync(settingsFile, JSON.stringify({ enabled: true, folder, frequency: "daily" }));
  backup = await import("../electron/backup");
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

function failWritesIn(target: string) {
  const rename = fs.renameSync;
  vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
    if (String(to).startsWith(target)) throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" });
    rename(from, to);
  });
}

describe("automatic backups", () => {
  it("keeps the newest five, including the new one", () => {
    for (const day of [1, 2, 3, 4, 5, 6]) fs.writeFileSync(path.join(folder, autoFile(day)), "x");
    expect(backup.runBackup("auto")).toEqual({ success: true });
    const created = "one-finance-auto-2026-01-20_09-30-00.json";
    expect(list()).toEqual([autoFile(3), autoFile(4), autoFile(5), autoFile(6), created]);
    expect(readImport(fs.readFileSync(path.join(folder, created), "utf-8"), "password")).toMatchObject({ databaseVersion: 2, hiddenSymbols: ["TSLA"] });
  });

  it("deletes nothing when the new backup can't be written", () => {
    for (const day of [1, 2, 3, 4, 5]) fs.writeFileSync(path.join(folder, autoFile(day)), "x");
    failWritesIn(folder);
    expect(backup.runBackup("auto").success).toBe(false);
    expect(list()).toEqual([1, 2, 3, 4, 5].map(autoFile));
  });

  it("never deletes the backup it just made, even if the clock went back", () => {
    for (const day of [1, 2, 3, 4, 5]) fs.writeFileSync(path.join(folder, autoFile(day)), "x");
    vi.setSystemTime(new Date(2025, 0, 1, 9, 0, 0));
    backup.runBackup("auto");
    expect(list()).toContain("one-finance-auto-2025-01-01_09-00-00.json");
    expect(list()).toHaveLength(5);
  });

  it("backs up once a day even if the date can't be saved", () => {
    failWritesIn(settingsFile);
    expect(backup.checkAndRunBackup()).toBe(true);
    vi.setSystemTime(new Date(2026, 0, 20, 9, 31, 0));
    expect(backup.checkAndRunBackup()).toBe(false);
    vi.setSystemTime(new Date(2026, 0, 21, 0, 1, 0));
    expect(backup.checkAndRunBackup()).toBe(true);
  });
});

describe("when the next automatic backup is due", () => {
  const isDue = (frequency: string, lastBackupDate: string) => {
    fs.writeFileSync(settingsFile, JSON.stringify({ enabled: true, folder, frequency, lastBackupDate }));
    return backup.checkAndRunBackup();
  };

  it.each([
    ["daily", "2026-01-20", false],
    ["daily", "2026-01-19", true],
    ["weekly", "2026-01-14", false],
    ["weekly", "2026-01-13", true],
    // The clock was once set to 2036, which must not stop backups for ten years.
    ["daily", "2036-01-20", true],
    ["weekly", "2036-01-20", true],
  ])("%s, last on %s: %s", (frequency, last, due) => {
    expect(isDue(frequency, last)).toBe(due);
  });
});

describe("manual backups", () => {
  const manual = (time: string) => `one-finance-manual-2026-01-19_${time}.json`;
  beforeEach(() => {
    fs.writeFileSync(path.join(folder, manual("08-00-00")), "older");
    fs.writeFileSync(path.join(folder, manual("09-00-00")), "latest");
  });

  it("replaces only the latest one on override, and none otherwise", () => {
    backup.runBackup("manual", false);
    expect(list()).toHaveLength(3);
    vi.setSystemTime(new Date(2026, 0, 20, 9, 30, 5));
    backup.runBackup("manual", true);
    expect(list()).toEqual([
      manual("08-00-00"),
      manual("09-00-00"),
      "one-finance-manual-2026-01-20_09-30-05.json",
    ]);
  });

  it("keeps the latest one when the replacement can't be written", () => {
    failWritesIn(folder);
    expect(backup.runBackup("manual", true).success).toBe(false);
    expect(list()).toEqual([manual("08-00-00"), manual("09-00-00")]);
  });
});
