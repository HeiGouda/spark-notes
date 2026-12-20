<script setup lang="ts">
import {timer,timeText} from "../desktop/clock"
import {openTool} from "../desktop/tools"
import { computed } from "vue";
import Icon from "./Icon.vue";
import { useEditorStore } from "../stores/editor";
import { useTabsStore } from "../stores/tabs";
import { useNoticeStore } from "../stores/notice";
import { useReadingStore } from "../stores/reading";
import { useDiagramStore } from "../stores/diagram";
import { DOC_LABEL, isReadOnly } from "../lib/doctype";
import { imageStatus } from "../lib/imageFile";
import { READER_THEMES, readerChromeVars } from "../mobile/reader/style";

const editorStore = useEditorStore();
const diagram = useDiagramStore();
const tabs = useTabsStore();
const notice = useNoticeStore();
const reading = useReadingStore();
const readChrome = computed(() => readerChromeVars(READER_THEMES[reading.readerTheme]));

function hhmm(ms: number) {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

const saveText = computed(() => {
  const t = tabs.active;
  if (!t) return "";
  switch (t.status) {
    case "saving": return "保存中…";
    case "dirty": return "未保存";
    case "error": return "保存失败";
    default: return t.savedAt ? `已保存 ${hhmm(t.savedAt)}` : "已保存";
  }
});
</script>

<template>
  <footer class="statusbar" :style="reading.showingBook ? readChrome : undefined">
    <button class="tool-clock" title="番茄钟" @click="openTool('timer')">{{timer.duration?timeText:"专注"}}</button>
    <template v-if="reading.showingBook">
      <template v-if="reading.readStatus">
        <span class="sb chapter" :title="reading.readStatus.chapter">{{ reading.readStatus.chapter || "正文" }}</span>
        <span v-if="reading.readStatus.paged && reading.readStatus.page" class="sb">{{ reading.readStatus.page }}</span>
        <span v-if="reading.readStatus.place" class="sb">{{ reading.readStatus.place }}</span>
        <span class="sb">{{ reading.readStatus.percent }}</span>
      </template>
    </template>
    <template v-else-if="tabs.active?.kind === 'html'">
      <span class="sb" title="本地 HTML 预览，网页脚本默认关闭">HTML · 本地预览</span>
      <button class="sb sb-btn" title="重新读取 HTML 文件" @click="tabs.reload(tabs.active.path)">刷新</button>
    </template>
    <template v-else-if="tabs.active?.kind === 'image'">
      <span v-if="tabs.active.path.toLowerCase().endsWith('.svg')" class="sb">SVG</span>
      <span v-if="imageStatus && imageStatus.path === tabs.active.path" class="sb">{{ imageStatus.w }} × {{ imageStatus.h }}</span>
      <span v-if="imageStatus && imageStatus.path === tabs.active.path" class="sb">{{ Math.round(imageStatus.scale * 100) }}%</span>
    </template>
    <template v-else-if="tabs.active && (tabs.active.kind === 'mind' || tabs.active.kind === 'flow')">
      <span class="sb">{{ DOC_LABEL[tabs.active.kind] }}</span>
      <span class="sb">{{ diagram.nodes }} 个节点<template v-if="tabs.active.kind === 'flow'"> · {{ diagram.edges }} 条连线</template><template v-if="diagram.selected > 1"> · 已选中 {{ diagram.selected }} 个</template></span>
      <span class="sb">{{ Math.round(diagram.zoom * 100) }}%</span>
    </template>
    <template v-else-if="tabs.active">
      <span class="sb">{{ editorStore.words.toLocaleString("zh-CN") }} 字</span>
      <span class="sb">行 {{ editorStore.line }}，列 {{ editorStore.col }}</span>
    </template>
    <span class="sb-flex" />
    <span v-if="notice.error" class="sb err" :title="notice.error" @click="notice.clear()">{{ notice.error }}</span>
    <span v-else-if="notice.info" class="sb info" :title="notice.info" @click="notice.clear()">{{ notice.info }}</span>
    <template v-if="tabs.active && !isReadOnly(tabs.active.kind) && !reading.showingBook">
      <span class="sb" :class="{ err: tabs.active.status === 'error' }">
        <Icon v-if="tabs.active.status === 'saved'" class="ok" name="tick" sm />{{ saveText }}
      </span>
    </template>
  </footer>
</template>
