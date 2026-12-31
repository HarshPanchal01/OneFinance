<script setup lang="ts">
import { ref } from "vue";
import type { ChartData, ChartOptions } from "chart.js";
import AppChart from "@/components/AppChart.vue";
import { useFormatter } from "@/composables/useFormatter";
import { useSettingsStore } from "@/stores/settings";

withDefaults(defineProps<{
  title: string;
  type: "pie" | "doughnut";
  items: { label: string; percentage: number; color: string; icon?: string; clickable?: boolean }[];
  total: number;
  data: ChartData;
  options: ChartOptions;
  currencyFormat?: boolean;
}>(), { currencyFormat: true });

const emit = defineEmits<{ (e: "select", label: string): void }>();

const settingsStore = useSettingsStore();
const { formatCurrency } = useFormatter();

const isCenterHovered = ref(false);
</script>

<template>
  <div class="pie-with-legend h-full w-full max-w-[45rem] mx-auto flex gap-4">
    <div class="flex-1 min-w-44 flex flex-col">
      <div class="h-8 mb-4 shrink-0 flex">
        <span class="flex-1" />
        <h3 class="font-semibold text-gray-700 dark:text-gray-200 text-sm leading-8 lg:text-base lg:leading-8 truncate">
          {{ title }}
        </h3>
        <!-- Without a legend, the card's dropdown is next to the title and needs its space -->
        <span
          class="flex-1"
          :class="{ 'min-w-[8.5rem]': items.length === 0 }"
        />
      </div>

      <div
        v-if="items.length === 0 && $slots.empty"
        class="flex-1 min-h-0"
      >
        <slot name="empty" />
      </div>
      <template v-else>
        <div
          v-if="type === 'pie'"
          class="flex flex-col items-center shrink-0 mb-1"
        >
          <span class="text-[10px] text-gray-500 dark:text-gray-400 font-medium uppercase leading-tight">Total</span>
          <span
            class="text-xl font-bold text-gray-800 dark:text-white"
            :class="{ 'privacy-blur': settingsStore.privacyMode }"
          >{{ formatCurrency(total) }}</span>
        </div>

        <div class="relative flex-1 min-h-0">
          <template v-if="type === 'doughnut'">
            <div class="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
              <span class="text-[10px] text-gray-500 dark:text-gray-400 font-medium uppercase leading-tight mb-0.5">Total</span>
              <span
                class="text-xl font-bold text-gray-800 dark:text-white"
                :class="{ 'privacy-blur': settingsStore.privacyMode }"
                :style="settingsStore.privacyMode && isCenterHovered ? { filter: 'blur(0px)' } : {}"
              >{{ formatCurrency(total) }}</span>
            </div>
            <!-- The canvas covers the total, so a small target above it reveals the blurred amount -->
            <div class="absolute inset-0 flex items-center justify-center pointer-events-none z-10">
              <div
                class="w-24 h-12 pointer-events-auto cursor-default"
                @mouseenter="isCenterHovered = true"
                @mouseleave="isCenterHovered = false"
              />
            </div>
          </template>

          <!-- Taken out of the flow so the canvas can shrink again with its card -->
          <AppChart
            class="absolute inset-0"
            :type="type"
            :data="data"
            :options="options"
            :currency-format="currencyFormat"
            height="100%"
          />
        </div>
      </template>
    </div>

    <ul
      v-if="items.length > 0"
      class="legend min-w-0 max-w-[60%] overflow-y-auto flex flex-col"
      :style="{ '--rows': items.length }"
    >
      <li
        v-for="(item, index) in items"
        :key="index"
        class="flex items-center gap-2 text-xs"
        :class="{ 'cursor-pointer': item.clickable }"
        :title="item.label"
        @click="item.clickable && emit('select', item.label)"
      >
        <div
          v-if="item.icon"
          class="w-6 h-6 rounded-md flex items-center justify-center shrink-0"
          :style="{ backgroundColor: item.color + '20' }"
        >
          <i
            :class="['pi', item.icon]"
            :style="{ color: item.color, fontSize: '11px' }"
          />
        </div>
        <div
          v-else
          class="w-3 h-3 rounded-full shrink-0 shadow-sm"
          :style="{ backgroundColor: item.color }"
        />
        <span class="flex-1 min-w-0 truncate font-semibold text-gray-700 dark:text-gray-200">
          {{ item.label }}
        </span>
        <span class="shrink-0 pl-2 text-[11px] font-medium text-gray-500 dark:text-gray-400 tabular-nums">
          {{ item.percentage.toFixed(1) }}%
        </span>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.pie-with-legend {
  container-type: size;
}

/* Starts 3rem down, because the card's dropdown is above it, in the same row as the title.
   Rows share the rest of the height, so a long legend tightens up before it needs to scroll. */
.legend {
  justify-content: safe center;
  margin-top: 3rem;
}

.legend > li {
  flex: none;
  height: clamp(24px, calc((100cqh - 3rem) / var(--rows)), 40px);
}
</style>
