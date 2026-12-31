import { defineStore } from "pinia";
import { ref, computed, toRaw } from "vue";
import { useSettingsStore } from "@/stores/settings";
import { addDaysIso, closeOnOrBefore, computeGoalProjection, dividendCashImpact, eachDayIso, getCustomRangeObj, getExpenseBreakdownForRange, getMetricsForRange, getPreviousDateRange, isExpenseLike, isoYear, toIsoDateString, tradeCashImpact, type ImportData } from "@/utils";
import { compareRules, nextRulePriority } from "@/rules";
import type {
  Budget,
  SavingsGoal,
  CategorizationRule,
  Category,
  Account,
  AccountType,
  TransactionWithCategory,
  CreateTransactionInput,
  PeriodSummary,
  CategoryBreakdown,
  SearchOptions,
  MonthlyTrend,
  LedgerMonth,
  RecurringTransaction,
  InvestmentHolding,
  InvestmentTransaction,
  InvestmentDividend,
  InvestmentHistory,
  MissedDividend,
  PriceAlert,
} from "@/types";

export const useFinanceStore = defineStore("finance", () => {
  const settingsStore = useSettingsStore();

  // ============================================
  // STATE
  // ============================================

  // Current period selection
  const currentLedgerMonth = ref<LedgerMonth | null>(null);
  const selectedYear = ref<number | null>(null);
  const ledgerYears = ref<number[]>([]);
  const ledgerMonths = ref<LedgerMonth[]>([]);

  // Categories
  const categories = ref<Category[]>([]);

  // Category budgets (monthly spending limits)
  const budgets = ref<Budget[]>([]);

  // Savings goals
  const goals = ref<SavingsGoal[]>([]);

  // Auto-categorization rules (priority-ordered)
  const categorizationRules = ref<CategorizationRule[]>([]);

  // Accounts
  const accounts = ref<Account[]>([]);

  // AccountTypes
  const accountTypes = ref<AccountType[]>([]);

  // Transactions for current period (or Global if null)
  const transactions = ref<TransactionWithCategory[]>([]);
  // Global recent transactions (always Global)
  const recentTransactions = ref<TransactionWithCategory[]>([]);
  // Recurring transactions
  const recurringTransactions = ref<RecurringTransaction[]>([]);
  // Search results
  const searchResults = ref<TransactionWithCategory[]>([]);
  const isSearching = ref(false);
  const transactionFilter = ref<SearchOptions | null>(null);

  const databaseVersion = ref<number>(0);

  // Summary data - always have default values
  const periodSummary = ref<PeriodSummary>({
    totalIncome: 0,
    totalExpenses: 0,
    balance: 0,
    transactionCount: 0,
  });
  const incomeBreakdown = ref<CategoryBreakdown[]>([]);
  const expenseBreakdown = ref<CategoryBreakdown[]>([]);
  // Dashboard (widget overview). Kept separate from the sidebar-driven periodSummary
  // and from monthlyTrends so navigating to Insights doesn't clobber its charts.
  const dashboardRange = ref<string>("thisMonth");

  const dashboardCustomRange = ref<any>(null);
  const dashboardTransactions = ref<TransactionWithCategory[]>([]);
  const dashboardTrends = ref<MonthlyTrend[]>([]);
  const monthlyTrends = ref<MonthlyTrend[]>([]);
  const netWorthTrends = ref<{ month: number, year: number, balance: number }[]>([]);

  // UI State
  const expandedAccountSections = ref<Set<string>>(new Set());
  const expandedInvestmentAccounts = ref<Set<number>>(new Set());

  // Investment State
  const investmentHoldings = ref<InvestmentHolding[]>([]);
  // Symbols the user hid from the dashboard's watchlist
  const hiddenSymbols = ref<string[]>([]);
  const investmentTransactions = ref<InvestmentTransaction[]>([]);
  const investmentDividends = ref<InvestmentDividend[]>([]);
  const investmentHistory = ref<InvestmentHistory[]>([]);

  // Latest previous-close per symbol, captured from the periodic quote fetch
  // (in-memory only — powers the dashboard watchlist day change without an extra call).
  const quotePreviousCloses = ref<Record<string, number>>({});

  // FX rates keyed 'FROM->TO' (target-keyed so a user-currency change never reads
  // stale rates for the old target). Cached in localStorage so offline startup can
  // still convert holdings' cached lastPrice.
  const FX_CACHE_KEY = "fxRatesCache";
  const fxRates = ref<Record<string, number>>({});

  try {
    const rawFxCache = localStorage.getItem(FX_CACHE_KEY);
    if (rawFxCache) {
      fxRates.value = JSON.parse(rawFxCache).rates ?? {};
    }
  } catch {
    // Corrupt cache — rates refetch on the next price refresh
  }

  async function refreshFxRates() {
    const to = settingsStore.currency;
    const froms = [...new Set(
      investmentHoldings.value
        .map(h => h.currency)
        .filter((c): c is string => !!c && c !== to)
    )];
    if (froms.length === 0) return;
    try {
      const rates = await window.electronAPI.getFxRates(froms.map(from => ({ from, to })));
      if (rates.length === 0) return; // fetch failed/empty — keep cached rates
      for (const r of rates) fxRates.value[`${r.from}->${r.to}`] = r.rate;
      localStorage.setItem(FX_CACHE_KEY, JSON.stringify({ rates: fxRates.value }));
    } catch (e) {
      console.error("[Store] Failed to refresh FX rates:", e);
    }
  }

  // null = rate unknown (callers fall back to 1:1 and can flag it in the UI)
  function fxRateFor(fromCurrency?: string | null): number | null {
    if (!fromCurrency || fromCurrency === settingsStore.currency) return 1;
    return fxRates.value[`${fromCurrency}->${settingsStore.currency}`] ?? null;
  }

  function convertToUserCurrency(amount: number, fromCurrency?: string | null): number {
    return amount * (fxRateFor(fromCurrency) ?? 1);
  }

  function holdingMarketValue(holding: InvestmentHolding): number {
    return convertToUserCurrency(holding.quantity * (holding.lastPrice || 0), holding.currency);
  }

  function holdingFxMissing(holding: InvestmentHolding): boolean {
    return fxRateFor(holding.currency) === null;
  }

  // Rates for the current user currency keyed by source code (e.g. { USD: 1.37 }),
  // for main-process consumers like the net-worth trend.
  function userFxRateMap(): Record<string, number> {
    const suffix = `->${settingsStore.currency}`;
    const map: Record<string, number> = {};
    for (const [key, rate] of Object.entries(fxRates.value)) {
      if (key.endsWith(suffix)) map[key.slice(0, -suffix.length)] = rate;
    }
    return map;
  }

  const refreshCooldown = ref(0);
  let cooldownInterval: number | undefined;

  function startRefreshCooldown(seconds: number = 10) {
    if (cooldownInterval) window.clearInterval(cooldownInterval);
    refreshCooldown.value = seconds;
    cooldownInterval = window.setInterval(() => {
      refreshCooldown.value--;
      if (refreshCooldown.value <= 0) {
        window.clearInterval(cooldownInterval);
      }
    }, 1000);
  }

  // Loading states - separate for initial load vs period changes
  const isLoading = ref(true); // Initial load
  const isChangingPeriod = ref(false); // Period changes (doesn't hide UI)
  const error = ref<string | null>(null);

  // ============================================
  // GETTERS (Computed)
  // ============================================

  const hasCurrentPeriod = computed(() => currentLedgerMonth.value !== null);

  const incomeTransactions = computed(() =>
    transactions.value.filter((t) => t.type === "income" || (t.type === "transfer" && Boolean(t.isIncomeTransfer)))
  );

  const expenseTransactions = computed(() =>
    transactions.value.filter(isExpenseLike)
  );

  const transferTransactions = computed(() =>
    transactions.value.filter((t) => t.type === "transfer")
  );

  // Period-scoped KPIs for the dashboard strip with deltas vs the previous equivalent
  // period (null when there is no comparable prior window, e.g. allTime). Net worth is
  // a point-in-time total (sum of account balances); its delta is the change over the
  // selected period, read from the monthly net-worth trend.
  const dashboardKpis = computed(() => {
    const all = dashboardTransactions.value;
    const range = dashboardRange.value;
    const customObj = getCustomRangeObj(dashboardCustomRange.value);

    const cur = getMetricsForRange(range, all, customObj);
    const prevRange = getPreviousDateRange(range, customObj);
    const prev = prevRange ? getMetricsForRange("custom", all, prevRange) : null;

    const pctDelta = (current: number, previous: number): number | null =>
      previous === 0 ? null : ((current - previous) / Math.abs(previous)) * 100;

    const income = cur.income;
    const expenses = cur.expense;
    const net = income - expenses;
    // Net worth is a point-in-time total (includes current holdings market value).
    // We intentionally don't derive a net-worth delta here: the historical trend
    // can't model intra-period market moves, so the hero shows period cash flow.
    const netWorth = accounts.value.reduce((sum, a) => sum + (a.balance || 0), 0);

    return {
      income,
      expenses,
      net,
      netWorth,
      incomeDelta: prev ? pctDelta(income, prev.income) : null,
      expensesDelta: prev ? pctDelta(expenses, prev.expense) : null,
      netDelta: prev ? pctDelta(net, prev.income - prev.expense) : null,
    };
  });

  // ============================================
  // ACTIONS - Initialization
  // ============================================

  async function initialize() {
    console.log("[Store] initialize() called");
    isLoading.value = true;
    error.value = null;

    try {
      // Load categories first (they're always needed)
      await fetchCategories();
      console.log("[Store] Categories loaded:", categories.value.length);

      // Load accounts they are always needed
      await fetchAccounts();
      await fetchAccountTypes();
      
      // Load recurring transactions
      await fetchRecurringTransactions();

      // Load category budgets
      await fetchBudgets();

      // Load savings goals
      await fetchGoals();

      // Load auto-categorization rules
      await fetchCategorizationRules();

      await fetchHiddenSymbols();

      databaseVersion.value = await window.electronAPI.getDatabaseVersion();

      console.log("[Store] Accounts loaded:", accounts.value.length);
      console.log("[Store] AccountTypes loaded:", accountTypes.value.length);

      // Load years and periods
      ledgerYears.value = await window.electronAPI.getLedgerYears();

      //const ledgerPeriodsList: LedgerPeriod[] = [];
      for (const year of ledgerYears.value) {
        createLedgerPeriodSync(year);
      }

      //ledgerPeriods.value = ledgerPeriodsList;

      console.log(
        "[Store] Years:",
        ledgerYears.value,
        "Periods:",
        ledgerMonths.value.length
      );

      // Default to Global View (no current period)
      await clearPeriod();

    } catch (e) {
      error.value = e instanceof Error ? e.message : "Failed to initialize";
      console.error("[Store] Initialization error:", e);
    } finally {
      isLoading.value = false;
      console.log(
        "[Store] Initialization complete, isLoading:",
        isLoading.value
      );
    }
  }

  // ============================================
  // ACTIONS - Period Management
  // ============================================

  function createLedgerPeriodSync(year: number){
    for (let month = 1; month <= 12; month++) {
      const period = {month, year};

      //Prevents duplicates when rebuilding UI (UI bug when running developer mode, not sure if it happens in production though)
      if (ledgerMonths.value.filter((value) => value.month === month && value.year === year).length > 0){
        continue;
      }

      ledgerMonths.value.push(period);
    }
  }

  function deleteLedgerPeriodsByYearSync(year: number){
    ledgerMonths.value = ledgerMonths.value.filter((item) => item.year !== year);
  }

  function fetchPeriodSummarySync(){
    // periodSummary
    // incomeBreakdown
    // expenseBreakdown

    const allTransactions = transactions.value;
    const transactionsByIncome = allTransactions.filter((t) => t.type === "income" || (t.type === "transfer" && Boolean(t.isIncomeTransfer)));
    const transactionsByExpense = allTransactions.filter((t) => t.type === "expense" || (t.type === "transfer" && Boolean(t.isExpenseTransfer)));

    const transactionsIncomeSum = transactionsByIncome.reduce((sum, t) => sum + t.amount, 0);
    const transactionsExpenseSum = transactionsByExpense.reduce((sum, t) => sum + t.amount, 0);

    const incomeCategoryBreakdown = new Map<number, CategoryBreakdown>();
    const expenseCategoryBreakdown = new Map<number, CategoryBreakdown>();

    for(const income of transactionsByIncome){
      if (income.categoryId == null || income.categoryName == null) continue;

      const entry = incomeCategoryBreakdown.get(income.categoryId);

      if (entry !== undefined) {
        entry.count += 1;
        entry.total += income.amount;
      } 
      else{
        incomeCategoryBreakdown.set(income.categoryId, 
          { categoryId: income.categoryId,
            categoryName: income.categoryName,
            categoryColor: income.categoryColor || '#6b7280',
            categoryIcon: income.categoryIcon || 'pi-tag',
            total: income.amount,
            count: 1
        });
      }
    }


    for(const expense of transactionsByExpense){
      if (expense.categoryId == null || expense.categoryName == null) continue;

      const entry = expenseCategoryBreakdown.get(expense.categoryId);
      if (entry != undefined) {
        entry.count += 1;
        entry.total += expense.amount;
      }
      else {
        expenseCategoryBreakdown.set(expense.categoryId, 
          { categoryId: expense.categoryId,
            categoryName: expense.categoryName,
            categoryColor: expense.categoryColor || '#6b7280',
            categoryIcon: expense.categoryIcon || 'pi-tag',
            total: expense.amount,
            count: 1
        });
      }
    }

    periodSummary.value.balance = transactionsIncomeSum - transactionsExpenseSum;
    periodSummary.value.totalExpenses = transactionsExpenseSum;
    periodSummary.value.totalIncome = transactionsIncomeSum;

    incomeBreakdown.value = Array.from(incomeCategoryBreakdown.values());
    expenseBreakdown.value = Array.from(expenseCategoryBreakdown.values());
  }

  async function createYear(year: number) {
    await window.electronAPI.createLedgerYear(year);
    createLedgerPeriodSync(year);
    // Auto-create all 12 months for the year
    ledgerYears.value = await window.electronAPI.getLedgerYears();
  }

  async function deleteYear(year: number, deleteTransactions: boolean = false) {
    await window.electronAPI.deleteLedgerYear(year, deleteTransactions);
    deleteLedgerPeriodsByYearSync(year);
    ledgerYears.value = await window.electronAPI.getLedgerYears();
    //ledgerPeriods.value = await window.electronAPI.getLedgerPeriods();

    // If deleted current period's year, reset to Global
    if (currentLedgerMonth.value?.year === year) {
      await clearPeriod();
    }
  }

  async function selectYear(year: number) {
    console.log(`[Store] selectYear called: ${year}`);
    isChangingPeriod.value = true;
    error.value = null;

    try {
      currentLedgerMonth.value = null;
      selectedYear.value = year;

      // Fetch data for the selected year
      await fetchTransactions(null, year);
      fetchPeriodSummarySync();
      await fetchMonthlyTrends(year);

      console.log(`[Store] Year data fetched`);
    } catch (e) {
      error.value = e instanceof Error ? e.message : "Failed to select year";
      console.error("[Store] Select year error:", e);
    } finally {
      isChangingPeriod.value = false;
    }
  }

  async function selectPeriod(year: number, month: number) {
    console.log(`[Store] selectPeriod called: ${year}-${month}`);
    isChangingPeriod.value = true;
    error.value = null;

    try {
      currentLedgerMonth.value = {year: year, month: month};
      console.log(`[Store] currentPeriod set to:`, currentLedgerMonth.value);

      // Refresh periods list in case a new one was created
      //ledgerPeriods.value = await window.electronAPI.getLedgerPeriods();

      // Fetch data for the selected period
      if (currentLedgerMonth.value) {
        await fetchTransactions(toRaw(currentLedgerMonth.value));
        fetchPeriodSummarySync();
      }

      console.log(`[Store] Period data fetched`);
    } catch (e) {
      error.value = e instanceof Error ? e.message : "Failed to select period";
      console.error("[Store] Select period error:", e);
    } finally {
      isChangingPeriod.value = false;
    }
  }

  async function clearPeriod() {
    console.log("[Store] clearPeriod called (Global Mode)");
    isChangingPeriod.value = true;
    currentLedgerMonth.value = null;
    selectedYear.value = null;

    try {
      // Fetch Global Data
      await fetchRecentTransactions(); // Ensure recent list is up to date
      await refreshDashboardData(); // Refresh dashboard KPIs / Top Spending
      await fetchTransactions(); // All transactions
      await fetchPeriodSummarySync(); // Global summary
    } catch (e) {
      error.value = e instanceof Error ? e.message : "Failed to load global data";
      console.error("[Store] Clear period error:", e);
    } finally {
      isChangingPeriod.value = false;
    }
  }

  // ============================================
  // ACTIONS - Accounts
  // ============================================

  async function fetchAccounts(){
    const accountsRaw = await window.electronAPI.getAccounts();
    const transactionsRaw = await window.electronAPI.getTransactions();
    const holdingsRaw = await window.electronAPI.getInvestmentHoldings();
    const adjustmentsRaw = await window.electronAPI.getInvestmentAdjustments();
    const investmentTransactionsRaw = await window.electronAPI.getAllInvestmentTransactions();
    const dividendsRaw = await window.electronAPI.getInvestmentDividends();
    investmentDividends.value = dividendsRaw;

    accountsRaw.forEach(account => {
      // Find transactions where this account is either the source or the destination
      const accountTransactions = transactionsRaw.filter(t => t.accountId === account.id || t.transferAccountId === account.id);
      
      const transactionSum = accountTransactions.reduce((sum, t) => {
        if (t.type === 'income') return sum + t.amount;
        if (t.type === 'expense') return sum - t.amount;
        if (t.type === 'transfer') {
          if (t.accountId === account.id) return sum - t.amount; // Outflow
          if (t.transferAccountId === account.id) return sum + t.amount; // Inflow
        }
        return sum;
      }, 0);

      // Add investment adjustments
      const accountAdjustments = adjustmentsRaw.filter(a => a.accountId === account.id);
      const adjustmentSum = accountAdjustments.reduce((sum, a) => {
        if (a.type === 'income') return sum + a.amount;
        if (a.type === 'expense') return sum - a.amount;
        return sum;
      }, 0);

      // Add investment trades (cash impact of buys/sells)
      const accountHoldings = holdingsRaw.filter(h => h.accountId === account.id);
      const accountHoldingIds = accountHoldings.map(h => h.id);
      const accountInvestmentTransactions = investmentTransactionsRaw.filter(it => accountHoldingIds.includes(it.holdingId));
      
      const investmentTradeSum = accountInvestmentTransactions.reduce((sum, it) => sum + tradeCashImpact(it), 0);

      // Add dividend income (cash received per holding, converted at pay-date FX)
      const dividendSum = dividendsRaw
        .filter(d => accountHoldingIds.includes(d.holdingId))
        .reduce((sum, d) => sum + dividendCashImpact(d), 0);

      // Add investment holdings current market value (converted to user currency)
      const holdingsValue = accountHoldings.reduce((sum, h) => sum + holdingMarketValue(h), 0);

      account.balance = account.startingBalance + transactionSum + adjustmentSum + investmentTradeSum + dividendSum + holdingsValue;
    });

    accounts.value = accountsRaw;

  }

  async function fetchAccountTypes(){
    accountTypes.value = await window.electronAPI.getAccountTypes();
  }

  async function addAccount(account: Account): Promise<number|null>{
    return await window.electronAPI.insertAccount(account);
  }

  async function addAccountType(accountType: AccountType): Promise<number|null>{
    const newId = await window.electronAPI.insertAccountType(accountType);
    if (newId != null) {
      accountTypes.value.push({ ...accountType, id: newId });
    }
    return newId;
  }

  async function editAccount(account: Account){
    await window.electronAPI.editAccount(account);
  }

  async function editAccountType(account: AccountType){
    const result = await window.electronAPI.editAccountType(account);

    if (result) {
      const index = accountTypes.value.findIndex((at) => at.id === account.id);
      if (index !== -1) {
        accountTypes.value[index] = result;
      }
    }
  }

  async function removeAccountType(id: number){
    await window.electronAPI.deleteAccountTypeById(id);
    accountTypes.value = accountTypes.value.filter((at) => at.id !== id);
  }

  async function removeAccount(id: number, strategy: 'transfer' | 'delete', transferToAccountId?: number){
    await window.electronAPI.deleteAccountById(id, strategy, transferToAccountId);
    // The DB's ON DELETE SET NULL only nulls accountId (leaving currentAmount at 0
    // for linked goals), which would silently zero their progress. Snapshot the
    // account's balance into currentAmount so the goal survives as a manual one.
    for (const g of goals.value) {
      if (g.accountId === id) {
        g.currentAmount = accounts.value.find((a) => a.id === id)?.balance ?? 0;
        g.accountId = null;
        await window.electronAPI.upsertSavingsGoal(toRaw(g));
      }
    }
  }

  // ============================================
  // ACTIONS - Categories
  // ============================================

  async function fetchCategories() {
    categories.value = await window.electronAPI.getCategories();
  }

  async function addCategory(name: string, colorCode: string, icon: string, type: "income" | "expense" | "both") {
    const newCategory = await window.electronAPI.createCategory(
      name,
      colorCode,
      icon,
      type
    );
    categories.value.push(newCategory);
    return newCategory;
  }

  async function editCategory(
    id: number,
    name: string,
    colorCode: string,
    icon: string,
    type: "income" | "expense" | "both"
  ) {
    const updated = await window.electronAPI.updateCategory(
      id,
      name,
      colorCode,
      icon,
      type
    );
    if (updated) {
      const index = categories.value.findIndex((c) => c.id === id);
      if (index !== -1) {
        categories.value[index] = updated;
      }
    }
    return updated;
  }

  async function removeCategory(id: number) {
    const success = await window.electronAPI.deleteCategory(id);
    if (success) {
      categories.value = categories.value.filter((c) => c.id !== id);
      // Budget and rule rows are removed by the DB's ON DELETE CASCADE; mirror that locally.
      budgets.value = budgets.value.filter((b) => b.categoryId !== id);
      categorizationRules.value = categorizationRules.value.filter((r) => r.categoryId !== id);
    }
    return success;
  }

  // ============================================
  // ACTIONS - Budgets
  // ============================================

  async function fetchBudgets() {
    budgets.value = await window.electronAPI.getBudgets();
  }

  async function saveBudget(categoryId: number, amount: number) {
    const updated = await window.electronAPI.upsertBudget(categoryId, amount, "monthly");
    const index = budgets.value.findIndex((b) => b.categoryId === categoryId);
    if (index !== -1) {
      budgets.value[index] = updated;
    } else {
      budgets.value.push(updated);
    }
    return updated;
  }

  async function removeBudget(categoryId: number) {
    const success = await window.electronAPI.deleteBudget(categoryId);
    if (success) {
      budgets.value = budgets.value.filter((b) => b.categoryId !== categoryId);
    }
    return success;
  }

  // Current calendar month's expense total per category id — the shared spend
  // source for budget progress (store) and the Budgets view's unbudgeted rows.
  const currentMonthSpendByCategory = computed(() => {
    const map = new Map<number, number>();
    for (const entry of getExpenseBreakdownForRange("thisMonth", dashboardTransactions.value)) {
      if (entry.categoryId != null) map.set(entry.categoryId, entry.total);
    }
    return map;
  });

  // Joins each budget with its category and the current calendar month's spend.
  const budgetProgress = computed(() => {
    const spendByCategory = currentMonthSpendByCategory.value;

    return budgets.value
      .map((budget) => {
        const category = categories.value.find((c) => c.id === budget.categoryId);
        if (!category) return null;
        const spent = spendByCategory.get(budget.categoryId) ?? 0;
        const pct = budget.amount > 0 ? (spent / budget.amount) * 100 : 0;
        return {
          categoryId: budget.categoryId,
          categoryName: category.name,
          categoryColor: category.colorCode,
          categoryIcon: category.icon,
          limit: budget.amount,
          spent,
          remaining: budget.amount - spent,
          pct,
          over: spent > budget.amount,
        };
      })
      .filter((row): row is NonNullable<typeof row> => row !== null)
      .sort((a, b) => b.pct - a.pct);
  });

  // ============================================
  // ACTIONS - Savings Goals
  // ============================================

  async function fetchGoals() {
    goals.value = await window.electronAPI.getSavingsGoals();
  }

  async function saveGoal(goal: Omit<SavingsGoal, "id"> & { id?: number }) {
    const updated = await window.electronAPI.upsertSavingsGoal(goal);
    const index = goals.value.findIndex((g) => g.id === updated.id);
    if (index !== -1) {
      goals.value[index] = updated;
    } else {
      goals.value.push(updated);
    }
    return updated;
  }

  async function removeGoal(id: number) {
    const success = await window.electronAPI.deleteSavingsGoal(id);
    if (success) {
      goals.value = goals.value.filter((g) => g.id !== id);
    }
    return success;
  }

  // Joins each goal with its progress (linked account balance or manual amount)
  // and a linear on-pace projection derived from the baseline saved at creation.
  const goalProgress = computed(() => {
    const now = new Date();
    return goals.value.map((goal) => {
      const linkedAccount = goal.accountId != null
        ? accounts.value.find((a) => a.id === goal.accountId)
        : undefined;
      const currentSaved = linkedAccount ? (linkedAccount.balance ?? 0) : goal.currentAmount;

      return {
        id: goal.id,
        name: goal.name,
        targetAmount: goal.targetAmount,
        targetDate: goal.targetDate,
        accountId: goal.accountId,
        accountName: linkedAccount?.accountName ?? null,
        ...computeGoalProjection(goal, currentSaved, now),
      };
    });
  });

  // ============================================
  // ACTIONS - Categorization Rules
  // ============================================

  async function fetchCategorizationRules() {
    categorizationRules.value = await window.electronAPI.getCategorizationRules();
  }

  async function saveCategorizationRule(rule: Omit<CategorizationRule, "id"> & { id?: number }) {
    const updated = await window.electronAPI.upsertCategorizationRule(rule);
    const index = categorizationRules.value.findIndex((r) => r.id === updated.id);
    if (index !== -1) {
      categorizationRules.value[index] = updated;
    } else {
      categorizationRules.value.push(updated);
    }
    categorizationRules.value = [...categorizationRules.value].sort(compareRules);
    return updated;
  }

  async function removeCategorizationRule(id: number) {
    const success = await window.electronAPI.deleteCategorizationRule(id);
    if (success) {
      categorizationRules.value = categorizationRules.value.filter((r) => r.id !== id);
    }
    return success;
  }

  async function reorderCategorizationRules(ids: number[]) {
    // Optimistic: rewrite local priorities to the new dense order before the IPC lands.
    categorizationRules.value = categorizationRules.value
      .map((r) => {
        const index = ids.indexOf(r.id);
        return index === -1 ? r : { ...r, priority: index };
      })
      .sort(compareRules);
    try {
      await window.electronAPI.setCategorizationRulePriorities(ids);
    } catch (e) {
      // Roll back to the DB's order so the UI never shows an order that wasn't persisted.
      console.error("[Store] Failed to persist rule order:", e);
      await fetchCategorizationRules();
    }
  }

  // ============================================
  // ACTIONS - Recurring Transactions
  // ============================================

  async function fetchRecurringTransactions() {
    recurringTransactions.value = await window.electronAPI.getRecurringTransactions();
  }

  async function addRecurringTransaction(data: Omit<RecurringTransaction, 'id'>) {
    const newRec = await window.electronAPI.createRecurringTransaction(data);
    if (newRec) {
      await fetchRecurringTransactions();
      // Refresh current transactions and account balances in case catch-up triggered
      await fetchTransactions(currentLedgerMonth.value, selectedYear.value ?? undefined);
      await fetchAccounts();
    }
    return newRec;
  }

  async function editRecurringTransaction(id: number, data: Partial<RecurringTransaction>) {
    const updated = await window.electronAPI.updateRecurringTransaction(id, data);
    if (updated) {
      await fetchRecurringTransactions();
      // Refresh current transactions and account balances in case catch-up triggered
      await fetchTransactions(currentLedgerMonth.value, selectedYear.value ?? undefined);
      await fetchAccounts();
    }
    return updated;
  }

  async function removeRecurringTransaction(id: number) {
    const success = await window.electronAPI.deleteRecurringTransaction(id);
    if (success) {
      recurringTransactions.value = recurringTransactions.value.filter(r => r.id !== id);
    }
    return success;
  }

  async function toggleRecurringTransaction(id: number, isActive: boolean) {
    const success = await window.electronAPI.toggleRecurringTransactionActive(id, isActive);
    if (success) {
      await fetchRecurringTransactions();
      if (isActive) {
        // Refresh in case catch-up triggered on activation
        await fetchTransactions(currentLedgerMonth.value, selectedYear.value ?? undefined);
        await fetchAccounts();
      }
    }
    return success;
  }

  // ============================================
  // ACTIONS - Transactions
  // ============================================

  async function fetchTransactions(ledgerMonth?: LedgerMonth | null, yearOnly?: number) {

    let result = await window.electronAPI.getTransactions(ledgerMonth);

    if (yearOnly && !ledgerMonth) {
      result = result.filter(t => isoYear(t.date) === yearOnly);
    }

    console.log(`[Store] Fetched ${result.length} transactions`);

    transactions.value = result;
  }

  async function fetchRecentTransactions(limit = 25) {
    recentTransactions.value = await window.electronAPI.getTransactions(
      null,
      limit
    );
  }

  // Lightweight refresh after a transaction mutation: only the data the dashboard
  // KPIs / Top Spending derive from. Trends, net worth and holdings are refreshed
  // when the dashboard mounts (loadDashboard), so they don't run on every mutation.
  async function refreshDashboardData() {
    try {
      dashboardTransactions.value = await window.electronAPI.getAllTransactions();
    } catch (e) {
      console.error("[Store] Failed to refresh dashboard data:", e);
    }
  }

  async function loadDashboard() {
    try {
      dashboardTransactions.value = await window.electronAPI.getAllTransactions();
      dashboardTrends.value = await window.electronAPI.getRollingMonthlyTrends();
      netWorthTrends.value = await window.electronAPI.getNetWorthTrend(userFxRateMap());
      await fetchInvestmentHoldings();
    } catch (e) {
      console.error("[Store] Failed to load dashboard data:", e);
    }
  }

  async function addTransaction(transaction: CreateTransactionInput
    
  ) {

    const newTransaction = await window.electronAPI.createTransaction(
      transaction,
    );

    const targetPeriodDate = transaction.date.split("-");
    const targetPeriodMonth = Number(targetPeriodDate.at(1));


    // Refresh Data
    await fetchRecentTransactions();
    await refreshDashboardData();

    // Only update main list if it matches current filter (Global or Specific Period)
    if (!currentLedgerMonth.value || currentLedgerMonth.value.month === targetPeriodMonth) {
        // Add to front if valid
        transactions.value.unshift(newTransaction);
        // Refresh summary
        fetchPeriodSummarySync();
    }

    // Refresh trends
    const yearToRefresh = currentLedgerMonth.value ? currentLedgerMonth.value.year : (selectedYear.value || new Date().getFullYear());
    await fetchMonthlyTrends(yearToRefresh);

    return newTransaction;
  }

  async function editTransaction(
    id: number,
    input: Partial<CreateTransactionInput>
  ) {
    // If date is changing, we MUST ensure the ledgerPeriodId is updated to match
    const updateInput = { ...input };
    
    // Logic for ledgerPeriodId is removed as it's no longer manually managed or required in input

    const updated = await window.electronAPI.updateTransaction(id, updateInput);
    if (updated) {
      const index = transactions.value.findIndex((t) => t.id === id);
      if (index !== -1) {
        // If the date changed such that it moves out of the current view (if period specific),
        // we might want to remove it. But for simplicity, we just update it in place or re-fetch.
        // Re-fetching is safer.
        if (currentLedgerMonth.value) {
            // Check if it still belongs?
            // Easier to just re-fetch the list to be safe
             await fetchTransactions(toRaw(currentLedgerMonth.value));
        } else {
             // Global mode, just update
             transactions.value[index] = updated;
        }
      }

      // Refresh search results if active
      if (isSearching.value) {
        const sIndex = searchResults.value.findIndex((t) => t.id === id);
        if (sIndex !== -1) {
          searchResults.value[sIndex] = updated;
        }
      }

      await fetchRecentTransactions(); // Update dashboard list
      await refreshDashboardData();
      await fetchPeriodSummarySync(); // Refresh summary

      // Refresh trends
      const yearToRefresh = currentLedgerMonth.value ? currentLedgerMonth.value.year : (selectedYear.value || new Date().getFullYear());
      await fetchMonthlyTrends(yearToRefresh);
    }
    return updated;
  }

  async function removeTransaction(id: number) {
    const success = await window.electronAPI.deleteTransaction(id);
    if (success) {
      transactions.value = transactions.value.filter((t) => t.id !== id);
      await fetchRecentTransactions(); // Update dashboard list
      await refreshDashboardData();
      await fetchPeriodSummarySync(); // Refresh summary

      // Also remove from search results if present
      if (isSearching.value) {
        searchResults.value = searchResults.value.filter((t) => t.id !== id);
      }
      // Refresh trends
      const yearToRefresh = currentLedgerMonth.value ? currentLedgerMonth.value.year : (selectedYear.value || new Date().getFullYear());
      await fetchMonthlyTrends(yearToRefresh);
    }
    return success;
  }

  async function removeTransactions(ids: number[]) {
    try {
      const safeIds = Array.from(ids);
      const success = await window.electronAPI.deleteTransactions(safeIds);
      if (success) {
        const idSet = new Set(safeIds);
        transactions.value = transactions.value.filter((t) => !idSet.has(t.id));
        await fetchRecentTransactions(); // Update dashboard list
        await refreshDashboardData();
        await fetchPeriodSummarySync(); // Refresh summary

        // Also remove from search results if present
        if (isSearching.value) {
          searchResults.value = searchResults.value.filter((t) => !idSet.has(t.id));
        }
        // Refresh trends
        const yearToRefresh = currentLedgerMonth.value ? currentLedgerMonth.value.year : (selectedYear.value || new Date().getFullYear());
        await fetchMonthlyTrends(yearToRefresh);
      }
      return success;
    } catch (e) {
      console.error("Error in removeTransactions:", e);
      return false;
    }
  }

  async function bulkEditCategory(ids: number[], categoryId: number | null) {
    try {
      const safeIds = Array.from(ids);
      const success = await window.electronAPI.updateTransactionsCategory(safeIds, categoryId);
      if (success) {
        // Safest to just refetch the list
        if (currentLedgerMonth.value) {
          await fetchTransactions(toRaw(currentLedgerMonth.value));
        } else {
          await fetchTransactions(null, selectedYear.value ?? undefined);
        }
        if (isSearching.value) {
          // Refetch search results if possible, or just force user to search again
          if (transactionFilter.value) {
            await searchTransactions(toRaw(transactionFilter.value));
          }
        }
        await fetchRecentTransactions();
        await refreshDashboardData();
        await fetchPeriodSummarySync();
        // Refresh trends
        const yearToRefresh = currentLedgerMonth.value ? currentLedgerMonth.value.year : (selectedYear.value || new Date().getFullYear());
        await fetchMonthlyTrends(yearToRefresh);
        }
        return success;
        } catch (e) {
        console.error("Error in bulkEditCategory:", e);
        return false;
        }
        }

        async function bulkEditAccount(ids: number[], accountId: number) {
        try {
        const safeIds = Array.from(ids);
        const success = await window.electronAPI.updateTransactionsAccount(safeIds, accountId);
        if (success) {
        // Re-fetch transactions
        if (currentLedgerMonth.value) {
          await fetchTransactions(toRaw(currentLedgerMonth.value));
        } else {
          await fetchTransactions(null, selectedYear.value ?? undefined);
        }
        if (isSearching.value && transactionFilter.value) {
          await searchTransactions(toRaw(transactionFilter.value));
        }
        await fetchRecentTransactions();
        await refreshDashboardData();
        await fetchPeriodSummarySync();
        // Refresh trends
        const yearToRefresh = currentLedgerMonth.value ? currentLedgerMonth.value.year : (selectedYear.value || new Date().getFullYear());
        await fetchMonthlyTrends(yearToRefresh);
        // Re-fetch accounts to update balances
        await fetchAccounts();
        }
        return success;    } catch (e) {
      console.error("Error in bulkEditAccount:", e);
      return false;
    }
  }

  // ============================================
  // ACTIONS - Investments
  // ============================================

  async function fetchInvestmentHoldings(accountId?: number) {
    investmentHoldings.value = await window.electronAPI.getInvestmentHoldings(accountId);
  }

  async function fetchInvestmentTransactions(holdingId: number) {
    investmentTransactions.value = await window.electronAPI.getInvestmentTransactions(holdingId);
  }

  async function fetchInvestmentHistory(accountId: number) {
    investmentHistory.value = await window.electronAPI.getInvestmentHistory(accountId);
  }

  async function fetchHiddenSymbols() {
    hiddenSymbols.value = await window.electronAPI.getHiddenSymbols();
  }

  /** Hides stocks from the dashboard's watchlist. Their trades are not affected. */
  async function setHiddenSymbols(symbols: string[]) {
    hiddenSymbols.value = symbols;
    try {
      await window.electronAPI.setHiddenSymbols(symbols);
    } catch (e) {
      console.error("[Store] Failed to save the hidden watchlist stocks:", e);
      await fetchHiddenSymbols();
    }
  }

  async function addInvestmentHolding(data: Omit<InvestmentHolding, 'id'>) {
    // Fetch profile data (sectors) only if not provided (e.g. during import)
    let profile = data.sectorWeightings;
    if (!profile) {
      profile = await window.electronAPI.getAssetProfile(data.symbol);
    }

    const newHolding = await window.electronAPI.createInvestmentHolding({
        ...data,
        sectorWeightings: profile
    });
    if (newHolding) {
      await fetchInvestmentHoldings(data.accountId);
    }
    return newHolding;
  }

  async function editInvestmentHolding(id: number, data: Partial<InvestmentHolding>) {
    const updated = await window.electronAPI.updateInvestmentHolding(id, data);
    if (updated) {
      const index = investmentHoldings.value.findIndex(h => h.id === id);
      if (index !== -1) {
        investmentHoldings.value[index] = updated;
      }
    }
    return updated;
  }

  async function removeInvestmentHolding(id: number) {
    const holding = investmentHoldings.value.find(h => h.id === id);
    const success = await window.electronAPI.deleteInvestmentHolding(id);
    if (success && holding) {
      investmentHoldings.value = investmentHoldings.value.filter(h => h.id !== id);
    }
    return success;
  }

  async function addInvestmentTransaction(
    data: Omit<InvestmentTransaction, 'id'>,
    options?: { captureFx?: boolean }
  ) {
    // Stamp the trade with its native currency + trade-date FX rate (captured once,
    // persisted on the row — frugality rule) so cost basis and cash impact convert
    // like broker statements. Callers may pass `currency` (e.g. AddHoldingModal's
    // fresh quote currency, which can be newer than the holding row's); import
    // passes { captureFx: false } to round-trip stored values as-is (legacy rows
    // stay null = user currency, rate 1).
    if (options?.captureFx !== false && data.fxRate == null) {
      const currency = data.currency
        ?? investmentHoldings.value.find(h => h.id === data.holdingId)?.currency
        ?? null;
      let fxRate: number | null = null;
      if (currency) {
        if (currency === settingsStore.currency) {
          fxRate = 1;
        } else if (data.date >= toIsoDateString(new Date())) {
          // Today's trade: the live cached rate (refreshed every 30 min) is what
          // the historical endpoint would return — skip the Yahoo call
          fxRate = fxRateFor(currency);
        }
        if (fxRate == null) {
          try {
            fxRate = await window.electronAPI.getHistoricalFxRate(currency, settingsStore.currency, data.date);
          } catch (e) {
            console.error("[Store] Failed to fetch trade-date FX rate:", e);
          }
          // Offline/failed fetch — fall back to the live cached rate. A row left
          // at null is re-derived by the refresh-cycle recompute once online.
          fxRate = fxRate ?? fxRateFor(currency);
        }
      }
      data = { ...data, currency, fxRate };
    }

    const newTx = await window.electronAPI.createInvestmentTransaction(data);
    if (newTx) {
      // Find the holding to know which account to refresh
      const holding = investmentHoldings.value.find(h => h.id === data.holdingId);
      if (holding) {
        await fetchInvestmentHoldings(holding.accountId);
        await fetchInvestmentTransactions(data.holdingId);
        // Also refresh accounts because investment balance might change
        await fetchAccounts();
      }
    }
    return newTx;
  }

  // Stamp a dividend with its native currency + pay-date FX rate (captured once,
  // persisted on the row). Mirrors addInvestmentTransaction's capture: rate 1
  // when native == user currency, the live cached rate for today, else the
  // pay-date historical rate (fallback: live rate; a row left null self-heals
  // via the refresh-cycle recompute). A non-null fxRate is kept as-is (an
  // unchanged-date edit passes the stored rate to avoid a redundant fetch).
  async function captureDividendFx(data: Omit<InvestmentDividend, 'id'>): Promise<Omit<InvestmentDividend, 'id'>> {
    if (data.fxRate != null) return data;
    const currency = data.currency
      ?? investmentHoldings.value.find(h => h.id === data.holdingId)?.currency
      ?? null;
    let fxRate: number | null = null;
    if (currency) {
      if (currency === settingsStore.currency) {
        fxRate = 1;
      } else if (data.date >= toIsoDateString(new Date())) {
        fxRate = fxRateFor(currency);
      }
      if (fxRate == null) {
        try {
          fxRate = await window.electronAPI.getHistoricalFxRate(currency, settingsStore.currency, data.date);
        } catch (e) {
          console.error("[Store] Failed to fetch dividend pay-date FX rate:", e);
        }
        fxRate = fxRate ?? fxRateFor(currency);
      }
    }
    return { ...data, currency, fxRate };
  }

  async function addInvestmentDividend(data: Omit<InvestmentDividend, 'id'>) {
    const captured = await captureDividendFx(data);
    const newDividend = await window.electronAPI.createInvestmentDividend(captured);
    if (newDividend) {
      await fetchAccounts(); // refreshes investmentDividends + balances
    }
    return newDividend;
  }

  async function editInvestmentDividend(id: number, data: Omit<InvestmentDividend, 'id'>) {
    const captured = await captureDividendFx(data);
    const updated = await window.electronAPI.updateInvestmentDividend(id, captured);
    if (updated) {
      await fetchAccounts();
    }
    return updated;
  }

  async function removeInvestmentDividend(id: number) {
    await window.electronAPI.deleteInvestmentDividend(id);
    await fetchAccounts();
  }

  // Dividend totals in user currency
  function holdingDividendTotal(holdingId: number): number {
    return investmentDividends.value
      .filter(d => d.holdingId === holdingId)
      .reduce((sum, d) => sum + dividendCashImpact(d), 0);
  }

  function accountDividendTotal(accountId: number): number {
    const holdingIds = investmentHoldings.value.filter(h => h.accountId === accountId).map(h => h.id);
    return investmentDividends.value
      .filter(d => holdingIds.includes(d.holdingId))
      .reduce((sum, d) => sum + dividendCashImpact(d), 0);
  }

  const totalDividends = computed(() =>
    investmentDividends.value.reduce((sum, d) => sum + dividendCashImpact(d), 0)
  );

  function findMissedDividends() {
    return window.electronAPI.findMissedDividends(settingsStore.currency);
  }

  // Saves the chosen rows, then recalculates each account's history from its
  // earliest one so past portfolio values include the extra cash.
  async function addMissedDividends(rows: MissedDividend[]) {
    const backfillFrom: Record<number, string> = {};
    for (const { holdingId, accountId, date, perShare, amount, currency, fxRate } of rows) {
      await window.electronAPI.createInvestmentDividend({ holdingId, date, perShare, amount, currency, fxRate, source: 'auto' });
      if (!backfillFrom[accountId] || date < backfillFrom[accountId]) backfillFrom[accountId] = date;
    }
    await fetchAccounts();
    await refreshInvestmentPrices({ backfillFrom });
  }

  async function refreshInvestmentPrices(options?: { rebuildHistory?: boolean; backfillFrom?: Record<number, string> }) {
    if (investmentHoldings.value.length === 0) return;

    // Self-heal stored trade fxRates before anything reads them (the backfill
    // below, converted balances): re-derives rows targeting a stale currency or
    // left null by an offline creation. Zero Yahoo calls when already healthy.
    try {
      await window.electronAPI.recomputeTradeFxRates(settingsStore.currency);
    } catch (e) {
      console.error("[Store] Trade FX heal failed:", e);
    }

    // Auto-capture dividends before balances/backfill read them (once per
    // symbol per day inside Main). Newly inserted dates can predate existing
    // history — extend each account's backfill window back to them.
    const dividendBackfillStart: Record<number, string> = { ...options?.backfillFrom };
    try {
      const divSync = await window.electronAPI.syncDividends(settingsStore.currency);
      for (const [id, date] of Object.entries(divSync.earliestByAccount)) {
        const start = dividendBackfillStart[Number(id)];
        if (!start || date < start) dividendBackfillStart[Number(id)] = date;
      }
    } catch (e) {
      console.error("[Store] Dividend sync failed:", e);
    }

    const symbols = [...new Set(investmentHoldings.value.map(h => h.symbol))];
    try {
      const quotes = await window.electronAPI.getQuotes(symbols);

      // --- Price-change alert setup ---
      // Note: alerts are evaluated every day including weekends so 24/7 markets
      // (crypto) are covered. Closed markets (stocks) self-suppress — price is
      // static, so the percent change is ~0 and nothing fires.
      const todayStr = toIsoDateString(new Date());
      const isoDaysAgo = (n: number) => addDaysIso(todayStr, -n);
      const alertQueue: PriceAlert[] = [];

      for (const quote of quotes) {
        if (quote.symbol && quote.previousClose != null) {
          quotePreviousCloses.value[quote.symbol] = quote.previousClose;
        }
        // Update all holdings with this symbol in DB
        const holdingsToUpdate = investmentHoldings.value.filter(h => h.symbol === quote.symbol);

        // Refresh weekly/monthly reference closes at most once per symbol per day.
        // (Daily reference is the live quote's previousClose — no extra API call.)
        let ref1w: number | null = null;
        let ref1m: number | null = null;
        let refDate: string | null = null;
        const symbolHasAlerts = holdingsToUpdate.some(
          h => h.alertDailyPct != null || h.alertWeeklyPct != null || h.alertMonthlyPct != null
        );
        if (symbolHasAlerts) {
          const fresh = holdingsToUpdate.find(h => h.refDate === todayStr && h.refClose1w != null && h.refClose1m != null);
          if (fresh) {
            ref1w = fresh.refClose1w ?? null;
            ref1m = fresh.refClose1m ?? null;
            refDate = fresh.refDate ?? null;
          } else if (quote.symbol) {
            const history = await window.electronAPI.getHistoricalPrices(quote.symbol, isoDaysAgo(35), todayStr);
            if (history && history.length > 0) {
              ref1w = closeOnOrBefore(history, isoDaysAgo(7));
              ref1m = closeOnOrBefore(history, isoDaysAgo(30));
              refDate = todayStr;
            }
          }
        }

        for (const holding of holdingsToUpdate) {
          const updateData: any = {
            lastPrice: quote.price,
            lastUpdated: quote.updatedAt,
            name: quote.name
          };

          // Never clobber a known currency with undefined (quote may omit it on drift)
          if (quote.currency) updateData.currency = quote.currency;

          // If sector weightings are missing, fetch them
          if (!holding.sectorWeightings) {
            updateData.sectorWeightings = await window.electronAPI.getAssetProfile(holding.symbol);
          }

          if (symbolHasAlerts && refDate) {
            updateData.refClose1w = ref1w;
            updateData.refClose1m = ref1m;
            updateData.refDate = refDate;
          }

          // Evaluate each timeframe; notify at most once per timeframe per day
          if (quote.price != null) {
            const checks = [
              { tf: 'daily' as const, threshold: holding.alertDailyPct, ref: quote.previousClose, notified: holding.alertDailyNotified, notifiedKey: 'alertDailyNotified' },
              { tf: 'weekly' as const, threshold: holding.alertWeeklyPct, ref: ref1w, notified: holding.alertWeeklyNotified, notifiedKey: 'alertWeeklyNotified' },
              { tf: 'monthly' as const, threshold: holding.alertMonthlyPct, ref: ref1m, notified: holding.alertMonthlyNotified, notifiedKey: 'alertMonthlyNotified' },
            ];
            for (const c of checks) {
              if (c.threshold == null || c.ref == null || c.ref === 0) continue;
              const change = ((quote.price - c.ref) / c.ref) * 100;
              if (Math.abs(change) >= c.threshold && c.notified !== todayStr) {
                alertQueue.push({ symbol: holding.symbol, timeframe: c.tf, pct: change, fromPrice: c.ref, toPrice: quote.price });
                updateData[c.notifiedKey] = todayStr;
              }
            }
          }

          await window.electronAPI.updateInvestmentHolding(holding.id, updateData);
        }
      }

      // Show one notification per symbol+timeframe (holdings sharing a symbol dedupe)
      if (alertQueue.length > 0) {
        const seen = new Set<string>();
        const unique = alertQueue.filter(a => {
          const key = `${a.symbol}-${a.timeframe}`;
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        });
        await window.electronAPI.showPriceAlerts(unique);
      }

      // Refresh store state. FX rates refresh after holdings (so the pair list
      // reflects fresh currencies) and before accounts (so balances convert
      // with fresh rates).
      await fetchInvestmentHoldings();
      await refreshFxRates();
      await fetchAccounts();

      const today = toIsoDateString(new Date());

      // Record history for each investment account
      const investmentAccounts = accounts.value.filter(a => {
        const type = accountTypes.value.find(at => at.id === a.accountTypeId);
        return type?.classification === 'investment';
      });

      // INCREMENTAL BACKFILL LOGIC
      const adjustmentsRaw = await window.electronAPI.getInvestmentAdjustments();
      const invTxnsRaw = await window.electronAPI.getAllInvestmentTransactions();
      const dividendsRaw = await window.electronAPI.getInvestmentDividends();
      const allHoldings = await window.electronAPI.getInvestmentHoldings();
      const allTransactions = await window.electronAPI.getAllTransactions();
      const existingHistory = await window.electronAPI.getGlobalInvestmentHistory();

      const datesByAccount = new Map<number, string[]>();
      let oldestRequiredDate = today;

      for (const acc of investmentAccounts) {
        if (!acc.id) continue;
        
        // Find latest date in existing history for this account
        const accHistory = existingHistory.filter(h => h.accountId === acc.id);
        const lastDate = accHistory.length > 0 
          ? accHistory.sort((a, b) => b.date.localeCompare(a.date))[0].date 
          : null;

        // Find earliest transaction date
        const accTxns = allTransactions.filter(t => t.accountId === acc.id || t.transferAccountId === acc.id);
        const adjTxns = adjustmentsRaw.filter(a => a.accountId === acc.id);
        const accHoldings = allHoldings.filter(h => h.accountId === acc.id);
        const hIds = accHoldings.map(h => h.id);
        const iTxns = invTxnsRaw.filter(t => hIds.includes(t.holdingId));
        const dTxns = dividendsRaw.filter(d => hIds.includes(d.holdingId));

        const txnDates = [
          ...accTxns.map(t => t.date),
          ...adjTxns.map(a => a.date),
          ...iTxns.map(t => t.date),
          ...dTxns.map(d => d.date)
        ].sort();

        const earliestTxnDate = txnDates.length > 0 ? txnDates[0] : today;

        // If we have history, we only need to refresh from that date to today.
        // If we don't, we start from the beginning. A rebuild (e.g. after a
        // user-currency change) recomputes everything so old rows aren't left
        // denominated in the previous currency.
        let startDateStr = options?.rebuildHistory ? earliestTxnDate : (lastDate || earliestTxnDate);
        // A dividend sync can insert cash events older than the existing
        // history (e.g. the first sync backfills years) — recompute from there
        const divStart = acc.id != null ? dividendBackfillStart[acc.id] : undefined;
        if (divStart && divStart < startDateStr) startDateStr = divStart;
        // v2.0.0 used the UTC day, so an evening run could leave a row dated
        // tomorrow; without this cap, today would be skipped until then.
        if (startDateStr > today) startDateStr = today;
        
        // We re-calculate the last recorded day anyway to ensure it has latest prices
        if (startDateStr < oldestRequiredDate) oldestRequiredDate = startDateStr;
        
        datesByAccount.set(acc.id, eachDayIso(startDateStr, today));
      }

      if (datesByAccount.size > 0) {
         // Optimization: Only fetch prices for the range we actually need
         const uniqueSymbols = [...new Set(allHoldings.map(h => h.symbol))];
         const priceMap = new Map<string, {date: string, close: number}[]>();
         
         for (const sym of uniqueSymbols) {
            // Start a week early so a first day on a closed market still has a prior close
            const history = await window.electronAPI.getHistoricalPrices(sym, addDaysIso(oldestRequiredDate, -7), today);
            history.sort((a, b) => a.date.localeCompare(b.date));
            priceMap.set(sym, history);
         }

         for (const [accountId, dates] of datesByAccount.entries()) {
            const acc = accounts.value.find(a => a.id === accountId);
            if (!acc || dates.length === 0) continue;

            const accTxns = allTransactions.filter(t => t.accountId === acc.id || t.transferAccountId === acc.id);
            const adjTxns = adjustmentsRaw.filter(a => a.accountId === acc.id);
            const accHoldings = allHoldings.filter(h => h.accountId === acc.id);
            const hIds = accHoldings.map(h => h.id);
            const iTxns = invTxnsRaw.filter(t => hIds.includes(t.holdingId));
            const dTxns = dividendsRaw.filter(d => hIds.includes(d.holdingId));

            const transactionSumAll = accTxns.reduce((sum, t) => {
              if (t.accountId === acc.id && t.type === 'expense') return sum - t.amount;
              if (t.accountId === acc.id && t.type === 'income') return sum + t.amount;
              if (t.type === 'transfer') {
                  if (t.accountId === acc.id) return sum - t.amount;
                  if (t.transferAccountId === acc.id) return sum + t.amount;
              }
              return sum;
            }, 0);

            const adjustmentSumAll = adjTxns.reduce((sum, a) => {
              if (a.type === 'income') return sum + a.amount;
              if (a.type === 'expense') return sum - a.amount;
              return sum;
            }, 0);
            
            const investmentTradeSumAll = iTxns.reduce((sum, it) => sum + tradeCashImpact(it), 0);

            const dividendSumAll = dTxns.reduce((sum, d) => sum + dividendCashImpact(d), 0);

            const currentTrueCash = acc.startingBalance + transactionSumAll + adjustmentSumAll + investmentTradeSumAll + dividendSumAll;

            const updateHistories = [];

            for (const mDate of dates) {
               let pastCash = currentTrueCash;
               
               const futureAccTxns = accTxns.filter(t => t.date > mDate);
               futureAccTxns.forEach(t => {
                  if (t.accountId === acc.id && t.type === 'expense') pastCash += t.amount;
                  if (t.accountId === acc.id && t.type === 'income') pastCash -= t.amount;
                  if (t.type === 'transfer') {
                      if (t.accountId === acc.id) pastCash += t.amount;
                      if (t.transferAccountId === acc.id) pastCash -= t.amount;
                  }
               });

               const futureAdjTxns = adjTxns.filter(a => a.date > mDate);
               futureAdjTxns.forEach(a => {
                  if (a.type === 'income') pastCash -= a.amount;
                  if (a.type === 'expense') pastCash += a.amount;
               });

               const futureITxns = iTxns.filter(t => t.date > mDate);
               // Walking backwards: undo each future trade's cash impact
               futureITxns.forEach(it => { pastCash -= tradeCashImpact(it); });

               // ...and each future dividend's inflow
               dTxns.filter(d => d.date > mDate).forEach(d => { pastCash -= dividendCashImpact(d); });

               let holdingsValue = 0;
               for (const holding of accHoldings) {
                  let currentQty = holding.quantity;
                  const futureHoldingTxns = futureITxns.filter(t => t.holdingId === holding.id);
                  futureHoldingTxns.forEach(t => {
                      if (t.type === 'buy') currentQty -= t.quantity;
                      if (t.type === 'sell') currentQty += t.quantity;
                  });

                  if (currentQty > 0) {
                     const symbolHistory = priceMap.get(holding.symbol) || [];
                     const pastPrices = symbolHistory.filter(p => p.date <= mDate);
                     
                     let price = holding.lastPrice || 0;
                     if (mDate !== today && pastPrices.length > 0) {
                         price = pastPrices[pastPrices.length - 1].close;
                     }
                     // Historical closes are native-currency; converted at the current
                     // cached rate (frugal trade-off — no per-day historical FX).
                     holdingsValue += convertToUserCurrency(currentQty * price, holding.currency);
                  }
               }

               const totalValue = pastCash + holdingsValue;
               updateHistories.push({ date: mDate, totalValue });
            }

            await window.electronAPI.bulkUpsertInvestmentHistory(acc.id, updateHistories);
         }
      }

    } catch (e) {
      console.error("[Store] Failed to refresh investment prices:", e);
    }
  }

  async function searchTransactions(options: SearchOptions) {
    // If no criteria provided, clear search
    const hasCriteria = 
      (options.text && options.text.trim()) || 
      (options.categoryIds && options.categoryIds.length > 0) ||
      (options.accountIds && options.accountIds.length > 0) ||
      options.fromDate || 
      options.toDate ||
      options.minAmount ||
      options.maxAmount ||
      options.type ||
      options.sortOrder;

    if (!hasCriteria) {
      isSearching.value = false;
      searchResults.value = [];
      return;
    }
    
    isSearching.value = true;
    try {
      searchResults.value = await window.electronAPI.searchTransactions(options);
    } catch (e) {
      console.error("[Store] Search error:", e);
      error.value = "Failed to search transactions";
    }
  }

  function clearSearch() {
    isSearching.value = false;
    searchResults.value = [];
    transactionFilter.value = null;
  }

  function setTransactionFilter(filter: SearchOptions | null) {
    transactionFilter.value = filter;
  }

  // ============================================
  // ACTIONS - Summary / Dashboard
  // ============================================

  // async function fetchPeriodSummary() {
  //   const periodId = currentPeriod.value?.id || null; // null = Global

  //   const summary = await window.electronAPI.getPeriodSummary(periodId);

  //   periodSummary.value = summary || {
  //     totalIncome: 0,
  //     totalExpenses: 0,
  //     balance: 0,
  //     transactionCount: 0,
  //   };

  //   incomeBreakdown.value = await window.electronAPI.getCategoryBreakdown(
  //     periodId,
  //     "income"
  //   );
  //   expenseBreakdown.value = await window.electronAPI.getCategoryBreakdown(
  //     periodId,
  //     "expense"
  //   );
  // }

  async function fetchMonthlyTrends(year: number) {
    try {
      monthlyTrends.value = await window.electronAPI.getMonthlyTrends(year);
    } catch (e) {
      console.error("[Store] Failed to fetch monthly trends:", e);
      // Don't break the UI, just empty trends
      monthlyTrends.value = [];
    }
  }

  async function fetchRollingMonthlyTrends() {
    try {
      monthlyTrends.value = await window.electronAPI.getRollingMonthlyTrends();
    } catch (e) {
      console.error("[Store] Failed to fetch rolling monthly trends:", e);
      monthlyTrends.value = [];
    }
  }

  async function fetchNetWorthTrend() {
    try {
      netWorthTrends.value = await window.electronAPI.getNetWorthTrend(userFxRateMap());
    } catch (e) {
      console.error("[Store] Failed to fetch net worth trend:", e);
      netWorthTrends.value = [];
    }
  }

  // ==================================
  // SETTINGS ACTIONS
  // ==================================

  async function importDatabaseData(data: ImportData, skipDuplicates: boolean = false, isReplace: boolean = false): Promise<boolean> {

    const importAccounts = data.accounts!;
    const importTransactions = data.transactions!;
    const importCategories = data.categories!;
    const importAccountTypes = data.accountTypes!;
    const importLedgerYears = data.ledgerYears!;
    const importRecurringTransactions = data.recurringTransactions || [];
    const importInvestmentHoldings = data.investmentHoldings || [];
    const importInvestmentTransactions = data.investmentTransactions || [];
    const importInvestmentHistory = data.investmentHistory || [];

    // Fetch ALL existing data upfront for reliable duplicate detection
    const allExistingInvestmentTransactions = await window.electronAPI.getAllInvestmentTransactions();
    const allExistingInvestmentHistory = await window.electronAPI.getGlobalInvestmentHistory();
    const allExistingInvestmentAdjustments = await window.electronAPI.getInvestmentAdjustments();
    const allExistingInvestmentDividends = await window.electronAPI.getInvestmentDividends();

    const accountTypeIdMap = new Map<number, number>();
    const categoryTypeIdMap = new Map<number, number>();
    const accountIdMap = new Map<number, number>();
    const recurringIdMap = new Map<number, number>();
    const holdingIdMap = new Map<number, number>();

    try {
      for (const accountType of importAccountTypes){

        if (!isReplace) {
          // Check for existing account type
          const existing = accountTypes.value.find((at) => at.type === accountType.type);
          if (existing){
            accountTypeIdMap.set(accountType.id, existing.id);
            console.log(`Skipping inserting existing account type ${accountType.type}`);
            continue;
          }
        }
    
        const result = await addAccountType(accountType);

        console.log(`Inserting account type ${accountType.type} resulted in id ${result}`);
    
        if (result == null){
          throw new Error("Resulting Id from inserting of account type is null");
        }
    
        accountTypeIdMap.set(accountType.id, result);
      }
    
      for (const account of importAccounts){

        if (!isReplace) {
          // Check for existing account
          const existing = accounts.value.find((a) => a.accountName === account.accountName && a.institutionName === account.institutionName);
          if (existing){
            accountIdMap.set(account.id, existing.id);
            console.log(`Skipping inserting existing account ${account.accountName}`);
            continue;
          }
        }
    
        const accountTypeId = accountTypeIdMap.get(account.accountTypeId);
    
        if (accountTypeId == undefined){
          throw new Error("Account type id mapping not found for account id: " + account.id);
        }
    
        account.accountTypeId = accountTypeId;
    
        const result = await addAccount(account);

        console.log(`Inserting account ${account.accountName} resulted in id ${result}`);
    
        if (result == null){
          throw new Error("Resulting Id from inserting of account is null");
        }
    
        accountIdMap.set(account.id, result);
    
      }
    
      for (const category of importCategories){

        if (!isReplace) {
          // Check for existing category
          const existing = categories.value.find((c) => c.name === category.name);
          if (existing){
            categoryTypeIdMap.set(category.id, existing.id);
            console.log(`Skipping inserting existing category ${category.name}`);
            continue;
          }
        }
    
        const result = await addCategory(
          category.name, 
          category.colorCode, 
          category.icon, 
          category.type || "expense"
        );

        console.log(`Inserting category ${category.name} resulted in id ${result.id}`);
    
        if (result == null){
          throw new Error("Resulting Id from inserting of category is null");
        }
    
        categoryTypeIdMap.set(category.id, result.id);
    
      }
    
      for (const ledgerYear of importLedgerYears){

        if (!isReplace) {
          // Check for existing ledger year
          const existing = ledgerYears.value.find((ly) => ly === ledgerYear);
          if (existing){
            console.log(`Skipping inserting existing ledger year ${ledgerYear}`);
            continue;
          }
        }
    
        await createYear(ledgerYear);

        console.log(`Inserting ledger year ${ledgerYear} completed`);
      }
    
      for (const recurring of importRecurringTransactions) {
        if (!isReplace) {
          // Check for existing recurring transaction
          const existing = recurringTransactions.value.find((r) => 
            r.title === recurring.title && r.amount === recurring.amount && r.frequency === recurring.frequency
          );
          
          if (existing) {
            recurringIdMap.set(recurring.id, existing.id);
            console.log(`Skipping inserting existing recurring transaction ${recurring.title}`);
            continue;
          }
        }

        if (recurring.categoryId != undefined) {
          const mappedCategoryId = categoryTypeIdMap.get(recurring.categoryId);
          if (mappedCategoryId == undefined) {
            throw new Error("Category id mapping not found for recurring transaction id: " + recurring.id);
          }
          recurring.categoryId = mappedCategoryId;
        }

        const mappedAccountId = accountIdMap.get(recurring.accountId);
        if (mappedAccountId == undefined) {
          throw new Error("Account id mapping not found for recurring transaction id: " + recurring.id);
        }
        recurring.accountId = mappedAccountId;

        if (recurring.transferAccountId != undefined) {
          const mappedTransferAccountId = accountIdMap.get(recurring.transferAccountId);
          if (mappedTransferAccountId == undefined) {
            throw new Error("Transfer Account id mapping not found for recurring transaction id: " + recurring.id);
          }
          recurring.transferAccountId = mappedTransferAccountId;
        }

        const result = await addRecurringTransaction({
          title: recurring.title,
          amount: recurring.amount,
          type: recurring.type,
          categoryId: recurring.categoryId ?? null,
          accountId: recurring.accountId,
          transferAccountId: recurring.transferAccountId ?? null,
          frequency: recurring.frequency,
          startDate: recurring.startDate,
          nextRunDate: recurring.nextRunDate,
          isActive: recurring.isActive,
          isExpenseTransfer: recurring.isExpenseTransfer,
          reminderEnabled: recurring.reminderEnabled,
          reminderDaysBefore: recurring.reminderDaysBefore,
          lastNotifiedDate: null,
        });

        console.log(`Inserting recurring transaction ${recurring.title} completed`);
        
        if (result == null) {
          throw new Error("Resulting Id from inserting of recurring transaction is null");
        }
        recurringIdMap.set(recurring.id, result.id);
      }

      for (const transaction of importTransactions){

          if (!isReplace && skipDuplicates){
            // Check for existing transaction
            const existing = transactions.value.find((t) => t.title === transaction.title && t.amount === transaction.amount && t.date === transaction.date);
            if (existing){
              console.log(`Skipping inserting existing transaction ${transaction.title}`);
              continue;
            }
          }
    
          if (transaction.categoryId != undefined){
            const mappedCategoryId = categoryTypeIdMap.get(transaction.categoryId);
    
            if (mappedCategoryId == undefined){
              throw new Error("Category id mapping not found for transaction id: " + transaction.id);
            }
    
            transaction.categoryId = mappedCategoryId;
          }
    
          const mappedAccountId = accountIdMap.get(transaction.accountId);
    
          if (mappedAccountId == undefined){
            throw new Error("Account id mapping not found for transaction id: " + transaction.id);
          }
    
          transaction.accountId = mappedAccountId;

          if (transaction.transferAccountId != undefined) {
            const mappedTransferAccountId = accountIdMap.get(transaction.transferAccountId);
            if (mappedTransferAccountId == undefined) {
              throw new Error("Transfer Account id mapping not found for transaction id: " + transaction.id);
            }
            transaction.transferAccountId = mappedTransferAccountId;
          }
          
          if (transaction.recurringId != undefined) {
            const mappedRecurringId = recurringIdMap.get(transaction.recurringId);
            if (mappedRecurringId != undefined) {
              transaction.recurringId = mappedRecurringId;
            } else {
              // If we didn't find the recurring mapping, it might be an orphaned link.
              // We set it to undefined to avoid foreign key failure.
              transaction.recurringId = undefined;
            }
          }

          await addTransaction({
            title: transaction.title,
            amount: transaction.amount,
            date: transaction.date,
            type: transaction.type,
            categoryId: transaction.categoryId ?? undefined,
            accountId: transaction.accountId!,
            transferAccountId: transaction.transferAccountId ?? undefined,
            recurringId: transaction.recurringId ?? undefined,
            notes: transaction.notes || undefined,
            isExpenseTransfer: transaction.isExpenseTransfer,
            isIncomeTransfer: transaction.isIncomeTransfer,
          });
          console.log(`Inserting transaction ${transaction.title} completed`);
      }

      for (const holding of importInvestmentHoldings) {
        if (!isReplace && skipDuplicates) {
          const mappedAccountId = accountIdMap.get(holding.accountId);
          const existing = investmentHoldings.value.find(h => h.accountId === mappedAccountId && h.symbol === holding.symbol);
          if (existing) {
            holdingIdMap.set(holding.id, existing.id);
            console.log(`Skipping inserting existing holding ${holding.symbol}`);
            continue;
          }
        }

        const mappedAccountId = accountIdMap.get(holding.accountId);
        if (mappedAccountId == undefined) {
          throw new Error("Account id mapping not found for holding id: " + holding.id);
        }

        const result = await addInvestmentHolding({
          accountId: mappedAccountId,
          symbol: holding.symbol,
          name: holding.name,
          quantity: holding.quantity,
          lastPrice: holding.lastPrice,
          lastUpdated: holding.lastUpdated,
          currency: holding.currency ?? null,
          sectorWeightings: holding.sectorWeightings,
          // Carry alert thresholds; reference/notified caches reset to null (re-anchor on the new machine)
          alertDailyPct: holding.alertDailyPct ?? null,
          alertWeeklyPct: holding.alertWeeklyPct ?? null,
          alertMonthlyPct: holding.alertMonthlyPct ?? null,
          // Carry the dividend sync marker — the dividends import below brings the
          // rows, so re-walking the whole window would only cost a redundant fetch
          divSyncedThrough: holding.divSyncedThrough ?? null,
        });

        console.log(`Inserting holding ${holding.symbol} completed`);
        if (result == null) {
          throw new Error("Resulting Id from inserting holding is null");
        }
        holdingIdMap.set(holding.id, result.id);
      }

      for (const tx of importInvestmentTransactions) {
        if (!isReplace && skipDuplicates) {
          const mappedHoldingId = holdingIdMap.get(tx.holdingId);
          const existing = allExistingInvestmentTransactions.find(t => 
            t.holdingId === mappedHoldingId && t.date === tx.date && t.type === tx.type && t.quantity === tx.quantity
          );
          if (existing) {
            console.log(`Skipping inserting existing investment transaction`);
            continue;
          }
        }

        const mappedHoldingId = holdingIdMap.get(tx.holdingId);
        if (mappedHoldingId == undefined) {
          throw new Error("Holding id mapping not found for investment transaction id: " + tx.id);
        }

        // currency/fxRate round-trip as stored (legacy rows stay null = user
        // currency); the post-import recompute below re-targets them
        await addInvestmentTransaction({
          holdingId: mappedHoldingId,
          date: tx.date,
          type: tx.type,
          quantity: tx.quantity,
          price: tx.price,
          fees: tx.fees,
          currency: tx.currency ?? null,
          fxRate: tx.fxRate ?? null
        }, { captureFx: false });
      }

      // Reset holding quantities to their exported values since adding transactions artificially inflates them
      for (const holding of importInvestmentHoldings) {
        const mappedHoldingId = holdingIdMap.get(holding.id);
        if (mappedHoldingId !== undefined) {
          await window.electronAPI.updateInvestmentHolding(mappedHoldingId, {
            quantity: holding.quantity
          });
        }
      }

      // Dividends are optional (older 2.0 exports predate this feature).
      // currency/fxRate round-trip as stored; the post-import recompute below
      // re-targets the rates to this machine's user currency.
      const importDividends = data.dividends || [];
      for (const dividend of importDividends) {
        const mappedHoldingId = holdingIdMap.get(dividend.holdingId);
        if (mappedHoldingId == undefined) {
          throw new Error("Holding id mapping not found for dividend id: " + dividend.id);
        }

        if (!isReplace && skipDuplicates) {
          const existing = allExistingInvestmentDividends.find(d =>
            d.holdingId === mappedHoldingId && d.date === dividend.date && d.amount === dividend.amount
          );
          if (existing) {
            console.log(`Skipping inserting existing dividend`);
            continue;
          }
        }

        await window.electronAPI.createInvestmentDividend({
          holdingId: mappedHoldingId,
          date: dividend.date,
          amount: dividend.amount,
          perShare: dividend.perShare ?? null,
          currency: dividend.currency ?? null,
          fxRate: dividend.fxRate ?? null,
          source: dividend.source ?? 'manual',
        });
      }

      for (const hist of importInvestmentHistory) {
        if (!isReplace && skipDuplicates) {
          const mappedAccountId = accountIdMap.get(hist.accountId);
          const existing = allExistingInvestmentHistory.find((h: InvestmentHistory) => 
            h.accountId === mappedAccountId && h.date === hist.date && h.totalValue === hist.totalValue
          );
          if (existing) {
            console.log(`Skipping inserting existing investment history`);
            continue;
          }
        }

        const mappedAccountId = accountIdMap.get(hist.accountId);
        if (mappedAccountId == undefined) {
          throw new Error("Account id mapping not found for investment history id: " + hist.id);
        }

        await window.electronAPI.createInvestmentHistoryEntry(
          mappedAccountId,
          hist.totalValue,
          hist.date
        );
      }

      const importInvestmentAdjustments = data.investmentAdjustments || [];
      for (const adj of importInvestmentAdjustments) {
        if (!isReplace && skipDuplicates) {
          const mappedAccountId = accountIdMap.get(adj.accountId);
          const existing = allExistingInvestmentAdjustments.find(a => 
            a.accountId === mappedAccountId && a.date === adj.date && a.amount === adj.amount && a.type === adj.type && a.notes === adj.notes
          );
          if (existing) {
            console.log(`Skipping inserting existing investment adjustment`);
            continue;
          }
        }

        const mappedAccountId = accountIdMap.get(adj.accountId);
        if (mappedAccountId == undefined) {
          throw new Error("Account id mapping not found for investment adjustment id: " + adj.id);
        }

        await window.electronAPI.adjustAccountCash(
          mappedAccountId,
          adj.type === 'expense' ? -adj.amount : adj.amount,
          adj.notes,
          adj.date
        );
      }

      const importBudgets = data.budgets || [];
      for (const budget of importBudgets) {
        const mappedCategoryId = categoryTypeIdMap.get(budget.categoryId);
        if (mappedCategoryId == undefined) {
          console.log(`Skipping budget with no category mapping for category id: ${budget.categoryId}`);
          continue;
        }
        // Merge mode: don't clobber a budget the user already set (upsert would overwrite).
        if (!isReplace && budgets.value.some((b) => b.categoryId === mappedCategoryId)) {
          console.log(`Skipping existing budget for category ${mappedCategoryId}`);
          continue;
        }
        await window.electronAPI.upsertBudget(mappedCategoryId, budget.amount, budget.period || "monthly");
      }
      await fetchBudgets();

      const importGoals = data.goals || [];
      for (const goal of importGoals) {
        // Remap the optional linked account; drop the link if it didn't map (goal still imports).
        const mappedAccountId = goal.accountId != null ? accountIdMap.get(goal.accountId) ?? null : null;
        await window.electronAPI.upsertSavingsGoal({
          name: goal.name,
          targetAmount: goal.targetAmount,
          targetDate: goal.targetDate ?? null,
          accountId: mappedAccountId,
          currentAmount: goal.currentAmount ?? 0,
          startingAmount: goal.startingAmount ?? 0,
          createdDate: goal.createdDate,
        });
      }
      await fetchGoals();

      const importRules = data.categorizationRules || [];
      let importRulePriority = nextRulePriority(categorizationRules.value);
      for (const importedRule of importRules) {
        const mappedRuleCategoryId = categoryTypeIdMap.get(importedRule.categoryId);
        if (mappedRuleCategoryId == undefined) {
          console.log(`Skipping categorization rule with no category mapping for category id: ${importedRule.categoryId}`);
          continue;
        }
        // Merge mode: don't duplicate an equivalent rule the user already has.
        if (!isReplace && categorizationRules.value.some((r) =>
          r.categoryId === mappedRuleCategoryId &&
          r.matchType === importedRule.matchType &&
          r.pattern.trim().toLowerCase() === importedRule.pattern.trim().toLowerCase()
        )) {
          console.log(`Skipping existing categorization rule "${importedRule.pattern}"`);
          continue;
        }
        await window.electronAPI.upsertCategorizationRule({
          pattern: importedRule.pattern,
          matchType: importedRule.matchType,
          categoryId: mappedRuleCategoryId,
          // Append after existing rules (merge mode) while preserving relative order.
          priority: importRulePriority++,
          isActive: importedRule.isActive ?? true,
        });
      }
      await fetchCategorizationRules();

      const importedHidden = data.hiddenSymbols ?? [];
      await setHiddenSymbols(isReplace ? importedHidden : [...new Set([...hiddenSymbols.value, ...importedHidden])]);

      // Imported fxRates target the EXPORTER-time user currency, which may not be
      // this machine's — force a full re-derive against the current one (a failed
      // fetch here self-heals via the refresh-cycle recompute)
      try {
        await window.electronAPI.recomputeTradeFxRates(settingsStore.currency, true);
      } catch (e) {
        console.error("[Store] Post-import trade FX recompute failed:", e);
      }

    }
   catch (error) {
      console.log(error);
      return false;
    }

    return true;
  }

  async function deleteAllDataFromTables(){
    await window.electronAPI.deleteAllDataFromTables();
    accounts.value = [];
    categories.value = [];
    budgets.value = [];
    goals.value = [];
    categorizationRules.value = [];
    transactions.value = [];
    accountTypes.value = [];
    ledgerMonths.value = [];
    ledgerYears.value = [];
    investmentHoldings.value = [];
    investmentTransactions.value = [];
    investmentDividends.value = [];
    investmentHistory.value = [];
  }

  // ============================================
  // RETURN STORE 
  // ============================================

  return {
    // State
    currentLedgerMonth,
    selectedYear,
    ledgerYears,
    ledgerMonths,
    categories,
    budgets,
    budgetProgress,
    currentMonthSpendByCategory,
    goals,
    goalProgress,
    categorizationRules,
    accounts,
    accountTypes,
    transactions,
    recentTransactions,
    recurringTransactions,
    searchResults,
    isSearching,
    transactionFilter,
    databaseVersion,
    periodSummary,
    incomeBreakdown,
    expenseBreakdown,
    dashboardRange,
    dashboardCustomRange,
    dashboardTransactions,
    dashboardTrends,
    dashboardKpis,
    monthlyTrends,
    netWorthTrends,
    expandedAccountSections,
    expandedInvestmentAccounts,
    investmentHoldings,
    investmentTransactions,
    investmentDividends,
    investmentHistory,
    quotePreviousCloses,
    fxRates,
    refreshFxRates,
    fxRateFor,
    convertToUserCurrency,
    holdingMarketValue,
    holdingFxMissing,
    holdingDividendTotal,
    accountDividendTotal,
    totalDividends,
    refreshCooldown,
    startRefreshCooldown,
    isLoading,
    isChangingPeriod,
    error,

    // Getters
    hasCurrentPeriod,
    incomeTransactions,
    expenseTransactions,
    transferTransactions,

    // Actions
    initialize,
    createYear,
    deleteYear,
    selectPeriod,
    selectYear,
    clearPeriod,
    fetchCategories,
    addCategory,
    editCategory,
    removeCategory,
    fetchBudgets,
    saveBudget,
    removeBudget,
    fetchGoals,
    saveGoal,
    removeGoal,
    fetchCategorizationRules,
    saveCategorizationRule,
    removeCategorizationRule,
    reorderCategorizationRules,
    fetchRecurringTransactions,
    addRecurringTransaction,
    editRecurringTransaction,
    removeRecurringTransaction,
    toggleRecurringTransaction,
    fetchTransactions,
    fetchRecentTransactions,
    loadDashboard,
    refreshDashboardData,
    fetchPeriodSummarySync,
    fetchMonthlyTrends,
    fetchRollingMonthlyTrends,
    fetchNetWorthTrend,
    fetchInvestmentHoldings,
    fetchInvestmentTransactions,
    fetchInvestmentHistory,
    hiddenSymbols,
    setHiddenSymbols,
    addInvestmentHolding,
    editInvestmentHolding,
    removeInvestmentHolding,
    addInvestmentTransaction,
    addInvestmentDividend,
    editInvestmentDividend,
    removeInvestmentDividend,
    refreshInvestmentPrices,
    findMissedDividends,
    addMissedDividends,
    addTransaction,
    editTransaction,
    removeTransaction,
    removeTransactions,
    bulkEditCategory,
    bulkEditAccount,
    searchTransactions,
    clearSearch,
    setTransactionFilter,
    fetchAccounts,
    fetchAccountTypes,
    removeAccount,
    addAccount,
    addAccountType,
    editAccount,
    editAccountType,
    removeAccountType,
    deleteAllDataFromTables,
    importDatabaseData,
  };
});
