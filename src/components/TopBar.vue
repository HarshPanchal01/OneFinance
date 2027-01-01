<script setup lang="ts">
import { ref, watch, computed, onMounted, onUnmounted } from "vue";
import { useFinanceStore } from "@/stores/finance";
import DatePicker from "primevue/datepicker";
import { parseIsoDate, toIsoDateString } from "@/utils";
import AmountInput from "@/components/AmountInput.vue";
import type { SearchOptions } from "@/types";

const store = useFinanceStore();
const searchInput = ref<HTMLInputElement | null>(null);

// The active filter lives in the store, because charts, other views and the chips change it too.
const filter = computed<SearchOptions>(() => store.transactionFilter ?? {});
const selectedCategoryIds = computed(() => filter.value.categoryIds ?? []);
const selectedAccountIds = computed(() => filter.value.accountIds ?? []);
const labelCount = computed(() => selectedCategoryIds.value.length + (filter.value.uncategorized ? 1 : 0));
const typeFilter = computed(() => filter.value.type ?? 'all');
const sortOrder = computed(() => filter.value.sortOrder ?? 'desc');
const hasAmountFilter = computed(() => filter.value.minAmount != null || filter.value.maxAmount != null);
// The sidebar's month or year counts as the date filter
const activeDates = computed(() => {
  const { fromDate, toDate } = filter.value;
  return fromDate ? { fromDate, toDate: toDate ?? null } : store.periodRange;
});

// Inputs that only apply once the user confirms them
const searchText = ref("");
const dateRange = ref<any>(null);
const minAmount = ref<number | null>(null);
const maxAmount = ref<number | null>(null);

watch(() => filter.value.text, (text) => { searchText.value = text ?? ""; }, { immediate: true });
watch(() => filter.value.minAmount, (amount) => { minAmount.value = amount ?? null; }, { immediate: true });
watch(() => filter.value.maxAmount, (amount) => { maxAmount.value = amount ?? null; }, { immediate: true });
watch(activeDates, (dates) => {
  dateRange.value = dates ? [parseIsoDate(dates.fromDate), dates.toDate ? parseIsoDate(dates.toDate) : null] : null;
}, { immediate: true });

// Label Picker State
const showLabelPicker = ref(false);
const labelPickerRef = ref<HTMLDivElement | null>(null);
const labelSearch = ref("");

// Account Picker State
const showAccountPicker = ref(false);
const accountPickerRef = ref<HTMLDivElement | null>(null);
const accountSearch = ref("");

// Amount Picker State
const showAmountPicker = ref(false);
const amountPickerRef = ref<HTMLDivElement | null>(null);

// Type Picker State
const showTypePicker = ref(false);
const typePickerRef = ref<HTMLDivElement | null>(null);

// Sort Picker State
const showSortPicker = ref(false);
const sortPickerRef = ref<HTMLDivElement | null>(null);

// Date Picker State
interface DatePickerRef {
  show?: () => void;
  showOverlay?: () => void;
  onInputClick?: () => void;
  $el: HTMLElement;
}
const datePicker = ref<DatePickerRef | null>(null);

// Helper to check if a category is selected
function isCategorySelected(id: number): boolean {
  return selectedCategoryIds.value.includes(id);
}

// Typed text applies together with any other change
function applyFilter(changes: SearchOptions = {}) {
  void store.updateTransactionFilter({ text: searchText.value, ...changes });
}

const toggled = (ids: number[], id: number) => ids.includes(id) ? ids.filter((other) => other !== id) : [...ids, id];

function toggleCategory(id: number) {
  applyFilter({ categoryIds: toggled(selectedCategoryIds.value, id) });
}

// Helper to check if an account is selected
function isAccountSelected(id: number): boolean {
  return selectedAccountIds.value.includes(id);
}

function toggleAccount(id: number) {
  applyFilter({ accountIds: toggled(selectedAccountIds.value, id) });
}

function applyAmountFilter() {
  applyFilter({ minAmount: minAmount.value, maxAmount: maxAmount.value });
  showAmountPicker.value = false;
}

function selectType(type: 'all' | 'income' | 'expense' | 'transfer') {
  applyFilter({ type: type === 'all' ? null : type });
  showTypePicker.value = false;
}

function selectSort(order: SearchOptions["sortOrder"]) {
  applyFilter({ sortOrder: order });
  showSortPicker.value = false;
}

// Runs when the calendar closes, also when nothing was chosen
function applyDates() {
  const [from, to] = dateRange.value ?? [];
  if (!from) return;
  const fromDate = toIsoDateString(from);
  const toDate = to ? toIsoDateString(to) : null;
  if (fromDate === activeDates.value?.fromDate && toDate === activeDates.value.toDate) return;
  applyFilter({ fromDate, toDate });
}

// Filter categories for the picker list
const pickerCategories = computed(() => {
  const term = labelSearch.value.toLowerCase();
  return store.categories.filter(c => c.name.toLowerCase().includes(term));
});
const showUncategorized = computed(() => "uncategorized".includes(labelSearch.value.toLowerCase()));

// Filter accounts for the picker list
const pickerAccounts = computed(() => {
  const term = accountSearch.value.toLowerCase();
  return store.accounts.filter(a => a.accountName.toLowerCase().includes(term));
});

function toggleDatePicker() {
  const picker = datePicker.value;
  if (!picker) return;

  // Try standard methods if they exist
  if (typeof picker.show === "function") {
    picker.show();
  } else if (typeof picker.showOverlay === "function") {
    picker.showOverlay();
  } else if (typeof picker.onInputClick === "function") {
    // Fallback for some PrimeVue versions
    picker.onInputClick();
  } else {
    // Last resort: try to focus the input element if accessible
    const input = picker.$el.querySelector("input");
    if (input) {
      input.click();
      input.focus();
    }
  }
}

// Toggle pickers exclusively
function togglePicker(picker: 'label' | 'account' | 'amount' | 'type' | 'sort') {
  if (picker === 'label') {
    showLabelPicker.value = !showLabelPicker.value;
    showAccountPicker.value = false;
    showAmountPicker.value = false;
    showTypePicker.value = false;
    showSortPicker.value = false;
  } else if (picker === 'account') {
    showAccountPicker.value = !showAccountPicker.value;
    showLabelPicker.value = false;
    showAmountPicker.value = false;
    showTypePicker.value = false;
    showSortPicker.value = false;
  } else if (picker === 'amount') {
    showAmountPicker.value = !showAmountPicker.value;
    showLabelPicker.value = false;
    showAccountPicker.value = false;
    showTypePicker.value = false;
    showSortPicker.value = false;
  } else if (picker === 'type') {
    showTypePicker.value = !showTypePicker.value;
    showLabelPicker.value = false;
    showAccountPicker.value = false;
    showAmountPicker.value = false;
    showSortPicker.value = false;
  } else if (picker === 'sort') {
    showSortPicker.value = !showSortPicker.value;
    showLabelPicker.value = false;
    showAccountPicker.value = false;
    showAmountPicker.value = false;
    showTypePicker.value = false;
  }
}

function clear() {
  searchText.value = "";
  minAmount.value = null;
  maxAmount.value = null;
  void store.clearAllFilters();
  searchInput.value?.focus();
}

// Press '/' to focus search
function handleKeydown(e: KeyboardEvent) {
  const isInputFocused = document.activeElement?.tagName === 'INPUT' || document.activeElement?.tagName === 'TEXTAREA';
  
  if (e.key === "/" && !isInputFocused && !showLabelPicker.value && !showAmountPicker.value && !showAccountPicker.value && !showTypePicker.value && !showSortPicker.value) {
    e.preventDefault();
    searchInput.value?.focus();
  }
}

// Click outside handler for Pickers
function handleClickOutside(e: MouseEvent) {
  const target = e.target as Node;
  if (labelPickerRef.value && !labelPickerRef.value.contains(target)) {
    showLabelPicker.value = false;
  }
  if (accountPickerRef.value && !accountPickerRef.value.contains(target)) {
    showAccountPicker.value = false;
  }
  if (amountPickerRef.value && !amountPickerRef.value.contains(target)) {
    showAmountPicker.value = false;
  }
  if (typePickerRef.value && !typePickerRef.value.contains(target)) {
    showTypePicker.value = false;
  }
  if (sortPickerRef.value && !sortPickerRef.value.contains(target)) {
    showSortPicker.value = false;
  }
}

onMounted(async () => {
  window.addEventListener("keydown", handleKeydown);
  window.addEventListener("click", handleClickOutside);
  
  // Ensure data is loaded
  if (store.categories.length === 0) {
    await store.fetchCategories();
  }
  if (store.accounts.length === 0) {
    await store.fetchAccounts();
  }
  if (store.recurringTransactions.length === 0) {
    await store.fetchRecurringTransactions();
  }
});

onUnmounted(() => {
  window.removeEventListener("keydown", handleKeydown);
  window.removeEventListener("click", handleClickOutside);
  store.clearSearch();
});
</script>

<template>
  <div
    class="bg-white dark:bg-gray-800 border-b border-gray-200 dark:border-gray-700 px-6 py-[1.050rem] flex items-center justify-center"
  >
    <div class="relative w-full max-w-xl group flex gap-2">
      <!-- Search Input Container -->
      <div class="relative flex-grow flex items-center border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 focus-within:ring-2 focus-within:ring-primary-500 transition-all">
        <!-- Account Picker Button -->
        <div
          ref="accountPickerRef"
          class="relative ml-1"
        >
          <button
            class="p-2 text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 rounded-md hover:bg-gray-100 dark:hover:bg-gray-600 transition-colors flex items-center gap-1"
            title="Filter by Account"
            @click.stop="togglePicker('account')"
          >
            <i
              class="pi pi-wallet"
              :class="selectedAccountIds.length > 0 ? 'text-primary-500' : ''"
            />
            <span
              v-if="selectedAccountIds.length > 0"
              class="text-xs font-bold bg-primary-100 text-primary-700 px-1 rounded"
            >
              {{ selectedAccountIds.length }}
            </span>
          </button>

          <!-- Account Picker Dropdown -->
          <div
            v-if="showAccountPicker"
            class="absolute top-full left-0 mt-2 w-64 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg shadow-xl z-50 flex flex-col overflow-hidden"
          >
            <div class="p-2 border-b border-gray-100 dark:border-gray-700">
              <span class="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wider block mb-2 px-1">Filter Accounts</span>
              <input
                v-model="accountSearch"
                type="text"
                placeholder="Filter accounts..."
                class="w-full px-2 py-1.5 text-sm border border-gray-300 dark:border-gray-600 rounded bg-gray-50 dark:bg-gray-900 text-gray-900 dark:text-white focus:outline-none transition-all"
                autofocus
                @click.stop
              />
            </div>
            
            <div class="max-h-60 overflow-y-auto p-1 space-y-0.5">
              <div
                v-if="pickerAccounts.length === 0"
                class="px-3 py-2 text-sm text-gray-500 text-center"
              >
                No accounts found
              </div>
              <button
                v-for="account in pickerAccounts"
                :key="account.id"
                class="w-full flex items-center gap-2 px-3 py-2 text-sm text-left rounded hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
                @click.stop="toggleAccount(account.id)"
              >
                <!-- Checkbox visual -->
                <input
                  type="checkbox"
                  :checked="isAccountSelected(account.id)"
                  class="w-4 h-4 rounded border-gray-300 text-primary-600 focus:ring-primary-500 dark:border-gray-600 dark:bg-gray-700 dark:ring-offset-gray-800 pointer-events-none"
                  tabindex="-1"
                />
                <span class="text-gray-900 dark:text-white truncate flex-1">{{ account.accountName }}</span>
              </button>
            </div>
          </div>
        </div>

        <!-- Label Picker Button -->
        <div
          ref="labelPickerRef"
          class="relative ml-1"
        >
          <button
            class="p-2 text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 rounded-md hover:bg-gray-100 dark:hover:bg-gray-600 transition-colors flex items-center gap-1"
            title="Filter by Label"
            @click.stop="togglePicker('label')"
          >
            <i
              class="pi pi-tags"
              :class="labelCount > 0 ? 'text-primary-500' : ''"
            />
            <span
              v-if="labelCount > 0"
              class="text-xs font-bold bg-primary-100 text-primary-700 px-1 rounded"
            >
              {{ labelCount }}
            </span>
          </button>

          <!-- Label Picker Dropdown -->
          <div
            v-if="showLabelPicker"
            class="absolute top-full left-0 mt-2 w-64 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg shadow-xl z-50 flex flex-col overflow-hidden"
          >
            <div class="p-2 border-b border-gray-100 dark:border-gray-700">
              <span class="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wider block mb-2 px-1">Filter Labels</span>
              <input
                v-model="labelSearch"
                type="text"
                placeholder="Filter labels..."
                class="w-full px-2 py-1.5 text-sm border border-gray-300 dark:border-gray-600 rounded bg-gray-50 dark:bg-gray-900 text-gray-900 dark:text-white focus:outline-none transition-all"
                autofocus
                @click.stop
              />
            </div>
            
            <div class="max-h-60 overflow-y-auto p-1 space-y-0.5">
              <div
                v-if="pickerCategories.length === 0 && !showUncategorized"
                class="px-3 py-2 text-sm text-gray-500 text-center"
              >
                No labels found
              </div>
              <button
                v-for="category in pickerCategories"
                :key="category.id"
                class="w-full flex items-center gap-2 px-3 py-2 text-sm text-left rounded hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
                @click.stop="toggleCategory(category.id)"
              >
                <!-- Checkbox visual -->
                <input
                  type="checkbox"
                  :checked="isCategorySelected(category.id)"
                  class="w-4 h-4 rounded border-gray-300 text-primary-600 focus:ring-primary-500 dark:border-gray-600 dark:bg-gray-700 dark:ring-offset-gray-800 pointer-events-none"
                  tabindex="-1"
                />
                <!-- Icon & Name -->
                <i
                  :class="['pi', category.icon]"
                  :style="{ color: category.colorCode }"
                />
                <span class="text-gray-900 dark:text-white truncate flex-1">{{ category.name }}</span>
              </button>
              <button
                v-if="showUncategorized"
                class="w-full flex items-center gap-2 px-3 py-2 text-sm text-left rounded hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
                @click.stop="applyFilter({ uncategorized: !filter.uncategorized })"
              >
                <input
                  type="checkbox"
                  :checked="filter.uncategorized"
                  class="w-4 h-4 rounded border-gray-300 text-primary-600 focus:ring-primary-500 dark:border-gray-600 dark:bg-gray-700 dark:ring-offset-gray-800 pointer-events-none"
                  tabindex="-1"
                />
                <i class="pi pi-tag text-gray-400" />
                <span class="text-gray-900 dark:text-white truncate flex-1">Uncategorized</span>
              </button>
            </div>
          </div>
        </div>

        <!-- Date Picker Button/Popup -->
        <div class="relative ml-1">
          <!-- Hidden DatePicker, triggered by button -->
          <DatePicker 
            ref="datePicker"
            v-model="dateRange" 
            selection-mode="range" 
            :manual-input="false"
            :hide-on-range-selection="true"
            date-format="yy-mm-dd"
            class="absolute inset-0 w-full h-full opacity-0 pointer-events-none"
            @hide="applyDates"
          />
           
          <button
            class="p-2 text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 rounded-md hover:bg-gray-100 dark:hover:bg-gray-600 transition-colors flex items-center gap-1 relative z-10"
            title="Filter by Date"
            @click="toggleDatePicker"
          >
            <i
              class="pi pi-calendar"
              :class="activeDates ? 'text-primary-500' : ''"
            />
            <span
              v-if="activeDates"
              class="w-2 h-2 rounded-full bg-primary-500 absolute top-1 right-1"
            />
          </button>
        </div>

        <!-- Amount Picker -->
        <div
          ref="amountPickerRef"
          class="relative ml-1"
        >
          <button
            class="p-2 text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 rounded-md hover:bg-gray-100 dark:hover:bg-gray-600 transition-colors flex items-center gap-1"
            title="Filter by Amount"
            @click.stop="togglePicker('amount')"
          >
            <i
              class="pi pi-dollar"
              :class="hasAmountFilter ? 'text-primary-500' : ''"
            />
            <span
              v-if="hasAmountFilter"
              class="w-2 h-2 rounded-full bg-primary-500 absolute top-1 right-1"
            />
          </button>

          <!-- Amount Picker Dropdown -->
          <div
            v-if="showAmountPicker"
            class="absolute top-full left-0 mt-2 w-64 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg shadow-xl z-50 flex flex-col overflow-hidden p-3 space-y-3"
            @click.stop
          >
            <div>
              <label class="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-1">Min Amount</label>
              <AmountInput
                v-model="minAmount"
                placeholder="0.00"
              />
            </div>
            <div>
              <label class="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-1">Max Amount</label>
              <AmountInput
                v-model="maxAmount"
                placeholder="∞"
              />
            </div>
            <button
              class="w-1/2 mx-auto py-1.5 bg-primary-500 dark:bg-primary-900/40 text-white dark:text-primary-300 hover:bg-primary-600 dark:hover:bg-primary-900/60 text-sm font-medium rounded transition-colors"
              @click="applyAmountFilter"
            >
              Apply
            </button>
          </div>
        </div>

        <!-- Type Picker -->
        <div
          ref="typePickerRef"
          class="relative ml-1"
        >
          <button
            class="p-2 text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 rounded-md hover:bg-gray-100 dark:hover:bg-gray-600 transition-colors flex items-center gap-1"
            title="Filter by Type"
            @click.stop="togglePicker('type')"
          >
            <i
              class="pi pi-arrow-right-arrow-left"
              :class="typeFilter !== 'all' ? 'text-primary-500' : ''"
            />
            <span
              v-if="typeFilter !== 'all'"
              class="w-2 h-2 rounded-full bg-primary-500 absolute top-1 right-1"
            />
          </button>

          <!-- Type Picker Dropdown -->
          <div
            v-if="showTypePicker"
            class="absolute top-full left-0 mt-2 w-40 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg shadow-xl z-50 flex flex-col overflow-hidden p-1 space-y-0.5"
            @click.stop
          >
            <button
              class="w-full text-left px-3 py-2 text-sm rounded hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
              :class="typeFilter === 'all' ? 'bg-primary-50 text-primary-600 dark:bg-primary-900/20 dark:text-primary-400 font-medium' : 'text-gray-700 dark:text-gray-200'"
              @click="selectType('all')"
            >
              All
            </button>
            <button
              class="w-full text-left px-3 py-2 text-sm rounded hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
              :class="typeFilter === 'income' ? 'bg-income/10 text-income font-medium' : 'text-gray-700 dark:text-gray-200'"
              @click="selectType('income')"
            >
              Income
            </button>
            <button
              class="w-full text-left px-3 py-2 text-sm rounded hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
              :class="typeFilter === 'expense' ? 'bg-expense/10 text-expense font-medium' : 'text-gray-700 dark:text-gray-200'"
              @click="selectType('expense')"
            >
              Expense
            </button>
            <button
              class="w-full text-left px-3 py-2 text-sm rounded hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
              :class="typeFilter === 'transfer' ? 'bg-primary-50 text-primary-600 dark:bg-primary-900/20 dark:text-primary-400 font-medium' : 'text-gray-700 dark:text-gray-200'"
              @click="selectType('transfer')"
            >
              Transfer
            </button>
          </div>
        </div>

        <!-- Sort Picker -->
        <div
          ref="sortPickerRef"
          class="relative ml-1"
        >
          <button
            class="p-2 text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 rounded-md hover:bg-gray-100 dark:hover:bg-gray-600 transition-colors flex items-center gap-1"
            title="Sort Transactions"
            @click.stop="togglePicker('sort')"
          >
            <i
              class="pi"
              :class="[
                sortOrder === 'desc' ? 'pi-sort-amount-down' : 
                sortOrder === 'asc' ? 'pi-sort-amount-up-alt' :
                sortOrder === 'amount-desc' ? 'pi-sort-numeric-down-alt' : 'pi-sort-numeric-up',
                sortOrder !== 'desc' ? 'text-primary-500' : ''
              ]"
            />
            <span
              v-if="sortOrder !== 'desc'"
              class="w-2 h-2 rounded-full bg-primary-500 absolute top-1 right-1"
            />
          </button>

          <!-- Sort Picker Dropdown -->
          <div
            v-if="showSortPicker"
            class="absolute top-full left-0 mt-2 w-44 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg shadow-xl z-50 flex flex-col overflow-hidden p-1 space-y-0.5"
            @click.stop
          >
            <button
              class="w-full text-left px-3 py-2 text-sm rounded hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
              :class="sortOrder === 'desc' ? 'bg-primary-50 text-primary-600 dark:bg-primary-900/20 dark:text-primary-400 font-medium' : 'text-gray-700 dark:text-gray-200'"
              @click="selectSort('desc')"
            >
              Newest First
            </button>
            <button
              class="w-full text-left px-3 py-2 text-sm rounded hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
              :class="sortOrder === 'asc' ? 'bg-primary-50 text-primary-600 dark:bg-primary-900/20 dark:text-primary-400 font-medium' : 'text-gray-700 dark:text-gray-200'"
              @click="selectSort('asc')"
            >
              Oldest First
            </button>
            <div class="h-px bg-gray-100 dark:bg-gray-700 my-1" />
            <button
              class="w-full text-left px-3 py-2 text-sm rounded hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
              :class="sortOrder === 'amount-desc' ? 'bg-primary-50 text-primary-600 dark:bg-primary-900/20 dark:text-primary-400 font-medium' : 'text-gray-700 dark:text-gray-200'"
              @click="selectSort('amount-desc')"
            >
              Highest Amount
            </button>
            <button
              class="w-full text-left px-3 py-2 text-sm rounded hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
              :class="sortOrder === 'amount-asc' ? 'bg-primary-50 text-primary-600 dark:bg-primary-900/20 dark:text-primary-400 font-medium' : 'text-gray-700 dark:text-gray-200'"
              @click="selectSort('amount-asc')"
            >
              Lowest Amount
            </button>
          </div>
        </div>
        
        <!-- Separator -->
        <div class="h-6 w-px bg-gray-300 dark:bg-gray-600 mx-2" />

        <!-- Search Input -->
        <input
          ref="searchInput"
          v-model="searchText"
          type="text"
          placeholder="Search transactions..."
          class="flex-grow py-2 pr-20 bg-transparent border-none focus:ring-0 focus:outline-none text-gray-900 dark:text-white placeholder-gray-400 min-w-0"
          @keydown.enter="applyFilter()"
        />

        <!-- Actions (Right) -->
        <div class="absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-1 z-10">
          <button
            v-if="searchText || store.isSearching || store.periodRange"
            class="p-1.5 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 rounded-md hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
            title="Clear Filters"
            @click="clear"
          >
            <i class="pi pi-times" />
          </button>

          <button
            class="p-1.5 text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 rounded-md hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
            title="Search"
            @click="applyFilter()"
          >
            <i class="pi pi-search" />
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
