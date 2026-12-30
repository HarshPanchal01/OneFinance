import { InvestmentHolding, InvestmentTransaction } from "@/types";
import { addDaysIso, sharesHeldOn } from "@/utils";
import {
  createInvestmentDividend,
  getAllInvestmentTransactions,
  getInvestmentDividends,
  getInvestmentHoldings,
  updateInvestmentHolding,
} from "./db";
import { getDividendEvents, getHistoricalFxRates } from "./finance";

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

  const tradesByHolding = new Map<number, InvestmentTransaction[]>();
  for (const t of getAllInvestmentTransactions()) {
    const list = tradesByHolding.get(t.holdingId) ?? [];
    list.push(t);
    tradesByHolding.set(t.holdingId, list);
  }
  const firstTradeDate = (hId: number) =>
    (tradesByHolding.get(hId) ?? []).reduce((min, t) => (!min || t.date < min) ? t.date : min, '');
  const lastTradeDate = (hId: number) =>
    (tradesByHolding.get(hId) ?? []).reduce((max, t) => t.date > max ? t.date : max, '');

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
