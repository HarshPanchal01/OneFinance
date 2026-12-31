import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { useFinanceStore } from "@/stores/finance";
import type { ImportData } from "@/utils";

interface Row { id: number; [key: string]: any }

// Two accounts with a holding each, kept in memory like the real tables.
let tables: { accountTypes: Row[]; accounts: Row[]; holdings: Row[]; trades: Row[] };

const insert = (table: Row[], row: object) => {
  const saved = { ...row, id: Math.max(0, ...table.map(r => r.id)) + 1 };
  table.push(saved);
  return structuredClone(saved);
};

const api: Record<string, (...args: any[]) => Promise<any>> = {
  getAccounts: async () => structuredClone(tables.accounts),
  getAccountTypes: async () => structuredClone(tables.accountTypes),
  insertAccount: async (account) => insert(tables.accounts, account).id,
  // Filters like the old query did, so asking for one account's holdings shows up here.
  getInvestmentHoldings: async (accountId?: number) =>
    structuredClone(tables.holdings.filter(h => !accountId || h.accountId === accountId)),
  createInvestmentHolding: async (holding) => insert(tables.holdings, holding),
  updateInvestmentHolding: async (id, data) => Object.assign(tables.holdings.find(h => h.id === id)!, data),
  createInvestmentTransaction: async (trade) => {
    tables.holdings.find(h => h.id === trade.holdingId)!.quantity += trade.quantity;
    return insert(tables.trades, trade);
  },
  getAllInvestmentTransactions: async () => structuredClone(tables.trades),
  recomputeTradeFxRates: async () => 0,
  setHiddenSymbols: async () => true,
};
for (const name of [
  "getAllTransactions", "getTransactions", "getInvestmentTransactions", "getInvestmentAdjustments", "getInvestmentDividends",
  "getGlobalInvestmentHistory", "getBudgets", "getSavingsGoals", "getCategorizationRules",
]) api[name] = async () => [];

const holding = { name: "", quantity: 0, lastPrice: 10, lastUpdated: "", currency: null, sectorWeightings: "{}" };
const symbols = () => useFinanceStore().investmentHoldings.map(h => h.symbol).sort();

beforeEach(async () => {
  tables = {
    accountTypes: [{ id: 9, type: "Registered", classification: "investment" }],
    accounts: [
      { id: 1, accountName: "TFSA", accountTypeId: 9, startingBalance: 1000 },
      { id: 2, accountName: "RRSP", accountTypeId: 9, startingBalance: 1000 },
    ],
    holdings: [
      { ...holding, id: 1, accountId: 1, symbol: "KO", quantity: 5 },
      { ...holding, id: 2, accountId: 2, symbol: "VOO", quantity: 5 },
    ],
    trades: [],
  };
  vi.stubGlobal("window", { electronAPI: api });
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} });
  vi.spyOn(console, "log").mockImplementation(() => {});
  setActivePinia(createPinia());
  const store = useFinanceStore();
  await store.fetchAccountTypes();
  await store.fetchAccounts();
  await store.fetchInvestmentHoldings();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the list of holdings keeps every account", () => {
  it("after adding a holding", async () => {
    await useFinanceStore().addInvestmentHolding({ ...holding, accountId: 1, symbol: "AAPL" });
    expect(symbols()).toEqual(["AAPL", "KO", "VOO"]);
  });

  it("after adding a trade", async () => {
    const store = useFinanceStore();
    await store.addInvestmentTransaction({ holdingId: 1, date: "2026-12-30", type: "buy", quantity: 3, price: 10, fees: 0 });
    expect(symbols()).toEqual(["KO", "VOO"]);
    expect(store.investmentHoldings.find(h => h.symbol === "KO")?.quantity).toBe(8);
  });
});

describe("an import", () => {
  const file = () => ({
    databaseVersion: 2,
    accountTypes: tables.accountTypes,
    accounts: [
      { id: 11, accountName: "FHSA", accountTypeId: 9, startingBalance: 1000 },
      { id: 12, accountName: "RESP", accountTypeId: 9, startingBalance: 1000 },
    ],
    categories: [], transactions: [], ledgerYears: [],
    investmentHoldings: [
      { ...holding, id: 21, accountId: 11, symbol: "MSFT", quantity: 7 },
      { ...holding, id: 22, accountId: 12, symbol: "SHOP", quantity: 2 },
    ],
    investmentTransactions: [
      { id: 1, holdingId: 21, date: "2026-12-01", type: "buy", quantity: 7, price: 10, fees: 0 },
      { id: 2, holdingId: 22, date: "2026-12-01", type: "buy", quantity: 2, price: 10, fees: 0 },
    ],
  }) as unknown as ImportData;

  it("leaves every holding in the list, with the quantities and balances from the file", async () => {
    const store = useFinanceStore();
    expect(await store.importDatabaseData(file())).toBe(true);
    expect(symbols()).toEqual(["KO", "MSFT", "SHOP", "VOO"]);
    expect(store.investmentHoldings.find(h => h.symbol === "MSFT")?.quantity).toBe(7);
    // 1000 in cash, 70 of it spent on shares that are still worth 70
    expect(store.accounts.find(a => a.accountName === "FHSA")?.balance).toBe(1000);
  });

  it("that fails halfway still leaves every saved holding in the list", async () => {
    const data = file();
    data.investmentTransactions![1].holdingId = 99;
    expect(await useFinanceStore().importDatabaseData(data)).toBe(false);
    expect(symbols()).toEqual(["KO", "MSFT", "SHOP", "VOO"]);
  });
});
