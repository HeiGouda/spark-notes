<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import Icon from "./Icon.vue";
import { readMarkdown } from "../editor/createEditor";
import { replaceAll } from "../editor/markdownEdit";
import { api } from "../lib/api";
import { checkProtected, describeIssue, protectedSummary, tooLongMessage } from "../lib/ai";
import { messagesTokens } from "../lib/aiModels";
import { diffLines } from "../lib/diff";
import { shortcutOf } from "../lib/commands";
import { displayShortcut } from "../lib/shortcut";
import { applyStructureReply, structureMessages, structureRequestExtras } from "../lib/structurePlan";
import { countWords } from "../lib/wordcount";
import { AiCancelled, useAiStore, type AiRun } from "../stores/ai";
import { useEditorStore } from "../stores/editor";
import { useNoticeStore } from "../stores/notice";
import { useSettingsStore } from "../stores/settings";
import { useTabsStore } from "../stores/tabs";
import { useVaultStore } from "../stores/vault";

const ai = useAiStore();
const settings = useSettingsStore();
const editorStore = useEditorStore();
const tabs = useTabsStore();
const vault = useVaultStore();

const original = ref("");
const path = ref<string | null>(null);
/** 模型正在返回的整理指令 */
const stream = ref("");
const streamPre = ref<HTMLElement | null>(null);
/** 套回原文后的 Markdown，完成后才有 */
const result = ref("");
const error = ref("");
const running = ref(false);
const replacing = ref(false);
let current: AiRun | null = null;
let ticket = 0;
let flushTimer = 0;
let latestStream = "";
const STREAM_FLUSH_MS = 50;

const finished = computed(() => !running.value && !error.value && result.value.length > 0);
const unchanged = computed(() => finished.value && result.value === original.value);
const diff = computed(() => (finished.value ? diffLines(original.value, result.value) : []));
const left = computed(() => diff.value.filter((l) => l.kind !== "add"));
const right = computed(() => diff.value.filter((l) => l.kind !== "del"));
const issues = computed(() => (finished.value && !unchanged.value ? checkProtected(original.value, result.value) : []));
const streamLines = computed(() => (stream.value ? stream.value.split("\n") : []));
const words = computed(() => countWords(original.value));
const undoKey = computed(() => displayShortcut(shortcutOf("edit.undo")));

function clearFlush() {
  if (!flushTimer) return;
  window.clearTimeout(flushTimer);
  flushTimer = 0;
}

/** 第一段马上显示，之后每 50ms 刷新一次，避免每个 token 都重绘整段 */
function pushStream(full: string, mine: number) {
  if (mine !== ticket) return;
  latestStream = full;
  if (flushTimer) return;
  stream.value = full;
  flushTimer = window.setTimeout(() => {
    flushTimer = 0;
    if (mine !== ticket || stream.value === latestStream) return;
    stream.value = latestStream;
  }, STREAM_FLUSH_MS);
}

watch(stream, () => {
  if (!running.value) return;
  void nextTick(() => {
    const el = streamPre.value;
    if (el) el.scrollTop = el.scrollHeight;
  });
});

function start() {
  current?.cancel();
  current = null;
  clearFlush();
  const mine = ++ticket;
  result.value = "";
  stream.value = "";
  latestStream = "";
  error.value = "";
  running.value = false;
  const e = editorStore.editor;
  if (!e) return;
  original.value = readMarkdown(e);
  path.value = editorStore.path;
  if (!original.value.trim()) {
    error.value = "笔记是空的";
    return;
  }
  const messages = structureMessages(original.value);
  // 回复是短指令，输出额度已经含在可发送上限预留的部分里
  const tokens = messagesTokens(messages);
  if (tokens > ai.defaultBudget()) {
    error.value = `${tooLongMessage(tokens, ai.defaultBudget())}，不能整理`;
    return;
  }
  const model = settings.defaultModel;
  const run = ai.run(messages, (full) => pushStream(full, mine), model, model ? structureRequestExtras(model.provider) : null);
  current = run;
  running.value = true;
  run.done.then(
    (full) => {
      if (current !== run || mine !== ticket) return;
      clearFlush();
      stream.value = full;
      if (!full.trim()) {
        error.value = "AI 没有返回内容";
        return;
      }
      const applied = applyStructureReply(original.value, full);
      if (!applied.ok) {
        error.value = applied.error;
        return;
      }
      result.value = applied.markdown;
    },
    (err: unknown) => {
      if (current !== run || mine !== ticket || err instanceof AiCancelled) return;
      error.value = err instanceof Error ? err.message : String(err);
    },
  ).finally(() => {
    if (current === run) running.value = false;
  });
}

function stop() {
  current?.cancel();
  current = null;
  clearFlush();
  ticket++;
  if (running.value) error.value = "已停止";
  running.value = false;
}

watch(() => ai.structureOpen, (open) => (open ? start() : stop()));

function close() {
  ai.structureOpen = false;
}

/** 先保存并强制存一份历史快照，再整体替换（可撤销） */
async function replace() {
  const e = editorStore.editor;
  const root = vault.root;
  if (!e || !root || !path.value || editorStore.path !== path.value || issues.value.length) return;
  replacing.value = true;
  try {
    const target = path.value;
    if (!(await tabs.save(target))) return;
    if (root !== vault.root || e !== editorStore.editor || !ai.structureOpen) return;
    await api.historySnapshot(root, target);
    if (root !== vault.root || e !== editorStore.editor || !ai.structureOpen || target !== path.value) return;
    replaceAll(e, result.value);
    useNoticeStore().inform(undoKey.value ? `已替换为整理后的结构，可用 ${undoKey.value} 撤销` : "已替换为整理后的结构");
    close();
  } catch (err) {
    useNoticeStore().report("替换失败", err);
  } finally {
    replacing.value = false;
  }
}

function onKey(e: KeyboardEvent) {
  if (!ai.structureOpen || e.key !== "Escape") return;
  e.preventDefault();
  e.stopImmediatePropagation();
  close();
}

onMounted(() => window.addEventListener("keydown", onKey, true));
onBeforeUnmount(() => {
  window.removeEventListener("keydown", onKey, true);
  stop();
});
</script>

<template>
  <div v-if="ai.structureOpen" class="mask" @mousedown.self="close()">
    <div class="pop ai-dlg ai-tidy" role="dialog" aria-label="AI 整理结构">
      <div class="keys-head">
        <h3>AI 整理结构</h3>
        <span class="hint">当前笔记，约 {{ words.toLocaleString("zh-CN") }} 字</span>
        <button class="btn" type="button" title="关闭 (Esc)" @click="close()"><Icon name="close" sm /></button>
      </div>
      <div class="ai-dlg-body">
        <div class="tidy-cols">
          <div class="tidy-col">
            <h4>原文</h4>
            <pre v-if="!finished"><span v-for="(l, i) in original.split('\n')" :key="i" class="ln">{{ l || " " }}</span></pre>
            <pre v-else><span v-for="(l, i) in left" :key="i" class="ln" :class="l.kind">{{ l.text || " " }}</span></pre>
          </div>
          <div class="tidy-col">
            <h4>{{ finished ? "整理后" : "整理指令" }}</h4>
            <pre v-if="!finished" ref="streamPre"><template v-if="streamLines.length"><span v-for="(l, i) in streamLines" :key="i" class="ln">{{ l || " " }}<span v-if="running && i === streamLines.length - 1" class="caret" /></span></template><span v-else class="ln">{{ running ? "正在等待回复…" : " " }}<span v-if="running" class="caret" /></span></pre>
            <pre v-else><span v-for="(l, i) in right" :key="i" class="ln" :class="l.kind">{{ l.text || " " }}</span></pre>
          </div>
        </div>
        <div v-if="unchanged" class="check ok"><Icon name="check" sm />没有需要调整的结构</div>
        <div v-else-if="finished && !issues.length" class="check ok"><Icon name="check" sm />核对通过：{{ protectedSummary(original) }}</div>
        <div v-if="finished && issues.length" class="check bad">
          <Icon name="alert" sm />核对未通过：{{ issues.map(describeIssue).join("；") }}。不能替换，可以重新生成或放弃。
        </div>
        <p v-if="error" class="git-error">{{ error }}</p>
      </div>
      <div class="ai-dlg-actions">
        <span class="hint">替换前会存一份历史快照<template v-if="undoKey">，替换后可用 {{ undoKey }} 撤销</template></span>
        <span class="flex" />
        <button v-if="running" class="fb-txt" type="button" @click="stop()">停止</button>
        <button class="fb-txt" type="button" @click="close()">放弃</button>
        <button v-if="!running" class="fb-txt" type="button" @click="start()">重新生成</button>
        <button class="btn-primary" type="button" :disabled="!finished || !!issues.length || replacing || unchanged" @click="replace()">替换</button>
      </div>
    </div>
  </div>
</template>
