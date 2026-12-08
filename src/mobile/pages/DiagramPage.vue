<script setup lang="ts">
import { computed, nextTick, onMounted, reactive, ref } from "vue";
import { api } from "../../lib/api";
import { DOC_LABEL, docKind, docName } from "../../lib/doctype";
import { isDarkTheme } from "../../lib/themes";
import { flowNodeColors, mindLinkColor, mindNodeColors, schemeColors, summaryBracketColor } from "../../diagram/colors";
import { cylinderRy, fillPositions, flowGeometry, shapePath, type FlowBox } from "../../diagram/flowLayout";
import { eachMind, findMind, hasKids, parseMind, type MindDoc } from "../../diagram/mindmap";
import { joinMindImage } from "../../diagram/mindImage";
import { convertFileSrc } from "@tauri-apps/api/core";
import { foldButtonGeom, layoutMind, type MindBox } from "../../diagram/mindLayout";
import { parseFlow, type FlowDoc } from "../../diagram/flowchart";
import type { DiagramIssue } from "../../diagram/issues";
import type { NodeStyle } from "../../diagram/spark";
import Icon from "../Icon.vue";
import SheetStrip from "../SheetStrip.vue";
import ImageViewer from "../reader/ImageViewer.vue";
import { bookName, bookOf } from "../../lib/book";
import { useMobile } from "../store";
import { back, currentOverlay, open as showOverlay } from "../nav";

const props = defineProps<{ path: string }>();
const store = useMobile();
const error = ref("");
const issues = ref<DiagramIssue[] | null>(null);
const mind = ref<MindDoc | null>(null);
const flow = ref<FlowDoc | null>(null);
const host = ref<HTMLElement | null>(null);
const kind = docKind(props.path) === "flow" ? "flow" : "mind";
const title = docName(props.path);
const bookPath = bookOf(props.path);

const dark = computed(() => isDarkTheme(store.reader.theme));
/** 折叠只留在这次阅读里，不写进文件 */
const collapsed = ref(new Set<string>());
/** 用户拖动或折叠之后，不再因为图片尺寸回来而把画面拉回居中 */
let settled = false;

const mindView = computed(() => {
  const doc = mind.value;
  if (!doc) return null;
  const styles = new Map<string, NodeStyle>();
  eachMind(doc.root, (n) => n.style && styles.set(n.id, n.style));
  const c = doc.canvas;
  const layout = layoutMind(doc.root, collapsed.value, { structure: c.structure, look: c.look, line: c.line, spacing: c.spacing, styles });
  const scheme = schemeColors(c.scheme, dark.value);
  const colors = new Map<string, { fill: string; stroke: string; text: string; line: string }>();
  const link = new Map<string, string>();
  const bracket = new Map<string, string>();
  for (const b of layout.boxes.values()) {
    const nc = mindNodeColors(scheme, b.depth, b.branch, b.summary, styles.get(b.id), dark.value, b.boxed);
    colors.set(b.id, nc);
    link.set(b.id, mindLinkColor(styles.get(b.id), c.linecolor, dark.value));
    if (b.summary) {
      const style = styles.get(b.id);
      const own = style?.linecolor ? mindLinkColor(style, undefined, dark.value) : undefined;
      bracket.set(b.id, summaryBracketColor(nc, scheme.line, own));
    }
  }
  const spine = mindLinkColor(undefined, c.linecolor, dark.value);
  const images = new Map<string, string>();
  eachMind(doc.root, (n) => n.image && images.set(n.id, n.image));
  return { layout, scheme, colors, images, link, spine, bracket };
});
const missed = ref(new Set<string>());
function photoHref(id: string): string {
  const rel = mindView.value?.images.get(id);
  if (!rel || !store.root) return "";
  const path = joinMindImage(props.path, rel);
  const sep = store.root.includes("\\") ? "\\" : "/";
  return convertFileSrc(`${store.root.replace(/[\\/]+$/, "")}${sep}${path.split("/").join(sep)}`);
}
function markMiss(id: string) {
  if (missed.value.has(id)) return;
  const next = new Set(missed.value);
  next.add(id);
  missed.value = next;
}

/** 文件里的像素和实际图片不一致时，按解码结果重排。只改内存，不写回文件 */
function applyPixels(id: string, iw: number, ih: number) {
  const doc = mind.value;
  if (!doc || !iw || !ih) return;
  const node = findMind(doc, id);
  if (!node?.image || (node.iw === iw && node.ih === ih)) return;
  node.iw = iw;
  node.ih = ih;
  if (!settled) void nextTick(() => {
    if (!settled) fit();
  });
}
function onPhotoLoad(id: string, e: Event) {
  const img = e.target;
  if (!(img instanceof HTMLImageElement) || !img.naturalWidth || !img.naturalHeight) return;
  applyPixels(id, img.naturalWidth, img.naturalHeight);
}

const flowView = computed(() => {
  const doc = flow.value;
  if (!doc) return null;
  const copy: FlowDoc = { ...doc, nodes: doc.nodes.map((n) => ({ ...n })), edges: doc.edges };
  fillPositions(copy);
  const geo = flowGeometry(copy);
  const scheme = schemeColors(doc.canvas.scheme, dark.value);
  const pad = 32;
  return { doc: copy, geo, scheme, pad };
});

/** 折叠按钮会伸出节点外缘，视图四周留出这一圈，避免被裁掉 */
const MIND_EDGE = 20;
const size = computed(() => {
  if (mindView.value) {
    return {
      w: Math.max(mindView.value.layout.width + MIND_EDGE * 2, 1),
      h: Math.max(mindView.value.layout.height + MIND_EDGE * 2, 1),
    };
  }
  const f = flowView.value;
  if (!f) return { w: 1, h: 1 };
  return { w: Math.max(f.geo.width + f.pad * 2, 1), h: Math.max(f.geo.height + f.pad * 2, 1) };
});

const view = reactive({ k: 1, x: 0, y: 0 });

function fit() {
  const el = host.value;
  if (!el) return;
  const k = Math.min(1.2, (el.clientWidth - 24) / size.value.w, (el.clientHeight - 24) / size.value.h);
  view.k = Number.isFinite(k) && k > 0 ? k : 1;
  view.x = (el.clientWidth - size.value.w * view.k) / 2;
  view.y = (el.clientHeight - size.value.h * view.k) / 2;
}

onMounted(async () => {
  void store.rememberOpen(bookPath ?? props.path);
  if (!store.root) return;
  try {
    const { content } = await api.readNote(store.root, props.path);
    if (kind === "mind") {
      const parsed = parseMind(content, title);
      if (parsed.ok) mind.value = parsed.doc;
      else issues.value = parsed.issues;
    } else {
      const parsed = parseFlow(content);
      if (parsed.ok) flow.value = parsed.doc;
      else issues.value = parsed.issues;
    }
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
  requestAnimationFrame(fit);
});

function box(id: string) {
  return mindView.value?.layout.boxes.get(id);
}
function vars(id: string) {
  const c = mindView.value?.colors.get(id);
  return c ? { "--n-fill": c.fill, "--n-stroke": c.stroke, "--n-text": c.text, "--n-line": c.line } : {};
}
function bone(id: string): boolean {
  return mind.value?.canvas.structure === "fishbone" && box(id)?.depth === 1;
}
function flowVars(b: FlowBox) {
  const f = flowView.value;
  if (!f) return {};
  const c = flowNodeColors(f.scheme, b.shape === "diamond", f.doc.nodes.find((n) => n.id === b.id)?.style, dark.value);
  return { "--n-fill": c.fill, "--n-stroke": c.stroke, "--n-text": c.text };
}
const textShift = (b: FlowBox) => (b.shape === "cylinder" && !b.isText ? cylinderRy(b.h) / 2 : 0);

interface FoldMark {
  x: number;
  y: number;
  r: number;
  hit: number;
  arm: number;
  hidden: number;
  label: string;
}

/** 和桌面同一套位置：圆贴在子节点长出来的那条边外侧 */
function foldMark(b: MindBox): FoldMark | null {
  if (!b.foldable) return null;
  const g = foldButtonGeom(b.hidden);
  let x = b.x + b.w + g.out;
  let y = b.y + b.h / 2;
  if (b.dir === "down") {
    x = b.x + b.w / 2;
    y = b.y + b.h + g.out;
  } else if (b.dir === "left" || b.dir === "fish") {
    x = b.x - g.out;
  }
  return {
    x, y, r: g.r, hit: 9, arm: g.arm, hidden: b.hidden,
    label: b.hidden > 99 ? "99+" : `+${b.hidden}`,
  };
}

const folds = computed(() => {
  const layout = mindView.value?.layout;
  const out = new Map<string, FoldMark>();
  if (!layout) return out;
  for (const id of layout.order) {
    const b = layout.boxes.get(id);
    const m = b ? foldMark(b) : null;
    if (m) out.set(id, m);
  }
  return out;
});
function foldMarks(id: string): FoldMark[] {
  const m = folds.value.get(id);
  return m ? [m] : [];
}

const shownPhotos = computed(() => {
  const layout = mindView.value?.layout;
  if (!layout) return [];
  return layout.order.filter((id) => {
    const b = layout.boxes.get(id);
    return !!b?.photo && !missed.value.has(id) && !!photoHref(id);
  });
});

/** 图片盖在 SVG 上。foreignObject 在安卓 WebView 里经常是空白，笔记图片已经用这套地址能显示 */
function photoStyle(id: string) {
  const b = box(id);
  const p = b?.photo;
  const k = view.k;
  if (!b || !p) return { display: "none" };
  return {
    left: `${(b.x + p.x + MIND_EDGE) * k}px`,
    top: `${(b.y + p.y + MIND_EDGE) * k}px`,
    width: `${p.w * k}px`,
    height: `${p.h * k}px`,
  };
}

function toggleFold(id: string) {
  const doc = mind.value;
  if (!doc) return;
  const node = findMind(doc, id);
  if (!node || !hasKids(node)) return;
  settled = true;
  const next = new Set(collapsed.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  collapsed.value = next;
}

function openPhoto(id: string) {
  if (missed.value.has(id) || currentOverlay.value?.t === "image") return;
  const src = photoHref(id);
  if (!src) return;
  const text = mind.value ? findMind(mind.value, id)?.text.trim() : "";
  showOverlay({ t: "image", src, alt: text || "图片" });
}

function svgPoint(clientX: number, clientY: number): { x: number; y: number } | null {
  const svg = host.value?.querySelector(".mind-svg");
  if (!(svg instanceof SVGSVGElement)) return null;
  const ctm = svg.getScreenCTM();
  if (!ctm) return null;
  const pt = svg.createSVGPoint();
  pt.x = clientX;
  pt.y = clientY;
  const p = pt.matrixTransform(ctm.inverse());
  return { x: p.x, y: p.y };
}

function userPerPx(): number {
  const svg = host.value?.querySelector(".mind-svg");
  if (!(svg instanceof SVGSVGElement)) return 1 / Math.max(view.k, 0.2);
  const ctm = svg.getScreenCTM();
  const s = ctm ? Math.hypot(ctm.a, ctm.b) : 0;
  return s > 0 ? 1 / s : 1 / Math.max(view.k, 0.2);
}

function photoAt(x: number, y: number): string | null {
  const layout = mindView.value?.layout;
  if (!layout) return null;
  for (let i = layout.order.length - 1; i >= 0; i--) {
    const id = layout.order[i];
    const b = layout.boxes.get(id);
    const p = b?.photo;
    if (!b || !p || missed.value.has(id) || !photoHref(id)) continue;
    if (x >= b.x + p.x && x <= b.x + p.x + p.w && y >= b.y + p.y && y <= b.y + p.y + p.h) return id;
  }
  return null;
}

function foldAt(x: number, y: number): string | null {
  const reach = 22 * userPerPx();
  let best: { id: string; d: number } | null = null;
  for (const [id, m] of folds.value) {
    const d = Math.hypot(x - m.x, y - m.y);
    if (d <= Math.max(m.r + 4, reach) && (!best || d < best.d)) best = { id, d };
  }
  return best?.id ?? null;
}

function actAt(clientX: number, clientY: number) {
  if (currentOverlay.value?.t === "image") return;
  const p = svgPoint(clientX, clientY);
  if (!p) return;
  const photo = photoAt(p.x, p.y);
  if (photo) {
    openPhoto(photo);
    return;
  }
  const fold = foldAt(p.x, p.y);
  if (fold) toggleFold(fold);
}

interface Gesture {
  k: number;
  x: number;
  y: number;
  dist: number;
  mx: number;
  my: number;
  moved: boolean;
  pointers: number;
}
let g: Gesture | null = null;
let handledTap = 0;
const TAP = 8;
const dist = (t: TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
const mid = (t: TouchList) => (t.length > 1 ? [(t[0].clientX + t[1].clientX) / 2, (t[0].clientY + t[1].clientY) / 2] : [t[0].clientX, t[0].clientY]);

function onStart(e: TouchEvent) {
  const [mx, my] = mid(e.touches);
  const prev = g;
  g = {
    k: view.k,
    x: view.x,
    y: view.y,
    dist: e.touches.length > 1 ? dist(e.touches) : 0,
    mx,
    my,
    moved: (prev?.moved ?? false) || e.touches.length > 1,
    pointers: Math.max(prev?.pointers ?? e.touches.length, e.touches.length),
  };
}
function onMove(e: TouchEvent) {
  if (!g) return;
  e.preventDefault();
  const [mx, my] = mid(e.touches);
  if (e.touches.length > 1 && g.dist) {
    g.moved = true;
    settled = true;
    const k = Math.min(4, Math.max(0.3, (g.k * dist(e.touches)) / g.dist));
    view.x = mx - ((g.mx - g.x) * k) / g.k;
    view.y = my - ((g.my - g.y) * k) / g.k;
    view.k = k;
    return;
  }
  if (!g.moved && Math.hypot(mx - g.mx, my - g.my) <= TAP) return;
  g.moved = true;
  settled = true;
  view.x = g.x + mx - g.mx;
  view.y = g.y + my - g.my;
}
function onEnd(e: TouchEvent) {
  if (e.touches.length) {
    onStart(e);
    return;
  }
  const tap = g && !g.moved && g.pointers < 2;
  const point = e.changedTouches[0];
  g = null;
  if (!tap || !point) return;
  handledTap = Date.now();
  actAt(point.clientX, point.clientY);
}
function onCancel() {
  g = null;
}
function onClick(e: MouseEvent) {
  if (Date.now() - handledTap < 700) return;
  actAt(e.clientX, e.clientY);
}
</script>

<template>
  <div class="page bare">
    <div class="top">
      <button class="ib" @click="back()"><Icon name="back" /></button>
      <h1>{{ bookPath ? bookName(bookPath) : title }}<small>{{ bookPath ? `${title} · ` : "" }}{{ DOC_LABEL[kind] }} · 只读</small></h1>
      <button class="ib" title="居中" @click="fit"><Icon name="target" /></button>
    </div>
    <div v-if="error" class="m-empty">{{ error }}</div>
    <div v-else-if="issues" class="scroll">
      <div class="issue">
        <Icon name="warn" :size="36" />
        <h2>这张图暂时无法显示</h2>
        <p>文件里有 Spark 还不支持的写法。为避免画错，这里不画图，也不会改动文件。</p>
        <ul>
          <li v-for="(it, i) in issues" :key="i">第 {{ it.line }} 行：{{ it.message }}</li>
        </ul>
      </div>
    </div>
    <div v-else ref="host" class="diagram-canvas" @touchstart="onStart" @touchmove="onMove" @touchend="onEnd" @touchcancel="onCancel" @click="onClick">
      <div v-if="mindView || flowView" class="diagram-stage" :style="{ transform: `translate(${view.x}px, ${view.y}px)` }">
        <template v-if="mindView">
          <svg
            class="mind-svg"
            :width="size.w * view.k"
            :height="size.h * view.k"
            :viewBox="`${-MIND_EDGE} ${-MIND_EDGE} ${size.w} ${size.h}`"
            xmlns="http://www.w3.org/2000/svg"
          >
            <path v-if="mindView.layout.spine" class="mind-spine" :d="mindView.layout.spine" :style="{ stroke: mindView.spine }" />
            <path v-for="l in mindView.layout.links" :key="l.to" class="mind-link" :class="{ 'is-bone': bone(l.to) }" :d="l.d" :style="{ stroke: mindView.link.get(l.to) }" />
            <path v-for="br in mindView.layout.brackets" :key="br.id" class="mind-bracket" :d="br.d" :style="{ stroke: mindView.bracket.get(br.id) }" />
            <g v-for="id in mindView.layout.order" :key="id" class="mind-node" :style="vars(id)">
              <rect
                class="mind-box"
                :class="{ 'is-plain': !box(id)!.boxed, 'is-summary': box(id)!.summary }"
                :x="box(id)!.x"
                :y="box(id)!.y"
                :width="box(id)!.w"
                :height="box(id)!.h"
                :rx="box(id)!.depth === 0 ? 8 : 5"
              />
              <g v-if="box(id)!.photo && (missed.has(id) || !photoHref(id))" class="mind-photo-miss">
                <rect
                  :x="box(id)!.x + box(id)!.photo!.x"
                  :y="box(id)!.y + box(id)!.photo!.y"
                  :width="box(id)!.photo!.w"
                  :height="box(id)!.photo!.h"
                  rx="3"
                />
                <text
                  :x="box(id)!.x + box(id)!.photo!.x + box(id)!.photo!.w / 2"
                  :y="box(id)!.y + box(id)!.photo!.y + box(id)!.photo!.h / 2 + 4"
                  text-anchor="middle"
                >找不到图片</text>
              </g>
              <text v-if="box(id)!.lines.length" class="mind-text" :font-size="box(id)!.size" :font-weight="box(id)!.weight">
                <tspan
                  v-for="(line, i) in box(id)!.lines"
                  :key="i"
                  :x="box(id)!.photo ? box(id)!.x + box(id)!.w / 2 : box(id)!.x + box(id)!.padX"
                  :text-anchor="box(id)!.photo ? 'middle' : 'start'"
                  :y="box(id)!.y + box(id)!.captionTop + i * box(id)!.lineH + box(id)!.lineH * 0.7"
                >{{ line }}</tspan>
              </text>
              <g v-for="m in foldMarks(id)" :key="`${id}-fold`" class="mind-badge" :class="{ 'is-open': m.hidden === 0 }">
                <title>{{ m.hidden ? "展开" : "收起" }}</title>
                <circle class="mind-badge-hit" :cx="m.x" :cy="m.y" :r="m.hit" />
                <circle :cx="m.x" :cy="m.y" :r="m.r" />
                <text v-if="m.hidden" :x="m.x" :y="m.y + 2.8" text-anchor="middle">{{ m.label }}</text>
                <line v-else class="mind-fold-mark" :x1="m.x - m.arm" :x2="m.x + m.arm" :y1="m.y" :y2="m.y" />
              </g>
            </g>
          </svg>
          <img
            v-for="id in shownPhotos"
            :key="id"
            class="mind-photo-img"
            :src="photoHref(id)"
            alt=""
            draggable="false"
            decoding="async"
            :style="photoStyle(id)"
            @load="onPhotoLoad(id, $event)"
            @error="markMiss(id)"
          />
        </template>
        <svg
          v-else-if="flowView"
          class="flow-svg"
          :width="size.w * view.k"
          :height="size.h * view.k"
          :viewBox="`${flowView.geo.minX - flowView.pad} ${flowView.geo.minY - flowView.pad} ${size.w} ${size.h}`"
          :style="{ '--d-edge': flowView.scheme.edge }"
          xmlns="http://www.w3.org/2000/svg"
        >
          <defs>
            <marker id="flow-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path class="flow-arrow" d="M0 0L10 5L0 10z" />
            </marker>
          </defs>
          <g v-for="r in flowView.geo.routes" :key="r.key" class="flow-edge" :class="`style-${flowView.doc.edges.find((e) => e.key === r.key)?.style}`">
            <path class="flow-edge-line" :d="r.d" :marker-end="flowView.doc.edges.find((e) => e.key === r.key)?.style === 'line' ? undefined : 'url(#flow-arrow)'" />
            <g v-if="r.label" class="flow-label" :transform="`translate(${r.label.x} ${r.label.y})`">
              <rect :width="r.label.w" :height="r.label.h" rx="4" />
              <text :x="r.label.w / 2" :y="14" text-anchor="middle">{{ flowView.doc.edges.find((e) => e.key === r.key)?.label }}</text>
            </g>
          </g>
          <g v-for="b in flowView.geo.boxes.values()" :key="b.id" class="flow-node" :class="b.isText ? 'is-text' : `shape-${b.shape}`" :transform="`translate(${b.cx} ${b.cy})`" :style="flowVars(b)">
            <rect v-if="b.isText" class="flow-text-box" :x="-b.w / 2" :y="-b.h / 2" :width="b.w" :height="b.h" rx="3" />
            <path v-else class="flow-shape" :d="shapePath(b.shape, b.w, b.h)" />
            <text class="flow-text" text-anchor="middle" :font-size="b.size" :font-weight="b.weight">
              <tspan v-for="(line, i) in b.lines" :key="i" x="0" :y="(i - (b.lines.length - 1) / 2) * b.lineH + b.size * 0.35 + textShift(b)">{{ line }}</tspan>
            </text>
          </g>
        </svg>
      </div>
    </div>
    <SheetStrip :path="path" />
    <ImageViewer v-if="currentOverlay?.t === 'image'" :src="currentOverlay.src" :alt="currentOverlay.alt" />
  </div>
</template>
