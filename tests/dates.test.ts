import { describe, it, expect, vi, beforeAll, beforeEach, afterEach, afterAll } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { useFinanceStore } from "@/stores/finance";
import { addDaysIso, eachDayIso, formatDayLabel, getDateRange, isoYear, toIsoDateString } from "@/utils";

// Every bug here only shows up west of Greenwich, so pin the zone: CI runs in UTC,
// where the broken code passes.
const originalTz = process.env.TZ;
beforeAll(() => { process.env.TZ = "America/Toronto"; });
afterAll(() => {
  if (originalTz === undefined) delete process.env.TZ;
  else process.env.TZ = originalTz;
});

it("runs in Toronto time", () => {
  expect(new Date("2026-12-30T12:00:00Z").getTimezoneOffset()).toBe(300);
});

describe("formatDayLabel", () => {
  it("labels the day itself, not the day before", () => {
    expect(formatDayLabel("2026-12-01")).toBe("Dec 1");
    expect(formatDayLabel("2026-07-01")).toBe("Jul 1");
  });
});

describe("isoYear", () => {
  it("keeps Jan 1 and Dec 31 in their own year", () => {
    expect(isoYear("2026-01-01")).toBe(2026);
    expect(isoYear("2026-12-31")).toBe(2026);
  });
});

describe("addDaysIso", () => {
  it("crosses month, year and leap-day boundaries", () => {
    expect(addDaysIso("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDaysIso("2027-01-01", -1)).toBe("2026-12-31");
    expect(addDaysIso("2028-02-28", 1)).toBe("2028-02-29");
  });

  it("moves exactly one day across both clock changes", () => {
    expect(addDaysIso("2026-03-08", 1)).toBe("2026-03-09");
    expect(addDaysIso("2026-11-01", 1)).toBe("2026-11-02");
  });
});

describe("eachDayIso", () => {
  it("lists every day once across the spring clock change", () => {
    expect(eachDayIso("2026-03-06", "2026-03-10")).toEqual([
      "2026-03-06", "2026-03-07", "2026-03-08", "2026-03-09", "2026-03-10",
    ]);
  });

  it("is empty when the start is after the end", () => {
    expect(eachDayIso("2026-03-10", "2026-03-09")).toEqual([]);
  });
});

describe("getDateRange last12Months", () => {
  afterEach(() => { vi.useRealTimers(); });

  it.each([
    ["2026-12-30", "2025-12-31"],
    ["2026-12-31", "2026-01-01"],
    ["2028-02-28", "2027-03-01"],
    ["2028-02-29", "2027-03-01"],
    ["2029-02-28", "2028-03-01"],
  ])("on %s starts at %s", (today, start) => {
    vi.useFakeTimers({ now: new Date(`${today}T21:00:00-05:00`), toFake: ["Date"] });
    const { startDate, endDate } = getDateRange("last12Months");
    expect([toIsoDateString(startDate), toIsoDateString(endDate)]).toEqual([start, today]);
  });
});

describe("finance store", () => {
  const api: Record<string, ReturnType<typeof vi.fn>> = {};

  const stubApi = (overrides: Record<string, unknown> = {}) => {
    const defaults: Record<string, unknown> = {
      getAccounts: [{ id: 1, accountName: "TFSA", accountTypeId: 9, startingBalance: 1000 }],
      getAccountTypes: [{ id: 9, type: "Registered", classification: "investment" }],
      getTransactions: [],
      getAllTransactions: [],
      getInvestmentHoldings: [{ id: 5, accountId: 1, symbol: "KO", quantity: 10, lastPrice: 95, currency: "USD", sectorWeightings: "{}" }],
      getInvestmentAdjustments: [],
      getAllInvestmentTransactions: [{ id: 1, holdingId: 5, date: "2026-12-29", type: "buy", quantity: 10, price: 90, fees: 0, fxRate: 1 }],
      getInvestmentDividends: [],
      getGlobalInvestmentHistory: [],
      recomputeTradeFxRates: 0,
      syncDividends: { created: 0, earliestByAccount: {} },
      getQuotes: [{ symbol: "KO", price: 95, previousClose: 94, currency: "USD", updatedAt: "" }],
      getHistoricalPrices: [{ date: "2026-12-29", close: 91 }],
      updateInvestmentHolding: true,
      bulkUpsertInvestmentHistory: true,
      ...overrides,
    };
    for (const [name, value] of Object.entries(defaults)) {
      api[name] = vi.fn(async () => structuredClone(value));
    }
    vi.stubGlobal("window", { electronAPI: api });
  };

  const refreshAt = async (isoInstant: string) => {
    vi.useFakeTimers({ now: new Date(isoInstant), toFake: ["Date"] });
    const store = useFinanceStore();
    await store.fetchAccountTypes();
    await store.fetchInvestmentHoldings();
    await store.refreshInvestmentPrices();
    return api.bulkUpsertInvestmentHistory.mock.calls[0]?.[1] as { date: string; totalValue: number }[] | undefined;
  };

  beforeEach(() => {
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} });
    vi.spyOn(console, "log").mockImplementation(() => {});
    setActivePinia(createPinia());
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("puts Jan 1 transactions in the right year", async () => {
    stubApi({ getTransactions: [{ id: 1, date: "2025-12-31" }, { id: 2, date: "2026-01-01" }, { id: 3, date: "2027-01-01" }], getMonthlyTrends: [] });
    const store = useFinanceStore();
    await store.selectYear(2026);
    expect(store.transactions.map(t => t.id)).toEqual([2]);
  });

  it("does not save portfolio history under tomorrow's date in the evening", async () => {
    stubApi();
    const rows = await refreshAt("2026-12-30T21:00:00-05:00");
    expect(rows?.map(r => r.date)).toEqual(["2026-12-29", "2026-12-30"]);
    // Yesterday uses its close, today the live price: 1000 - 900 cash + 10 shares
    expect(rows?.map(r => r.totalValue)).toEqual([1010, 1050]);
  });

  it("still updates today when 2.0.0 left a row dated tomorrow", async () => {
    stubApi({ getGlobalInvestmentHistory: [{ id: 1, accountId: 1, date: "2026-12-31", totalValue: 1 }] });
    const rows = await refreshAt("2026-12-30T21:30:00-05:00");
    expect(rows?.map(r => r.date)).toEqual(["2026-12-30"]);
  });

  it("recalculates history from the earliest missed dividend that was added", async () => {
    stubApi({
      getGlobalInvestmentHistory: [{ id: 1, accountId: 1, date: "2026-12-30", totalValue: 1 }],
      createInvestmentDividend: { id: 1 },
    });
    vi.useFakeTimers({ now: new Date("2026-12-30T21:00:00-05:00"), toFake: ["Date"] });
    const store = useFinanceStore();
    await store.fetchAccountTypes();
    await store.fetchInvestmentHoldings();
    const row = { holdingId: 5, accountId: 1, symbol: "KO", perShare: 0.5, amount: 5, currency: "USD", fxRate: 1, overlap: null };
    await store.addMissedDividends([{ ...row, date: "2026-12-29" }, { ...row, date: "2026-12-28" }]);
    expect(api.createInvestmentDividend.mock.calls[0][0]).toEqual({
      holdingId: 5, date: "2026-12-29", perShare: 0.5, amount: 5, currency: "USD", fxRate: 1, source: "auto",
    });
    const saved = api.bulkUpsertInvestmentHistory.mock.calls[0][1] as { date: string }[];
    expect(saved.map(r => r.date)).toEqual(["2026-12-28", "2026-12-29", "2026-12-30"]);
  });

  it("uses the previous close when history starts on a day the market was closed", async () => {
    const closes = [{ date: "2026-12-24", close: 90 }, { date: "2026-12-28", close: 92 }];
    stubApi({
      getGlobalInvestmentHistory: [{ id: 1, accountId: 1, date: "2026-12-25", totalValue: 1 }],
      getAllInvestmentTransactions: [{ id: 1, holdingId: 5, date: "2026-12-01", type: "buy", quantity: 10, price: 90, fees: 0, fxRate: 1 }],
    });
    api.getHistoricalPrices.mockImplementation(async (_symbol: string, from: string) => closes.filter(c => c.date >= from));
    const rows = await refreshAt("2026-12-28T21:00:00-05:00");
    expect(rows?.[0]).toEqual({ date: "2026-12-25", totalValue: 1000 });
  });

  it("stamps price alerts with the local day, so each fires once per day", async () => {
    stubApi({
      getInvestmentHoldings: [{ id: 5, accountId: 1, symbol: "KO", quantity: 10, lastPrice: 95, currency: "USD", sectorWeightings: "{}", alertDailyPct: 1 }],
      showPriceAlerts: true,
    });
    await refreshAt("2026-12-30T21:00:00-05:00");
    expect(api.updateInvestmentHolding.mock.calls[0][1].alertDailyNotified).toBe("2026-12-30");
  });
});
