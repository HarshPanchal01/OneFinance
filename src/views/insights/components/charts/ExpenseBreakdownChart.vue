<script setup lang="ts">
import { computed } from "vue";
import { useFinanceStore } from "@/stores/finance";
import PieWithLegend from "@/views/insights/components/charts/PieWithLegend.vue";
import type { CategoryBreakdown } from "@/types";
import { getDateRange, toIsoDateString } from "@/utils";

const props = defineProps<{
  breakdown: CategoryBreakdown[];
  timeRange: string;
  customRange?: { startDate: Date, endDate: Date };
}>();

const store = useFinanceStore();

const totalExpenses = computed(() => {
  return props.breakdown.reduce((sum, item) => sum + item.total, 0);
});

const topCategories = computed(() => {
  // Top 10 categories + Others
  const all = [...props.breakdown].sort((a, b) => b.total - a.total);
  const top = all.slice(0, 10);
  const others = all.slice(10);

  const result = top.map((c) => ({
    ...c,
    percentage: totalExpenses.value > 0 ? (c.total / totalExpenses.value) * 100 : 0,
  }));

  if (others.length > 0) {
    const othersTotal = others.reduce((sum, c) => sum + c.total, 0);
    result.push({
      categoryId: null,
      categoryName: "Others",
      categoryColor: "#9ca3af",
      categoryIcon: "pi-ellipsis-h",
      total: othersTotal,
      count: others.reduce((sum, c) => sum + c.count, 0),
      percentage: totalExpenses.value > 0 ? (othersTotal / totalExpenses.value) * 100 : 0,
    });
  }

  return result;
});

const legendItems = computed(() =>
  topCategories.value.map((c) => ({
    label: c.categoryName,
    percentage: c.percentage,
    color: c.categoryColor,
    icon: c.categoryIcon,
  }))
);

const categoryData = computed(() => {
  return {
    labels: topCategories.value.map((c) => c.categoryName),
    datasets: [
      {
        data: topCategories.value.map((c) => c.total),
        backgroundColor: topCategories.value.map((c) => c.categoryColor), // Solid default
        hoverBackgroundColor: topCategories.value.map((c) => c.categoryColor + '99'), // Transparent hover
        borderColor: topCategories.value.map((c) => c.categoryColor),
        hoverBorderColor: topCategories.value.map((c) => c.categoryColor),
        borderWidth: 2,
        hoverOffset: 4,
      },
    ],
  };
});

const categoryOptions = computed(() => ({
  layout: {
    padding: 8
  },
  plugins: {
    legend: { display: false },
  },
  onHover: (_event: any, chartElement: any) => {
     
    (_event as any).native.target.style.cursor = chartElement[0] ? 'pointer' : 'default';
  },
  onClick: (_event: any, elements: any[]) => {
    if (elements && elements.length > 0) {
      const index = elements[0].index;
      const category = topCategories.value[index];
      
      if (category.categoryId) {
        const { startDate, endDate } = getDateRange(props.timeRange, store.transactions, props.customRange);
        
        const filter = {
          categoryIds: [category.categoryId],
          fromDate: toIsoDateString(startDate),
          toDate: toIsoDateString(endDate),
          type: 'expense' as const
        };

        store.setTransactionFilter(filter);
        store.searchTransactions(filter);
      }
    }
  }
}));
</script>

<template>
  <PieWithLegend
    title="Expense Breakdown"
    type="pie"
    :items="legendItems"
    :total="totalExpenses"
    :data="categoryData"
    :options="categoryOptions"
  />
</template>
