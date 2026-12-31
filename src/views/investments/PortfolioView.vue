<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue';
import { useFinanceStore } from '@/stores/finance';
import { useSettingsStore } from '@/stores/settings';
import { InvestmentHolding } from '@/types';
import AddHoldingModal from './components/AddHoldingModal.vue';
import TransactionHoldingModal from './components/TransactionHoldingModal.vue';
import TradeHistoryModal from './components/TradeHistoryModal.vue';
import PriceAlertModal from './components/PriceAlertModal.vue';
import AdjustCashModal from './components/AdjustCashModal.vue';
import MissedDividendsModal from './components/MissedDividendsModal.vue';
import ConfirmationModal from '@/components/ConfirmationModal.vue';
import { useFormatter } from '@/composables/useFormatter';
import { useHighlight } from '@/composables/useHighlight';

const props = defineProps<{
  highlightSymbol?: string | null;
}>();

const store = useFinanceStore();
const settingsStore = useSettingsStore();
const { getCurrencySymbol, formatCurrency, formatCurrencyIn, isForeignCurrency } = useFormatter();

const confirmModal = ref<InstanceType<typeof ConfirmationModal>>();

// Briefly blink the holding(s) for a symbol when arriving from the dashboard watchlist.
const { highlighted: highlightedSymbol, highlight: highlightSym } = useHighlight<string>();
watch(() => props.highlightSymbol, (sym) => highlightSym(sym));

const investmentAccounts = computed(() => {
  return store.accounts.filter(account => {
    const type = store.accountTypes.find(t => t.id === account.accountTypeId);
    return type?.classification === 'investment';
  });
});

const totalPortfolioValue = computed(() => {
  return investmentAccounts.value.reduce((sum, account) => sum + (account.balance || 0), 0);
});

const expandedAccounts = computed({
  get: () => store.expandedInvestmentAccounts,
  set: (val) => { store.expandedInvestmentAccounts = val; }
});

function toggleAccount(accountId: number) {
  const newSet = new Set(expandedAccounts.value);
  if (newSet.has(accountId)) {
    newSet.delete(accountId);
  } else {
    newSet.add(accountId);
  }
  expandedAccounts.value = newSet;
}

const selectedAccountId = ref<number | null>(null);
const showAddHoldingModal = ref(false);
const isRefreshing = ref(false);

const showTransactionModal = ref(false);
const selectedHolding = ref<InvestmentHolding | null>(null);
const transactionType = ref<'buy' | 'sell' | null>(null);

const showHistoryModal = ref(false);
const historyHolding = ref<InvestmentHolding | null>(null);
const historyAccountId = ref<number | null>(null);
const historyIsCash = ref(false);

const showAdjustCashModal = ref(false);
const adjustCashAccountId = ref<number | null>(null);
const adjustCashCurrentValue = ref(0);

const showMissedDividendsModal = ref(false);

const showPriceAlertModal = ref(false);
const priceAlertHolding = ref<InvestmentHolding | null>(null);

function openPriceAlerts(holding: InvestmentHolding) {
  priceAlertHolding.value = holding;
  showPriceAlertModal.value = true;
}

function hasAlerts(holding: InvestmentHolding) {
  return holding.alertDailyPct != null || holding.alertWeeklyPct != null || holding.alertMonthlyPct != null;
}

onMounted(async () => {
  await store.fetchAccounts();
  await store.fetchAccountTypes();
  await store.fetchInvestmentHoldings();
  highlightSym(props.highlightSymbol);
});

async function refreshPrices() {
  if (store.refreshCooldown > 0) return;
  isRefreshing.value = true;
  await store.refreshInvestmentPrices();
  await store.fetchAccounts(); // Refresh balances
  isRefreshing.value = false;
  store.startRefreshCooldown();
}

function openAddHolding(accountId: number) {
  selectedAccountId.value = accountId;
  showAddHoldingModal.value = true;
}

async function handleHoldingAdded() {
  showAddHoldingModal.value = false;
  if (selectedAccountId.value) {
    await store.fetchInvestmentHoldings(selectedAccountId.value);
    await store.fetchAccounts();
  }
}

function openTransactionModal(holding: InvestmentHolding, type: 'buy' | 'sell') {
  selectedHolding.value = holding;
  transactionType.value = type;
  showTransactionModal.value = true;
}

function openHistoryModal(holding: InvestmentHolding) {
  historyHolding.value = holding;
  historyAccountId.value = null;
  historyIsCash.value = false;
  showHistoryModal.value = true;
}

function openAccountHistory(accountId: number) {
  historyHolding.value = null;
  historyAccountId.value = accountId;
  historyIsCash.value = false;
  showHistoryModal.value = true;
}

function openGlobalHistory() {
  historyHolding.value = null;
  historyAccountId.value = null;
  historyIsCash.value = false;
  showHistoryModal.value = true;
}

function openCashHistory(accountId: number) {
  historyHolding.value = null;
  historyAccountId.value = accountId;
  historyIsCash.value = true;
  showHistoryModal.value = true;
}

function openAdjustCash(accountId: number, currentCash: number) {
  adjustCashAccountId.value = accountId;
  adjustCashCurrentValue.value = currentCash;
  showAdjustCashModal.value = true;
}

async function handleTransactionSaved() {
  showTransactionModal.value = false;
  selectedHolding.value = null;
  transactionType.value = null;
  // Refresh data
  await store.fetchAccounts();
  await store.fetchInvestmentHoldings();
}

async function openYahooFinance(symbol: string) {
  const dontAsk = window.localStorage.getItem('hideYahooFinanceConfirm');
  if (dontAsk === 'true') {
    window.electronAPI.openExternal(`https://finance.yahoo.com/quote/${encodeURIComponent(symbol)}`);
    return;
  }

  if (!confirmModal.value) return;
  const result = await confirmModal.value.openConfirmation({
    title: 'Open in Yahoo Finance',
    message: `Do you want to view ${symbol} on the Yahoo Finance website?`,
    confirmText: 'Open',
    confirmButtonClass: 'bg-primary-500 dark:bg-primary-900/40 text-white dark:text-primary-300 hover:bg-primary-600 dark:hover:bg-primary-900/60',
    showDontAskAgain: true
  });

  if (result.confirmed) {
    if (result.dontAskAgain) {
      window.localStorage.setItem('hideYahooFinanceConfirm', 'true');
    }
    window.electronAPI.openExternal(`https://finance.yahoo.com/quote/${encodeURIComponent(symbol)}`);
  }
}

function getAccountTypeLabel(typeId: number) {
  return store.accountTypes.find(t => t.id === typeId)?.type || 'Unknown';
}

async function removeHolding(id: number) {
  if (!confirmModal.value) return;
  const confirmed = await confirmModal.value.openConfirmation({
    title: 'Remove Asset',
    message: 'Are you sure you want to remove this asset?',
    confirmText: 'Remove'
  });
  
  if (confirmed) {
    await store.removeInvestmentHolding(id);
    await store.fetchAccounts();
  }
}

function getAccountCashBalance(accountId: number) {
  const account = store.accounts.find(a => a.id === accountId);
  if (!account) return 0;
  const accountHoldings = store.investmentHoldings.filter(h => h.accountId === accountId);
  const holdingsValue = accountHoldings.reduce((sum, h) => sum + store.holdingMarketValue(h), 0);
  return (account.balance || 0) - holdingsValue;
}
</script>

<template>
  <div class="flex flex-col h-full overflow-hidden">
    <header class="flex items-center justify-between mb-6 shrink-0">
      <div>
        <div class="flex items-center space-x-3">
          <h1 class="text-2xl font-bold text-gray-900 dark:text-white">
            Investments
          </h1>
        </div>
        <p class="text-gray-500 dark:text-gray-400 mt-1">
          Manage your portfolios and track holdings.
        </p>
      </div>
      <div class="flex items-center space-x-6">
        <div class="flex items-center space-x-3">
          <button
            class="inline-flex items-center px-4 py-2 bg-primary-100 dark:bg-primary-900/40 text-primary-800 dark:text-primary-300 hover:bg-primary-200 dark:hover:bg-primary-900/60 font-medium rounded-lg transition-colors disabled:opacity-50"
            @click="openGlobalHistory"
          >
            Activity History
          </button>
          <button
            class="inline-flex items-center px-4 py-2 bg-primary-100 dark:bg-primary-900/40 text-primary-800 dark:text-primary-300 hover:bg-primary-200 dark:hover:bg-primary-900/60 font-medium rounded-lg transition-colors disabled:opacity-50"
            :disabled="isRefreshing || store.refreshCooldown > 0"
            @click="refreshPrices"
          >
            <i :class="['pi pi-refresh mr-2', { 'animate-spin': isRefreshing }]" />
            {{ store.refreshCooldown > 0 ? `Refresh (${store.refreshCooldown}s)` : 'Refresh Prices' }}
          </button>
        </div>
        <div class="text-right">
          <span
            class="text-2xl font-bold text-gray-900 dark:text-white"
            :class="{ 'privacy-blur': settingsStore.privacyMode }"
          >
            {{ formatCurrency(totalPortfolioValue) }}
          </span>
          <p class="text-[10px] text-gray-400 uppercase tracking-wider font-semibold">
            Current Investments Value
          </p>
          <p
            v-if="store.investmentHoldings.length > 0"
            class="text-xs text-violet-500 dark:text-violet-400 font-medium mt-0.5"
          >
            <template v-if="store.totalDividends > 0">
              <span :class="{ 'privacy-blur': settingsStore.privacyMode }">{{ formatCurrency(store.totalDividends) }}</span> in dividends earned ·
            </template>
            <button
              class="underline underline-offset-2 hover:text-violet-600 dark:hover:text-violet-300 transition-colors"
              title="Look for dividends that were never recorded"
              @click="showMissedDividendsModal = true"
            >
              Check dividends
            </button>
          </p>
        </div>
      </div>
    </header>

    <div class="flex-1 overflow-y-auto min-h-0 space-y-6 pb-6">
      <div
        v-if="investmentAccounts.length === 0"
        class="flex flex-col items-center justify-center py-12 bg-white dark:bg-gray-800 rounded-xl border-2 border-dashed border-gray-200 dark:border-gray-700"
      >
        <i class="pi pi-briefcase text-4xl text-gray-300 dark:text-gray-600 mb-3" />
        <p class="text-gray-500 dark:text-gray-400">
          No investment accounts found.
        </p>
        <p class="text-sm text-gray-400 dark:text-gray-500 mb-4">
          Add an account with an investment classification to get started.
        </p>
      </div>

      <div
        v-for="account in investmentAccounts"
        :key="account.id"
        class="bg-white dark:bg-gray-800 rounded-xl shadow-sm border border-gray-100 dark:border-gray-700 overflow-hidden"
      >
        <!-- Account Header -->
        <div 
          class="p-4 border-b border-gray-100 dark:border-gray-700 flex items-center justify-between bg-gray-50/50 dark:bg-gray-900/50 cursor-pointer hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors"
          @click="toggleAccount(account.id)"
        >
          <div class="flex items-center space-x-4">
            <i 
              class="pi text-gray-400 dark:text-gray-500 transition-transform duration-200"
              :class="expandedAccounts.has(account.id) ? 'pi-chevron-down' : 'pi-chevron-right'"
            />
            <div>
              <div class="flex items-center space-x-3">
                <h3 class="font-bold text-gray-900 dark:text-white">
                  {{ account.accountName }}
                </h3>
                <span class="text-xs px-2 py-0.5 bg-blue-100 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400 rounded-full font-medium">
                  {{ getAccountTypeLabel(account.accountTypeId) }}
                </span>
              </div>
              <p
                v-if="account.institutionName"
                class="text-xs text-gray-500 dark:text-gray-400 mt-0.5"
              >
                {{ account.institutionName }}
              </p>
            </div>
          </div>
          <div class="flex items-center space-x-4">
            <div
              v-if="store.accountDividendTotal(account.id) > 0"
              class="text-right"
            >
              <span
                class="text-lg font-bold text-violet-500 dark:text-violet-400"
                :class="{ 'privacy-blur': settingsStore.privacyMode }"
              >
                {{ formatCurrency(store.accountDividendTotal(account.id)) }}
              </span>
              <p class="text-[10px] text-gray-400 uppercase tracking-wider font-semibold">
                Dividends Earned
              </p>
            </div>
            <div class="text-right">
              <span
                class="text-lg font-bold text-gray-900 dark:text-white"
                :class="{ 'privacy-blur': settingsStore.privacyMode }"
              >
                {{ formatCurrency(account.balance || 0) }}
              </span>
              <p class="text-[10px] text-gray-400 uppercase tracking-wider font-semibold">
                Current Value
              </p>
            </div>
            <button
              class="p-2 text-gray-400 hover:text-primary-500 transition-colors"
              title="Account History"
              @click.stop="openAccountHistory(account.id)"
            >
              <i class="pi pi-history text-xl" />
            </button>
          </div>
        </div>

        <div v-show="expandedAccounts.has(account.id)">
          <!-- Holdings Table -->
          <div class="overflow-x-auto">
            <table class="w-full text-sm text-left table-fixed">
              <thead class="text-xs text-gray-500 dark:text-gray-400 uppercase bg-gray-50/30 dark:bg-gray-800/30">
                <tr>
                  <th class="px-4 py-3 font-semibold w-[15%]">
                    Symbol
                  </th>
                  <th class="px-4 py-3 font-semibold w-[30%]">
                    Name
                  </th>
                  <th class="px-4 py-3 font-semibold text-right w-[10%]">
                    Quantity
                  </th>
                  <th class="px-4 py-3 font-semibold text-right w-[15%]">
                    Price
                  </th>
                  <th class="px-4 py-3 font-semibold text-right w-[15%]">
                    Market Value
                  </th>
                  <th class="px-4 py-3 font-semibold text-right w-[15%]">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody class="divide-y divide-gray-100 dark:divide-gray-700">
                <tr
                  v-for="holding in store.investmentHoldings.filter(h => h.accountId === account.id && h.quantity > 0)"
                  :key="holding.id"
                  class="transition-colors"
                  :class="{ 'highlight-blink': holding.symbol === highlightedSymbol }"
                >
                  <td class="px-4 py-3 font-bold truncate">
                    <span 
                      class="text-primary-500 dark:text-primary-400 leading-tight underline decoration-primary-300 dark:decoration-primary-600 underline-offset-2 w-max cursor-pointer hover:text-primary-600 dark:hover:text-primary-500 transition-colors"
                      title="View on Yahoo Finance"
                      @click="openYahooFinance(holding.symbol)"
                    >
                      {{ holding.symbol }}
                    </span>
                  </td>
                  <td class="px-4 py-3 text-gray-500 dark:text-gray-400 truncate">
                    {{ holding.name || '---' }}
                  </td>
                  <td class="px-4 py-3 text-right text-gray-700 dark:text-gray-300">
                    <span :class="{ 'privacy-blur': settingsStore.privacyMode }">{{ holding.quantity }}</span>
                  </td>
                  <td class="px-4 py-3 text-right text-gray-700 dark:text-gray-300">
                    <span :class="{ 'privacy-blur': settingsStore.privacyMode }">
                      {{ formatCurrencyIn(holding.lastPrice || 0, holding.currency) }}
                      <span
                        v-if="isForeignCurrency(holding.currency)"
                        class="text-[10px] text-gray-400 dark:text-gray-500"
                      >{{ holding.currency }}</span>
                    </span>
                  </td>
                  <td class="px-4 py-3 text-right font-semibold text-gray-900 dark:text-white">
                    <span
                      :class="{ 'privacy-blur': settingsStore.privacyMode }"
                      :title="isForeignCurrency(holding.currency) ? `${formatCurrencyIn(holding.quantity * (holding.lastPrice || 0), holding.currency)} ${holding.currency}` : undefined"
                    >{{ formatCurrency(store.holdingMarketValue(holding)) }}</span>
                    <span
                      v-if="store.holdingFxMissing(holding)"
                      class="ml-0.5 text-amber-500"
                      :title="`Exchange rate unavailable — value shown in ${holding.currency}`"
                    >*</span>
                  </td>
                  <td class="px-4 py-3 text-right">
                    <div class="flex items-center justify-end space-x-2">
                      <button 
                        class="px-2 py-1 text-[10px] font-bold bg-green-50 dark:bg-green-900/20 text-green-600 dark:text-green-400 hover:bg-green-100 dark:hover:bg-green-900/40 rounded transition-colors"
                        title="Buy Asset"
                        @click="openTransactionModal(holding, 'buy')"
                      >
                        Buy
                      </button>
                      <button 
                        class="px-2 py-1 text-[10px] font-bold bg-red-50 dark:bg-red-900/20 text-red-600 dark:text-red-400 hover:bg-red-100 dark:hover:bg-red-900/40 rounded transition-colors"
                        title="Sell Asset"
                        @click="openTransactionModal(holding, 'sell')"
                      >
                        Sell
                      </button>
                      <div class="w-px h-4 bg-gray-200 dark:bg-gray-700 mx-1" />
                      <button
                        class="p-1 text-gray-400 hover:text-primary-500 transition-colors"
                        title="Trade History"
                        @click="openHistoryModal(holding)"
                      >
                        <i class="pi pi-history" />
                      </button>
                      <button
                        class="p-1 transition-colors"
                        :class="hasAlerts(holding) ? 'text-primary-500 hover:text-primary-600' : 'text-gray-400 hover:text-primary-500'"
                        :title="hasAlerts(holding) ? 'Edit Price Alerts' : 'Set Price Alerts'"
                        @click="openPriceAlerts(holding)"
                      >
                        <i class="pi pi-bell" />
                      </button>
                      <button
                        class="p-1 text-gray-400 hover:text-red-500 transition-colors"
                        title="Remove Holding"
                        @click="removeHolding(holding.id)"
                      >
                        <i class="pi pi-trash" />
                      </button>
                    </div>
                  </td>
                </tr>
                <tr class="bg-gray-50/50 dark:bg-gray-800/50 border-t border-gray-100 dark:border-gray-700">
                  <td class="px-4 py-3 font-bold text-gray-900 dark:text-white">
                    {{ getCurrencySymbol() }}
                  </td>
                  <td class="px-4 py-3 text-gray-500 dark:text-gray-400 truncate max-w-[150px]">
                    Uninvested Cash
                  </td>
                  <td class="px-4 py-3 text-right text-gray-400 dark:text-gray-600">
                    ---
                  </td>
                  <td class="px-4 py-3 text-right text-gray-400 dark:text-gray-600">
                    ---
                  </td>
                  <td class="px-4 py-3 text-right font-semibold text-gray-900 dark:text-white">
                    <span :class="{ 'privacy-blur': settingsStore.privacyMode }">{{ formatCurrency(getAccountCashBalance(account.id)) }}</span>
                  </td>
                  <td class="px-4 py-3 text-right">
                    <div class="flex items-center justify-end space-x-2">
                      <button 
                        class="px-2 py-1 text-xs font-semibold invisible"
                        disabled
                      >
                        Buy
                      </button>
                      <button 
                        class="px-2 py-1 text-xs font-semibold invisible"
                        disabled
                      >
                        Sell
                      </button>
                      <div class="w-px h-4 bg-gray-200 dark:bg-gray-700 mx-1" />
                      <button 
                        class="p-1 text-gray-400 hover:text-primary-500 transition-colors" 
                        title="Cash History"
                        @click="openCashHistory(account.id)"
                      >
                        <i class="pi pi-history" />
                      </button>
                      <button 
                        class="p-1 text-gray-400 hover:text-primary-500 transition-colors" 
                        title="Adjust Cash Balance"
                        @click="openAdjustCash(account.id, getAccountCashBalance(account.id))"
                      >
                        <i class="pi pi-pencil" />
                      </button>
                    </div>
                  </td>
                </tr>
                <tr v-if="store.investmentHoldings.filter(h => h.accountId === account.id && h.quantity > 0).length === 0">
                  <td
                    colspan="6"
                    class="px-4 py-8 text-center text-gray-400 dark:text-gray-500 italic"
                  >
                    No holdings in this account.
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          <!-- Account Footer/Actions -->
          <div class="p-3 bg-gray-50/30 dark:bg-gray-800/30 flex justify-end">
            <button
              class="text-sm font-medium text-primary-600 dark:text-primary-400 hover:text-primary-700 dark:hover:text-primary-300 flex items-center"
              @click="openAddHolding(account.id)"
            >
              <i class="pi pi-plus-circle mr-1.5" />
              Add Holding
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- Modals -->
    <AddHoldingModal
      v-if="showAddHoldingModal"
      :account-id="selectedAccountId"
      @close="showAddHoldingModal = false"
      @added="handleHoldingAdded"
    />

    <TransactionHoldingModal
      v-if="showTransactionModal"
      :holding="selectedHolding"
      :type="transactionType"
      @close="showTransactionModal = false"
      @saved="handleTransactionSaved"
    />

    <TradeHistoryModal
      v-if="showHistoryModal"
      :holding="historyHolding"
      :account-id="historyAccountId"
      :is-cash="historyIsCash"
      @close="showHistoryModal = false"
    />

    <AdjustCashModal
      v-if="showAdjustCashModal"
      :account-id="adjustCashAccountId!"
      :current-cash="adjustCashCurrentValue"
      @close="showAdjustCashModal = false"
      @saved="() => { showAdjustCashModal = false; store.fetchAccounts(); }"
    />

    <MissedDividendsModal
      v-if="showMissedDividendsModal"
      @close="showMissedDividendsModal = false"
    />

    <PriceAlertModal
      :visible="showPriceAlertModal"
      :holding="priceAlertHolding"
      @close="showPriceAlertModal = false"
    />

    <ConfirmationModal ref="confirmModal" />
  </div>
</template>
