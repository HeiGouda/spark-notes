import { computed, nextTick, ref, watch, type Ref } from "vue";
import type { ChatMsg } from "./chat";

const PAGE = 60;

/** 只限制首次渲染量，不裁剪存盘消息或发送给模型的上下文。 */
export function useChatWindow(
  thread: Ref<HTMLElement | null>,
  messages: Readonly<Ref<ChatMsg[]>>,
  conversation: () => string | undefined,
) {
  const first = ref(0);
  const shown = computed(() => messages.value.slice(first.value)
    .map((m, i) => ({ m, i: first.value + i })));

  watch(conversation, async () => {
    first.value = Math.max(0, messages.value.length - PAGE);
    await nextTick();
    const el = thread.value;
    if (el) el.scrollTop = el.scrollHeight;
  }, { immediate: true });

  async function earlier() {
    const el = thread.value;
    if (!el || !first.value) return;
    const distance = el.scrollHeight - el.scrollTop;
    first.value = Math.max(0, first.value - PAGE);
    await nextTick();
    el.scrollTop = el.scrollHeight - distance;
  }

  return { first, shown, earlier };
}
