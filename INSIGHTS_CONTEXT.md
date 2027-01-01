# Insights Context

This document provides the context and architectural details for the insights and analytics features within the OneFinance application. It covers the two views under Insights in the sidebar, General Insights (`SpendingInsightsView.vue`) and Portfolio Insights (`InvestmentInsightsView.vue`), which share layout patterns and components.

## Directory Structure
All insight-related views and components are located in `src/views/insights/`:
*   `SpendingInsightsView.vue`: General Insights, for cash flow and expense trends.
*   `InvestmentInsightsView.vue`: Portfolio Insights, for portfolio performance and asset tracking.
*   `components/`: Contains shared metric cards and specific chart implementations.
    *   `InsightMetricCard.vue`: Reusable card for top-level stats, including a time range selector, dynamic color-coding (green/red), and a formula popover. Supports multi-line `calculation` text.
    *   `InsightTimeRangeSelector.vue`: Shared component for picking periods (e.g., "This Month", "Last 12 Months", "Custom"). The `compact` prop is the small version used in card headers.
    *   `ChartCardHeader.vue`: The header of the other chart cards: a left slot (legend or total), the centered title, and the controls.
    *   `charts/`: Individual chart components (e.g., `CashFlowChart.vue`, `AssetAllocationChart.vue`) wrapping the global `AppChart.vue` component.
        *   `PieWithLegend.vue`: Shared by the three pie and doughnut charts. It shows the title centered above the circle, on the same row as the card's dropdown, which sits in the top right corner. The chart fills the card, and the legend rows take an equal share of the height (24 to 40px each), so a long legend tightens up before it scrolls.
    *   `MarketVsBookList.vue`: A specialized data table component for the Book Value tracking.
    *   `HistoricalHoldingsModal.vue`, `SectorBreakdownModal.vue`: Details opened from the growth and sector charts.

## General Insights (`SpendingInsightsView.vue`)
Focuses on tracking user spending habits and net worth over time.

### Top Metrics (using `InsightMetricCard`)
1.  **Savings Rate:** `(Income - Expenses) / Income`
2.  **Avg. Daily Spend:** `Total Expenses / Days in Period`
3.  **Net Cash Flow:** `Total Income - Total Expenses`

### Charts
Both rows share the spare window height (`flex-auto shrink-0`), with minimum heights that keep the charts readable; the page scrolls when the window is shorter than that.

*   **Row 1:** Cash Flow · Net Worth Trend, side by side from `lg`, at least 338px high.
*   **Row 2:** Expense Breakdown (at least 338px) · Spending Calendar (at least 260px). Stacked below 1680px, because a year of calendar cells needs about 870px of width. Split 1/3 + 2/3 from 1680px and 2/7 + 5/7 from 2200px.

1.  **Cash Flow:** Grouped bar chart (Income vs. Expenses) with a dropdown for the last 12 months (default) or a calendar year. Features a left-aligned custom legend.
2.  **Net Worth Trend:** Line chart plotting total net worth, dynamically filled green above 0 and red below 0. Uses a professional neutral blue line (`#3b82f6`).
3.  **Expense Breakdown:** `PieWithLegend` pie of the expense categories. Every slice opens its transactions: "Uncategorized" through the `uncategorized` filter, "Others" through all the categories in it.
4.  **Spending Calendar (`SpendingHeatmapChart.vue`):** GitHub-contribution-style heatmap of daily spend — 7 weekday rows × week columns, month labels centered over the weeks each month spans, all seven weekday labels. **Not Chart.js/AppChart** (deliberate: custom Tailwind grid; documented as the "Heatmap exception" in CLAUDE.md's Data Visualization Rules). Key mechanics:
    *   **Data:** aggregates the **unscoped** `store.dashboardTransactions` (`getAllTransactions`; the view's `onMounted` ensures it's loaded via `refreshDashboardData()`, the Budgets-view pattern) — **not** `store.transactions`, which the sidebar can scope to one month/year and which would silently under-report. Spend predicate is the shared `isExpenseLike` (`src/utils.ts`), also used by `getMetricsForRange`/`getExpenseBreakdownForRange` and the store's `expenseTransactions` getter, so the heatmap Total matches the breakdown card and the day-click search.
    *   **Range:** dropdown = **Last 12 Months (default)** via `getDateRange('last12Months')` or a calendar year; the year list comes from the scope-independent `store.ledgerYears`. A reactive `today` ref re-arms a midnight timer so the window/today-ring roll over if the view stays open across days.
    *   **Sizing:** cells scale via `ResizeObserver` against both card width and height (capped at 40px and a 1.6 height:width aspect, so full-year views widen instead of shrinking to slivers). The month-label/legend row heights are **measured from the DOM** (offsetHeight + margins), not hardcoded, so Tailwind class tweaks can't desync the math; `GAP`/`LABEL_W` constants are the single source feeding the styles.
    *   **Rendering:** the day `v-for` uses `v-memo="[total, level, isToday]"` (with a leading grid-row spacer instead of null padding cells) so hover-state changes don't re-diff ~365 buttons; 5-level intensity relative to the range's peak day, `bg-expense` at graded opacity.
    *   **Interaction:** the tooltip (Teleport, privacy-blurred amount) anchors to the hovered **cell's rect**, centered above it; clicking a day with spend sets a `fromDate = toDate` expense filter via `searchTransactions` (the `isSearching` watcher in `App.vue` navigates to Transactions); zero-spend days are inert (`cursor-default`, no navigation).

## Portfolio Insights (`InvestmentInsightsView.vue`)
Focuses on tracking portfolio growth, asset allocation, and true cost basis.

### Top Metrics (using `InsightMetricCard`)
1.  **Period Return:** Uses the **Modified Dietz Method** to show true market performance.
    *   Formula: `Net Gain / Average Invested Capital`.
    *   Tooltip: Provides a breakdown of Net Gain and Average Invested Capital.
2.  **Net Value Change:** Absolute dollar change excluding cash flows.
    *   Formula: `End Value - Start Value - Net Contributions`.
3.  **Net Contributions:** Total cash flow into investments `Total Deposits - Total Withdrawals`.

### Charts Layout
One grid whose rows share the spare window height, at least 350px each (`auto-rows-[minmax(350px,1fr)]`). From 1680px it has three columns: Book Value (2) + Allocation, then Growth (2) + Sectors. Below 1680px the table takes the full width, the two pies sit side by side under it, and Growth comes last. Each card has its own account filter, filled from the shared `investmentAccounts` computed.

*   **Book Value of Assets (table):** All holdings, scrollable. Average Cost is calculated from the trades, in the holding's own currency. Clicking a ticker opens the `TradeHistoryModal`.
*   **Portfolio Allocation (doughnut):** Total in the center. Clicking a slice or legend row highlights that asset in the table.
*   **Portfolio Growth Trend (line):** Market value against **Invested Capital** (a dashed gray line of net contributions). The area between them is **green** for a profit and **red** for a loss. Clicking a point opens the holdings on that day.
*   **Sector Diversification (pie):** Exposure across sectors. Clicking a sector opens its breakdown.

### Visual & Technical Standards
*   **Privacy Mode Integration:** 
    *   **Dynamic Reactivity:** Chart options read `settingsStore.privacyMode` at the top of their `computed` property to ensure immediate updates on toggle.
    *   **Circular Chart Bypass:** Doughnut and Pie charts bypass tooltip value masking to maintain basic readability while in privacy mode.
*   **Performance Benchmarking:** Portfolio growth is measured against "Invested Capital" (Net Deposits) to isolate market performance from cash flow activity.
*   **Deterministic Colors:** Chart colors are determined via string hashing for consistency across views.
*   **Data Backfill Engine:** Automatically backfills historical prices and interpolates snapshots for accurate long-term trending.
