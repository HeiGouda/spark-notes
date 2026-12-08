<script setup lang="ts">
import { convertFileSrc } from "@tauri-apps/api/core";
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { baseName } from "../../lib/api";
import { IMAGE_ZOOM_MAX, fitImageScale } from "../../lib/imageFile";
import { zoomAt } from "../../editor/imageLightbox";
import Icon from "../Icon.vue";
import { back } from "../nav";
import { useMobile } from "../store";

const props = defineProps<{ path: string }>();
const store = useMobile();
const stage = ref<HTMLElement | null>(null);
const photo = ref<HTMLImageElement | null>(null);
const error = ref("");
const natural = ref({ w: 0, h: 0 });
const fit = ref(1);
const live = { k: 1, x: 0, y: 0 };
let raf = 0;

onMounted(() => {
  void store.rememberOpen(props.path);
  stage.value?.addEventListener("touchmove", onMove, { passive: false });
});
onBeforeUnmount(() => {
  stage.value?.removeEventListener("touchmove", onMove);
  if (raf) cancelAnimationFrame(raf);
  raf = 0;
});

const name = computed(() => baseName(props.path));
const src = computed(() => {
  const root = store.root;
  if (!root) return "";
  const sep = root.includes("\\") ? "\\" : "/";
  return convertFileSrc(`${root.replace(/[\\/]+$/, "")}${sep}${props.path.split("/").join(sep)}`);
});

function center(k: number) {
  const el = stage.value;
  if (!el || !natural.value.w) return { x: 0, y: 0 };
  return {
    x: (el.clientWidth - natural.value.w * k) / 2,
    y: (el.clientHeight - natural.value.h * k) / 2,
  };
}

function paint() {
  const img = photo.value;
  if (!img || !natural.value.w) return;
  img.style.transform = `translate(${live.x}px, ${live.y}px) scale(${live.k})`;
}

function schedule() {
  if (raf) return;
  raf = requestAnimationFrame(() => {
    raf = 0;
    paint();
  });
}

function onLoad(e: Event) {
  const img = e.target as HTMLImageElement;
  if (!img.naturalWidth || !img.naturalHeight) {
    error.value = "无法读取这张图片的尺寸";
    return;
  }
  natural.value = { w: img.naturalWidth, h: img.naturalHeight };
  const el = stage.value;
  const k = el ? fitImageScale(el.clientWidth, el.clientHeight, img.naturalWidth, img.naturalHeight) : 1;
  fit.value = k;
  const c = center(k);
  live.k = k;
  live.x = c.x;
  live.y = c.y;
  paint();
}

const imgStyle = computed(() => {
  if (!natural.value.w) return { visibility: "hidden" as const };
  return {
    width: `${natural.value.w}px`,
    height: `${natural.value.h}px`,
  };
});

interface Gesture {
  k: number;
  x: number;
  y: number;
  dist: number;
  mx: number;
  my: number;
}

let g: Gesture | null = null;
const dist = (t: TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);

function point(t: Touch) {
  const rect = stage.value?.getBoundingClientRect();
  return { x: t.clientX - (rect?.left ?? 0), y: t.clientY - (rect?.top ?? 0) };
}

function onStart(e: TouchEvent) {
  if (!e.touches.length) return;
  const a = point(e.touches[0]);
  const b = e.touches.length > 1 ? point(e.touches[1]) : a;
  g = {
    k: live.k,
    x: live.x,
    y: live.y,
    dist: e.touches.length > 1 ? dist(e.touches) : 0,
    mx: (a.x + b.x) / 2,
    my: (a.y + b.y) / 2,
  };
}

function onMove(e: TouchEvent) {
  if (!g || !e.touches.length) return;
  e.preventDefault();
  const a = point(e.touches[0]);
  const b = e.touches.length > 1 ? point(e.touches[1]) : a;
  const mx = (a.x + b.x) / 2;
  const my = (a.y + b.y) / 2;
  let moved = false;
  if (e.touches.length > 1 && g.dist) {
    const raw = (g.k * dist(e.touches)) / g.dist;
    const k = Math.min(IMAGE_ZOOM_MAX, Math.max(fit.value, raw));
    const home = center(fit.value);
    const next = zoomAt({ x: g.x, y: g.y, k: g.k }, mx, my, k, {
      min: fit.value,
      max: IMAGE_ZOOM_MAX,
      homeX: home.x,
      homeY: home.y,
    });
    live.k = next.k;
    live.x = next.x;
    live.y = next.y;
    moved = true;
  } else if (e.touches.length === 1) {
    const el = stage.value;
    const bigger = !!el && (natural.value.w * live.k > el.clientWidth + 1 || natural.value.h * live.k > el.clientHeight + 1);
    if (bigger) {
      live.x = g.x + (mx - g.mx);
      live.y = g.y + (my - g.my);
      moved = true;
    }
  }
  if (moved) schedule();
}

function onEnd(e: TouchEvent) {
  if (!g) return;
  if (e.touches.length) {
    onStart(e);
    return;
  }
  g = null;
  const el = stage.value;
  if (!el || !natural.value.w) return;
  const fits = natural.value.w * live.k <= el.clientWidth + 1 && natural.value.h * live.k <= el.clientHeight + 1;
  if (fits) {
    const c = center(live.k);
    live.x = c.x;
    live.y = c.y;
  }
  if (raf) cancelAnimationFrame(raf);
  raf = 0;
  paint();
}
</script>

<template>
  <div class="page">
    <div class="top">
      <button class="ib" @click="back()"><Icon name="back" /></button>
      <h1>{{ name }}</h1>
    </div>
    <div v-if="error" class="m-empty">{{ error }}</div>
    <div
      v-show="!error"
      ref="stage"
      class="image-page"
      @touchstart="onStart"
      @touchend="onEnd"
      @touchcancel="onEnd"
    >
      <img ref="photo" :src="src" :alt="name" draggable="false" :style="imgStyle" @load="onLoad" @error="error = '打不开这张图片'" />
    </div>
  </div>
</template>
