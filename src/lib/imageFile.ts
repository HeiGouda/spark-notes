/** 目录图片的放置位置、缩放、空格拖动，以及每个标签记住的缩放和滚动。 */

import { ref } from "vue";
import { dirOf, isWithin, remapPath } from "./api";
import { isBookPath, outsideBook } from "./book";
import { zoomAt } from "../editor/imageLightbox";

export interface PlaceTarget {
  path: string;
  isDir: boolean;
  book: boolean;
}

/**
 * 图片放进哪个文件夹。
 * 有 drop 时按拖到的那一行：文件夹放进去，笔记或图片放进它所在的文件夹，表格簿不接收（返回 null）。
 * 没有 drop 时与新建笔记相同。根目录是空字符串。
 */
export function imagePlaceDir(selected: PlaceTarget | null, activePath: string | null, drop?: PlaceTarget | null): string | null {
  if (drop) {
    if (drop.book) return null;
    if (drop.isDir) return drop.path;
    const dir = dirOf(drop.path);
    return isBookPath(dir) ? null : dir;
  }
  if (selected) {
    const dir = selected.isDir && !selected.book ? selected.path : dirOf(selected.path);
    return outsideBook(dir);
  }
  return outsideBook(activePath ? dirOf(activePath) : "");
}

/** 相对原始像素。Ctrl+滚轮不能超出这个范围 */
export const IMAGE_ZOOM_MIN = 0.1;
export const IMAGE_ZOOM_MAX = 8;

export function clampImageZoom(scale: number): number {
  if (!Number.isFinite(scale)) return 1;
  return Math.min(IMAGE_ZOOM_MAX, Math.max(IMAGE_ZOOM_MIN, scale));
}

/** 先缩到能看全，且不超过原始像素。四周按 24px 留白，与灯箱的 fittedView 同一套算法 */
export function fitImageScale(viewW: number, viewH: number, imageW: number, imageH: number): number {
  const vw = Math.max(1, viewW);
  const vh = Math.max(1, viewH);
  const iw = Math.max(1, imageW);
  const ih = Math.max(1, imageH);
  const fit = Math.min(1, Math.max(0.01, (vw - 48) / iw), Math.max(0.01, (vh - 48) / ih));
  return Math.min(1, fit);
}

export interface ImageCanvas {
  canvasW: number;
  canvasH: number;
  left: number;
  top: number;
  dispW: number;
  dispH: number;
}

/** 画布至少有 24px 边距；图比窗口小时画布等于窗口，图在正中 */
export function imageCanvas(viewW: number, viewH: number, imageW: number, imageH: number, scale: number): ImageCanvas {
  const dispW = imageW * scale;
  const dispH = imageH * scale;
  const canvasW = Math.max(viewW, dispW + 48);
  const canvasH = Math.max(viewH, dispH + 48);
  return { canvasW, canvasH, left: (canvasW - dispW) / 2, top: (canvasH - dispH) / 2, dispW, dispH };
}

/** 这一边加上 24px 边距后仍不超出视口 */
function axisFits(view: number, disp: number): boolean {
  return disp + 48 <= view + 0.5;
}

/**
 * Ctrl+滚轮之后的缩放和滚动。指针相对视口。
 * 图仍然放得下时回到正中；放不下时用灯箱的 zoomAt，让指针下的那一点留在原地。
 */
export function zoomedImageLayout(
  viewW: number,
  viewH: number,
  imageW: number,
  imageH: number,
  scale: number,
  scrollLeft: number,
  scrollTop: number,
  pointerX: number,
  pointerY: number,
  nextScale: number,
): { scale: number; scrollLeft: number; scrollTop: number } {
  const k = clampImageZoom(nextScale);
  const before = imageCanvas(viewW, viewH, imageW, imageH, scale);
  const minW = imageW * IMAGE_ZOOM_MIN;
  const minH = imageH * IMAGE_ZOOM_MIN;
  const next = zoomAt(
    { x: before.left - scrollLeft, y: before.top - scrollTop, k: scale > 0 ? scale : k },
    pointerX,
    pointerY,
    k,
    { min: IMAGE_ZOOM_MIN, max: IMAGE_ZOOM_MAX, homeX: (viewW - minW) / 2, homeY: (viewH - minH) / 2 },
  );
  const after = imageCanvas(viewW, viewH, imageW, imageH, next.k);
  const fits = axisFits(viewW, after.dispW) && axisFits(viewH, after.dispH);
  if (fits) return { scale: next.k, scrollLeft: 0, scrollTop: 0 };
  const maxL = Math.max(0, after.canvasW - viewW);
  const maxT = Math.max(0, after.canvasH - viewH);
  return {
    scale: next.k,
    scrollLeft: Math.min(maxL, Math.max(0, after.left - next.x)),
    scrollTop: Math.min(maxT, Math.max(0, after.top - next.y)),
  };
}

export interface ImagePanLayout {
  scrollLeft: number;
  scrollTop: number;
  /** 这一边还放得下时，拖动过程中的临时偏移；松开后为 0 */
  shiftX: number;
  shiftY: number;
}

function panAxis(view: number, disp: number, canvas: number, scroll: number, delta: number, release: boolean): { scroll: number; shift: number } {
  const d = Number.isFinite(delta) ? delta : 0;
  if (axisFits(view, disp)) {
    if (release) return { scroll: 0, shift: 0 };
    return { scroll: 0, shift: d };
  }
  const base = Number.isFinite(scroll) ? scroll : 0;
  const max = Math.max(0, canvas - view);
  return { scroll: Math.min(max, Math.max(0, base - d)), shift: 0 };
}

/**
 * 按住空格再拖左键。dx、dy 是从按下起指针移动了多少（向右、向下为正），画面跟着指针走。
 * 某一边放不下时改滚动，并夹在画布内；这是手动调整过的位置，调用方要记住。
 * 某一边还放得下时，拖动中用 shift 平移；松开（release）后这一边回到正中。
 */
export function pannedImageLayout(
  viewW: number,
  viewH: number,
  imageW: number,
  imageH: number,
  scale: number,
  scrollLeft: number,
  scrollTop: number,
  dx: number,
  dy: number,
  release: boolean,
): ImagePanLayout {
  const box = imageCanvas(viewW, viewH, imageW, imageH, scale);
  const x = panAxis(viewW, box.dispW, box.canvasW, scrollLeft, dx, release);
  const y = panAxis(viewH, box.dispH, box.canvasH, scrollTop, dy, release);
  return { scrollLeft: x.scroll, scrollTop: y.scroll, shiftX: x.shift, shiftY: y.shift };
}

export interface ImageLivePaint {
  /** 元素布局尺寸，始终是原始像素 */
  width: number;
  height: number;
  /** 画布坐标里的平移，配合 scale；滚动容器可以先不动 */
  x: number;
  y: number;
  k: number;
}

/**
 * 拖动或滚轮缩放时画在图片上的 transform。
 * width、height 保持原始像素，不要写成当前显示尺寸，否则先缩小再拉大会糊。
 * scroll 是这一帧要去的滚动，frozen 是容器上还没写回去的滚动。
 * 视口里看到的位置，与把滚动写回去之后的 imageCanvas 相同。
 */
export function imageLivePaint(
  viewW: number,
  viewH: number,
  imageW: number,
  imageH: number,
  scale: number,
  scrollLeft: number,
  scrollTop: number,
  shiftX: number,
  shiftY: number,
  frozenScrollLeft: number,
  frozenScrollTop: number,
): ImageLivePaint {
  const k = Number.isFinite(scale) && scale > 0 ? scale : 1;
  const box = imageCanvas(viewW, viewH, imageW, imageH, k);
  const sl = Number.isFinite(scrollLeft) ? scrollLeft : 0;
  const st = Number.isFinite(scrollTop) ? scrollTop : 0;
  const sx = Number.isFinite(shiftX) ? shiftX : 0;
  const sy = Number.isFinite(shiftY) ? shiftY : 0;
  const fl = Number.isFinite(frozenScrollLeft) ? frozenScrollLeft : sl;
  const ft = Number.isFinite(frozenScrollTop) ? frozenScrollTop : st;
  return { width: imageW, height: imageH, x: box.left + sx - sl + fl, y: box.top + sy - st + ft, k };
}

export type ImageGrabAct = "arm" | "keep" | "disarm" | "ignore";

/**
 * 图片标签上的空格：按住才平移，不是开关。
 * 单独按下进入手型；按住时的重复键不让页面滚动；松开结束。
 * 有组合键、正在输入、快捷键已经处理，或当前不能平移时，按下不抢。
 * 已经按住之后松开仍然结束，避免空格卡住。
 */
export function imageGrabKey(o: {
  key: string;
  phase: "down" | "repeat" | "up";
  /** 组合键、正在输入、快捷键已处理，或这张图现在不能拖 */
  pass: boolean;
  armed: boolean;
}): ImageGrabAct {
  const space = o.key === " " || o.key === "Spacebar";
  if (!space) return "ignore";
  if (o.phase === "up") return o.armed ? "disarm" : "ignore";
  if (o.pass) return "ignore";
  if (o.phase === "repeat") return o.armed ? "keep" : "ignore";
  return "arm";
}

function spaceField(target: Element): HTMLElement | null {
  if (target instanceof HTMLElement && target.isContentEditable) {
    const host = target.closest("[contenteditable]");
    if (host instanceof HTMLElement) return host;
    return target;
  }
  const found = target.closest("input, textarea, select, button, [contenteditable]");
  return found instanceof HTMLElement ? found : null;
}

/** 看得见才算。藏起来的编辑区不算，避免空格写进背后的笔记。 */
function spaceFieldShown(el: HTMLElement): boolean {
  if (!el.isConnected) return false;
  const view = el.ownerDocument.defaultView;
  let node: HTMLElement | null = el;
  while (node) {
    const display = view ? view.getComputedStyle(node).display : node.style.display;
    if (display === "none") return false;
    node = node.parentElement;
  }
  return true;
}

/** 输入框、文本域、下拉框、按钮和可编辑文字里的空格有自己的用途（含文件树改名）。 */
export function imageSpaceReserved(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  const field = spaceField(target);
  return !!field && spaceFieldShown(field);
}

export interface ImageMemory {
  /** 手动缩放过；否则窗口变化时重新适应 */
  manual: boolean;
  scale: number;
  /** 滚轮或空格拖动后的位置；图放得下时是 0，也就是居中 */
  scrollLeft: number;
  scrollTop: number;
}

const memory = new Map<string, ImageMemory>();
const revisions = new Map<string, number>();

export function imageMemory(path: string): ImageMemory | null {
  return memory.get(path) ?? null;
}

export function saveImageMemory(path: string, state: ImageMemory): void {
  memory.set(path, state);
}

export function imageRevision(path: string): number {
  return revisions.get(path) ?? 0;
}

export function bumpImage(path: string): void {
  revisions.set(path, (revisions.get(path) ?? 0) + 1);
}

export function retargetImageMemory(from: string, to: string): void {
  for (const key of [...memory.keys()]) {
    const next = remapPath(key, from, to);
    if (next === key) continue;
    memory.set(next, memory.get(key)!);
    memory.delete(key);
  }
  for (const key of [...revisions.keys()]) {
    const next = remapPath(key, from, to);
    if (next === key) continue;
    revisions.set(next, revisions.get(key)!);
    revisions.delete(key);
  }
}

export function forgetImageMemory(prefix: string): void {
  for (const key of [...memory.keys()]) if (isWithin(key, prefix)) memory.delete(key);
  for (const key of [...revisions.keys()]) if (isWithin(key, prefix)) revisions.delete(key);
}

/** 当前图片标签的像素尺寸和缩放，供状态栏读取 */
export const imageStatus = ref<{ path: string; w: number; h: number; scale: number } | null>(null);
