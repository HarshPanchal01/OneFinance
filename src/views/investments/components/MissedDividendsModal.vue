<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useFinanceStore } from '@/stores/finance';
import { useSettingsStore } from '@/stores/settings';
import { useFormatter } from '@/composables/useFormatter';
import { dividendCashImpact } from '@/utils';
import type { MissedDividend } from '@/types';

const emit = defineEmits<{
  (e: 'close'): void;
}>();

const store = useFinanceStore();
const settingsStore = useSettingsStore();
const { formatCurrency, formatCurrencyIn, formatDate, isForeignCurrency } = useFormatter();

const status = ref<'checking' | 'ready' | 'saving'>('checking');
const missed = ref<MissedDividend[]>([]);
const failedSymbols = ref<string[]>([]);
const errorMessage = ref('');
const selected = ref<Set<string>>(new Set());

const keyOf = (m: MissedDividend) => `${m.holdingId}-${m.date}`;
const chosen = computed(() => missed.value.filter(m => selected.value.has(keyOf(m))));
const chosenTotal = computed(() => chosen.value.reduce((sum, m) => sum + dividendCashImpact(m), 0));
const accountName = (id: number) => store.accounts.find(a => a.id === id)?.accountName ?? '';

onMounted(async () => {
  try {
    const result = await store.findMissedDividends();
    missed.value = result.missed;
    failedSymbols.value = result.failedSymbols;
    selected.value = new Set(result.missed.filter(m => !m.overlap).map(keyOf));
  } catch (e) {
    console.error('Failed to check for missed dividends:', e);
    errorMessage.value = 'The check could not be completed. Please try again.';
  } finally {
    status.value = 'ready';
  }
});

function toggle(m: MissedDividend) {
  const next = new Set(selected.value);
  if (!next.delete(keyOf(m))) next.add(keyOf(m));
  selected.value = next;
}

const allSelected = computed(() => missed.value.length > 0 && chosen.value.length === missed.value.length);
function toggleAll() {
  selected.value = new Set(allSelected.value ? [] : missed.value.map(keyOf));
}

async function save() {
  status.value = 'saving';
  errorMessage.value = '';
  try {
    await store.addMissedDividends(chosen.value);
    emit('close');
  } catch (e) {
    console.error('Failed to add missed dividends:', e);
    errorMessage.value = 'Some dividends could not be saved. Close this window and check again to see what is left.';
    status.value = 'ready';
  }
}
</script>

<template>
  <Teleport to="body">
    <div class="fixed inset-0 z-[60] flex items-center justify-center p-4">
      <div
        class="absolute inset-0 bg-black/50"
        @click="status !== 'saving' && emit('close')"
      />
      <div class="relative bg-white dark:bg-gray-800 rounded-xl shadow-xl w-full max-w-xl overflow-hidden flex flex-col max-h-[85vh]">
        <div class="p-6 border-b border-gray-100 dark:border-gray-700 shrink-0">
          <h3 class="text-xl font-bold text-gray-900 dark:text-white">
            Check Dividends
          </h3>
          <p class="text-sm text-gray-500 dark:text-gray-400 mt-1">
            Dividends paid while you owned each holding that aren't recorded here, including any you deleted. Dates are ex-dividend dates.
          </p>
        </div>

        <div class="p-6 overflow-y-auto space-y-3">
          <div
            v-if="status === 'checking'"
            class="flex items-center justify-center py-10 text-gray-500 dark:text-gray-400"
          >
            <i class="pi pi-spinner animate-spin mr-3" />
            Checking each holding...
          </div>

          <template v-else>
            <p
              v-if="errorMessage"
              class="p-3 rounded-lg text-sm bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-300"
            >
              {{ errorMessage }}
            </p>
            <p
              v-if="failedSymbols.length > 0"
              class="p-3 rounded-lg text-sm bg-amber-50 dark:bg-amber-900/20 text-amber-700 dark:text-amber-300"
            >
              Could not check {{ failedSymbols.join(', ') }}. Try again later.
            </p>

            <div
              v-if="missed.length === 0 && !errorMessage"
              class="text-center py-10 text-gray-500 dark:text-gray-400"
            >
              <i class="pi pi-check-circle text-3xl text-income mb-3" />
              <p>No missing dividends found.</p>
            </div>

            <div
              v-if="missed.length > 0"
              class="flex items-center justify-between text-xs text-gray-500 dark:text-gray-400"
            >
              <span>{{ missed.length }} found, {{ chosen.length }} selected</span>
              <button
                class="font-medium text-primary-600 dark:text-primary-300 hover:underline disabled:opacity-50"
                :disabled="status === 'saving'"
                @click="toggleAll"
              >
                {{ allSelected ? 'Clear all' : 'Select all' }}
              </button>
            </div>

            <label
              v-for="m in missed"
              :key="keyOf(m)"
              class="flex items-start gap-3 p-3 rounded-lg bg-gray-50 dark:bg-gray-700/50 cursor-pointer"
            >
              <input
                type="checkbox"
                :checked="selected.has(keyOf(m))"
                :disabled="status === 'saving'"
                class="mt-1 w-4 h-4 text-primary-600 bg-gray-100 border-gray-300 rounded focus:ring-primary-500 dark:focus:ring-primary-600 dark:ring-offset-gray-800 focus:ring-2 dark:bg-gray-700 dark:border-gray-600 cursor-pointer"
                @change="toggle(m)"
              />
              <div class="flex-1 min-w-0">
                <p class="text-sm font-semibold text-gray-900 dark:text-white">
                  {{ m.symbol }}
                  <span class="font-normal text-gray-500 dark:text-gray-400">· {{ formatDate(m.date) }}</span>
                </p>
                <p class="text-xs text-gray-500 dark:text-gray-400 truncate">
                  {{ accountName(m.accountId) }}
                </p>
                <p
                  v-if="m.overlap"
                  class="text-xs text-amber-600 dark:text-amber-400 mt-1"
                >
                  <template v-if="m.overlap.kind === 'dividend'">
                    You entered a dividend on {{ formatDate(m.overlap.date) }}, which may be this one.
                  </template>
                  <template v-else>
                    Your cash adjustment on {{ formatDate(m.overlap.date) }} may already include it.
                  </template>
                </p>
              </div>
              <div
                class="text-right shrink-0"
                :class="{ 'privacy-blur': settingsStore.privacyMode }"
              >
                <p class="text-sm font-semibold text-income">
                  +{{ formatCurrency(dividendCashImpact(m)) }}
                </p>
                <p
                  v-if="isForeignCurrency(m.currency)"
                  class="text-[10px] text-gray-400 dark:text-gray-500"
                >
                  {{ formatCurrencyIn(m.amount, m.currency) }} {{ m.currency }}
                </p>
              </div>
            </label>
          </template>
        </div>

        <div class="p-6 border-t border-gray-100 dark:border-gray-700 flex items-center justify-between gap-4 shrink-0">
          <p class="text-xs text-gray-500 dark:text-gray-400">
            <template v-if="chosen.length > 0">
              Adds <span :class="{ 'privacy-blur': settingsStore.privacyMode }">{{ formatCurrency(chosenTotal) }}</span> to your uninvested cash and recalculates past portfolio values.
            </template>
          </p>
          <div class="flex space-x-3 shrink-0">
            <button
              class="px-4 py-2 text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 rounded-lg transition-colors disabled:opacity-50"
              :disabled="status === 'saving'"
              @click="emit('close')"
            >
              {{ missed.length > 0 ? 'Cancel' : 'Close' }}
            </button>
            <button
              v-if="missed.length > 0"
              class="px-6 py-2 bg-primary-500 dark:bg-primary-900/40 text-white dark:text-primary-300 hover:bg-primary-600 dark:hover:bg-primary-900/60 disabled:opacity-50 disabled:cursor-not-allowed font-medium rounded-lg transition-colors flex items-center"
              :disabled="chosen.length === 0 || status === 'saving'"
              @click="save"
            >
              <i
                v-if="status === 'saving'"
                class="pi pi-spinner animate-spin mr-2"
              />
              Add {{ chosen.length || '' }} {{ chosen.length === 1 ? 'Dividend' : 'Dividends' }}
            </button>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>
