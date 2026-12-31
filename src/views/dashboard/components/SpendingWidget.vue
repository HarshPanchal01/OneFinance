<script setup lang="ts">
import { computed, ref } from "vue";
import { useFinanceStore } from "@/stores/finance";
import { useSettingsStore } from "@/stores/settings";
import { useFormatter } from "@/composables/useFormatter";
import { useFitCount } from "@/composables/useFitCount";
import { getExpenseBreakdownForRange, getDateRange, toIsoDateString } from "@/utils";
import type { SearchOptions } from "@/types";

const emit = defineEmits<{
  (e: "navigate-transactions"): void;
  (e: "open-goals"): void;
}>();

const store = useFinanceStore();
const settingsStore = useSettingsStore();
const { formatCurrency } = useFormatter();

// Always the current month (independent of the dashboard period selector) so
// spend stays comparable to the monthly budgets shown alongside it.
function openTransactions(categoryId?: number | null) {
  const { startDate, endDate } = getDateRange("thisMonth");
  const filter: SearchOptions = {
    fromDate: toIsoDateString(startDate),
    toDate: toIsoDateString(endDate),
    type: "expense",
  };
  if (categoryId != null) filter.categoryIds = [categoryId];
  store.setTransactionFilter(filter);
  store.searchTransactions(filter);
  emit("navigate-transactions");
}

const breakdown = computed(() =>
  getExpenseBreakdownForRange("thisMonth", store.dashboardTransactions)
);
const spendTotal = computed(() => breakdown.value.reduce((sum, c) => sum + c.total, 0));

// Tall cards list more rows: at least 6 categories and 3 goals, then whatever fits.
const listArea = ref<HTMLElement | null>(null);
const MIN_CATEGORIES = 6;
const MIN_GOALS = 3;
const GOALS_HEADING_ROWS = 1;
const fitCount = useFitCount(listArea, 52, 12, MIN_CATEGORIES + MIN_GOALS + GOALS_HEADING_ROWS);

// A few savings goals, closest to complete first — a forward-looking counterpart
// to the (backward-looking) spending list in the same card.
const goals = computed(() => {
  const room = fitCount.value - GOALS_HEADING_ROWS - Math.min(breakdown.value.length, MIN_CATEGORIES);
  return [...store.goalProgress].sort((a, b) => b.pct - a.pct).slice(0, Math.max(MIN_GOALS, Math.min(room, 5)));
});

// Unified rows: top categories by spend, each annotated with its budget (if set)
// so a single list shows both "where money went" and "vs my limit".
const rows = computed(() => {
  const goalRows = goals.value.length > 0 ? goals.value.length + GOALS_HEADING_ROWS : 0;
  return breakdown.value.slice(0, Math.max(MIN_CATEGORIES, fitCount.value - goalRows)).map((c) => {
    const budget = c.categoryId != null
      ? store.budgets.find((b) => b.categoryId === c.categoryId)
      : undefined;
    const limit = budget?.amount ?? null;
    return {
      categoryId: c.categoryId,
      name: c.categoryName,
      color: c.categoryColor,
      icon: c.categoryIcon,
      total: c.total,
      limit,
      over: limit != null && c.total > limit,
      // Budgeted rows fill against their limit; the rest against the top spender's share.
      pct: limit != null
        ? (limit > 0 ? (c.total / limit) * 100 : 0)
        : (spendTotal.value > 0 ? (c.total / spendTotal.value) * 100 : 0),
    };
  });
});
</script>

<template>
  <div class="card fit-card p-4 2xl:p-5 flex flex-col h-full">
    <div class="flex items-center justify-between mb-4 shrink-0 gap-2">
      <h2 class="text-sm 2xl:text-base whitespace-nowrap font-semibold text-gray-900 dark:text-white">
        Top Spending
        <span class="hide-below-290 text-xs font-normal text-gray-400 dark:text-gray-500">· This month</span>
      </h2>
      <button
        class="btn-view-all shrink-0"
        @click="openTransactions()"
      >
        View all
      </button>
    </div>

    <div
      ref="listArea"
      class="slim-scroll flex-1 min-h-0 overflow-y-auto -mr-3 pr-3"
    >
      <div
        v-if="rows.length === 0 && goals.length === 0"
        class="h-full flex flex-col items-center justify-center py-6 text-gray-500 dark:text-gray-400"
      >
        <i class="pi pi-chart-pie text-3xl text-gray-300 dark:text-gray-600 mb-2" />
        <p class="text-sm">
          No spending in this period
        </p>
      </div>

      <template v-else>
        <ul
          v-if="rows.length > 0"
          class="space-y-3"
        >
          <li
            v-for="row in rows"
            :key="row.categoryId ?? 'uncategorized'"
            class="space-y-1.5"
            :class="row.categoryId != null ? 'cursor-pointer hover:opacity-70 transition-opacity' : ''"
            @click="row.categoryId != null && openTransactions(row.categoryId)"
          >
            <div class="flex items-center justify-between gap-2">
              <span class="inline-flex items-center gap-2 min-w-0">
                <span
                  class="hide-below-290 w-7 h-7 rounded-lg flex items-center justify-center shrink-0"
                  :style="{ backgroundColor: row.color + '20' }"
                >
                  <i
                    :class="['pi', row.icon]"
                    :style="{ color: row.color, fontSize: '12px' }"
                  />
                </span>
                <span class="text-sm font-medium text-gray-800 dark:text-gray-100 truncate">
                  {{ row.name }}
                </span>
              </span>
              <span
                class="text-sm font-semibold shrink-0"
                :class="row.over ? 'text-expense' : 'text-gray-900 dark:text-white'"
              >
                <span :class="{ 'privacy-blur': settingsStore.privacyMode }">{{ formatCurrency(row.total) }}</span>
                <span
                  v-if="row.limit != null"
                  class="hide-below-290 ml-1 text-xs font-normal text-gray-400 dark:text-gray-500"
                >/ {{ formatCurrency(row.limit) }}</span>
              </span>
            </div>
            <div class="w-full bg-gray-200 dark:bg-gray-700 rounded-full h-1.5">
              <div
                class="h-1.5 rounded-full"
                :class="{ 'opacity-40': row.limit == null }"
                :style="{
                  width: Math.min(100, row.pct) + '%',
                  backgroundColor: row.over ? '#ef4444' : row.color,
                }"
              />
            </div>
          </li>
        </ul>

        <!-- Savings goals -->
        <div v-if="goals.length > 0">
          <p
            class="text-xs font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wide mb-2"
            :class="rows.length > 0 ? 'mt-5' : ''"
          >
            Savings Goals
          </p>
          <ul class="space-y-3">
            <li
              v-for="goal in goals"
              :key="goal.id"
              class="space-y-1.5 cursor-pointer hover:opacity-70 transition-opacity"
              @click="emit('open-goals')"
            >
              <div class="flex items-center justify-between gap-2">
                <span class="inline-flex items-center gap-2 min-w-0">
                  <span class="hide-below-290 w-7 h-7 rounded-lg flex items-center justify-center shrink-0 bg-primary-500/15">
                    <i
                      :class="['pi', goal.reached ? 'pi-check-circle' : 'pi-flag']"
                      class="text-primary-500"
                      style="font-size: 12px"
                    />
                  </span>
                  <span class="text-sm font-medium text-gray-800 dark:text-gray-100 truncate">
                    {{ goal.name }}
                  </span>
                </span>
                <span class="text-sm font-semibold shrink-0 text-gray-900 dark:text-white">
                  <span :class="{ 'privacy-blur': settingsStore.privacyMode }">{{ formatCurrency(goal.currentSaved) }}</span>
                  <span class="hide-below-290 ml-1 text-xs font-normal text-gray-400 dark:text-gray-500">/ {{ formatCurrency(goal.targetAmount) }}</span>
                </span>
              </div>
              <div class="w-full bg-gray-200 dark:bg-gray-700 rounded-full h-1.5">
                <div
                  class="h-1.5 rounded-full"
                  :class="goal.reached ? 'bg-income' : 'bg-primary-500'"
                  :style="{ width: Math.min(100, goal.pct) + '%' }"
                />
              </div>
            </li>
          </ul>
        </div>
      </template>
    </div>
  </div>
</template>
