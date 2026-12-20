<script setup lang="ts">
import { convertFileSrc } from "@tauri-apps/api/core";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { readPreviewFile } from "../lib/api";
import { wheelZoomFactor } from "../editor/imageLightbox";
import { imageCanvas, imageGrabKey, imageLivePaint, imageMemory, imageSpaceReserved, imageStatus, fitImageScale, pannedImageLayout, saveImageMemory, zoomedImageLayout } from "../lib/imageFile";
import { useUiStore } from "../stores/ui";
import { useVaultStore } from "../stores/vault";

const props = defineProps<{ path: string }>();
const vault = useVaultStore();
const ui = useUiStore();
const frame = ref<HTMLElement | null>(null);
const canvas = ref<HTMLElement | null>(null);
const photo = ref<HTMLImageElement | null>(null);
const natural = ref({ w: 0, h: 0 });
const error = ref("");
const viewW = ref(0);
const viewH = ref(0);
const remembered = imageMemory(props.path);
const manual = ref(remembered?.manual ?? false);
const scale = ref(remembered?.scale ?? 1);
/** 按住空格时为手型；再按住左键才是抓紧。松开空格就结束，不是开关。 */
const grabOn = ref(false);
const grabbing = ref(false);
/** 手势进行中不写进响应式布局。滚动先冻在容器上，画面用 transform 跟上。 */
let live = false;
let manualLive = manual.value;
let liveScale = scale.value;
let scrollL = remembered?.scrollLeft ?? 0;
let scrollT = remembered?.scrollTop ?? 0;
let shiftX = 0;
let shiftY = 0;
let holdL = 0;
let holdT = 0;
let gestureW = 0;
let gestureH = 0;
let originX = 0;
let originY = 0;
let originLeft = 0;
let originTop = 0;
let panDx = 0;
let panDy = 0;
let panPointer = -1;
let alive = true;
let paintFrame = 0;
let paintGen = 0;
let wantStatus = false;
let settleTimer = 0;
let lastPct = Number.NaN;
const ZOOM_SETTLE_MS = 100;

const svg = /\.svg$/i.test(props.path);
const src = ref(svg ? "" : convertFileSrc(vault.absolutePath(props.path)));
const controller = svg ? new AbortController() : null;
const shownScale = computed(() => {
  if (manual.value) return scale.value;
  if (!natural.value.w || !viewW.value || !viewH.value) return 1;
  return fitImageScale(viewW.value, viewH.value, natural.value.w, natural.value.h);
});
const layout = computed(() => imageCanvas(viewW.value || 1, viewH.value || 1, natural.value.w || 1, natural.value.h || 1, shownScale.value));
const imgStyle = computed(() => {
  if (!natural.value.w) return {};
  return { width: `${natural.value.w}px`, height: `${natural.value.h}px` };
});

function writeStatus(next: number, force: boolean) {
  if (!natural.value.w) {
    if (imageStatus.value?.path === props.path) imageStatus.value = null;
    lastPct = Number.NaN;
    return;
  }
  const pct = Math.round(next * 100);
  if (!force && pct === lastPct && imageStatus.value?.path === props.path) return;
  lastPct = pct;
  imageStatus.value = { path: props.path, w: natural.value.w, h: natural.value.h, scale: next };
}

function remember() {
  const el = frame.value;
  saveImageMemory(props.path, {
    manual: manualLive,
    scale: live ? liveScale : shownScale.value,
    scrollLeft: live || !el ? scrollL : el.scrollLeft,
    scrollTop: live || !el ? scrollT : el.scrollTop,
  });
}

function space() {
  if (live && gestureW > 0 && gestureH > 0) return { w: gestureW, h: gestureH };
  const el = frame.value;
  return { w: viewW.value || el?.clientWidth || 1, h: viewH.value || el?.clientHeight || 1 };
}

function paint(commitChrome: boolean) {
  const img = photo.value;
  if (!img || !natural.value.w) return;
  const box = space();
  const k = live ? liveScale : shownScale.value;
  const p = imageLivePaint(
    box.w,
    box.h,
    natural.value.w,
    natural.value.h,
    k,
    scrollL,
    scrollT,
    shiftX,
    shiftY,
    live ? holdL : scrollL,
    live ? holdT : scrollT,
  );
  if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || !(p.k > 0)) return;
  img.style.transform = `translate(${p.x}px, ${p.y}px) scale(${p.k})`;
  if (commitChrome) img.style.outlineWidth = `${1 / p.k}px`;
  img.classList.add("is-placed");
}

function syncCanvas() {
  const box = canvas.value;
  if (!box || !natural.value.w) return;
  const laid = imageCanvas(viewW.value || 1, viewH.value || 1, natural.value.w, natural.value.h, shownScale.value);
  box.style.width = `${laid.canvasW}px`;
  box.style.height = `${laid.canvasH}px`;
}

function cancelPaint() {
  paintGen += 1;
  if (paintFrame) cancelAnimationFrame(paintFrame);
  paintFrame = 0;
  wantStatus = false;
}

/** 同一帧里的多次移动或滚轮只画一次，也不每次都刷状态栏。 */
function schedulePaint(status: boolean) {
  if (status) wantStatus = true;
  if (paintFrame) return;
  const gen = paintGen;
  paintFrame = requestAnimationFrame(() => {
    paintFrame = 0;
    if (!alive || gen !== paintGen) return;
    paint(false);
    if (!wantStatus) return;
    wantStatus = false;
    writeStatus(live ? liveScale : shownScale.value, false);
  });
}

function cancelSettle() {
  if (settleTimer) clearTimeout(settleTimer);
  settleTimer = 0;
}

function scheduleSettle() {
  cancelSettle();
  settleTimer = window.setTimeout(() => {
    settleTimer = 0;
    settle();
  }, ZOOM_SETTLE_MS);
}

function readView() {
  const el = frame.value;
  if (!el) return;
  if (viewW.value !== el.clientWidth) viewW.value = el.clientWidth;
  if (viewH.value !== el.clientHeight) viewH.value = el.clientHeight;
}

/** 手势结束才把缩放、滚动写进布局和记忆，避免每格滚轮都重排。 */
function settle() {
  cancelSettle();
  if (!live || grabbing.value) return;
  cancelPaint();
  const el = frame.value;
  const scaleNow = liveScale;
  const manualNow = manualLive;
  const sl = scrollL;
  const st = scrollT;
  live = false;
  manual.value = manualNow;
  if (manualNow) scale.value = scaleNow;
  if (el) readView();
  syncCanvas();
  if (el) {
    el.scrollLeft = sl;
    el.scrollTop = st;
    scrollL = el.scrollLeft;
    scrollT = el.scrollTop;
  }
  paint(true);
  remember();
  writeStatus(shownScale.value, true);
  void nextTick(() => {
    if (!alive || live) return;
    const node = frame.value;
    if (!node) return;
    node.scrollLeft = scrollL;
    node.scrollTop = scrollT;
    remember();
  });
}

function beginLive() {
  const el = frame.value;
  if (!el || live) return;
  live = true;
  holdL = el.scrollLeft;
  holdT = el.scrollTop;
  scrollL = holdL;
  scrollT = holdT;
  shiftX = 0;
  shiftY = 0;
  liveScale = shownScale.value;
  gestureW = el.clientWidth || viewW.value || 1;
  gestureH = el.clientHeight || viewH.value || 1;
}

function measure() {
  const el = frame.value;
  if (!el || live) return;
  readView();
}

function onLoad(e: Event) {
  const img = e.target as HTMLImageElement;
  if (!img.naturalWidth || !img.naturalHeight) {
    error.value = "无法读取这张图片的尺寸";
    natural.value = { w: 0, h: 0 };
    writeStatus(1, true);
    return;
  }
  error.value = "";
  natural.value = { w: img.naturalWidth, h: img.naturalHeight };
  void nextTick(() => {
    if (!alive) return;
    const saved = imageMemory(props.path);
    const el = frame.value;
    if (saved && el && (saved.manual || saved.scrollLeft !== 0 || saved.scrollTop !== 0)) {
      scrollL = saved.scrollLeft;
      scrollT = saved.scrollTop;
      if (!live) {
        el.scrollLeft = saved.scrollLeft;
        el.scrollTop = saved.scrollTop;
      }
    }
    if (!live) paint(true);
    writeStatus(live ? liveScale : shownScale.value, true);
  });
}

function onError() {
  cancelPaint();
  cancelSettle();
  live = false;
  error.value = "打不开这张图片";
  natural.value = { w: 0, h: 0 };
  writeStatus(1, true);
}

function resetFit() {
  cancelPaint();
  cancelSettle();
  live = false;
  manualLive = false;
  manual.value = false;
  shiftX = 0;
  shiftY = 0;
  scrollL = 0;
  scrollT = 0;
  readView();
  syncCanvas();
  const el = frame.value;
  if (el) {
    el.scrollLeft = 0;
    el.scrollTop = 0;
  }
  paint(true);
  remember();
  writeStatus(shownScale.value, true);
}

function onDoubleClick(e: MouseEvent) {
  if (grabOn.value || grabbing.value) {
    e.preventDefault();
    return;
  }
  resetFit();
}

function onWheel(e: WheelEvent) {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) {
    if (live && !grabbing.value) settle();
    return;
  }
  e.preventDefault();
  e.stopPropagation();
  const el = frame.value;
  if (!el || !natural.value.w) return;
  if (!live) beginLive();
  const box = space();
  const rect = el.getBoundingClientRect();
  const next = zoomedImageLayout(
    box.w,
    box.h,
    natural.value.w,
    natural.value.h,
    liveScale,
    scrollL,
    scrollT,
    e.clientX - rect.left,
    e.clientY - rect.top,
    liveScale * wheelZoomFactor(e.deltaY, e.deltaMode),
  );
  manualLive = true;
  liveScale = next.scale;
  scrollL = next.scrollLeft;
  scrollT = next.scrollTop;
  if (!grabbing.value) {
    shiftX = 0;
    shiftY = 0;
    scheduleSettle();
  }
  schedulePaint(true);
}

/** 组合键、正在打字、快捷键已处理，或图片没在看，都不抢空格。 */
function spacePassed(e: KeyboardEvent): boolean {
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.isComposing || e.defaultPrevented || ui.recording) return true;
  if (imageSpaceReserved(e.target)) return true;
  const el = frame.value;
  return !el || !el.isConnected || el.getClientRects().length === 0 || !natural.value.w;
}

function takeSpace(e: KeyboardEvent) {
  e.preventDefault();
  e.stopPropagation();
}

function applyPan(release: boolean) {
  const el = frame.value;
  if (!el || !natural.value.w) {
    shiftX = 0;
    shiftY = 0;
    return;
  }
  const w = live ? gestureW : el.clientWidth;
  const h = live ? gestureH : el.clientHeight;
  const next = pannedImageLayout(w || 1, h || 1, natural.value.w, natural.value.h, live ? liveScale : shownScale.value, originLeft, originTop, panDx, panDy, release);
  shiftX = next.shiftX;
  shiftY = next.shiftY;
  scrollL = next.scrollLeft;
  scrollT = next.scrollTop;
}

function releaseCapture() {
  const el = frame.value;
  const id = panPointer;
  panPointer = -1;
  if (!el || id < 0) return;
  try {
    if (el.hasPointerCapture(id)) el.releasePointerCapture(id);
  } catch {
    // 指针已经松开
  }
}

function detachPointer() {
  window.removeEventListener("pointermove", onPointerMove, true);
  window.removeEventListener("pointerup", onPointerUp, true);
  window.removeEventListener("pointercancel", onPointerUp, true);
  releaseCapture();
  if (document.body.style.cursor === "grabbing") document.body.style.cursor = "";
}

function armGrab() {
  if (grabOn.value) return;
  grabOn.value = true;
  window.addEventListener("blur", onGrabBlur);
}

function disarmGrab() {
  window.removeEventListener("blur", onGrabBlur);
  const was = grabbing.value;
  grabbing.value = false;
  grabOn.value = false;
  detachPointer();
  if (was) applyPan(true);
  else if (shiftX || shiftY) {
    shiftX = 0;
    shiftY = 0;
  }
  panDx = 0;
  panDy = 0;
  if (was) settle();
}

function onGrabBlur() {
  if (grabOn.value) disarmGrab();
}

function onGrabKeyDown(e: KeyboardEvent) {
  if (e.key !== " " && e.key !== "Spacebar") return;
  const act = imageGrabKey({
    key: e.key,
    phase: e.repeat ? "repeat" : "down",
    pass: spacePassed(e),
    armed: grabOn.value,
  });
  if (act === "ignore") return;
  takeSpace(e);
  if (act === "arm") armGrab();
}

function onGrabKeyUp(e: KeyboardEvent) {
  if (e.key !== " " && e.key !== "Spacebar") return;
  const act = imageGrabKey({
    key: e.key,
    phase: "up",
    pass: false,
    armed: grabOn.value,
  });
  if (act !== "disarm") return;
  if (!spacePassed(e)) takeSpace(e);
  disarmGrab();
}

function onPointerDown(e: PointerEvent) {
  if (!grabOn.value || grabbing.value || e.button !== 0) return;
  const el = frame.value;
  if (!el || !natural.value.w) return;
  const rect = el.getBoundingClientRect();
  if (e.clientX >= rect.left + el.clientWidth || e.clientY >= rect.top + el.clientHeight) return;
  e.preventDefault();
  if (live) settle();
  beginLive();
  originX = e.clientX;
  originY = e.clientY;
  originLeft = scrollL;
  originTop = scrollT;
  panDx = 0;
  panDy = 0;
  panPointer = e.pointerId;
  grabbing.value = true;
  document.body.style.cursor = "grabbing";
  try {
    el.setPointerCapture(e.pointerId);
  } catch {
    // 没有指针捕获时仍听 window 上的移动
  }
  window.addEventListener("pointermove", onPointerMove, true);
  window.addEventListener("pointerup", onPointerUp, true);
  window.addEventListener("pointercancel", onPointerUp, true);
}

function onPointerMove(e: PointerEvent) {
  if (!grabbing.value) return;
  e.preventDefault();
  panDx = e.clientX - originX;
  panDy = e.clientY - originY;
  applyPan(false);
  schedulePaint(false);
}

function onPointerUp(e: PointerEvent) {
  if (!grabbing.value) return;
  if (e.type === "pointerup" && e.button !== 0) return;
  panDx = e.clientX - originX;
  panDy = e.clientY - originY;
  grabbing.value = false;
  detachPointer();
  applyPan(true);
  settle();
  panDx = 0;
  panDy = 0;
}

function onScroll() {
  if (live) return;
  const el = frame.value;
  if (!el) return;
  scrollL = el.scrollLeft;
  scrollT = el.scrollTop;
}

let observer: ResizeObserver | null = null;
onMounted(() => {
  if (controller) {
    void readPreviewFile(vault.absolutePath(props.path), controller.signal)
      .then((blob) => {
        if (alive) src.value = URL.createObjectURL(blob);
      })
      .catch(() => {
        if (alive) onError();
      });
  }
  measure();
  frame.value?.addEventListener("wheel", onWheel, { passive: false });
  frame.value?.addEventListener("scroll", onScroll, { passive: true });
  observer = new ResizeObserver(() => {
    measure();
    if (!manual.value && !live) writeStatus(shownScale.value, false);
  });
  if (frame.value) observer.observe(frame.value);
  window.addEventListener("keydown", onGrabKeyDown, true);
  window.addEventListener("keyup", onGrabKeyUp, true);
});
onBeforeUnmount(() => {
  alive = false;
  controller?.abort();
  if (svg && src.value) URL.revokeObjectURL(src.value);
  disarmGrab();
  cancelSettle();
  cancelPaint();
  remember();
  frame.value?.removeEventListener("wheel", onWheel);
  frame.value?.removeEventListener("scroll", onScroll);
  observer?.disconnect();
  window.removeEventListener("keydown", onGrabKeyDown, true);
  window.removeEventListener("keyup", onGrabKeyUp, true);
  if (imageStatus.value?.path === props.path) imageStatus.value = null;
});

watch(layout, () => {
  if (!live) paint(true);
}, { flush: "post" });
</script>

<template>
  <div ref="frame" class="image-view" :class="{ 'is-error': error, 'is-grab': grabOn, 'is-grabbing': grabbing }" @pointerdown="onPointerDown">
    <p v-if="error" class="image-error">{{ error }}</p>
    <div v-else ref="canvas" class="image-canvas" :style="{ width: layout.canvasW + 'px', height: layout.canvasH + 'px' }">
      <img
        v-if="src"
        ref="photo"
        :src="src"
        alt=""
        draggable="false"
        :style="imgStyle"
        @load="onLoad"
        @error="onError"
        @dblclick.stop="onDoubleClick"
      />
    </div>
  </div>
</template>
