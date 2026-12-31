<script setup lang="ts">
import { computed } from "vue";
import { useFinanceStore } from "@/stores/finance";
import PieWithLegend from "@/views/insights/components/charts/PieWithLegend.vue";
import { useFormatter } from "@/composables/useFormatter";
import { getSectorColor } from "@/utils";

const props = defineProps<{
  accountId: string;
}>();

const emit = defineEmits<{
  (e: 'drill-down', sectorLabel: string): void;
}>();

const store = useFinanceStore();
const { formatCurrency } = useFormatter();

const chartDataObj = computed(() => {
  const holdings = store.investmentHoldings.filter(h => 
    props.accountId === 'all' || h.accountId === parseInt(props.accountId)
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

  const sectorTotals = new Map<string, number>();

  if (totalUninvestedCash > 0) {
    sectorTotals.set('cash_and_equivalents', totalUninvestedCash);
  }

  holdings.forEach(h => {
    if (h.quantity <= 0) return;
    
    const marketValue = store.holdingMarketValue(h);

    if (!h.sectorWeightings) {
      sectorTotals.set('cash_and_equivalents', (sectorTotals.get('cash_and_equivalents') || 0) + marketValue);
      return;
    }

    try {
      const data = JSON.parse(h.sectorWeightings);
      if (!data) {
        sectorTotals.set('cash_and_equivalents', (sectorTotals.get('cash_and_equivalents') || 0) + marketValue);
        return;
      }
      
      let parsedWeights: { sector: string, weight: number }[] = [];
      if (Array.isArray(data)) {
        data.forEach(item => {
          const sector = Object.keys(item)[0];
          parsedWeights.push({ sector, weight: item[sector] });
        });
      } else {
        const sector = Object.keys(data)[0];
        parsedWeights.push({ sector, weight: data[sector] });
      }

      let totalWeight = parsedWeights.reduce((sum, item) => sum + item.weight, 0);

      // Normalize if > 1 to prevent floating point inflation (e.g. 1.000012)
      if (totalWeight > 1) {
          parsedWeights = parsedWeights.map(item => ({ sector: item.sector, weight: item.weight / totalWeight }));
          totalWeight = 1;
      }

      parsedWeights.forEach(item => {
          const sectorValue = marketValue * item.weight;
          sectorTotals.set(item.sector, (sectorTotals.get(item.sector) || 0) + sectorValue);
      });

      if (totalWeight < 1) {
        const remainingWeight = 1 - totalWeight;
        if (remainingWeight > 0.000001) {
          const remainingValue = marketValue * remainingWeight;
          sectorTotals.set('cash_and_equivalents', (sectorTotals.get('cash_and_equivalents') || 0) + remainingValue);
        }
      }
    } catch (e) {
      console.error("Failed to parse sector weightings for", h.symbol, e);
      sectorTotals.set('cash_and_equivalents', (sectorTotals.get('cash_and_equivalents') || 0) + marketValue);
    }
  });

  const sortedSectors = Array.from(sectorTotals.entries())
    .sort((a, b) => b[1] - a[1]);

  const totalValue = sortedSectors.reduce((sum, [, v]) => sum + v, 0);

  const top = sortedSectors.slice(0, 10);
  const others = sortedSectors.slice(10);
  
  if (others.length > 0) {
    const othersValue = others.reduce((sum, [, v]) => sum + v, 0);
    top.push(['others', othersValue]);
  }

  const topSectors = top.map(([s, v]) => {
    let rawName = s.split('_').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
    if (s === 'realestate') rawName = 'Real Estate';
    if (s === 'cash_and_equivalents') rawName = 'Cash & Equivalents';
    if (s === 'others') rawName = 'Others';
    
    let icon = 'pi-briefcase';
    if (s === 'technology') icon = 'pi-desktop';
    else if (s === 'financial_services') icon = 'pi-building-columns';
    else if (s === 'industrials') icon = 'pi-cog';
    else if (s === 'consumer_cyclical') icon = 'pi-shopping-cart';
    else if (s === 'communication_services') icon = 'pi-comments';
    else if (s === 'healthcare') icon = 'pi-heart';
    else if (s === 'energy') icon = 'pi-bolt';
    else if (s === 'consumer_defensive') icon = 'pi-shopping-bag';
    else if (s === 'basic_materials') icon = 'pi-box';
    else if (s === 'utilities' || s === 'realestate') icon = 'pi-home';
    else if (s === 'cash_and_equivalents') icon = 'pi-money-bill';
    else if (s === 'others') icon = 'pi-ellipsis-h';

    return {
      sectorName: rawName,
      total: v,
      percentage: totalValue > 0 ? (v / totalValue) * 100 : 0,
      color: s === 'others' ? '#9ca3af' : getSectorColor(rawName),
      icon
    };
  });

  return {
    topSectors,
    totalValue
  };
});

const legendItems = computed(() =>
  chartDataObj.value.topSectors.map(s => ({
    label: s.sectorName,
    percentage: s.percentage,
    color: s.color,
    icon: s.icon,
    clickable: true,
  }))
);

const chartData = computed(() => {
  return {
    labels: chartDataObj.value.topSectors.map(s => s.sectorName),
    datasets: [
      {
        data: chartDataObj.value.topSectors.map(s => s.total),
        backgroundColor: chartDataObj.value.topSectors.map(s => s.color),
        hoverBackgroundColor: chartDataObj.value.topSectors.map(s => s.color + '99'),
        borderColor: chartDataObj.value.topSectors.map(s => s.color),
        hoverBorderColor: chartDataObj.value.topSectors.map(s => s.color),
        borderWidth: 2,
        hoverOffset: 6,
      }
    ]
  };
});

const chartOptions = computed(() => ({
  layout: {
    padding: 8
  },
  plugins: {
    legend: { display: false },
    tooltip: {
      callbacks: {
        label: (context: any) => {
            const val = context.raw;
            const total = chartDataObj.value.totalValue;
            const percent = total > 0 ? ((val / total) * 100).toFixed(1) : '0.0';
            return `${context.label}: ${formatCurrency(val)} (${percent}%)`;
        }
      }
      }
      },
      onClick: (_event: any, elements: any[]) => {
      if (elements && elements.length > 0) {
      const index = elements[0].index;
      const sectorLabel = chartData.value.labels[index];
      if (sectorLabel) {
      emit('drill-down', sectorLabel);
      }
      }
      },
      onHover: (_event: any, chartElement: any) => {
       
      (_event as any).native.target.style.cursor = chartElement[0] ? 'pointer' : 'default';
      }
      }));
      </script>
<template>
  <div class="h-full relative min-h-0">
    <div
      v-if="chartData.datasets[0].data.length === 0"
      class="h-full w-full flex flex-col items-center justify-center bg-gray-50/50 dark:bg-gray-900/50 rounded-xl border border-dashed border-gray-200 dark:border-gray-700 absolute inset-0"
    >
      <i class="pi pi-globe text-3xl text-gray-300 dark:text-gray-600 mb-2" />
      <p class="text-sm text-gray-500 dark:text-gray-400 text-center px-4">
        No sector data available.
      </p>
      <p class="text-[10px] text-gray-400 dark:text-gray-500 text-center px-6 mt-1">
        Sector data is fetched when you add or refresh prices.
      </p>
    </div>
    
    <PieWithLegend
      v-else
      type="pie"
      :items="legendItems"
      :total="chartDataObj.totalValue"
      :data="chartData"
      :options="chartOptions"
      :currency-format="false"
      @select="(label) => emit('drill-down', label)"
    />
  </div>
</template>
