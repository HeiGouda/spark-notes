<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, shallowRef } from "vue";
import { readPreviewFile } from "../lib/api";
import { embeddedPages, htmlTarget, previewHtml, type HtmlPreview } from "../lib/htmlPreview";
import { useNoticeStore } from "../stores/notice";
import { useTabsStore } from "../stores/tabs";
import { useVaultStore } from "../stores/vault";

const props = defineProps<{ path: string }>();
const vault = useVaultStore();
const tabs = useTabsStore();
const notice = useNoticeStore();
const frame = ref<HTMLIFrameElement | null>(null);
const page = shallowRef<HtmlPreview | null>(null);
const interactive = ref(false);
const error = ref("");
const controller = new AbortController();
const read = (path: string) => readPreviewFile(vault.absolutePath(path), controller.signal);
let source = "";
const bundle = shallowRef<ReturnType<typeof embeddedPages>>(null);
const section = ref("");
const showStatic = ref(false);

function switchSection(key: string) {
  if (!bundle.value || !page.value || (key && !bundle.value.pages.has(key))) return;
  if (section.value === key) return;
  section.value = key;
  void load(interactive.value);
}

function onLink(event: MessageEvent) {
  const current = page.value;
  if (!current || !frame.value || event.source !== frame.value.contentWindow || event.origin !== "null") return;
  if (event.data?.channel !== current.channel) return;
  if (typeof event.data.section === "string" && bundle.value) {
    const key = event.data.section;
    switchSection(key === "home" && !bundle.value.pages.has(key) ? "" : key);
    return;
  }
  const path = htmlTarget(props.path, event.data.href);
  if (!path) return;
  const entry = vault.node(path);
  if (!entry || entry.isDir) {
    notice.inform(`未找到“${path}”，请将配套网页按原目录结构放入笔记库。`);
    return;
  }
  void tabs.open(entry.path, { preview: true });
}

async function load(enable = false) {
  showStatic.value = false;
  error.value = "";
  page.value = null;
  try {
    // 使用已经预览的那一份内容，点击启用时不重新读取可能被替换的脚本。
    if (!source) {
      source = await (await read(props.path)).text();
      if (controller.signal.aborted) return;
      bundle.value = embeddedPages(source);
      if (bundle.value) source = bundle.value.home;
    }
    if (controller.signal.aborted) return;
    if (!source.trim()) {
      source = "";
      error.value = "这个 HTML 文件是空的";
      return;
    }
    const content = bundle.value?.pages.get(section.value)?.html ?? source;
    const result = await previewHtml(content, props.path, read, enable);
    if (controller.signal.aborted) return;
    interactive.value = enable;
    page.value = result;
    if (!result.hasScripts && !bundle.value) source = "";
  } catch (e) {
    source = "";
    if (!controller.signal.aborted) error.value = `无法打开 HTML 文件 · ${e instanceof Error ? e.message : e}`;
  }
}

onMounted(() => {
  window.addEventListener("message", onLink);
  void load();
});
onBeforeUnmount(() => {
  controller.abort();
  window.removeEventListener("message", onLink);
});
</script>

<template>
  <template v-if="page">
    <div v-if="page.hasScripts || bundle" class="html-tools">
      <nav v-if="bundle" aria-label="网页内导航">
        <button :aria-current="!section ? 'page' : undefined" @click="switchSection('')">首页</button>
        <button v-for="[key, entry] in bundle.pages" :key="key" :aria-current="section === key ? 'page' : undefined" @click="switchSection(key)">{{ entry.name }}</button>
      </nav>
      <span>{{ interactive ? "交互已启用，切换页面或刷新后数据不保存" : "仅对可信文件启用交互" }}</span>
      <button class="plain-btn" @click="load(!interactive)">{{ interactive ? "关闭交互" : "启用交互" }}</button>
    </div>
    <div v-if="section && bundle && page.hasScripts && !interactive && !showStatic" class="html-state">
      <strong>{{ bundle.pages.get(section)?.name }} · 交互未启用</strong>
      <span>此页使用脚本生成内容。请仅在信任文件来源时启用交互。</span>
      <div class="html-actions">
        <button class="btn-primary" @click="load(true)">启用交互并打开</button>
        <button class="plain-btn" @click="showStatic = true">仅查看静态内容</button>
      </div>
    </div>
    <iframe v-else ref="frame" class="html-view" :sandbox="interactive || page.hasLinks ? 'allow-scripts' : ''"
      referrerpolicy="no-referrer" :title="path" :srcdoc="page.html" />
  </template>
  <div v-else class="html-state" role="status">
    <span>{{ error || "正在读取 HTML…" }}</span>
    <button v-if="error" class="plain-btn" @click="load()">重新读取</button>
  </div>
</template>

<style scoped>
.html-tools { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 12px; padding: 6px 14px; color: var(--ink-2); background: var(--chrome); border-bottom: 1px solid var(--line); font-size: 13px }
.html-tools nav { display: flex; max-width: 100%; overflow-x: auto; gap: 3px }
.html-tools nav button { font: inherit; padding: 5px 9px; border: none; border-radius: var(--r-btn); background: transparent; color: inherit; cursor: pointer }
.html-tools nav button:hover { background: var(--hover) }
.html-tools nav button[aria-current] { color: var(--accent); background: var(--accent-soft); font-weight: 600 }
.html-tools span { margin-left: auto; color: var(--muted); font-size: 12px }
.html-tools button { flex: none }
.html-state strong { font-size: 17px; color: var(--ink) }
.html-actions { display: flex; gap: 8px; align-items: center }
.html-view { flex: 1; width: 100%; min-height: 0; border: 0; background: white }
.html-state { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 12px; padding: 24px; font-size: 13px; color: var(--muted) }
</style>
