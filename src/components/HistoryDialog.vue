<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { ask } from "@tauri-apps/plugin-dialog";
import Icon from "./Icon.vue";
import DiagramPreview from "./DiagramPreview.vue";
import { imageLightboxOpen } from "../editor/imageLightbox";
import { api } from "../lib/api";
import { diffLines, type DiffLine } from "../lib/diff";
import { formatGitWhen } from "../lib/gitTime";
import { useNoticeStore } from "../stores/notice";
import { useTabsStore } from "../stores/tabs";
import { useUiStore } from "../stores/ui";
import { useVaultStore } from "../stores/vault";

const ui = useUiStore();
const vault = useVaultStore();
const tabs = useTabsStore();
const versions = ref<{ id: string; timeMs: number }[]>([]);
const selected = ref("");
const preview = ref("");
const current = ref("");
const compare = ref(false);
const loading = ref(false);

const diff = computed<DiffLine[]>(() => (compare.value ? diffLines(preview.value, current.value) : []));
const diagramKind = computed(() => {
  const k = tabs.active?.kind;
  return k === "mind" || k === "flow" ? k : null;
});

const restoring = ref(false);
const previewReady = ref(false);
const previewError = ref(false);
let request = 0;

async function load() {
  const root = vault.root;
  const path = tabs.activePath;
  const id = ++request;
  versions.value = [];
  selected.value = "";
  preview.value = "";
  previewReady.value = false;
  previewError.value = false;
  if (!ui.historyOpen || !root || !path) return;
  loading.value = true;
  compare.value = false;
  try {
    const [list, file] = await Promise.all([api.historyList(root, path), api.readNote(root, path)]);
    if (id !== request) return;
    versions.value = list;
    current.value = file.content;
    loading.value = false;
    if (list.length) await pick(list[0].id);
  } catch (e) {
    if (id === request) useNoticeStore().report("读取历史版本失败", e);
  } finally {
    if (id === request) loading.value = false;
  }
}

watch([() => ui.historyOpen, () => vault.root, () => tabs.activePath], load, { immediate: true });

async function pick(version: string) {
  const root = vault.root;
  const path = tabs.activePath;
  if (!root || !path) return;
  const id = ++request;
  selected.value = version;
  previewReady.value = false;
  previewError.value = false;
  try {
    const body = await api.historyRead(root, path, version);
    if (id !== request) return;
    preview.value = body;
    previewReady.value = true;
  } catch (e) {
    if (id !== request) return;
    previewError.value = true;
    useNoticeStore().report("读取历史版本失败", e);
  }
}

function close() {
  if (!restoring.value) ui.historyOpen = false;
}

async function restore() {
  const root = vault.root;
  const path = tabs.activePath;
  const version = selected.value;
  const id = request;
  if (!root || !path || !version || !previewReady.value || restoring.value) return;
  restoring.value = true;
  try {
    const ok = await ask("恢复到这个版本？当前内容会先存成一份历史版本。", {
      title: "恢复历史版本", kind: "warning", okLabel: "恢复", cancelLabel: "取消",
    });
    if (!ok || id !== request || !(await tabs.save(path))) return;
    if (id !== request || tabs.active?.status !== "saved") return;
    await api.historyRestore(root, path, version);
    if (vault.root !== root) return;
    if (tabs.tabs.find(tab => tab.path === path)?.status !== "saved") {
      useNoticeStore().inform("磁盘版本已恢复，编辑区有新修改，已保留当前内容");
      return;
    }
    if (!(await tabs.reload(path))) return;
    useNoticeStore().inform("已恢复历史版本");
    ui.historyOpen = false;
  } catch (e) {
    useNoticeStore().report("恢复历史版本失败", e);
  } finally {
    restoring.value = false;
  }
}

function onKey(e: KeyboardEvent) {
  if (imageLightboxOpen()) return;
  if (!ui.historyOpen || e.key !== "Escape") return;
  e.preventDefault();
  e.stopImmediatePropagation();
  close();
}

onMounted(() => window.addEventListener("keydown", onKey, true));
onBeforeUnmount(() => window.removeEventListener("keydown", onKey, true));
</script>

<template>
  <div v-if="ui.historyOpen" class="mask" @mousedown.self="close()">
    <div class="pop history" role="dialog" aria-label="历史版本">
      <div class="keys-head">
        <h3>历史版本<span v-if="tabs.active" class="hist-name"> · {{ tabs.active.name }}</span></h3>
        <button class="btn" type="button" title="关闭 (Esc)" @click="close()"><Icon name="close" sm /></button>
      </div>
      <div v-if="loading" class="hist-empty">正在读取…</div>
      <div v-else-if="!versions.length" class="hist-empty">还没有历史版本。保存笔记后，超过 5 分钟的上一份内容会留在这里。</div>
      <div v-else class="hist-body">
        <ul class="hist-list">
          <li v-for="v in versions" :key="v.id">
            <button type="button" class="hist-item" :disabled="restoring" :class="{ on: v.id === selected }" @click="pick(v.id)">{{ formatGitWhen(v.timeMs / 1000) }}</button>
          </li>
        </ul>
        <div class="hist-preview">
          <!-- 图不提供对比：界面上不显示 Mermaid 文本（需求文档 5.8） -->
          <div v-if="!previewReady" class="hist-empty">{{ previewError ? "读取失败，请重新选择版本" : "正在读取…" }}</div>
          <DiagramPreview v-else-if="diagramKind" :key="selected" :kind="diagramKind" :text="preview" :name="tabs.active?.name ?? ''" :path="tabs.active?.path ?? ''" />
          <pre v-else-if="!compare" class="hist-text">{{ preview }}</pre>
          <div v-else class="hist-text">
            <div v-for="(line, i) in diff" :key="i" class="diff-line" :class="line.kind"><span class="diff-mark">{{ line.kind === "add" ? "+" : line.kind === "del" ? "−" : " " }}</span>{{ line.text }}</div>
          </div>
        </div>
      </div>
      <div v-if="versions.length" class="hist-foot">
        <button v-if="!diagramKind" class="fb-txt" type="button" @click="compare = !compare">{{ compare ? "查看原文" : "与当前对比" }}</button>
        <span v-else />

        <button class="btn-primary" type="button" :disabled="!previewReady || restoring" @click="restore()">恢复此版本</button>
      </div>
    </div>
  </div>
</template>
