<script setup lang="ts">
import { ref, computed, watch, onMounted } from "vue";
import {
  getCurrentWindow,
  LogicalSize,
  PhysicalPosition,
  availableMonitors,
} from "@tauri-apps/api/window";
import { save, ask } from "@tauri-apps/plugin-dialog";
import { api } from "../lib/api";
import { timer, timeText, confirmTimerExit } from "./clock";
const key = "spark.sticky.v1";
const colors = ["#fff2b5", "#d8efdc", "#dfeaff", "#ffdfda", "#eee4ff"];
const data = ref<{
  notes: { body: string; color: number }[];
  index: number;
  opacity: number;
  pinned: boolean;
}>(
  JSON.parse(localStorage.getItem(key) || "null") ?? {
    notes: [{ body: "", color: 0 }],
    index: 0,
    opacity: 97,
    pinned: true,
  },
);
const d = data;
const note = computed(() => data.value.notes[data.value.index]);
const win = getCurrentWindow();
const error = ref(""),
  fold = ref(false);
let height = 344;
watch(
  data,
  () => {
    try {
      localStorage.setItem(key, JSON.stringify(data.value));
      error.value = "";
    } catch {
      error.value = "保存失败，请先另存为 Markdown";
    }
  },
  { deep: true },
);
async function pin() {
  await win.setAlwaysOnTop(!data.value.pinned);
  data.value.pinned = !data.value.pinned;
}
async function collapse() {
  const size = (await win.innerSize()).toLogical(await win.scaleFactor());
  if (!fold.value) height = Math.max(180, size.height);
  await win.setSize(new LogicalSize(size.width, fold.value ? height : 48));
  fold.value = !fold.value;
}
async function remove() {
  const state = data.value;
  if (note.value.body && !(await ask("删除当前便签？此操作无法撤销。"))) return;
  if (state.notes.length === 1) state.notes[0] = { body: "", color: 0 };
  else {
    state.notes.splice(state.index, 1);
    state.index = Math.min(state.index, state.notes.length - 1);
  }
}
async function exportNote() {
  try {
    const path = await save({
      defaultPath: "便签.md",
      filters: [{ name: "Markdown", extensions: ["md"] }],
    });
    if (path) await api.writeTextFile(path, note.value.body);
  } catch (e) {
    error.value = String(e);
  }
}
onMounted(async () => {
  await win.onCloseRequested(async (e) => {
    if (
      (error.value && !(await ask("保存可能失败，仍然关闭？"))) ||
      !(await confirmTimerExit())
    )
      e.preventDefault();
  });
  await win.setAlwaysOnTop(data.value.pinned);
  const old = JSON.parse(localStorage.getItem(key + ".pos") || "null");
  if (
    old &&
    (await availableMonitors()).some(
      ({ position: p, size: s }) =>
        old.x >= p.x &&
        old.y >= p.y &&
        old.x + 100 < p.x + s.width &&
        old.y + 48 < p.y + s.height,
    )
  ) {
    await win.setPosition(new PhysicalPosition(old.x, old.y));
  }
  await win.onMoved(({ payload: { x, y } }) =>
    localStorage.setItem(key + ".pos", JSON.stringify({ x, y })),
  );
});
</script>
<template>
  <section
    class="sticky"
    :style="{ background: colors[note.color], opacity: d.opacity / 100 }"
  >
    <header data-tauri-drag-region>
      <button
        title="新建便签"
        @click="
          d.index =
            d.notes.push({ body: '', color: d.notes.length % colors.length }) -
            1
        "
      >
        ＋
      </button>
      <b data-tauri-drag-region>{{
        fold && note.body
          ? note.body.split("\n")[0]
          : "便签 " + (d.index + 1) + " / " + d.notes.length
      }}</b>
      <button :class="{ active: d.pinned }" @click="pin">置顶</button>
      <button @click="collapse">{{ fold ? "展开" : "收起" }}</button><button
        title="关闭并保留"
        @click="win.close()"
      >
        ×
      </button>
    </header>
    <template v-if="!fold">
      <small v-if="error">{{ error }}</small>
      <textarea
        v-model="note.body"
        autofocus
        placeholder="记下想法…"
        spellcheck="false"
      />
      <small v-if="timer.duration || timer.done">{{
        timer.done || timeText
      }}</small>
      <footer>
        <button title="上一张" :disabled="!d.index" @click="d.index--">‹</button
        ><button
          title="下一张"
          :disabled="d.index === d.notes.length - 1"
          @click="d.index++"
        >
          ›
        </button>
        <button
          title="换颜色"
          @click="note.color = (note.color + 1) % colors.length"
        >
          ◉
        </button>
        <input
          v-model.number="d.opacity"
          type="range"
          min="40"
          max="100"
          title="透明度"
        />
        <button @click="exportNote">另存</button
        ><button @click="remove">删除</button>
      </footer>
    </template>
  </section>
</template>
<style scoped>
.sticky {
  display: flex;
  flex-direction: column;
  height: 100vh;
  color: #393526;
  font: 13px var(--f-ui);
}
header,
footer {
  display: flex;
  align-items: center;
  padding: 6px;
  gap: 2px;
  background: #00000006;
  user-select: none;
}
header {
  min-height: 46px;
}
b {
  flex: 1;
  text-overflow: ellipsis;
  white-space: nowrap;
  overflow: hidden;
  padding: 5px 0;
  cursor: move;
}
button {
  border: none;
  background: none;
  border-radius: 5px;
  cursor: pointer;
  padding: 5px 7px;
  white-space: nowrap;
}
button:hover,
.active {
  background: #0001;
}
button:disabled {
  opacity: 0.35;
}
textarea {
  flex: 1;
  min-height: 0;
  resize: none;
  outline: none;
  border: none;
  background: transparent;
  color: inherit;
  font: 16px/1.7 var(--f-body);
  padding: 10px 16px;
}
input {
  min-width: 30px;
  flex: 1;
  accent-color: #696345;
}
small {
  padding: 2px 12px;
}
</style>
