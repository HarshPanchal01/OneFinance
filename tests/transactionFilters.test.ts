import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { useFinanceStore } from "@/stores/finance";
import type { LedgerMonth, SearchOptions } from "@/types";

interface Row { id: number; title: string; date: string; accountId: number; amount: number; type: string }

// Filters like the real queries do, on rows kept in memory.
let rows: Row[];
const newestFirst = (list: Row[]) => structuredClone(list).sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id);

const api: Record<string, (...args: any[]) => Promise<any>> = {
  getTransactions: async (month?: LedgerMonth | null) =>
    newestFirst(rows.filter(r => !month || r.date.startsWith(`${month.year}-${String(month.month).padStart(2, "0")}`))),
  getAllTransactions: async () => newestFirst(rows),
  searchTransactions: async (options: SearchOptions) => {
    structuredClone(options); // IPC throws on a reactive object
    return newestFirst(rows.filter(r =>
      (!options.accountIds?.length || options.accountIds.includes(r.accountId)) &&
      (!options.text || r.title.includes(options.text)) &&
      (!options.fromDate || r.date >= options.fromDate) &&
      (!options.toDate || r.date <= options.toDate)));
  },
  createTransaction: async (row) => {
    const saved = { ...row, id: rows.length + 1 };
    rows.push(saved);
    return structuredClone(saved);
  },
  updateTransaction: async (id, changes) => structuredClone(Object.assign(rows.find(r => r.id === id)!, changes)),
  getMonthlyTrends: async () => [],
};

const row = (title: string, date: string, accountId: number) => ({ title, date, accountId, amount: 10, type: "expense" as const });
const store = () => useFinanceStore();
// What the Transactions view lists
const shown = () => (store().searchResults ?? store().transactions).map(t => t.title);

beforeEach(() => {
  rows = [
    { id: 1, ...row("May card", "2026-05-31", 1) },
    { id: 2, ...row("June card", "2026-06-01", 1) },
    { id: 3, ...row("June cash", "2026-06-30", 2) },
    { id: 4, ...row("July card", "2026-07-01", 1) },
  ];
  vi.stubGlobal("window", { electronAPI: api });
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} });
  vi.spyOn(console, "log").mockImplementation(() => {});
  setActivePinia(createPinia());
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the filtered list stays current", () => {
  it("after adding a transaction that matches", async () => {
    await store().searchTransactions({ accountIds: [2] });
    await store().addTransaction(row("new", "2026-06-15", 2));
    expect(shown()).toEqual(["June cash", "new"]);
  });

  it("after adding one that doesn't match", async () => {
    await store().searchTransactions({ accountIds: [2] });
    await store().addTransaction(row("new", "2026-06-15", 1));
    expect(shown()).toEqual(["June cash"]);
  });

  it("after an edit that moves a transaction out of it", async () => {
    await store().searchTransactions({ accountIds: [2] });
    await store().editTransaction(3, { accountId: 1 });
    expect(shown()).toEqual([]);
  });

  it("after a transaction was posted in the background", async () => {
    await store().searchTransactions({ accountIds: [2] });
    rows.push({ id: 5, ...row("scheduled", "2026-08-01", 2) });
    await store().reloadTransactions();
    expect(shown()).toEqual(["scheduled", "June cash"]);
  });

  it("when adding to the same month of another year", async () => {
    await store().selectPeriod(2026, 6);
    await store().addTransaction(row("last year", "2025-06-15", 1));
    await store().addTransaction(row("this year", "2026-06-15", 1));
    expect(shown()).toEqual(["June cash", "this year", "June card"]);
  });
});

describe("the sidebar's period is part of the filter", () => {
  it.each([
    [2026, 2, "2026-02-01", "2026-02-28"],
    [2028, 2, "2028-02-01", "2028-02-29"],
    [2026, 12, "2026-12-01", "2026-12-31"],
  ])("covers all of %i-%i", async (year, month, fromDate, toDate) => {
    await store().selectPeriod(year, month);
    expect(store().periodRange).toEqual({ fromDate, toDate });
  });

  it("covers a whole year", async () => {
    await store().selectYear(2026);
    expect(store().periodRange).toEqual({ fromDate: "2026-01-01", toDate: "2026-12-31" });
  });

  it("combines with other filters, whichever comes first", async () => {
    await store().selectPeriod(2026, 6);
    await store().updateTransactionFilter({ accountIds: [1] });
    expect(shown()).toEqual(["June card"]);
    await store().selectPeriod(2026, 7);
    expect(shown()).toEqual(["July card"]);
    await store().clearPeriod();
    expect(shown()).toEqual(["July card", "June card", "May card"]);
  });

  it("is replaced by a date filter, and replaces one", async () => {
    await store().selectPeriod(2026, 6);
    await store().updateTransactionFilter({ accountIds: [1], fromDate: "2026-05-01", toDate: "2026-06-30" });
    expect(store().periodRange).toBeNull();
    expect(shown()).toEqual(["June card", "May card"]);
    await store().selectPeriod(2026, 7);
    expect(store().transactionFilter?.fromDate).toBeNull();
    expect(shown()).toEqual(["July card"]);
  });

  it("is cleared together with everything else", async () => {
    await store().selectPeriod(2026, 6);
    await store().updateTransactionFilter({ text: "card" });
    await store().clearAllFilters();
    expect(store().isSearching).toBe(false);
    expect(shown()).toEqual(["July card", "June cash", "June card", "May card"]);
  });
});

it("keeps the old list until the first results arrive", async () => {
  await store().reloadTransactions();
  const search = store().searchTransactions({ accountIds: [2] });
  expect(shown()).toHaveLength(4);
  await search;
  expect(shown()).toEqual(["June cash"]);
});

describe("a search ends", () => {
  it.each<[string, SearchOptions]>([
    ["when the last filter is removed", { accountIds: [], categoryIds: [], uncategorized: false, sortOrder: "desc" }],
    ["when the text is only spaces", { text: "  ", type: null, fromDate: null, minAmount: null, maxAmount: null }],
  ])("%s", async (_name, options) => {
    await store().searchTransactions({ accountIds: [1] });
    await store().searchTransactions(options);
    expect(store().isSearching).toBe(false);
  });

  it.each<[string, SearchOptions]>([
    ["a schedule", { recurringId: 3 }],
    ["missing labels", { uncategorized: true }],
    ["an amount of zero", { minAmount: 0 }],
    ["another order", { sortOrder: "asc" }],
  ])("but not while it is for %s", async (_name, options) => {
    await store().searchTransactions(options);
    expect(store().isSearching).toBe(true);
  });
});
