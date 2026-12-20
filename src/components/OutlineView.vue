<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from "vue";
import { useEditorStore } from "../stores/editor";
import { isReadOnly } from "../lib/doctype";
import { useTabsStore } from "../stores/tabs";
import { goTo } from "../editor/navigate";
import { scrollItemToCenter } from "../lib/deskShelf";

const editor = useEditorStore();
const tabs = useTabsStore();
/** 缩进和字号都以最浅的标题级别为基准 */
const minLevel = computed(() => Math.min(...editor.headings.map((h) => h.level), 6));
const list = ref<HTMLElement | null>(null);

function go(pos: number) {
  if (!editor.editor) return;
  editor.readingHeading = null;
  goTo(editor.editor, pos);
}

async function centerCurrent() {
  await nextTick();
  const i = editor.currentHeading;
  if (i < 0) return;
  const row = list.value?.children[i] as HTMLElement | undefined;
  scrollItemToCenter(list.value, row);
}

onMounted(centerCurrent);

watch(
  () => editor.path,
  () => void centerCurrent(),
);

watch(
  () => editor.headings,
  (headings, prev) => {
    if (headings.length && (!prev || !prev.length) && (list.value?.scrollTop ?? 0) === 0) {
      void centerCurrent();
    }
  },
);

/** 当前所在章节随阅读或光标变化时，保持它在可见范围内 */
watch(
  () => editor.currentHeading,
  async (i) => {
    if (i < 0) return;
    await nextTick();
    const row = list.value?.children[i] as HTMLElement | undefined;
    row?.scrollIntoView({ block: "nearest" });
  },
);
</script>

<template>
  <div class="side-view">
    <div v-if="tabs.active?.kind === 'image'" class="side-empty">这张图片没有大纲</div>
    <div v-else-if="tabs.active?.kind === 'html'" class="side-empty">HTML 预览没有笔记大纲</div>
    <ul v-else ref="list" class="tree">
      <li
        v-for="(h, i) in editor.headings"
        :key="h.pos"
        class="row outline-row"
        :class="[`ol-l${Math.min(h.level - minLevel, 3)}`, { 'is-active': i === editor.currentHeading }]"
        :style="{ '--d': h.level - minLevel }"
        tabindex="0"
        :title="h.text"
        @click="go(h.pos)"
        @keydown.enter="go(h.pos)"
      >
        <span class="name">{{ h.text || "（空标题）" }}</span>
      </li>
    </ul>
    <div v-if="!isReadOnly(tabs.active?.kind) && !editor.editor" class="side-empty">打开一篇笔记后显示它的标题层级</div>
    <div v-else-if="!isReadOnly(tabs.active?.kind) && !editor.headings.length" class="side-empty">这篇笔记还没有标题</div>
  </div>
</template>
