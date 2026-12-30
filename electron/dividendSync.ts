import { InvestmentHolding, InvestmentTransaction, MissedDividend } from "@/types";
import { addDaysIso, sharesHeldOn, TRADE_OFFSET_NOTES } from "@/utils";
import {
  createInvestmentDividend,
  getAllInvestmentTransactions,
  getInvestmentAdjustments,
  getInvestmentDividends,
  getInvestmentHoldings,
  updateInvestmentHolding,
} from "./db";
import { getDividendEvents, getHistoricalFxRates } from "./finance";

function groupTradesByHolding(): Map<number, InvestmentTransaction[]> {
  const byHolding = new Map<number, InvestmentTransaction[]>();
  for (const t of getAllInvestmentTransactions()) {
    const list = byHolding.get(t.holdingId) ?? [];
    list.push(t);
    byHolding.set(t.holdingId, list);
  }
  return byHolding;
}

const firstDateOf = (trades: InvestmentTransaction[] = []) => trades.map(t => t.date).sort()[0] ?? '';
const lastDateOf = (trades: InvestmentTransaction[] = []) => trades.map(t => t.date).sort().at(-1) ?? '';

// Auto-capture dividends from Yahoo chart() events. Rides the renderer's 30-min
// refresh cycle but fetches at most once per symbol per day, and markers only
// advance after a successful fetch, so an offline run retries its whole window.
//
// Only finished days are processed: Yahoo leaves out the end of the requested range
// and lists an ex-date only once the market opens, so marking the current day as
// synced would skip its dividend for good. Days are UTC because Yahoo's are.
//
// Returns the earliest inserted date per account so the caller can extend its
// history backfill to it.
export async function syncDividends(userCurrency: string) {
  const today = new Date().toISOString().split('T')[0];
  const lastFinishedDay = addDaysIso(today, -1);
  const holdings = getInvestmentHoldings();
  const existingDividends = getInvestmentDividends();

  const tradesByHolding = groupTradesByHolding();
  const firstTradeDate = (hId: number) => firstDateOf(tradesByHolding.get(hId));
  const lastTradeDate = (hId: number) => lastDateOf(tradesByHolding.get(hId));

  // A holding needs a sync when it has unchecked finished days, has trade history
  // to size payouts against, and could still have held shares in the window —
  // sold-out holdings stop costing a daily fetch once the marker passes
  // their last trade.
  const needsSync = (h: InvestmentHolding) => {
    if (h.divSyncedThrough && h.divSyncedThrough >= lastFinishedDay) return false;
    const firstTrade = firstTradeDate(h.id);
    if (!firstTrade || firstTrade > lastFinishedDay) return false;
    if (h.quantity > 0) return true;
    return !h.divSyncedThrough || h.divSyncedThrough <= lastTradeDate(h.id);
  };

  const bySymbol = new Map<string, InvestmentHolding[]>();
  for (const h of holdings) {
    if (!needsSync(h)) continue;
    const list = bySymbol.get(h.symbol) ?? [];
    list.push(h);
    bySymbol.set(h.symbol, list);
  }

  let created = 0;
  const earliestByAccount: Record<number, string> = {};

  for (const [symbol, syncHoldings] of bySymbol) {
    // One fetch per symbol, from the oldest un-synced point across its holdings
    const since = syncHoldings
      .map(h => h.divSyncedThrough ?? firstTradeDate(h.id))
      .sort()[0];
    let events: { date: string; perShare: number }[];
    try {
      events = await getDividendEvents(symbol, since, today);
    } catch (e) {
      console.error(`[Dividends] Event fetch failed for ${symbol}:`, e);
      continue;
    }

    // Size each payout per holding, then resolve pay-date FX in one batch
    // per currency (holdings of one symbol share the quote currency)
    const pendingByHolding = new Map<number, { date: string; perShare: number; amount: number }[]>();
    const datesByCurrency = new Map<string, Set<string>>();
    for (const h of syncHoldings) {
      const trades = tradesByHolding.get(h.id) ?? [];
      const firstTrade = firstTradeDate(h.id);
      const pending: { date: string; perShare: number; amount: number }[] = [];
      for (const ev of events) {
        // Respect each holding's own window so a user-deleted auto row isn't
        // resurrected by a sibling holding's wider fetch span. divSyncedThrough
        // is INCLUSIVE (synced through & including it) — skip on-or-before it so
        // a deleted boundary-date row doesn't come back; the never-synced case
        // falls back to first ownership (skip strictly before the first trade).
        if (h.divSyncedThrough ? ev.date <= h.divSyncedThrough : ev.date < firstTrade) continue;
        if (ev.date > lastFinishedDay) continue;
        const shares = sharesHeldOn(trades, ev.date);
        if (shares <= 0) continue;
        if (existingDividends.some(d => d.holdingId === h.id && d.date === ev.date)) continue;
        pending.push({ date: ev.date, perShare: ev.perShare, amount: ev.perShare * shares });
      }
      pendingByHolding.set(h.id, pending);
      if (h.currency && h.currency !== userCurrency && pending.length > 0) {
        const set = datesByCurrency.get(h.currency) ?? new Set<string>();
        pending.forEach(p => set.add(p.date));
        datesByCurrency.set(h.currency, set);
      }
    }

    const ratesByCurrency = new Map<string, Map<string, number | null>>();
    for (const [currency, dates] of datesByCurrency) {
      ratesByCurrency.set(currency, await getHistoricalFxRates(currency, userCurrency, [...dates]));
    }

    for (const h of syncHoldings) {
      for (const p of pendingByHolding.get(h.id) ?? []) {
        const currency = h.currency ?? null;
        // Unresolved rate stays null — the refresh-cycle recompute heals it
        const fxRate = !currency || currency === userCurrency
          ? 1
          : (ratesByCurrency.get(currency)?.get(p.date) ?? null);
        const row = createInvestmentDividend({
          holdingId: h.id, date: p.date, amount: p.amount, perShare: p.perShare,
          currency, fxRate, source: 'auto',
        });
        existingDividends.push(row);
        created++;
        if (!earliestByAccount[h.accountId] || p.date < earliestByAccount[h.accountId]) {
          earliestByAccount[h.accountId] = p.date;
        }
      }
      updateInvestmentHolding(h.id, { divSyncedThrough: lastFinishedDay });
    }
  }

  return { created, earliestByAccount };
}

// A hand-entered dividend is usually dated when it was paid, which can be weeks
// after the ex-date Yahoo reports.
const PAY_DATE_WINDOW_DAYS = 45;

// Re-check every holding's whole ownership period for dividends that have no record
// (v2.0.0 skipped them when the app was opened daily). Only reports; saves nothing.
// One Yahoo call per symbol, so it runs on request rather than on the refresh cycle.
export async function findMissedDividends(
  userCurrency: string
): Promise<{ missed: MissedDividend[]; failedSymbols: string[] }> {
  const today = new Date().toISOString().split('T')[0];
  const lastFinishedDay = addDaysIso(today, -1);
  const tradesByHolding = groupTradesByHolding();
  const dividends = getInvestmentDividends();
  const appWrittenNotes = Object.values(TRADE_OFFSET_NOTES);
  const adjustments = getInvestmentAdjustments().filter(a => !appWrittenNotes.includes(a.notes));

  const holdings = getInvestmentHoldings().filter(h => {
    const firstTrade = firstDateOf(tradesByHolding.get(h.id));
    return firstTrade && firstTrade <= lastFinishedDay;
  });

  const findOverlap = (h: InvestmentHolding, date: string): MissedDividend['overlap'] => {
    const windowEnd = addDaysIso(date, PAY_DATE_WINDOW_DAYS);
    const entered = dividends
      .filter(d => d.holdingId === h.id && d.source === 'manual' && d.date > date && d.date <= windowEnd)
      .map(d => d.date).sort()[0];
    if (entered) return { kind: 'dividend', date: entered };
    // Matching the app's cash to the broker's absorbs any dividend paid before it
    const adjusted = adjustments
      .filter(a => a.accountId === h.accountId && a.date >= date)
      .map(a => a.date as string).sort()[0];
    return adjusted ? { kind: 'cash', date: adjusted } : null;
  };

  const missed: MissedDividend[] = [];
  const failedSymbols: string[] = [];
  for (const symbol of new Set(holdings.map(h => h.symbol))) {
    const owners = holdings.filter(h => h.symbol === symbol);
    const since = owners.map(h => firstDateOf(tradesByHolding.get(h.id))).sort()[0];
    let events: { date: string; perShare: number }[];
    try {
      events = await getDividendEvents(symbol, since, today);
    } catch (e) {
      console.error(`[Dividends] Missed-dividend check failed for ${symbol}:`, e);
      failedSymbols.push(symbol);
      continue;
    }
    for (const h of owners) {
      const trades = tradesByHolding.get(h.id) ?? [];
      for (const ev of events) {
        const shares = sharesHeldOn(trades, ev.date);
        if (shares <= 0 || ev.date > lastFinishedDay) continue;
        if (dividends.some(d => d.holdingId === h.id && d.date === ev.date)) continue;
        missed.push({
          holdingId: h.id, accountId: h.accountId, symbol, date: ev.date,
          perShare: ev.perShare, amount: ev.perShare * shares,
          currency: h.currency ?? null, fxRate: null,
          overlap: findOverlap(h, ev.date),
        });
      }
    }
  }

  for (const currency of new Set(missed.map(m => m.currency))) {
    const rows = missed.filter(m => m.currency === currency);
    const rates = currency && currency !== userCurrency
      ? await getHistoricalFxRates(currency, userCurrency, [...new Set(rows.map(m => m.date))])
      : null;
    for (const row of rows) row.fxRate = rates ? rates.get(row.date) ?? null : 1;
  }

  missed.sort((a, b) => b.date.localeCompare(a.date) || a.symbol.localeCompare(b.symbol));
  return { missed, failedSymbols };
}
