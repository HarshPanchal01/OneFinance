<script setup lang="ts">
import { computed, ref } from "vue";
import { useFinanceStore } from "@/stores/finance";
import { useFormatter } from "@/composables/useFormatter";

const emit = defineEmits<{
  (e: "view-investments", symbol?: string): void;
}>();

const store = useFinanceStore();
const { formatCurrencyIn, isForeignCurrency } = useFormatter();

// One row per symbol (holdings of the same symbol across accounts are merged).
// Day change comes from the previous close captured during the periodic quote
// fetch; rows are ranked by change, biggest gain first.
const watchlist = computed(() => {
  const bySymbol = new Map<string, { symbol: string; name: string | null; price: number | null; currency: string | null }>();
  for (const h of store.investmentHoldings) {
    const entry = bySymbol.get(h.symbol) ?? { symbol: h.symbol, name: h.name, price: h.lastPrice, currency: h.currency ?? null };
    if (h.lastPrice != null) entry.price = h.lastPrice;
    if (h.name) entry.name = h.name;
    if (h.currency) entry.currency = h.currency;
    bySymbol.set(h.symbol, entry);
  }

  return [...bySymbol.values()]
    .map((e) => {
      const prevClose = store.quotePreviousCloses[e.symbol];
      const change =
        e.price != null && prevClose != null && prevClose !== 0
          ? ((e.price - prevClose) / prevClose) * 100
          : null;
      return { ...e, change };
    })
    .sort((a, b) => {
      // Biggest mover first (by magnitude); flat/unknown (0% or no data) sink to the bottom.
      const am = Math.abs(a.change ?? 0);
      const bm = Math.abs(b.change ?? 0);
      if (am === bm) return a.symbol.localeCompare(b.symbol);
      return bm - am;
    });
});

const showHidden = ref(false);
const isHidden = (symbol: string) => store.hiddenSymbols.includes(symbol);
const hiddenRows = computed(() => watchlist.value.filter((item) => isHidden(item.symbol)));
const rows = computed(() => [
  ...watchlist.value.filter((item) => !isHidden(item.symbol)),
  ...(showHidden.value ? hiddenRows.value : []),
]);

async function toggleHidden(symbol: string) {
  await store.setHiddenSymbols(
    isHidden(symbol) ? store.hiddenSymbols.filter((s) => s !== symbol) : [...store.hiddenSymbols, symbol]
  );
  if (hiddenRows.value.length === 0) showHidden.value = false;
}

function changeClass(change: number | null): string {
  if (change == null || change === 0) return "text-gray-400 dark:text-gray-500";
  return change > 0 ? "text-income" : "text-expense";
}

function changeText(change: number | null): string {
  if (change == null) return "—";
  return `${change >= 0 ? "+" : ""}${change.toFixed(2)}%`;
}
</script>

<template>
  <div class="card fit-card p-4 2xl:p-5 flex flex-col h-full">
    <div class="flex items-center justify-between mb-4 shrink-0">
      <h2 class="text-sm 2xl:text-base whitespace-nowrap font-semibold text-gray-900 dark:text-white">
        Watchlist
      </h2>
      <button
        class="btn-view-all"
        @click="emit('view-investments')"
      >
        View all
      </button>
    </div>

    <div class="slim-scroll flex-1 min-h-0 overflow-y-auto -mr-3 pr-3">
      <div
        v-if="rows.length === 0"
        class="h-full flex flex-col items-center justify-center py-6 text-gray-500 dark:text-gray-400"
      >
        <i class="pi pi-chart-line text-3xl text-gray-300 dark:text-gray-600 mb-2" />
        <p class="text-sm">
          {{ hiddenRows.length > 0 ? "Every stock is hidden" : "No holdings yet" }}
        </p>
      </div>

      <ul
        v-else
        class="space-y-2"
      >
        <li
          v-for="item in rows"
          :key="item.symbol"
          class="group relative flex items-center justify-between gap-3 p-3 rounded-lg bg-gray-50 dark:bg-gray-700/50 hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors cursor-pointer"
          @click="emit('view-investments', item.symbol)"
        >
          <div
            class="min-w-0"
            :class="{ 'opacity-50': isHidden(item.symbol) }"
          >
            <p class="text-sm font-semibold text-gray-800 dark:text-gray-100 truncate">
              {{ item.symbol }}
            </p>
            <p class="text-xs text-gray-500 dark:text-gray-400 truncate">
              {{ item.name ?? item.symbol }}
            </p>
          </div>
          <!-- Moves aside for the button -->
          <div
            class="text-right shrink-0"
            :class="isHidden(item.symbol) ? 'mr-6 opacity-50' : 'group-hover:mr-6 group-focus-within:mr-6'"
          >
            <p class="text-sm font-medium text-gray-900 dark:text-white">
              <!-- Quote price stays in the holding's native currency -->
              {{ item.price != null ? formatCurrencyIn(item.price, item.currency) : "—" }}
              <span
                v-if="item.price != null && isForeignCurrency(item.currency)"
                class="text-[10px] text-gray-400 dark:text-gray-500"
              >{{ item.currency }}</span>
            </p>
            <p
              class="text-xs font-semibold"
              :class="changeClass(item.change)"
            >
              {{ changeText(item.change) }}
            </p>
          </div>
          <!-- The second click of a double-click would hide the next stock, which moved up -->
          <button
            class="absolute right-2 top-1/2 -translate-y-1/2 w-6 h-6 rounded-full flex items-center justify-center text-gray-500 dark:text-gray-400 hover:bg-gray-200 dark:hover:bg-gray-600"
            :class="{ 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100': !isHidden(item.symbol) }"
            :title="isHidden(item.symbol) ? 'Show in watchlist' : 'Hide from watchlist'"
            :aria-label="`${isHidden(item.symbol) ? 'Show' : 'Hide'} ${item.symbol}`"
            @click.stop="$event.detail < 2 && toggleHidden(item.symbol)"
          >
            <i :class="['pi text-xs', isHidden(item.symbol) ? 'pi-plus' : 'pi-times']" />
          </button>
        </li>
      </ul>
    </div>

    <button
      v-if="hiddenRows.length > 0"
      class="mt-2 shrink-0 text-xs text-gray-500 dark:text-gray-400 hover:text-primary-500"
      @click="showHidden = !showHidden"
    >
      {{ showHidden ? "Done" : `Show ${hiddenRows.length} hidden` }}
    </button>
  </div>
</template>
