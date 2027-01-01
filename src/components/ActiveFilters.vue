<script setup lang="ts">
import { computed } from "vue";
import { useFinanceStore } from "@/stores/finance";
import { useFormatter } from "@/composables/useFormatter";
import { getMonthName } from "@/utils";

interface Chip {
  key: string;
  icon: string;
  label: string;
  remove: () => void;
}

// More than this many labels or accounts share one chip, so the list keeps its space.
const MAX_SEPARATE = 3;

const store = useFinanceStore();
const { formatCurrency, formatDate } = useFormatter();

const chips = computed<Chip[]>(() => {
  const filter = store.transactionFilter ?? {};
  const update = store.updateTransactionFilter;
  const list: Chip[] = [];

  const month = store.currentLedgerMonth;
  if (month || store.selectedYear) {
    const label = month ? `${getMonthName(month.month)} ${month.year}` : String(store.selectedYear);
    list.push({ key: "period", icon: "pi-calendar", label, remove: () => void store.clearPeriod() });
  }

  const { fromDate, toDate } = filter;
  if (fromDate) {
    const label = !toDate
      ? `Since ${formatDate(fromDate)}`
      : fromDate === toDate
        ? formatDate(fromDate)
        : `${formatDate(fromDate)} – ${formatDate(toDate)}`;
    list.push({ key: "dates", icon: "pi-calendar", label, remove: () => void update({ fromDate: null, toDate: null }) });
  }

  if (filter.recurringId) {
    const title = store.recurringTransactions.find((r) => r.id === filter.recurringId)?.title;
    const label = title ? `Schedule: ${title}` : "Schedule";
    list.push({ key: "schedule", icon: "pi-sync", label, remove: () => void update({ recurringId: undefined }) });
  }

  const accountIds = filter.accountIds ?? [];
  if (accountIds.length > MAX_SEPARATE) {
    list.push({ key: "accounts", icon: "pi-wallet", label: `${accountIds.length} accounts`, remove: () => void update({ accountIds: [] }) });
  } else {
    for (const id of accountIds) {
      const label = store.accounts.find((a) => a.id === id)?.accountName ?? "Account";
      list.push({
        key: `account-${id}`, icon: "pi-wallet", label,
        remove: () => void update({ accountIds: accountIds.filter((other) => other !== id) }),
      });
    }
  }

  const categoryIds = filter.categoryIds ?? [];
  const labelCount = categoryIds.length + (filter.uncategorized ? 1 : 0);
  if (labelCount > MAX_SEPARATE) {
    list.push({
      key: "labels", icon: "pi-tags", label: `${labelCount} labels`,
      remove: () => void update({ categoryIds: [], uncategorized: false }),
    });
  } else {
    for (const id of categoryIds) {
      const category = store.categories.find((c) => c.id === id);
      list.push({
        key: `label-${id}`, icon: category?.icon ?? "pi-tag", label: category?.name ?? "Label",
        remove: () => void update({ categoryIds: categoryIds.filter((other) => other !== id) }),
      });
    }
    if (filter.uncategorized) {
      list.push({ key: "uncategorized", icon: "pi-tag", label: "Uncategorized", remove: () => void update({ uncategorized: false }) });
    }
  }

  if (filter.type) {
    const label = { income: "Income", expense: "Expense", transfer: "Transfer" }[filter.type];
    list.push({ key: "type", icon: "pi-arrow-right-arrow-left", label, remove: () => void update({ type: null }) });
  }

  const { minAmount, maxAmount } = filter;
  if (minAmount != null || maxAmount != null) {
    const label = maxAmount == null
      ? `At least ${formatCurrency(minAmount!)}`
      : minAmount == null
        ? `At most ${formatCurrency(maxAmount)}`
        : `${formatCurrency(minAmount)} – ${formatCurrency(maxAmount)}`;
    list.push({ key: "amount", icon: "pi-dollar", label, remove: () => void update({ minAmount: null, maxAmount: null }) });
  }

  const text = filter.text?.trim();
  if (text) {
    list.push({ key: "text", icon: "pi-search", label: `“${text}”`, remove: () => void update({ text: "" }) });
  }

  return list;
});
</script>

<template>
  <span
    v-for="chip in chips"
    :key="chip.key"
    class="inline-flex items-center gap-1.5 max-w-64 rounded-full border border-primary-200 dark:border-primary-500/30 py-0.5 pl-2.5 pr-1 text-xs font-medium bg-primary-50 dark:bg-primary-500/10 text-primary-700 dark:text-primary-300"
  >
    <i
      :class="['pi', chip.icon]"
      :style="{ fontSize: '11px' }"
    />
    <span
      class="truncate"
      :title="chip.label"
    >{{ chip.label }}</span>
    <button
      class="w-5 h-5 shrink-0 flex items-center justify-center rounded-full hover:bg-primary-100 dark:hover:bg-primary-500/20 transition-colors"
      :title="`Remove filter: ${chip.label}`"
      @click="chip.remove"
    >
      <i
        class="pi pi-times"
        :style="{ fontSize: '9px' }"
      />
    </button>
  </span>
</template>
