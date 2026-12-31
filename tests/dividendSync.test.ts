import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { findMissedDividends, syncDividends } from "../electron/dividendSync";
import { TRADE_OFFSET_NOTES } from "@/utils";
import type { InvestmentDividend, InvestmentHolding, InvestmentTransaction } from "@/types";

const state = vi.hoisted(() => ({
  holdings: [] as any[],
  trades: [] as any[],
  dividends: [] as any[],
  adjustments: [] as any[],
  yahooEvents: [] as { date: string; perShare: number }[],
  fetch: vi.fn(),
}));

vi.mock("../electron/db", () => ({
  getInvestmentHoldings: () => structuredClone(state.holdings),
  getAllInvestmentTransactions: () => state.trades,
  getInvestmentDividends: () => [...state.dividends],
  getInvestmentAdjustments: () => state.adjustments,
  createInvestmentDividend: (d: Omit<InvestmentDividend, "id">) => {
    const row = { id: state.dividends.length + 1, ...d };
    state.dividends.push(row);
    return row;
  },
  updateInvestmentHolding: (id: number, data: Partial<InvestmentHolding>) =>
    Object.assign(state.holdings.find(h => h.id === id), data),
}));

// Behaves like Yahoo: an ex-date is stamped at the 14:30 UTC market open and only
// listed once the market has opened, and the end of the requested range is excluded.
vi.mock("../electron/finance", () => ({
  getHistoricalFxRates: async (_f: string, _t: string, dates: string[]) => new Map(dates.map(d => [d, 1.4])),
  getDividendEvents: state.fetch,
}));

const yahoo = async (_symbol: string, since: string, until: string) =>
  state.yahooEvents.filter(e => {
    const at = Date.parse(`${e.date}T14:30:00Z`);
    return at >= Date.parse(since) && at < Date.parse(until) && at <= Date.now();
  });

const openAppAt = async (instant: string) => {
  vi.setSystemTime(new Date(instant));
  return syncDividends("CAD");
};

const holding = (over: Partial<InvestmentHolding> = {}) =>
  ({ id: 1, accountId: 7, symbol: "KO", quantity: 10, currency: "USD", divSyncedThrough: null, ...over }) as InvestmentHolding;
const buy = (over: Partial<InvestmentTransaction> = {}) =>
  ({ id: 1, holdingId: 1, date: "2026-11-02", type: "buy", quantity: 10, price: 70, fees: 0, ...over }) as InvestmentTransaction;
const captured = () => state.dividends.map(d => d.date);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  state.holdings = [holding()];
  state.trades = [buy()];
  state.dividends = [];
  state.adjustments = [];
  state.yahooEvents = [{ date: "2026-12-01", perShare: 0.5 }];
  state.fetch.mockReset().mockImplementation(yahoo);
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("syncDividends", () => {
  it.each([
    ["every morning, before the market opens", "T08:00:00-05:00"],
    ["every afternoon", "T15:00:00-05:00"],
    ["every evening, after midnight UTC", "T21:00:00-05:00"],
  ])("captures a dividend exactly once when the app is opened %s", async (_label, time) => {
    for (const day of ["2026-11-29", "2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03"]) {
      await openAppAt(day + time);
    }
    expect(state.dividends).toHaveLength(1);
    expect(state.dividends[0]).toMatchObject({ date: "2026-12-01", amount: 5, currency: "USD", fxRate: 1.4, source: "auto" });
  });

  it("captures a dividend that fell while the app was closed", async () => {
    await openAppAt("2026-11-20T10:00:00-05:00");
    const result = await openAppAt("2026-12-15T10:00:00-05:00");
    expect(captured()).toEqual(["2026-12-01"]);
    expect(result).toEqual({ created: 1, earliestByAccount: { 7: "2026-12-01" } });
  });

  it("fetches each symbol at most once per day", async () => {
    await openAppAt("2026-12-10T09:00:00-05:00");
    await openAppAt("2026-12-10T12:00:00-05:00");
    await openAppAt("2026-12-10T18:30:00-05:00");
    expect(state.fetch).toHaveBeenCalledTimes(1);
  });

  it("does not bring back a dividend the user deleted", async () => {
    await openAppAt("2026-12-02T10:00:00-05:00");
    expect(captured()).toEqual(["2026-12-01"]);
    state.dividends = [];
    await openAppAt("2026-12-03T10:00:00-05:00");
    await openAppAt("2026-12-04T10:00:00-05:00");
    expect(captured()).toEqual([]);
  });

  it("retries the same days after a failed fetch", async () => {
    await openAppAt("2026-11-30T10:00:00-05:00");
    state.fetch.mockRejectedValueOnce(new Error("offline"));
    await openAppAt("2026-12-02T10:00:00-05:00");
    expect(captured()).toEqual([]);
    await openAppAt("2026-12-02T11:00:00-05:00");
    expect(captured()).toEqual(["2026-12-01"]);
  });

  it("ignores dividends from before the first trade", async () => {
    state.trades = [buy({ date: "2026-12-02" })];
    await openAppAt("2026-12-10T10:00:00-05:00");
    expect(captured()).toEqual([]);
  });

  it("skips a holding bought today until tomorrow", async () => {
    state.trades = [buy({ date: "2026-12-10" })];
    await openAppAt("2026-12-10T10:00:00-05:00");
    expect(state.fetch).not.toHaveBeenCalled();
    await openAppAt("2026-12-11T10:00:00-05:00");
    expect(state.fetch).toHaveBeenCalledTimes(1);
  });

  it("stops fetching a sold-out holding once its last trade has been checked", async () => {
    state.holdings = [holding({ quantity: 0 })];
    state.trades = [buy(), buy({ id: 2, date: "2026-12-05", type: "sell" })];
    await openAppAt("2026-12-10T10:00:00-05:00");
    expect(captured()).toEqual(["2026-12-01"]);
    await openAppAt("2026-12-11T10:00:00-05:00");
    expect(state.fetch).toHaveBeenCalledTimes(1);
  });
});

describe("findMissedDividends", () => {
  const check = (instant = "2026-12-30T10:00:00-05:00") => {
    vi.setSystemTime(new Date(instant));
    return findMissedDividends("CAD");
  };

  it("finds what the old daily sync skipped, and saves nothing", async () => {
    state.holdings = [holding({ divSyncedThrough: "2026-12-30" })];
    const { missed } = await check();
    expect(missed).toEqual([{
      holdingId: 1, accountId: 7, symbol: "KO", date: "2026-12-01",
      perShare: 0.5, amount: 5, currency: "USD", fxRate: 1.4, overlap: null,
    }]);
    expect(state.dividends).toEqual([]);
    expect(state.holdings[0].divSyncedThrough).toBe("2026-12-30");
  });

  it("leaves out dividends already recorded, automatically or by hand", async () => {
    state.yahooEvents.push({ date: "2026-12-15", perShare: 0.5 });
    state.dividends = [
      { holdingId: 1, date: "2026-12-01", source: "auto" },
      { holdingId: 1, date: "2026-12-15", source: "manual" },
    ];
    expect((await check()).missed).toEqual([]);
  });

  it("flags a hand-entered dividend dated when it was paid", async () => {
    state.dividends = [{ holdingId: 1, date: "2026-12-15", source: "manual" }];
    expect((await check()).missed[0].overlap).toEqual({ kind: "dividend", date: "2026-12-15" });
  });

  it("flags a later cash adjustment in the same account only", async () => {
    state.adjustments = [
      { accountId: 7, date: "2026-11-20" },
      { accountId: 8, date: "2026-12-05" },
    ];
    expect((await check()).missed[0].overlap).toBeNull();
    // Written by the app when a trade is logged without affecting cash
    state.adjustments.push({ accountId: 7, date: "2026-12-10", notes: TRADE_OFFSET_NOTES.trade });
    expect((await check()).missed[0].overlap).toBeNull();
    state.adjustments.push({ accountId: 7, date: "2026-12-20" });
    expect((await check()).missed[0].overlap).toEqual({ kind: "cash", date: "2026-12-20" });
  });

  it("sizes each payout by the shares held that day and skips days with none", async () => {
    state.holdings = [holding({ quantity: 0 }), holding({ id: 2, accountId: 8, quantity: 4 })];
    state.trades = [
      buy(), buy({ id: 2, date: "2026-11-25", type: "sell", quantity: 10 }),
      buy({ id: 3, holdingId: 2, date: "2026-11-25", quantity: 4 }),
    ];
    const { missed } = await check();
    expect(missed.map(m => [m.holdingId, m.amount])).toEqual([[2, 2]]);
    expect(state.fetch).toHaveBeenCalledTimes(1);
  });

  it("does not offer today's dividend, which the daily sync will pick up", async () => {
    expect((await check("2026-12-01T15:00:00-05:00")).missed).toEqual([]);
  });

  it("reports symbols it could not check instead of implying they are fine", async () => {
    state.fetch.mockRejectedValue(new Error("offline"));
    expect(await check()).toEqual({ missed: [], failedSymbols: ["KO"] });
  });
});
