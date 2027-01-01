import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import fs from "node:fs";
import path from "node:path";

// Runs electron/db.ts with the real database driver, on copies of files from a released version.
const { userData } = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const [nodeFs, os, nodePath] = [require("node:fs"), require("node:os"), require("node:path")];
  return { userData: nodeFs.mkdtempSync(nodePath.join(os.tmpdir(), "onefinance-db-")) as string };
});
vi.mock("electron", () => ({ app: { getPath: () => userData } }));

import * as db from "../electron/db";

const PASSWORD = "Tëst pass'word 1";
const dbFile = path.join(userData, "one-finance.db");
const pragma = (sql: string) => db.getDb().pragma(sql, { simple: true });

function unlock(password: string) {
  db.openDatabase(password);
  db.initializeDatabase();
}

beforeEach(() => {
  db.lockDatabase();
  for (const file of fs.readdirSync(userData)) fs.rmSync(path.join(userData, file));
});
afterEach(() => db.lockDatabase());
afterAll(() => fs.rmSync(userData, { recursive: true, force: true }));

describe("a database made by v2.1.0", () => {
  beforeEach(() => fs.copyFileSync(path.join(__dirname, "fixtures", "v2.1.0", "one-finance.db"), dbFile));

  it("opens with all its data", () => {
    unlock(PASSWORD);
    expect(pragma("integrity_check")).toBe("ok");
    expect(pragma("journal_mode")).toBe("wal");
    expect(db.getDatabaseVersion()).toBe(2);

    const transactions = db.getAllTransactions();
    expect(transactions).toHaveLength(4);
    expect(transactions).toContainEqual(expect.objectContaining({ title: "Groceries, it's 5 o'clock", amount: 82.37, notes: "日本 🍜" }));
    expect(db.getAccounts().map((a) => a.accountName)).toEqual(expect.arrayContaining(["Everyday", "Rainy Day", "Card", "Broker"]));
    expect(db.getAllInvestmentTransactions()).toEqual([expect.objectContaining({ quantity: 10, price: 10, fees: 1, currency: "USD", fxRate: 1.35 })]);
    expect(db.getInvestmentDividends()).toEqual([expect.objectContaining({ amount: 2.5, perShare: 0.25, fxRate: 1.36 })]);
    for (const rows of [db.getRecurringTransactions(), db.getBudgets(), db.getSavingsGoals(), db.getCategorizationRules()]) {
      expect(rows).toHaveLength(1);
    }
  });

  it("keeps the stocks that are hidden from the watchlist", () => {
    unlock(PASSWORD);
    expect(db.getHiddenSymbols()).toEqual([]);
    db.setHiddenSymbols(["TSLA", "BRK-B"]);
    db.lockDatabase();
    unlock(PASSWORD);
    expect(db.getHiddenSymbols()).toEqual(["TSLA", "BRK-B"]);
  });

  it("has nothing left of a holding that was bought and sold in fractions", () => {
    unlock(PASSWORD);
    const holding = db.createInvestmentHolding({ ...db.getInvestmentHoldings()[0], symbol: "NEW", quantity: 0 });
    const trade = { holdingId: holding.id, date: "2026-01-02", price: 10, fees: 0 };
    db.createInvestmentTransaction({ ...trade, type: "buy", quantity: 0.1 });
    db.createInvestmentTransaction({ ...trade, type: "buy", quantity: 0.2 });
    db.createInvestmentTransaction({ ...trade, type: "sell", quantity: 0.3 });
    expect(db.getInvestmentHoldings().find((h) => h.symbol === "NEW")?.quantity).toBe(0);
  });

  it("finds transactions without a category, but not plain transfers", () => {
    unlock(PASSWORD);
    const [from, to] = db.getAccounts().map((a) => a.id);
    const [category, otherCategory] = db.getCategories().map((c) => c.id);
    const base = { amount: 5, date: "2026-06-10", accountId: from };
    db.createTransaction({ ...base, title: "no label", type: "expense" });
    db.createTransaction({ ...base, title: "label", type: "expense", categoryId: category });
    db.createTransaction({ ...base, title: "other label", type: "expense", categoryId: otherCategory });
    db.createTransaction({ ...base, title: "plain transfer", type: "transfer", transferAccountId: to });
    db.createTransaction({ ...base, title: "debt payment", type: "transfer", transferAccountId: to, isExpenseTransfer: true });

    const titles = (options: object) =>
      db.searchTransactions({ fromDate: "2026-06-10", toDate: "2026-06-10", ...options }).map((t) => t.title).sort();
    expect(titles({ uncategorized: true })).toEqual(["debt payment", "no label"]);
    expect(titles({ uncategorized: true, categoryIds: [category] })).toEqual(["debt payment", "label", "no label"]);
    expect(titles({ categoryIds: [category] })).toEqual(["label"]);
    expect(titles({ uncategorized: true, type: "expense", text: "no" })).toEqual(["no label"]);
  });

  it("is refused with a wrong password and left unchanged", () => {
    const before = fs.readFileSync(dbFile);
    expect(() => db.openDatabase("another password")).toThrow(db.WrongPasswordError);
    expect(db.isUnlocked()).toBe(false);
    expect(fs.readFileSync(dbFile).equals(before)).toBe(true);
    unlock(PASSWORD);
    expect(db.getAllTransactions()).toHaveLength(4);
  });

  it("can be changed and given a new password", () => {
    unlock(PASSWORD);
    db.setMeta("test", "kept");
    db.rekeyDatabase("it's new");
    expect(pragma("journal_mode")).toBe("wal");
    db.lockDatabase();

    expect(() => db.openDatabase(PASSWORD)).toThrow(db.WrongPasswordError);
    unlock("it's new");
    expect(pragma("integrity_check")).toBe("ok");
    expect(db.getMeta("test")).toBe("kept");
    expect(db.getAllTransactions()).toHaveLength(4);
  });

  it.each([
    ["deleted", "copyFileSync", (copy: string) => fs.rmSync(copy)],
    ["emptied", "copyFileSync", (copy: string) => fs.truncateSync(copy)],
    ["emptied after the checks", "fsyncSync", (copy: string) => fs.truncateSync(copy)],
  ] as const)("keeps its data when the re-encrypted copy is %s by something else", (_name, step, damage) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    unlock(PASSWORD);
    const original = fs[step] as (...args: unknown[]) => void;
    vi.spyOn(fs, step).mockImplementation((...args: unknown[]) => {
      original(...args);
      damage(`${dbFile}.rekey`);
    });
    expect(() => db.rekeyDatabase("it's new")).toThrow();
    vi.restoreAllMocks();
    expect(db.getAllTransactions()).toHaveLength(4);
    db.lockDatabase();
    unlock(PASSWORD);
    expect(db.getAllTransactions()).toHaveLength(4);
  });
});

it("creates a new database that is encrypted on disk", () => {
  expect(db.hasEncryptedDatabase()).toBe(false);
  unlock(PASSWORD);
  db.setMeta("marker", "findable-text");
  db.lockDatabase();

  expect(db.hasEncryptedDatabase()).toBe(true);
  expect(fs.readFileSync(dbFile, "latin1")).not.toContain("SQLite format 3");
  expect(fs.readFileSync(dbFile, "latin1")).not.toContain("findable-text");
  unlock(PASSWORD);
  expect(db.getMeta("marker")).toBe("findable-text");
});
