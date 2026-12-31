<script setup lang="ts">
import { computed, ref } from "vue";
import TransactionItem from "@/components/TransactionItem.vue";
import { useFitCount } from "@/composables/useFitCount";
import { useFinanceStore } from "@/stores/finance";
import type { TransactionWithCategory } from "@/types";

const emit = defineEmits<{
  (e: "view-all"): void;
  (e: "edit", transaction: TransactionWithCategory): void;
  (e: "delete", id: number): void;
  (e: "edit-account", id: number): void;
}>();

const store = useFinanceStore();

const listArea = ref<HTMLElement | null>(null);
const fitCount = useFitCount(listArea, 76, 8, 5);
const visible = computed(() => store.recentTransactions.slice(0, fitCount.value));
</script>

<template>
  <div class="card fit-card p-4 2xl:p-5 flex flex-col h-full">
    <div class="flex items-center justify-between mb-4 shrink-0">
      <h2 class="text-sm 2xl:text-base whitespace-nowrap font-semibold text-gray-900 dark:text-white">
        Recent Transactions
      </h2>
      <button
        class="btn-view-all"
        @click="emit('view-all')"
      >
        View all
      </button>
    </div>

    <div
      ref="listArea"
      class="slim-scroll flex-1 min-h-0 overflow-y-auto -mr-3 pr-3"
    >
      <div
        v-if="visible.length === 0"
        class="h-full flex flex-col items-center justify-center text-gray-500 dark:text-gray-400"
      >
        <i class="pi pi-inbox text-4xl text-gray-300 dark:text-gray-600 mb-3" />
        <p>No transactions yet</p>
        <p class="text-sm mt-1">
          Add your first transaction to get started!
        </p>
      </div>

      <div
        v-else
        class="space-y-2"
      >
        <TransactionItem
          v-for="transaction in visible"
          :key="transaction.id"
          compact
          :transaction="transaction"
          @edit="(t) => emit('edit', t)"
          @delete="(id) => emit('delete', id)"
          @edit-account="(id) => emit('edit-account', id)"
        />
      </div>
    </div>
  </div>
</template>
