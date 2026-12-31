<script setup lang="ts">
defineProps<{ title: string }>();
</script>

<template>
  <!-- Equal side columns keep the title centered; it shifts or shortens instead of being covered -->
  <div class="grid grid-cols-[minmax(0,1fr)_minmax(0,auto)_minmax(max-content,1fr)] items-center gap-x-3 mb-4 min-h-[32px] shrink-0">
    <div class="min-w-0">
      <slot name="left" />
    </div>
    <h3 class="font-semibold text-gray-700 dark:text-gray-200 text-sm lg:text-base text-center truncate">
      {{ title }}
    </h3>
    <div class="flex gap-2 justify-self-end">
      <slot />
    </div>
  </div>
</template>
