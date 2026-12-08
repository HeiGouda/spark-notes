/** 图片灯箱：用 transform 缩放和平移，滚轮更新不经过组件状态。矢量图按显示尺寸重画，放大后字仍然清楚。 */

import { cloneSvg, svgPixelSize } from "../lib/svgPreview";

export interface ZoomView {
  x: number;
  y: number;
  k: number;
}

export interface ZoomLimits {
  min: number;
  max: number;
  /** 缩到最小时回到适应窗口的位置 */
  homeX: number;
  homeY: number;
}

/** 相对「刚好放进窗口」的倍数。再小就看不全，再大字会糊成块 */
export const LIGHTBOX_MIN_K = 1;
export const LIGHTBOX_MAX_K = 6;

const FIT_PAD = 24;

/** 元素保持原始像素，初始缩放刚好放进窗口。放大时用的是原图，不会先缩小再拉大 */
export function fittedView(vw: number, vh: number, iw: number, ih: number): { width: number; height: number; k: number; max: number; x: number; y: number } {
  const width = Math.max(1, iw);
  const height = Math.max(1, ih);
  const fit = Math.min(1, Math.max(0.01, (vw - FIT_PAD * 2) / width), Math.max(0.01, (vh - FIT_PAD * 2) / height));
  return {
    width,
    height,
    k: fit * LIGHTBOX_MIN_K,
    max: fit * LIGHTBOX_MAX_K,
    x: (vw - width * fit) / 2,
    y: (vh - height * fit) / 2,
  };
}

/** 单次滚轮最多折合这么多像素，避免一格滚轮把图甩出屏幕 */
const WHEEL_CAP = 80;
const WHEEL_GAIN = 0.0032;

export function wheelZoomFactor(deltaY: number, deltaMode: number): number {
  let dy = deltaY;
  if (deltaMode === 1) dy *= 16;
  else if (deltaMode === 2) dy *= 800;
  if (!Number.isFinite(dy) || dy === 0) return 1;
  const capped = Math.max(-WHEEL_CAP, Math.min(WHEEL_CAP, dy));
  return Math.exp(-capped * WHEEL_GAIN);
}

/** 以指针 (px, py) 为锚缩放。已经贴着上下限时位置不动，避免过冲后回弹 */
export function zoomAt(view: ZoomView, px: number, py: number, nextK: number, limits: ZoomLimits): ZoomView {
  const k = Math.min(limits.max, Math.max(limits.min, nextK));
  if (k <= limits.min + 1e-4) return { k: limits.min, x: limits.homeX, y: limits.homeY };
  if (!(view.k > 0) || Math.abs(k - view.k) < 1e-6) return view;
  return {
    k,
    x: px - ((px - view.x) * k) / view.k,
    y: py - ((py - view.y) * k) / view.k,
  };
}

/** 平移时至少留一点图在画面里 */
export function clampPan(x: number, y: number, viewW: number, viewH: number, contentW: number, contentH: number): { x: number; y: number } {
  return { x: clampAxis(x, viewW, contentW), y: clampAxis(y, viewH, contentH) };
}

function clampAxis(pos: number, view: number, content: number): number {
  const margin = Math.min(48, Math.max(0, view) / 2);
  const min = margin - content;
  const max = view - margin;
  if (min > max) return (view - content) / 2;
  return Math.min(max, Math.max(min, pos));
}

interface Session {
  overlay: HTMLDivElement;
  visual: HTMLElement | SVGElement;
  naturalW: number;
  naturalH: number;
  view: ZoomView;
  homeX: number;
  homeY: number;
  fit: number;
  contentW: number;
  contentH: number;
  frame: number;
  drag: { x: number; y: number; px: number; py: number; moved: boolean } | null;
  onWheel: (e: WheelEvent) => void;
  onPointerDown: (e: PointerEvent) => void;
  onPointerMove: (e: PointerEvent) => void;
  onPointerUp: (e: PointerEvent) => void;
  onKey: (e: KeyboardEvent) => void;
}

let session: Session | null = null;

export function imageLightboxOpen(): boolean {
  return session != null;
}

export function closeImageLightbox(): void {
  const s = session;
  if (!s) return;
  session = null;
  if (s.frame) cancelAnimationFrame(s.frame);
  s.overlay.removeEventListener("wheel", s.onWheel);
  s.overlay.removeEventListener("pointerdown", s.onPointerDown);
  s.overlay.removeEventListener("pointermove", s.onPointerMove);
  s.overlay.removeEventListener("pointerup", s.onPointerUp);
  s.overlay.removeEventListener("pointercancel", s.onPointerUp);
  window.removeEventListener("keydown", s.onKey, true);
  s.overlay.remove();
}

/** 打开大图。再点一下（没有拖动）或按 Esc 关闭，回到原来的阅读界面 */
export function openImageLightbox(src: string, alt = ""): void {
  if (!src) return;
  const img = document.createElement("img");
  img.alt = alt || "图片";
  img.draggable = false;
  img.decoding = "async";
  img.loading = "eager";
  img.setAttribute("fetchpriority", "high");
  const s = openVisual(img, "图片预览");
  const fit = () => {
    if (session !== s) return;
    s.naturalW = img.naturalWidth || 1;
    s.naturalH = img.naturalHeight || 1;
    place(s, true);
  };
  img.addEventListener("load", fit, { once: true });
  img.src = src;
  if (img.complete) fit();
}

/** 放大正文里的 Mermaid 图。滚轮和拖动与图片相同，按原图比例缩放，不改图内部布局。 */
export function openSvgLightbox(svg: SVGElement): void {
  const visual = cloneSvg(svg);
  const size = svgPixelSize(svg);
  visual.style.background = "var(--paper, #fff)";
  const s = openVisual(visual, "图表预览");
  s.naturalW = size.w;
  s.naturalH = size.h;
  place(s, true);
}

function openVisual(visual: HTMLElement | SVGElement, label: string): Session {
  closeImageLightbox();
  const overlay = document.createElement("div");
  overlay.className = "img-lightbox";
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.setAttribute("aria-label", label);
  overlay.append(visual);

  const s: Session = {
    overlay,
    visual,
    naturalW: 1,
    naturalH: 1,
    view: { x: 0, y: 0, k: 1 },
    homeX: 0,
    homeY: 0,
    fit: 1,
    contentW: 1,
    contentH: 1,
    frame: 0,
    drag: null,
    onWheel: (e) => {
      e.preventDefault();
      const cur = session;
      if (!cur) return;
      cur.view = zoomAt(cur.view, e.clientX, e.clientY, cur.view.k * wheelZoomFactor(e.deltaY, e.deltaMode), limits(cur));
      schedule(cur);
    },
    onPointerDown: (e) => {
      const cur = session;
      if (!cur || e.button !== 0) return;
      try {
        cur.overlay.setPointerCapture(e.pointerId);
      } catch {
        // 测试环境没有指针捕获
      }
      cur.drag = { x: cur.view.x, y: cur.view.y, px: e.clientX, py: e.clientY, moved: false };
    },
    onPointerMove: (e) => {
      const cur = session;
      const d = cur?.drag;
      if (!cur || !d) return;
      const dx = e.clientX - d.px;
      const dy = e.clientY - d.py;
      if (!d.moved && Math.hypot(dx, dy) < 4) return;
      d.moved = true;
      cur.overlay.classList.add("is-panning");
      const p = clampPan(d.x + dx, d.y + dy, cur.overlay.clientWidth || window.innerWidth || 800, cur.overlay.clientHeight || window.innerHeight || 600, cur.contentW * cur.view.k, cur.contentH * cur.view.k);
      cur.view = { ...cur.view, x: p.x, y: p.y };
      schedule(cur);
    },
    onPointerUp: () => {
      const cur = session;
      if (!cur) return;
      const moved = cur.drag?.moved ?? false;
      cur.drag = null;
      cur.overlay.classList.remove("is-panning");
      if (!moved) closeImageLightbox();
    },
    onKey: (e) => {
      // 灯箱开着时按键只留给灯箱，避免背后的导图把节点删掉或进入编辑
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.key === "Escape") closeImageLightbox();
    },
  };
  session = s;
  overlay.addEventListener("wheel", s.onWheel, { passive: false });
  overlay.addEventListener("pointerdown", s.onPointerDown);
  overlay.addEventListener("pointermove", s.onPointerMove);
  overlay.addEventListener("pointerup", s.onPointerUp);
  overlay.addEventListener("pointercancel", s.onPointerUp);
  window.addEventListener("keydown", s.onKey, true);
  document.body.append(overlay);
  return s;
}

function limits(s: Session): ZoomLimits {
  const fit = s.fit > 0 ? s.fit : 1;
  return { min: fit, max: fit * LIGHTBOX_MAX_K, homeX: s.homeX, homeY: s.homeY };
}

/** 元素用原始像素，适应窗口只体现在缩放上。位图之后只改 transform */
function place(s: Session, reset: boolean): void {
  const vw = s.overlay.clientWidth || window.innerWidth || 800;
  const vh = s.overlay.clientHeight || window.innerHeight || 600;
  const box = fittedView(vw, vh, s.naturalW || 1, s.naturalH || 1);
  s.contentW = box.width;
  s.contentH = box.height;
  s.fit = box.k;
  s.visual.style.width = `${box.width}px`;
  s.visual.style.height = `${box.height}px`;
  s.homeX = box.x;
  s.homeY = box.y;
  if (reset) s.view = { k: box.k, x: box.x, y: box.y };
  paint(s);
}

function schedule(s: Session): void {
  if (s.frame) return;
  s.frame = requestAnimationFrame(() => {
    s.frame = 0;
    if (session === s) paint(s);
  });
}

function paint(s: Session): void {
  s.visual.style.transform = `translate(${s.view.x}px, ${s.view.y}px) scale(${s.view.k})`;
  s.overlay.classList.toggle("is-zoomed", s.view.k > s.fit * 1.02);
}
