import { onBeforeUnmount, ref, watch, type Ref } from "vue";

// How many rows of a fixed pitch (height + gap) fit in a scroll area, so a list
// fills a tall window without gaining a scrollbar. Never fewer than `min`.
export function useFitCount(area: Ref<HTMLElement | null>, pitch: number, gap: number, min: number) {
  const count = ref(min);
  const observer = new ResizeObserver(([entry]) => {
    count.value = Math.max(min, Math.floor((entry.contentRect.height + gap) / pitch));
  });
  watch(area, (el) => {
    observer.disconnect();
    if (el) observer.observe(el);
  }, { immediate: true, flush: "post" });
  onBeforeUnmount(() => observer.disconnect());
  return count;
}
