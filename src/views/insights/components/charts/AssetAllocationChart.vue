<script setup lang="ts">
import { computed } from "vue";
import { useFinanceStore } from "@/stores/finance";
import PieWithLegend from "@/views/insights/components/charts/PieWithLegend.vue";
import { getStringColor } from "@/utils";

const props = defineProps<{
  accountId: string;
}>();

const emit = defineEmits<{
  (e: 'highlight-asset', symbol: string, accountId: string): void;
}>();

const store = useFinanceStore();

const topAssets = computed(() => {
  const holdings = store.investmentHoldings.filter(h =>
    h.quantity > 0 && (props.accountId === 'all' || h.accountId === parseInt(props.accountId))
  );

  let targetAccounts = store.accounts.filter(a => {
    const type = store.accountTypes.find(at => at.id === a.accountTypeId);
    return type?.classification === 'investment';
  });

  if (props.accountId !== 'all') {
    const aId = parseInt(props.accountId);
    targetAccounts = targetAccounts.filter(a => a.id === aId);
  }

  let totalUninvestedCash = 0;
  for (const acc of targetAccounts) {
    const accHoldings = store.investmentHoldings.filter(h => h.accountId === acc.id);
    const holdingsValue = accHoldings.reduce((sum, h) => sum + store.holdingMarketValue(h), 0);
    const cash = (acc.balance || 0) - holdingsValue;
    if (cash > 0) {
      totalUninvestedCash += cash;
    }
  }

  const allocationMap = new Map<string, number>();
  
  holdings.forEach(h => {
    const value = store.holdingMarketValue(h);
    allocationMap.set(h.symbol, (allocationMap.get(h.symbol) || 0) + value);
  });
  
  if (totalUninvestedCash > 0) {
    allocationMap.set('Cash', totalUninvestedCash);
  }

  const sorted = Array.from(allocationMap.entries())
    .map(([symbol, value]) => ({ symbol, value }))
    .sort((a, b) => b.value - a.value);
    
  const total = sorted.reduce((sum, s) => sum + s.value, 0);
  
  const top = sorted.slice(0, 10);
  const others = sorted.slice(10);
  
  const result = top.map(a => ({
    label: a.symbol,
    value: a.value,
    percentage: total > 0 ? (a.value / total) * 100 : 0
  }));
  
  if (others.length > 0) {
    const othersValue = others.reduce((sum, a) => sum + a.value, 0);
    result.push({
      label: 'Others',
      value: othersValue,
      percentage: total > 0 ? (othersValue / total) * 100 : 0
    });
  }
  
  return result;
});

const totalValue = computed(() => {
  return topAssets.value.reduce((sum, a) => sum + a.value, 0);
});

const chartData = computed(() => {
  const bgColors = [
    '#6366f1', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', 
    '#ec4899', '#06b6d4', '#f97316', '#14b8a6', '#3b82f6',
    '#fbbf24', '#2dd4bf', '#a855f7', '#fb7185', '#fb923c',
    '#4ade80', '#60a5fa', '#818cf8', '#c084fc'
  ];
  
  // Assign colors deterministically based on label
  const colors = topAssets.value.map((a) => a.label === 'Others' ? '#9ca3af' : getStringColor(a.label, bgColors));

  return {
    labels: topAssets.value.map(a => a.label),
    datasets: [
      {
        data: topAssets.value.map(a => a.value),
        backgroundColor: colors,
        hoverBackgroundColor: colors.map(c => c + 'CC'), // Slightly more solid hover
        borderColor: colors,
        hoverBorderColor: colors,
        borderWidth: 2,
        hoverOffset: 6,
      },
    ],
  };
});

const legendItems = computed(() =>
  topAssets.value.map((a, index) => ({
    label: a.label,
    percentage: a.percentage,
    color: chartData.value.datasets[0].backgroundColor[index],
    clickable: a.label !== 'Others',
  }))
);

const chartOptions = {
  layout: {
    padding: 8
  },
  plugins: {
    legend: { display: false },
  },
  cutout: '70%',
  onHover: (_event: any, chartElement: any) => {
     
    (_event as any).native.target.style.cursor = chartElement[0] ? 'pointer' : 'default';
  },
  onClick: (_event: any, elements: any[]) => {
    if (elements && elements.length > 0) {
      const index = elements[0].index;
      const asset = topAssets.value[index];
      if (asset.label !== 'Others') {
        emit('highlight-asset', asset.label, props.accountId);
      }
    }
  }
};
</script>

<template>
  <PieWithLegend
    title="Portfolio Allocation"
    type="doughnut"
    :items="legendItems"
    :total="totalValue"
    :data="chartData"
    :options="chartOptions"
    @select="(label) => emit('highlight-asset', label, props.accountId)"
  >
    <template #empty>
      <div class="h-full flex items-center justify-center">
        <i class="pi pi-chart-pie text-3xl text-gray-300 dark:text-gray-600" />
      </div>
    </template>
  </PieWithLegend>
</template>
