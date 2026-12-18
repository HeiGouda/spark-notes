<script setup lang="ts">
import { computed, ref, watch } from "vue";
import Icon from "./Icon.vue";
import { api, type NoteRef, type TagCount } from "../lib/api";
import { bookOf, sheetLabel } from "../lib/book";
import { useVaultStore } from "../stores/vault";
import { useTabsStore } from "../stores/tabs";
import { useSearchStore } from "../stores/search";
import { useNoticeStore } from "../stores/notice";

interface TagNode {
  name: string;
  full: string;
  count: number;
  children: TagNode[];
}

const vault = useVaultStore();
const tabs = useTabsStore();
const search = useSearchStore();
const tags = ref<TagCount[]>([]);
const expanded = ref(new Set<string>());
const notes = ref<Record<string, NoteRef[]>>({});

let generation = 0;
const loading = ref(new Set<string>());
watch([() => vault.root, () => search.version, () => search.ready], async ([root, , ready], previous) => {
  const id = ++generation;
  if (root !== previous?.[0] || !ready) {
    tags.value = [];
    expanded.value.clear();
    notes.value = {};
  }
  loading.value.clear();
  if (!root || !ready) return;
  try {
    const list = await api.tags(root);
    if (generation !== id) return;
    tags.value = list;
    for (const t of expanded.value) {
      if (id !== generation) return;
      await loadNotes(t);
    }
  } catch (e) {
    if (generation === id) useNoticeStore().report("读取标签失败", e);
  }
}, { immediate: true });

/** 按 `/` 组成层级；数量为直接带该标签的笔记数，展开后列出含子标签在内的全部笔记 */
const treeData = computed(() => {
  const roots: TagNode[] = [];
  const map = new Map<string, TagNode>();
  for (const { tag, count } of tags.value) {
    const parts = tag.split("/").filter(Boolean);
    let level = roots;
    let full = "";
    for (const [i, part] of parts.entries()) {
      full = full ? `${full}/${part}` : part;
      let node = map.get(full.toLowerCase());
      if (!node) {
        node = { name: part, full, count: 0, children: [] };
        map.set(full.toLowerCase(), node);
        level.push(node);
      }
      if (i === parts.length - 1) node.count += count;
      level = node.children;
    }
  }
  return roots;
});

const rows = computed(() => {
  const out: { node: TagNode; depth: number }[] = [];
  const walk = (list: TagNode[], depth: number) => {
    for (const n of list) {
      out.push({ node: n, depth });
      if (expanded.value.has(n.full)) walk(n.children, depth + 1);
    }
  };
  walk(treeData.value, 0);
  return out;
});

async function loadNotes(tag: string) {
  if (!vault.root || loading.value.has(tag)) return;
  const id = generation;
  loading.value.add(tag);
  try {
    const result = await api.tagNotes(vault.root, tag);
    if (generation === id && expanded.value.has(tag)) notes.value[tag] = result;
  } catch (e) {
    if (generation === id) useNoticeStore().report("读取标签下的笔记失败", e);
  } finally {
    if (generation === id) loading.value.delete(tag);
  }
}

function toggle(tag: string) {
  if (expanded.value.delete(tag)) return;
  expanded.value.add(tag);
  void loadNotes(tag);
}
</script>

<template>
  <div class="side-view">
    <ul class="tree">
      <template v-for="{ node, depth } in rows" :key="node.full">
        <li class="row" :style="{ '--d': depth }" tabindex="0" @click="toggle(node.full)" @keydown.enter="toggle(node.full)">
          <Icon class="chev" :name="expanded.has(node.full) ? 'down' : 'right'" />
          <Icon name="tag" />
          <span class="name">{{ node.name }}</span>
          <span class="row-count">{{ node.count || "" }}</span>
        </li>
        <template v-if="expanded.has(node.full)">
          <li v-if="loading.has(node.full) && !notes[node.full]" class="side-hint">正在读取…</li>
          <li
            v-for="n in notes[node.full] ?? []"
            :key="node.full + n.path"
            class="row"
            :class="{ 'is-active': n.path === tabs.activePath }"
            :style="{ '--d': depth + 1 }"
            tabindex="0"
            :title="n.path"
            @click="tabs.open(n.path, { preview: true })"
            @dblclick="tabs.open(n.path)"
            @keydown.enter.prevent="tabs.open(n.path)"
          >
            <span class="spacer" />
            <Icon name="file" />
            <span class="name">{{ bookOf(n.path) ? sheetLabel(n.path) : n.title }}</span>
          </li>
        </template>
      </template>
    </ul>
    <div v-if="search.ready && !tags.length" class="side-empty">还没有标签。点笔记标题下方的“+ 标签”，或在正文里写 #标签</div>
    <div v-if="!search.ready" class="side-hint">正在建立索引…</div>
  </div>
</template>
