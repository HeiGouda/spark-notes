<script setup lang="ts">
import { ref, computed, onMounted, toRaw } from "vue";
import { get, set } from "idb-keyval";
import { ask, save } from "@tauri-apps/plugin-dialog";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api } from "../lib/api";
import { timeText, timer, confirmTimerExit } from "./clock";
type Point = { x: number; y: number };
type Shape = Point & {
  kind: string;
  color: string;
  size: number;
  w: number;
  h: number;
  path: string;
  text: string;
};
const tools = [
  "选择",
  "画笔",
  "荧光笔",
  "橡皮",
  "直线",
  "箭头",
  "矩形",
  "椭圆",
  "文字",
  "便签",
  "移动",
];
const tool = ref("画笔"),
  color = ref("#29334a"),
  size = ref(3),
  background = ref("点阵");
const svg = ref<SVGSVGElement>(),
  input = ref<HTMLInputElement>(),
  editBox = ref<HTMLDialogElement>();
const zoom = ref(1),
  pan = ref({ x: 0, y: 0 }),
  shapes = ref<Shape[]>([]),
  selected = ref(-1);
const message = ref("正在读取…"),
  ready = ref(false),
  draft = ref("");
const active = computed(() => shapes.value[selected.value]);
const undo = ref<Shape[][]>([]),
  redo = ref<Shape[][]>([]);
const key = "spark.board.v1";
let pending = Promise.resolve(),
  failed = false;
function persist() {
  if (!ready.value) return;
  const snapshot = {
    items: shapes.value.map((s) => ({ ...s })),
    pan: { ...pan.value },
    zoom: zoom.value,
    bg: background.value,
  };
  message.value = "保存中…";
  pending = pending
    .then(() => set(key, snapshot))
    .then(() => {
      failed = false;
      message.value = "已保存在本机";
    })
    .catch(() => {
      failed = true;
      message.value = "保存失败，请导出备份";
    });
}
onMounted(async () => {
  try {
    const old = await get(key);
    if (old) {
      shapes.value = old.items;
      pan.value = old.pan;
      zoom.value = old.zoom;
      background.value = old.bg;
    }
    ready.value = true;
    message.value = "已保存在本机";
  } catch {
    message.value = "读取失败，请重新打开白板";
  }
  await getCurrentWindow().onCloseRequested(async (e) => {
    if (drag) finish();
    if (ready.value) persist();
    await pending;
    if (
      (failed && !(await ask("白板未保存，仍要关闭吗？"))) ||
      !(await confirmTimerExit())
    )
      e.preventDefault();
  });
});
function snapshot() {
  return shapes.value.map((s) => ({ ...toRaw(s) }));
}
function record() {
  undo.value.push(snapshot());
  if (undo.value.length > 40) undo.value.shift();
  redo.value = [];
}
function history(back: boolean) {
  const prev = (back ? undo : redo).value.pop();
  if (!prev) return;
  (back ? redo : undo).value.push(snapshot());
  shapes.value = prev;
  selected.value = -1;
  persist();
}
function point(e: MouseEvent) {
  const rect = svg.value!.getBoundingClientRect();
  return {
    x: Math.round((e.clientX - rect.left - pan.value.x) / zoom.value),
    y: Math.round((e.clientY - rect.top - pan.value.y) / zoom.value),
  };
}
function scale(factor: number, x = 0, y = 0) {
  const z = Math.max(0.15, Math.min(6, zoom.value * factor));
  const k = z / zoom.value;
  pan.value = { x: x - (x - pan.value.x) * k, y: y - (y - pan.value.y) * k };
  zoom.value = z;
}
function wheel(e: WheelEvent) {
  const rect = svg.value!.getBoundingClientRect();
  scale(
    e.deltaY < 0 ? 1.12 : 1 / 1.12,
    e.clientX - rect.left,
    e.clientY - rect.top,
  );
}
function make(p: Point, kind: string): Shape {
  return {
    ...p,
    kind,
    size: size.value,
    color: color.value,
    w: 0,
    h: 0,
    path: "M0 0 l.01 .01",
    text: "",
  };
}
let drag: { kind: string; from: Point; origin: Point; id: number } | null =
  null;
let editing: Shape | null = null;
function textDialog(s: Shape) {
  editing = s;
  draft.value = s.text;
  editBox.value?.showModal();
}
function applyText() {
  if (!editing || !draft.value.trim()) return;
  record();
  if (!shapes.value.includes(editing)) shapes.value.push(editing);
  editing.text = draft.value;
  editing.w =
    Math.max(100, ...draft.value.split("\n").map((x) => x.length * 20)) + 24;
  editing.h = draft.value.split("\n").length * 26 + 18;
  editBox.value?.close();
  persist();
}
function indexOf(e: PointerEvent) {
  return Number(
    document
      .elementFromPoint(e.clientX, e.clientY)
      ?.closest("[data-index]")
      ?.getAttribute("data-index") ?? -1,
  );
}
function start(e: PointerEvent) {
  if (!ready.value || drag || e.button > 1) return;
  const kind = e.button === 1 ? "移动" : tool.value;
  const p = point(e);
  const idx = indexOf(e);
  selected.value = -1;
  if (kind === "文字" || kind === "便签") {
    textDialog(make(p, kind));
    return;
  }
  if (kind === "选择" && idx < 0) return;
  svg.value!.setPointerCapture(e.pointerId);
  if (kind !== "移动") record();
  if (kind === "选择") selected.value = idx;
  else if (kind === "橡皮") {
    if (idx >= 0) shapes.value.splice(idx, 1);
  } else if (kind !== "移动") {
    shapes.value.push(make(p, kind));
    selected.value = shapes.value.length - 1;
  }
  drag = {
    kind,
    from: kind === "移动" ? { x: e.clientX, y: e.clientY } : p,
    origin: { ...(active.value ?? pan.value) },
    id: e.pointerId,
  };
}
function move(e: PointerEvent) {
  if (!drag || drag.id !== e.pointerId) return;
  const { kind, from, origin } = drag;
  if (kind === "移动") {
    pan.value = {
      x: origin.x + e.clientX - from.x,
      y: origin.y + e.clientY - from.y,
    };
    return;
  }
  if (kind === "橡皮") {
    const i = indexOf(e);
    if (i >= 0) shapes.value.splice(i, 1);
    return;
  }
  const p = point(e),
    dx = p.x - from.x,
    dy = p.y - from.y,
    s = active.value;
  if (kind === "选择") {
    s.x = origin.x + dx;
    s.y = origin.y + dy;
  } else if (kind === "画笔" || kind === "荧光笔")
    s.path += " L" + dx + " " + dy;
  else {
    s.w = dx;
    s.h = dy;
  }
}
function finish() {
  if (!drag) return;
  if (drag.kind !== "选择") selected.value = -1;
  drag = null;
  persist();
}
function remove() {
  if (!active.value) return;
  record();
  shapes.value.splice(selected.value, 1);
  selected.value = -1;
  persist();
}
async function clear() {
  if (await ask("清空白板？本次打开期间可以撤销。")) {
    record();
    shapes.value = [];
    selected.value = -1;
    persist();
  }
}
async function addImage(file?: File) {
  if (!ready.value || !file || !/^image\/(png|jpeg|webp|gif)$/.test(file.type))
    return;
  const reader = new FileReader();
  reader.onload = async () => {
    const img = new Image();
    img.src = String(reader.result);
    try {
      await img.decode();
    } catch {
      message.value = "图片读取失败";
      return;
    }
    const w = Math.min(500, img.width);
    record();
    shapes.value.push({
      ...make(
        {
          x: (40 - pan.value.x) / zoom.value,
          y: (40 - pan.value.y) / zoom.value,
        },
        "图片",
      ),
      w,
      h: (w * img.height) / img.width,
      text: img.src,
    });
    tool.value = "选择";
    persist();
  };
  reader.readAsDataURL(file);
}
async function output(format: string) {
  try {
    const el = svg.value!.cloneNode(true) as SVGSVGElement;
    el.querySelectorAll(".picked").forEach((n) => n.removeAttribute("style"));
    el.setAttribute("width", String(svg.value!.clientWidth));
    el.setAttribute("height", String(svg.value!.clientHeight));
    const source = new XMLSerializer().serializeToString(el);
    const dest =
      format === "复制"
        ? ""
        : await save({
            defaultPath: "白板." + format,
            filters: [{ name: format, extensions: [format] }],
          });
    if (format !== "复制" && !dest) return;
    if (format === "svg") {
      await api.writeTextFile(dest!, source);
      return;
    }
    const img = new Image();
    img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(source);
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = img.width * 2;
    canvas.height = img.height * 2;
    canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob>((ok, no) =>
      canvas.toBlob((b) => (b ? ok(b) : no())),
    );
    if (dest)
      await api.writeBinaryFile(dest, new Uint8Array(await blob.arrayBuffer()));
    else
      await navigator.clipboard.write([
        new ClipboardItem({ "image/png": blob }),
      ]);
    message.value = dest ? "已导出" : "已复制当前画面";
  } catch (e) {
    message.value = "导出失败 " + String(e);
  }
}
</script>
<template>
  <section
    class="spark-tool board"
    tabindex="0"
    @paste="!editBox?.open && addImage($event.clipboardData?.files[0])"
    @keydown="
      (e) => {
        if (editBox?.open || drag) return;
        if (e.key === 'Delete') remove();
        if ((e.ctrlKey || e.metaKey) && e.key === 'z') history(!e.shiftKey);
      }
    "
  >
    <div class="tool-row">
      <button
        v-for="name in tools"
        :key="name"
        :class="{ chosen: tool === name }"
        @click="
          tool = name;
          selected = -1;
        "
      >
        {{ name }}
      </button>
      <input type="color" title="颜色" v-model="color" /><input
        type="range"
        min="1"
        max="16"
        title="粗细"
        v-model.number="size"
      />
      <button @click="input?.click()">图片</button
      ><input
        hidden
        ref="input"
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        @change="
          addImage(input?.files?.[0]);
          if (input) input.value = '';
        "
      />
      <button :disabled="!undo.length" @click="history(true)">撤销</button
      ><button :disabled="!redo.length" @click="history(false)">重做</button>
      <button v-if="active && tool === '选择'" @click="remove">删除</button>
    </div>
    <svg
      ref="svg"
      class="surface"
      :style="{
        cursor:
          tool === '移动' ? 'grab' : tool === '选择' ? 'default' : 'crosshair',
      }"
      @wheel.prevent="wheel"
      @pointerdown="start"
      @pointermove="move"
      @lostpointercapture="finish"
      @dblclick="
        active && ['文字', '便签'].includes(active.kind) && textDialog(active)
      "
      @dragover.prevent
      @drop.prevent="addImage($event.dataTransfer?.files[0])"
    >
      <defs>
        <pattern
          id="grid"
          :width="24 * zoom"
          :height="24 * zoom"
          :x="pan.x"
          :y="pan.y"
          patternUnits="userSpaceOnUse"
        >
          <circle
            v-if="background === '点阵'"
            cx="2"
            cy="2"
            r="1"
            fill="#cdd1d8"
          />
          <path
            v-else-if="background !== '空白'"
            :d="
              'M0 0 h' +
              24 * zoom +
              (background === '网格' ? ' M0 0 v' + 24 * zoom : '')
            "
            stroke="#d1d8df"
            stroke-width="1.5"
          />
        </pattern>
      </defs>
      <rect width="100%" height="100%" fill="#fff" />
      <rect width="100%" height="100%" fill="url(#grid)" />
      <g
        :transform="
          'translate(' + pan.x + ' ' + pan.y + ') scale(' + zoom + ')'
        "
      >
        <g
          v-for="(s, i) in shapes"
          :key="i"
          :data-index="i"
          :transform="'translate(' + s.x + ' ' + s.y + ')'"
          :class="{ picked: selected === i && tool === '选择' }"
          :stroke="s.color"
          :stroke-width="s.size"
          fill="none"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <image
            v-if="s.kind === '图片'"
            :href="s.text"
            :width="s.w"
            :height="s.h"
          />
          <rect
            v-else-if="s.kind === '矩形'"
            :x="Math.min(0, s.w)"
            :y="Math.min(0, s.h)"
            :width="Math.abs(s.w)"
            :height="Math.abs(s.h)"
          />
          <ellipse
            v-else-if="s.kind === '椭圆'"
            :cx="s.w / 2"
            :cy="s.h / 2"
            :rx="Math.abs(s.w / 2)"
            :ry="Math.abs(s.h / 2)"
          />
          <g v-else-if="s.kind === '文字' || s.kind === '便签'" stroke="none">
            <rect
              :width="s.w"
              :height="s.h"
              rx="5"
              :fill="s.kind === '便签' ? '#fff0a9' : 'transparent'"
            />
            <text
              v-for="(line, j) in s.text.split('\n')"
              :key="j"
              x="12"
              :y="28 + 26 * j"
              :fill="s.color"
              font-size="18"
              font-family="sans-serif"
              xml:space="preserve"
            >
              {{ line }}
            </text>
          </g>
          <g v-else-if="s.kind === '箭头' || s.kind === '直线'">
            <line :x2="s.w" :y2="s.h" />
            <path
              v-if="s.kind === '箭头'"
              d="M-13 -7 L0 0 L-13 7"
              :transform="
                'translate(' +
                s.w +
                ' ' +
                s.h +
                ') rotate(' +
                (Math.atan2(s.h, s.w) * 180) / Math.PI +
                ')'
              "
            />
          </g>
          <path
            v-else
            :d="s.path"
            :stroke-width="s.kind === '荧光笔' ? s.size * 5 : s.size"
            :opacity="s.kind === '荧光笔' ? 0.3 : 1"
          />
        </g>
      </g>
    </svg>
    <div class="tool-row">
      <select v-model="background" @change="persist">
        <option v-for="b in ['点阵', '网格', '横线', '空白']" :key="b">
          {{ b }}
        </option>
      </select>
      <button @click="scale(0.8)">−</button
      ><button
        title="返回原点"
        @click="
          pan = { x: 0, y: 0 };
          zoom = 1;
        "
      >
        {{ Math.round(zoom * 100) }}%</button
      ><button @click="scale(1.25)">＋</button>
      <small>{{ message }}</small>
      <small v-if="timer.done || timer.duration">{{
        timer.done || timeText
      }}</small>
      <span style="flex: 1" />
      <button @click="clear">清空</button
      ><button title="复制当前视野" @click="output('复制')">复制画面</button>
      <button
        v-for="f in ['png', 'svg']"
        :key="f"
        title="导出当前视野"
        @click="output(f)"
      >
        {{ f.toUpperCase() }}
      </button>
    </div>
    <dialog ref="editBox" class="spark-tool compact">
      <div class="tool-stack">
        <textarea
          v-model="draft"
          rows="5"
          placeholder="输入文字"
          autofocus
        /><button class="chosen" @click="applyText">确定</button
        ><button @click="editBox?.close()">取消</button>
      </div>
    </dialog>
  </section>
</template>
<style scoped>
.board {
  height: 100vh;
  display: flex;
  flex-direction: column;
  outline: none;
}
.tool-row {
  padding: 9px 12px;
  user-select: none;
}
.surface {
  flex: 1;
  width: 100%;
  min-height: 0;
  touch-action: none;
  user-select: none;
  border-block: 1px solid var(--line);
}
input[type="color"] {
  padding: 2px;
  width: 32px;
  height: 31px;
}
input[type="range"] {
  width: 75px;
  accent-color: var(--ink);
  padding: 0;
}
.picked {
  filter: drop-shadow(0 0 3px #2783ed);
}
</style>
