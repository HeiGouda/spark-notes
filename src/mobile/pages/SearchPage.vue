<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import { api, type SearchHit } from "../../lib/api";
import Icon from "../Icon.vue";
import { docKind } from "../../lib/doctype";
import { folderLabel } from "../browse";
import type { IconName } from "../icons";
import { useMobile } from "../store";
import { back, openDoc } from "../nav";

const store = useMobile();
const query = ref("");
const hits = ref<SearchHit[]>([]);
const searched = ref("");
const error = ref("");
const box = ref<HTMLInputElement | null>(null);
let timer = 0;
let seq = 0;

async function run(q: string) {
  const mine = ++seq;
  if (!q || !store.root) {
    hits.value = [];
    searched.value = "";
    return;
  }
  try {
    const found = await api.search(store.root, q, 50);
    if (mine !== seq) return;
    hits.value = found;
    searched.value = q;
    error.value = "";
  } catch (e) {
    if (mine === seq) error.value = e instanceof Error ? e.message : String(e);
  }
}

function reset() {
  ++seq;
  clearTimeout(timer);
  hits.value = [];
  searched.value = "";
  error.value = "";
}

watch([query, () => store.root], ([q, root]) => {
  reset();
  if (root && q.trim()) timer = window.setTimeout(() => run(q.trim()), 200);
}, { flush: "sync" });
onBeforeUnmount(reset);

onMounted(() => box.value?.focus());

function clear() {
  query.value = "";
  box.value?.focus();
}

function iconOf(path: string): IconName {
  const k = docKind(path) ?? "note";
  return k === "note" ? "note" : k;
}
</script>

<template>
  <div class="page search-page">
    <div class="top">
      <div class="search-box">
        <Icon name="search" :size="20" />
        <input ref="box" v-model="query" type="search" placeholder="搜索标题、正文或 #标签" aria-label="搜索笔记" />
        <button v-if="query" class="ib" aria-label="清除搜索内容" @click="clear"><Icon name="x" :size="18" /></button>
      </div>
      <button class="btn text" @click="back()">取消</button>
    </div>
    <div class="scroll">
      <div v-if="error" class="m-empty">搜索出错：{{ error }}</div>
      <div v-else-if="!query.trim()" class="m-empty" style="padding-top: 40px">
        <Icon name="search" :size="40" />
        <p>搜索标题和正文，支持 <b>#标签</b></p>
      </div>
      <template v-else-if="hits.length">
        <div class="sec">找到 {{ hits.length }} 条</div>
        <button v-for="h in hits" :key="h.path" class="row tall" @click="openDoc(h.path)">
          <span class="ic"><Icon :name="iconOf(h.path)" :size="20" /></span>
          <span class="main">
            <div class="name">{{ h.title }}</div>
            <div class="snip">
              <template v-for="(s, i) in h.snippet" :key="i"><mark v-if="s.hit">{{ s.text }}</mark><template v-else>{{ s.text }}</template></template>
            </div>
            <div class="sub">{{ folderLabel(h.path) }}</div>
          </span>
        </button>
      </template>
      <div v-else-if="searched" class="m-empty">没有找到“{{ searched }}”</div>
      <div v-else class="m-empty" role="status">正在搜索…</div>
    </div>
  </div>
</template>
