<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import Icon from "./Icon.vue";
import { api, dirOf, type SearchHit } from "../lib/api";
import { DOC_ICON, DOC_LABEL, docKind, fileNameClass } from "../lib/doctype";
import { SHEET_SEP, bookName, bookOf } from "../lib/book";
import { useVaultStore } from "../stores/vault";
import { useTabsStore } from "../stores/tabs";
import { useSearchStore } from "../stores/search";
import { useUiStore } from "../stores/ui";
import { useNoticeStore } from "../stores/notice";

const vault = useVaultStore();
const tabs = useTabsStore();
const search = useSearchStore();
const ui = useUiStore();
const input = ref<HTMLInputElement | null>(null);
const hits = ref<SearchHit[]>([]);
const searched = ref(false);
const searching = ref(false);
const index = ref(0);
const results = ref<HTMLElement | null>(null);
let timer = 0;
let seq = 0;
let openWhenReady = false;

function invalidate() {
  ++seq;
  clearTimeout(timer);
  openWhenReady = false;
  searching.value = false;
}

async function run() {
  clearTimeout(timer);
  const q = ui.query.trim();
  const root = vault.root;
  const mine = ++seq;
  if (!q || !root) return;
  searching.value = true;
  try {
    const result = await api.search(root, q, 50);
    if (mine !== seq) return;
    hits.value = result;
    index.value = 0;
    searched.value = true;
    if (openWhenReady && result[0]) open(result[0]);
  } catch (e) {
    if (mine === seq) useNoticeStore().report("搜索失败", e);
  } finally {
    if (mine === seq) {
      searching.value = false;
      openWhenReady = false;
    }
  }
}

// 输入一变立即废弃旧请求，防抖期间也不能打开上一次的结果。
watch([() => ui.query, () => vault.root], () => {
  invalidate();
  hits.value = [];
  searched.value = false;
  index.value = 0;
  if (ui.query.trim()) timer = window.setTimeout(run, 150);
}, { flush: "sync" });
watch(() => search.version, run);

function onKey(e: KeyboardEvent) {
  if (e.isComposing) return;
  if (e.key === "Escape") ui.query = "";
  else if (e.key === "Enter" && ui.query.trim()) {
    const hit = hits.value[index.value];
    if (hit) open(hit);
    else if (!searched.value) {
      openWhenReady = true;
      if (!searching.value) void run();
    }
  } else if ((e.key === "ArrowDown" || e.key === "ArrowUp") && hits.value.length) {
    const count = hits.value.length;
    index.value = (index.value + (e.key === "ArrowDown" ? 1 : -1) + count) % count;
    void nextTick(() => results.value?.children[index.value]?.scrollIntoView({ block: "nearest" }));
  } else return;
  e.preventDefault();
}

async function focus() {
  await nextTick();
  input.value?.focus();
  input.value?.select();
}
watch(() => ui.focusSearch, focus);
onMounted(() => {
  void focus();
  void run();
});
onBeforeUnmount(invalidate);

/** 用于打开后定位：取查询里的第一个普通词 */
function firstTerm(): string | undefined {
  return ui.query.split(/\s+/).find((t) => t && !t.startsWith("#") && !t.startsWith("path:"));
}

function kindTag(path: string): string {
  const k = docKind(path);
  return k && k !== "note" ? DOC_LABEL[k] : "";
}

function open(hit: SearchHit, pin = false) {
  const term = firstTerm();
  void tabs.openAt(hit.path, term ? { text: term } : {}, !pin);
}
</script>

<template>
  <div class="side-view">
    <div class="side-search">
      <Icon name="search" sm />
      <input
        ref="input"
        v-model="ui.query"
        type="search"
        placeholder="搜索笔记和图"
        spellcheck="false"
        @keydown="onKey"
        @blur="openWhenReady = false"
      />
    </div>
    <div class="side-hint">空格分隔多个词；#标签 按标签过滤；path:文件夹 按文件夹过滤</div>
    <div v-if="!search.ready" class="side-hint">正在建立索引…</div>
    <div v-else-if="searching && !hits.length" class="side-hint">正在搜索…</div>
    <ul ref="results" class="tree result-list">
      <li
        v-for="(h, i) in hits"
        :key="h.path"
        class="result"
        :class="{ 'is-active': h.path === tabs.activePath, 'is-current': i === index }"
        tabindex="0"
        :title="h.path"
        @click="open(h)"
        @dblclick="open(h, true)"
        @keydown.enter="open(h)"
      >
        <div class="result-title">
          <Icon :name="DOC_ICON[docKind(h.path) ?? 'note']" sm />
          <span v-if="bookOf(h.path)" class="result-dir">{{ bookName(bookOf(h.path)!) }}{{ SHEET_SEP }}</span>
          <span :class="fileNameClass(h.path)">{{ h.title }}</span>
          <span class="result-dir">{{ [kindTag(h.path), dirOf(bookOf(h.path) ?? h.path)].filter(Boolean).join(" · ") }}</span>
        </div>
        <div class="result-snip">
          <template v-for="(s, i) in h.snippet" :key="i"><mark v-if="s.hit">{{ s.text }}</mark><template v-else>{{ s.text }}</template></template>
        </div>
      </li>
    </ul>
    <div v-if="searched && !hits.length" class="side-empty">没有找到匹配的笔记</div>
  </div>
</template>

<style scoped>
.side-view:has(input:focus) .result.is-current {
  background: var(--accent-soft);
  box-shadow: inset 3px 0 var(--accent);
}
</style>
