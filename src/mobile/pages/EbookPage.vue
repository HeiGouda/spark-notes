<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { convertFileSrc } from "@tauri-apps/api/core";
import Icon from "../Icon.vue";
import { mobileApi, type PageTurnAnim, type ReadPoint } from "../api";
import { bookStem, useShelf } from "../shelf";
import { decodeTxt, txtBook } from "../reader/txt";
import { parseReadingNote, readingNoteRel, toggleBookmark, type Anno, type Bookmark, type ReadingDoc } from "../reader/anno";
import { blocksFrom, findInPlain, isImageSvg, locateAnchor, offsetOfAnchor, plainOf, rangeAtOffset, rangeOfOccurrence, withImages } from "../reader/nativeBlocks";
import { horizontalPunct } from "../reader/punct";
import { styleResolver, type StyleOf } from "../reader/cssHints";
import { selectionFits, type SelBox } from "../reader/selection";
import { LEADING, isReaderFont, readerChromeVars, readerCss, tocDepth, type ReaderFont, type ReaderTheme } from "../reader/style";
import { BOOK_THEMES as READER_THEMES } from "../reader/palette";
import serifFont from "../fonts/NotoSerifSC-Regular-gb2312.woff2?url";
import kaiFont from "../fonts/LXGWWenKai-Regular-gb2312.woff2?url";
import { scrollItemToCenter } from "../../lib/deskShelf";
import { isDarkTheme } from "../../lib/themes";
import { timeLabel } from "../browse";
import { useMobile } from "../store";
import AiSheet from "../chat/AiSheet.vue";
import { copyPlainText } from "../clipboard";
import { addBackInterceptor, back, currentOverlay, open, toast, toastMessage } from "../nav";
import { ask, asking } from "../dialog";
import { rankSourceHits } from "../booksource/chapterOrder";
import { startLiveSearch, type Hit } from "../booksource/search";
import { sourceLibrary, type SwitchSourceResult } from "../booksource/shelfBook";
import { plainText } from "../booksource/rule";
import { useBookSources } from "../booksource/store";
import { walkSearchChapters } from "../reader/searchWalk";
import { bookFractionAt, holdReadingSpot, locateBookFraction, readingWeights, restoreTarget, withinSection, type HeldSpot } from "../reader/bookProgress";

const PREFS = "spark-ebook";

const props = defineProps<{ id: string }>();
const shelf = useShelf();
const store = useMobile();

const host = ref<HTMLElement | null>(null);
const error = ref("");
/** 书页准备好之前先不显示（见 revealWhenStyled） */
const ready = ref(false);
const chrome = ref(false);
const fraction = ref(0);
const chapter = ref("");
const chapterHref = ref("");
const chapterTocId = ref<number | null>(null);
const title = ref("");
/** 底部面板：目录 / 搜索 / 笔记 / 书签在同一个面板里 */
const sheet = ref<"" | "panel" | "settings" | "download">("");
/** 从书源加入书架的书才有下载；普通 txt / epub 没有 */
const sourceLinked = ref(false);
const sourceJob = computed(() => sourceLibrary.jobs[props.id]);
const bookSources = useBookSources();
const sourceHits = ref<Hit[]>([]);
const sourceSeekDone = ref(0);
const sourceSeekTotal = ref(0);
const sourceSwitching = ref(false);
let seekSerial = 0;
let seekHandle: { cancel: () => void } | null = null;
const tab = ref<"toc" | "notes" | "marks" | "search">("toc");
const openedNoteId = ref<string | null>(null);
const toc = ref<{ id: number | null; label: string; href: string; depth: number; percent: number | null }[]>([]);
const query = ref("");
/** 搜索框停手一会儿再找，免得每敲一个字就把整本书扫一遍 */
const searchFor = ref("");
/** 全书正文。fold 是转成小写的一份，长度和 plain 一样时才有 */
const indexed = shallowRef<{ index: number; plain: string; fold?: string }[]>([]);
const indexing = ref(false);
const findInput = ref<HTMLInputElement | null>(null);
let indexGen = 0;
/** 搜索已经扫到的下一章。关掉面板先停，再打开从这里继续，不把扫过的正文再留一份。 */
let searchFrom = 0;
const dragging = ref<number | null>(null);
/** 拖动前那一页。新的阅读进度写在 fraction 上，不写在这里 */
const returnSpot = ref<(HeldSpot & { pdfPage: number | null }) | null>(null);
const annos = ref<Anno[]>([]);
const summary = ref("");
const marks = ref<Bookmark[]>([]);
const missing = ref(new Set<string>());
/** 选中文字后的菜单；cfi 对应已有划线时是划线菜单 */
const pick = ref<{ cfi: string; text: string; top: number; left: number; below: boolean; section?: number; start?: number; end?: number } | null>(null);
/** 写感悟的输入框：anno 是要写进去的那一条（新的还没存时 isNew 为 true） */
const editing = ref<{ anno: Anno; isNew: boolean } | null>(null);
/** 写读完后的总结，和单条感悟共用同一个输入框 */
const editingSummary = ref(false);
const draft = ref("");
const currentCfi = ref("");
const excerpt = ref("");
const swiped = ref<string | null>(null);
let fileName = "";
let authorName = "";
/** 这本书的划线、心得和总结。只在这台手机上，不写进笔记库 */
let noteDoc: ReadingDoc = { book: "", title: "", author: "", preamble: "", summary: "", annos: [] };
/** 打开书时的读取还没回来，这中间又保存过，就把那次旧结果丢掉 */
let notesEpoch = 0;
/** 选区刚出现时，页面还没记下这句话，先把点过的按钮留着 */
let pendingNativeAction = "";
let pdfBook = false;
const pdfMode = ref(false);
let activeDoc: Document | null = null;

const size = ref(18);
const leading = ref<"紧凑" | "标准" | "宽松">("标准");
const margin = ref<"窄" | "标准" | "宽">("标准");
const theme = ref<ReaderTheme>("浅色");
const flow = ref<"左右翻页" | "上下滚动">("左右翻页");
const font = ref<ReaderFont>("书籍自带");
/** 左右翻页时的动画 */
const TURN_ANIMS = ["平移", "覆盖", "淡入淡出", "无动画"] as const;
const turnAnim = ref<(typeof TURN_ANIMS)[number]>("平移");
const FONT_FILES = { serif: new URL(serifFont, location.href).href, kai: new URL(kaiFont, location.href).href };

/** 页边距：左右是页面宽度的百分比，上下留给页眉页脚 */
const GAP = { 窄: "4%", 标准: "7%", 宽: "12%" } as const;

const palette = computed(() => READER_THEMES[theme.value]);
const scrolled = computed(() => flow.value === "上下滚动" && !pdfMode.value);
/** 整个阅读页（包括菜单、面板）用阅读主题的颜色，不跟 App 的主题 */
const themeVars = computed(() => {
  const p = palette.value;
  return {
    ...readerChromeVars(p),
    background: p.bg,
    color: p.fg,
  } as Record<string, string>;
});

type FoliateView = HTMLElement & {
  open: (book: unknown) => Promise<void>;
  init: (o: { lastLocation?: string; showTextStart?: boolean }) => Promise<void>;
  goTo: (target: unknown) => Promise<void>;
  goToFraction: (n: number) => Promise<void>;
  /** 换成新目录，当前页留到新章节排好。beforeShow 在换页前清掉旧章节缓存 */
  replaceBook: (book: unknown, index: number, beforeShow?: () => void) => Promise<void>;
  /** 按阅读顺序翻，从右往左翻页的书也一样 */
  next: () => Promise<void>;
  prev: () => Promise<void>;
  close: () => void;
  deselect: () => void;
  getCFI: (index: number, range: Range) => string;
  addAnnotation: (a: { value: string }) => Promise<unknown>;
  deleteAnnotation: (a: { value: string }) => Promise<unknown>;
  resolveNavigation: (target: string) => { index: number; anchor?: (doc: Document) => unknown } | undefined;
  getSectionFractions: () => number[];
  book: { toc?: TocItem[]; metadata?: { title?: unknown; author?: unknown } };
  renderer?: HTMLElement & {
    setStyles?: (css: string) => void;
    /** 先在后台排好前一章或后一章（见 paginator.js） */
    preload?: (dir: number) => Promise<boolean>;
    /** 不翻页，只把旁边那一页显示出来给原生截图；distance 是隔几页，unpeek 换回当前页 */
    peek?: (dir: number, distance?: number) => boolean;
    unpeek?: () => void;
  };
};
type TocItem = { id?: number; label?: string; href?: unknown; subitems?: unknown };

let view: FoliateView | null = null;
let readerGone = false;
let pending: ReadPoint | null = null;
let saveTimer = 0;

function flatToc(items: TocItem[] = [], depth = 0, out: { id: number | null; label: string; href: string; depth: number }[] = []) {
  for (const item of items) {
    out.push({ id: typeof item.id === "number" ? item.id : null, label: horizontalPunct((item.label ?? "").trim()), href: String(item.href ?? ""), depth });
    if (Array.isArray(item.subitems)) flatToc(item.subitems as TocItem[], depth + 1, out);
  }
  return out;
}

/** 目录每一项在全书里的位置（百分比），算不出来时不显示 */
function withPercent(items: { id: number | null; label: string; href: string; depth: number }[]) {
  const fractions = view?.getSectionFractions?.() ?? [];
  return items.map((item) => {
    let percent: number | null = null;
    try {
      const index = view?.resolveNavigation(item.href)?.index;
      if (typeof index === "number" && fractions[index] != null) percent = Math.round(fractions[index] * 100);
    } catch {
      percent = null;
    }
    return { ...item, depth: tocDepth(item.depth), percent };
  });
}

function textOf(value: unknown): string {
  if (!value) return "";
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(textOf).filter(Boolean).join("、");
  if (typeof value === "object") return textOf(Object.values(value as Record<string, unknown>)[0]);
  return "";
}

/** 排版设置写进书页的样式表；翻到新章节时阅读器会自己再套一次 */
function applyLayout() {
  const r = view?.renderer;
  if (r && !pdfBook) {
    r.setAttribute("flow", scrolled.value ? "scrolled" : "paginated");
    r.setAttribute("gap", GAP[margin.value]);
    r.setAttribute("margin", "44px");
    r.setAttribute("max-inline-size", "720px");
    // 翻页动画由这一页自己做（见 turn），阅读器只负责瞬间跳到目标页
    r.removeAttribute("animated");
    r.setStyles?.(readerCss({ palette: palette.value, size: size.value, leading: leading.value, font: font.value, files: FONT_FILES }));
  }
  syncPageColor();
  void Promise.race([activeDoc?.fonts?.ready ?? Promise.resolve(), wait(1500)]).then(() => {
    if (!view) return;
    invalidatePicture();
  });
}

/** 排版代数。只在版式变化时加一，翻页不加，连翻才能接着用已经画好的纹理 */
let pictureGen = 0;

function publishPicture() {
  const bridge = (window as unknown as { SparkPicture?: { setGeneration: (value: number) => void } }).SparkPicture;
  try {
    bridge?.setGeneration(pictureGen);
  } catch {
    /* 不在安卓里就没有这个接口 */
  }
}

/** 字号、字体、边距、主题变了：告诉原生丢掉纹理，停稳后再截 */
function invalidatePicture() {
  pictureGen += 1;
  publishPicture();
  schedulePrefetch(300);
}

/** 状态栏那一条是页面底色露出来的，跟着阅读主题变；图标颜色也跟着深浅换 */
function syncPageColor() {
  document.body.style.background = palette.value.bg;
  void mobileApi.systemBars(!palette.value.dark).catch(() => {});
}

/**
 * 阅读页不许双指缩放：缩放后分页的宽度、翻页和点按的位置都对不上。
 * 只在阅读页里改页面的 viewport，离开时还原，别的页面不受影响。
 */
const NO_ZOOM = "width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover";
let viewportBefore: string | null = null;

function lockZoom() {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
  if (!meta || viewportBefore != null) return;
  viewportBefore = meta.getAttribute("content") ?? "";
  meta.setAttribute("content", NO_ZOOM);
}

function unlockZoom() {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
  if (meta && viewportBefore != null) meta.setAttribute("content", viewportBefore);
  viewportBefore = null;
}


type ZoomHost = HTMLElement & {
  focal?: (x: number, y: number) => { fx: number; fy: number };
  previewScale?: (ratio: number, fx: number, fy: number, dx: number, dy: number) => void;
  commitZoom?: (zoom: number, fx: number, fy: number, clientX: number, clientY: number) => void;
  nudge?: (dx: number, dy: number) => void;
  panNow?: () => { x: number; y: number };
  panTo?: (x: number, y: number) => void;
};

/** 刚拖过或捏过，松手不要当成点按翻页 */
let pdfGestureAt = 0;

/** PDF 默认整页。双指绕手指缩放，放大后单指滚动，位移和手指一样 */
function bindPdfGestures(doc: Document) {
  let pinch: { dist: number; zoom: number; fx: number; fy: number; midX: number; midY: number; next: number; lastX: number; lastY: number } | null = null;
  let pan: { x: number; y: number; left: number; top: number } | null = null;
  const hostOf = (): ZoomHost | null => {
    const frame = doc.defaultView?.frameElement as HTMLElement | null;
    const root = frame?.getRootNode();
    return root instanceof ShadowRoot ? (root.host as ZoomHost) : null;
  };
  const zoomed = (host: ZoomHost) => {
    const fit = Number(host.dataset.fitScale) || 0;
    const scale = Number(host.dataset.pageScale) || 0;
    return fit > 0 && scale > fit * 1.02;
  };
  doc.addEventListener("touchstart", (e) => {
    const host = hostOf();
    if (!host) return;
    if (e.touches.length >= 2) {
      pan = null;
      const [a, b] = [e.touches[0], e.touches[1]];
      const zoom = Number(host.dataset.pageScale || host.dataset.fitScale || 1);
      const midX = (a.clientX + b.clientX) / 2;
      const midY = (a.clientY + b.clientY) / 2;
      const focal = host.focal?.(midX, midY) ?? { fx: 0.5, fy: 0.5 };
      pinch = {
        dist: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
        zoom,
        fx: focal.fx,
        fy: focal.fy,
        midX,
        midY,
        next: zoom,
        lastX: midX,
        lastY: midY,
      };
      pdfGestureAt = performance.now();
      return;
    }
    if (pinch) return;
    if (zoomed(host)) {
      const here = host.panNow?.() ?? { x: 0, y: 0 };
      pan = { x: e.touches[0].clientX, y: e.touches[0].clientY, left: here.x, top: here.y };
    }
    else pan = null;
  }, { passive: true, capture: true });
  doc.addEventListener("touchmove", (e) => {
    const host = hostOf();
    if (!host) return;
    if (pinch && e.touches.length >= 2) {
      const [a, b] = [e.touches[0], e.touches[1]];
      const dist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      const fit = Number(host.dataset.fitScale || pinch.zoom);
      const midX = (a.clientX + b.clientX) / 2;
      const midY = (a.clientY + b.clientY) / 2;
      pinch.next = Math.min(fit * 4, Math.max(fit, pinch.zoom * (dist / Math.max(pinch.dist, 1))));
      pinch.lastX = midX;
      pinch.lastY = midY;
      host.previewScale?.(pinch.next / Math.max(pinch.zoom, 0.01), pinch.fx, pinch.fy, midX - pinch.midX, midY - pinch.midY);
      pdfGestureAt = performance.now();
      e.preventDefault();
      return;
    }
    if (pan && e.touches.length === 1) {
      const dx = e.touches[0].clientX - pan.x;
      const dy = e.touches[0].clientY - pan.y;
      host.panTo?.(pan.left - dx, pan.top - dy);
      if (Math.hypot(dx, dy) > 2) pdfGestureAt = performance.now();
      e.preventDefault();
    }
  }, { passive: false, capture: true });
  const end = (e: TouchEvent) => {
    if (e.touches.length > 0) return;
    const host = hostOf();
    const gesture = pinch;
    if (host && gesture) {
      const moved = Math.abs(gesture.next - gesture.zoom) > 0.01;
      if (moved && host.commitZoom) host.commitZoom(gesture.next, gesture.fx, gesture.fy, gesture.lastX, gesture.lastY);
      else if (moved) host.setAttribute("zoom", String(gesture.next));
      else host.nudge?.(gesture.lastX - gesture.midX, gesture.lastY - gesture.midY);
    }
    pinch = null;
    pan = null;
  };
  doc.addEventListener("touchend", end, { passive: true, capture: true });
  doc.addEventListener("touchcancel", end, { passive: true, capture: true });
}

function restorePageColor() {
  document.body.style.background = "";
  void mobileApi.systemBars(!isDarkTheme(store.reader.theme)).catch(() => {});
}

/* 点按：中间呼出或收起菜单，左右两侧翻页。书页在 iframe 里，坐标要加上 iframe 自己的位置 */
let down: { x: number; y: number; t: number } | null = null;
let lastTapAt = 0;
/** 按下时已经有选区。松手时选区可能已被浏览器清掉，这一下仍只取消，不翻页 */
let armDismiss = false;

/** 点是否落在提示条上。iframe 里的坐标有时相对书页，要换成屏幕坐标再比 */
function pointInToast(e: { clientX: number; clientY: number }, doc: Document): boolean {
  if (!toastMessage.value) return false;
  const box = document.querySelector(".m-toast")?.getBoundingClientRect();
  if (!box || box.width < 2 || box.height < 2) return false;
  let x = e.clientX;
  let y = e.clientY;
  if (doc !== document) {
    const frame = doc.defaultView?.frameElement as HTMLElement | null | undefined;
    const rect = frame?.getBoundingClientRect();
    if (rect && e.clientX >= 0 && e.clientX <= rect.width + 2 && e.clientY >= 0 && e.clientY <= rect.height + 2) {
      x += rect.left;
      y += rect.top;
    }
  }
  return x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
}

function frameOffset(doc: Document): { left: number; top: number } {
  const frame = doc.defaultView?.frameElement as HTMLElement | null | undefined;
  const rect = frame?.getBoundingClientRect();
  return { left: rect?.left ?? 0, top: rect?.top ?? 0 };
}

/** 点在屏幕上的横向位置（0–1）。iframe 里的 clientX 相对书页，有的 WebView 已经是屏幕坐标 */
function tapScreenX(e: { clientX: number }, doc: Document): number {
  const width = window.innerWidth || 1;
  const frame = doc.defaultView?.frameElement as HTMLElement | null | undefined;
  if (!frame || doc === document) return e.clientX / width;
  const rect = frame.getBoundingClientRect();
  if (e.clientX >= 0 && e.clientX <= rect.width + 2) return (e.clientX + rect.left) / width;
  return e.clientX / width;
}

function onReaderTap(e: PointerEvent | MouseEvent, doc: Document) {
  const now = performance.now();
  if (now - lastTapAt < 400) return;
  if ((e.target as HTMLElement | null)?.closest?.("a[href]")) return;
  const sel = doc.getSelection();
  if (pick.value || (sel && !sel.isCollapsed)) {
    clearPick();
    return;
  }
  // 提示镂空把触摸交给网页。提示本身不接收点击，落在它上面时不要翻页或呼出菜单
  if ((nativeOn.value || pdfOn.value) && pointInToast(e, doc)) return;
  lastTapAt = now;
  if (chrome.value) {
    chrome.value = false;
    return;
  }
  const x = tapScreenX(e, doc);
  if (x > 0.3 && x < 0.7) chrome.value = true;
  else void turn(x <= 0.3 ? -1 : 1);
}

function onPointerDown(e: PointerEvent) {
  unpeek();
  down = { x: e.screenX, y: e.screenY, t: e.timeStamp };
  const sel = (e.view as Window | null)?.document?.getSelection?.();
  armDismiss = !!pick.value || (!!sel && !sel.isCollapsed);
}

function onPointerUp(e: PointerEvent, doc: Document) {
  const start = down;
  down = null;
  // 上下滚动的点按要等 click。这里把标志留着，不然按下时清掉的选区到不了 click
  if (scrolled.value) return;
  const dismiss = armDismiss;
  armDismiss = false;
  if (!start || !e.isPrimary) return;
  if (performance.now() - pdfGestureAt < 500) return;
  // 拖动（滑动翻页、拖选字的把手）和长按不算点按
  if (Math.hypot(e.screenX - start.x, e.screenY - start.y) > 12 || e.timeStamp - start.t > 500) return;
  if (dismiss) {
    clearPick();
    e.stopPropagation();
    return;
  }
  onReaderTap(e, doc);
}

/** 上下滚动时点在前后章上，pointerup 经常被滚动吃掉，click 才会到 */
function onFrameClick(e: MouseEvent, doc: Document) {
  if (!scrolled.value || e.button !== 0) return;
  const dismiss = armDismiss;
  armDismiss = false;
  if (dismiss) {
    if ((e.target as HTMLElement | null)?.closest?.("a[href]")) return;
    clearPick();
    e.stopPropagation();
    return;
  }
  onReaderTap(e, doc);
}

/*
 * 左右翻页。动画在安卓上平移已经画好的页纹理（见 PageTurn.kt）：书页停稳后先排好前后两章，
 * 再把前两页、后四页截成纹理。版式没变时，手指一过滑动阈值纹理就跟着走，不再整屏比对。
 * 字号、字体、边距、主题一变就丢掉纹理，重新截。没有纹理时先盖住当前页，等换好页再动。
 * - 平移：旧页滑出、新页从另一侧滑入，两页一起动。
 * - 覆盖：下一页时只有旧页滑走，新页不动；往回翻时只有上一页从旁边盖上来。
 * 点两侧和手指滑动用同一种位移、同一种速度。
 * - 淡入淡出：旧页截图淡出，下面的新页显出来。
 * - 无动画：新页画好后直接拿掉截图。
 * 左右滑动由原生接管、跟着手指走，要换页时通过 window.__sparkTurn 通知这里。
 * 上一页的动画还在走时再翻，原生会打断这一下，马上播下一次。
 * 上下滚动、PDF，以及原生用不了的时候（不在安卓上）直接换页。
 */
const ANIM_CODE: Record<(typeof TURN_ANIMS)[number], PageTurnAnim> = { 平移: "slide", 覆盖: "cover", 淡入淡出: "fade", 无动画: "none" };

/** 安卓原生翻页可用（打开阅读页时第一次设置成功才算） */
let nativeTurn = false;
/** 翻页一个接一个做。正在翻时再点或再滑，排进来等这一页的动画走到头就接着播 */
let turnQueue: Promise<void> = Promise.resolve();
let queuedTurns = 0;
const followDirs: (1 | -1)[] = [];
let pumpingFollow = false;
/**
 * 原生翻页动画还在画面上。网页这边的换页任务往往在动画播完之前就结束了，
 * 不能用任务是否还在排队来判断能不能再点
 */
let nativeAnimating = false;
let gesture: { x: number; y: number } | null = null;
const nativeOn = ref(false);
const atStart = ref(false);
const atEnd = ref(false);
const selecting = ref(false);
/**
 * 页脚不在翻页截图里，书页一换就跟着变（换章时章节名马上换，不会翻完了再跳一下）。
 * 书签角在截图里，翻页过程中先不动，翻完再变
 */
const shownChapter = ref("");
const shownPercent = ref(0);
const shownPage = ref(0);
const shownPages = ref(0);
const shownRibbon = ref(false);
let footFrozen = false;
let footTimer = 0;
let footPending = "";

const frame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
const wait = (ms: number) => new Promise<void>((r) => window.setTimeout(r, ms));

/** 阅读器换好页时会发 relocate；等到它就可以显示，不用等阅读器内部 100ms 的翻页锁 */
let relocateWaiters: (() => void)[] = [];
function nextRelocate(): Promise<boolean> {
  return new Promise((resolve) => relocateWaiters.push(() => resolve(true)));
}

/**
 * 上一次让阅读器翻页的那个调用。它在翻页锁解开后才结束；锁没解开时再翻页会被阅读器直接忽略，
 * 看起来像翻不动了，所以每次翻页前先等它。
 */
let settling: Promise<unknown> = Promise.resolve();

/** 原生预截前后两页时书页可能还停在旁边那一页，读位置、翻页之前先换回来 */
function unpeek() {
  view?.renderer?.unpeek?.();
}

function goSide(dir: 1 | -1): Promise<unknown> {
  // 不能用 goRight、goLeft：从右往左翻页的书（竖排书）里往右是上一页，点下一页会退回去
  const going = Promise.resolve(dir > 0 ? view!.next() : view!.prev()).catch((e) => console.warn("翻页失败", e));
  settling = going;
  return going;
}

/** 已经在全书的第一页或最后一页 */
function atEdge(dir: 1 | -1): boolean {
  const edge = view?.renderer as unknown as { atStart?: boolean; atEnd?: boolean } | undefined;
  return !!(dir > 0 ? edge?.atEnd : edge?.atStart);
}

/** 跨章时阅读器先滚到这一章前后的空白页，再换成下一章；停在空白页上的那次 relocate 不算翻好 */
function onBlankPage(): boolean {
  const r = view?.renderer as unknown as { page?: number; pages?: number } | undefined;
  if (scrolled.value || !r || r.page == null || !r.pages) return false;
  return r.page < 1 || r.page > r.pages - 2;
}

/** 这一页再往 dir 翻会不会出这一章 */
function crossesSection(dir: 1 | -1): boolean {
  const r = view?.renderer as unknown as { page?: number; pages?: number } | undefined;
  if (!r || r.page == null || !r.pages) return true;
  return dir > 0 ? r.page >= r.pages - 2 : r.page <= 1;
}

function showFoot() {
  shownChapter.value = chapter.value;
  shownPercent.value = Math.round(fraction.value * 100);
}

function snapshotFoot() {
  showFoot();
  shownRibbon.value = marks.value.some((b) => b.cfi === currentCfi.value);
}

/** 上下滚动跨章时，章节名会先在两章之间抖。等它停稳再改左下角，避免闪个不停 */
function queueFoot() {
  shownPercent.value = Math.round(fraction.value * 100);
  shownRibbon.value = marks.value.some((b) => b.cfi === currentCfi.value);
  const next = chapter.value;
  if (!next || next === shownChapter.value) {
    window.clearTimeout(footTimer);
    footTimer = 0;
    footPending = "";
    if (next) shownChapter.value = next;
    return;
  }
  if (footPending === next) return;
  footPending = next;
  window.clearTimeout(footTimer);
  footTimer = window.setTimeout(() => {
    footTimer = 0;
    if (!footFrozen && chapter.value === footPending) shownChapter.value = footPending;
    footPending = "";
  }, 180);
}

function freezeFoot() {
  if (!footFrozen) snapshotFoot();
  footFrozen = true;
}

function thawFoot() {
  footFrozen = false;
  snapshotFoot();
}

/**
 * 等新页的字体和排版稳定再让原生截新页，原生截到新页才开始动画。
 * 同一章里字体早已加载好，画没画上屏由原生确认，这里不再多等，免得点了要过一会儿才动
 */
async function settleTurn(crossed: boolean) {
  const fonts = activeDoc?.fonts;
  if (!crossed) {
    if (fonts?.status === "loading") await Promise.race([fonts.ready, wait(60)]);
    return;
  }
  if (fonts) await Promise.race([fonts.ready, wait(700)]);
  await frame();
  await frame();
}

/** 点两侧的翻页和原生滑动的换页走两条队列，换页本身还是一个接一个 */
let jumping: Promise<unknown> = Promise.resolve();

async function jumpPage(dir: 1 | -1): Promise<boolean> {
  const before = jumping;
  let release = () => {};
  jumping = new Promise<void>((r) => (release = r));
  await before;
  try {
    return await jumpOnce(dir);
  } finally {
    release();
  }
}

async function jumpOnce(dir: 1 | -1): Promise<boolean> {
  await settling;
  unpeek();
  const before = `${fraction.value}\n${currentCfi.value}`;
  // 先登记再翻页。阅读器换页时同步发出 relocate，登记晚了就收不到，每一页都会被当成没翻动
  const pending = nextRelocate();
  try {
    const going = goSide(dir);
    const signaled = await Promise.race([pending, going.then(() => false)]);
    return signaled || `${fraction.value}\n${currentCfi.value}` !== before;
  } finally {
    relocateWaiters = [];
  }
}

function enqueue(task: () => Promise<void>) {
  queuedTurns++;
  turnQueue = turnQueue
    .then(task)
    .catch((e) => console.warn("翻页失败", e))
    .finally(() => {
      queuedTurns--;
    });
}

/**
 * 原生滑动要的换页（jump、back）单独排队，不排在点两侧的翻页后面：点两侧的翻页要等原生把这次滑动收完，
 * 原生又在等这次换页，排在一起就互相等住，翻不动了
 */
let nativeQueue: Promise<void> = Promise.resolve();
let nativeTurns = 0;
function enqueueNative(task: () => Promise<void>) {
  nativeTurns++;
  nativeQueue = nativeQueue
    .then(task)
    .catch((e) => console.warn("翻页失败", e))
    .finally(() => {
      nativeTurns--;
    });
}

function edgeToast(dir: 1 | -1) {
  toast(dir > 0 ? "最后一页" : "第一页");
}

/** 书页换好后等 Vue 改完页脚这些，再让原生开始动画 */
async function reveal(moved: boolean) {
  if (moved) await nextTick();
  await mobileApi.pageTurnReady(moved).catch((e) => {
    console.warn("翻页动画收尾失败", e);
    thawFoot();
  });
}

/** 真正换一页。滑动排队时每一页都走这里；点两侧只有空闲时才会进来 */
async function runTurn(dir: 1 | -1) {
  clearPick();
  // 上一章还在加载时 atEnd、atStart 还是旧的，先等上一次翻页结束再判断
  await settling;
  unpeek();
  if (atEdge(dir)) return edgeToast(dir);
  const crossed = crossesSection(dir);
  freezeFoot();
  const animated =
    nativeTurn &&
    !scrolled.value &&
    !pdfBook &&
    (await mobileApi.pageTurnStart(dir).catch((e) => {
      console.warn("翻页动画不可用，直接换页", e);
      return false;
    }));
  // 动画要等原生播完（done）才算结束，不能等这次任务返回
  if (animated) nativeAnimating = true;
  let moved = false;
  try {
    moved = await jumpPage(dir);
    if (moved) await settleTurn(crossed);
  } finally {
    if (animated) await reveal(moved);
    else thawFoot();
  }
  // 没翻动但不在首尾（比如章节没加载出来）时不能说成到头了
  if (!moved && atEdge(dir)) edgeToast(dir);
}

/** 正在翻时再点：排进下一页，当前动画走到头立刻接上，不再把这一下丢掉 */
function queueFollow(dir: 1 | -1) {
  followDirs.push(dir);
  if (!pumpingFollow) pumpFollow();
}

function pumpFollow() {
  const dir = followDirs.shift();
  if (dir == null) return;
  pumpingFollow = true;
  enqueue(async () => {
    try {
      await runTurn(dir);
    } finally {
      pumpingFollow = false;
      if (followDirs.length) pumpFollow();
    }
  });
}

/** 点两侧翻页 */
function turn(dir: 1 | -1) {
  if (!view) return;
  if (queuedTurns > 0 || nativeAnimating || nativeTurns > 0 || flipDepth > 0 || pumpingFollow) queueFollow(dir);
  else enqueue(() => runTurn(dir));
}

/** 已经划出去、还没换完的页。动画队列接不上时才直接换 */
const flips: (1 | -1)[] = [];
let flipping = false;
let flipDepth = 0;

function queueFlip(dir: 1 | -1) {
  if (!view) return;
  flipDepth++;
  flips.push(dir);
  void drainFlips();
}

async function drainFlips() {
  if (flipping) return;
  flipping = true;
  try {
    while (flips.length) {
      const dir = flips.shift()!;
      try {
        await jumpOnly(dir);
      } finally {
        flipDepth = Math.max(0, flipDepth - 1);
      }
    }
  } finally {
    flipping = false;
    if (flips.length) void drainFlips();
  }
}

/** 不等翻页动画，马上换到旁边那一页 */
async function jumpOnly(dir: 1 | -1) {
  clearPick();
  await settling;
  unpeek();
  if (atEdge(dir)) return edgeToast(dir);
  const crossed = crossesSection(dir);
  const moved = await jumpPage(dir);
  if (moved && crossed) await settleTurn(true);
  if (!moved && atEdge(dir)) edgeToast(dir);
  thawFoot();
}

/**
 * 滑动翻页。这一下还在播就排进下一页，动画走到头立刻接上，不再等收尾也不再直接跳页。
 */
function queueSwipe(dir: 1 | -1) {
  if (!view) return;
  if (queuedTurns > 0 || nativeAnimating || nativeTurns > 0 || flipDepth > 0 || pumpingFollow) queueFollow(dir);
  else enqueue(() => runTurn(dir));
}

/**
 * 原生接管的滑动：jump 是翻过去，back 是松手时没翻过去、翻回原来那页，edge 是往到头的方向滑，done 是动画结束。
 * turn 是没跟手的滑动，补一页动画，和正在播的那页接上。flip 是不播动画直接换页。
 */
function onNativeTurn(kind: string, dir: number) {
  if (kind === "done") {
    nativeAnimating = false;
    thawFoot();
    return schedulePrefetch(120);
  }
  const d: 1 | -1 = dir < 0 ? -1 : 1;
  if (kind === "edge") return edgeToast(d);
  if (kind === "flip") return queueFlip(d);
  if (kind === "turn") return queueSwipe(d);
  nativeAnimating = true;
  const target: 1 | -1 = kind === "back" ? (d > 0 ? -1 : 1) : d;
  enqueueNative(async () => {
    clearPick();
    unpeek();
    const crossed = crossesSection(target);
    freezeFoot();
    let moved = false;
    try {
      moved = await jumpPage(target);
      if (moved) await settleTurn(crossed);
    } finally {
      await reveal(moved);
    }
  });
}

type TurnWindow = Window & {
  __sparkTurn?: (kind: string, dir: number) => void;
  __sparkPeek?: (dir: number, distance?: number) => boolean;
  __sparkUnpeek?: () => void;
};

/** 菜单、面板、选字都收起来的时候才能滑动翻页 */
const swipeOn = computed(
  () =>
    ready.value &&
    !error.value &&
    !pdfBook &&
    !scrolled.value &&
    !chrome.value &&
    !sheet.value &&
    !pick.value &&
    !selecting.value &&
    !editing.value &&
    !editingSummary.value &&
    !currentOverlay.value,
);

/** 页脚的高度：翻页截图不盖住页脚，页脚在网页里直接跟着换页变 */
let footHeight = 0;
function measureFoot(): number {
  const h = document.querySelector(".ebook-foot")?.getBoundingClientRect().height ?? 0;
  if (h > 0) footHeight = Math.ceil(h);
  return footHeight;
}

let sentConfig = "";
function syncTurnConfig() {
  if (!nativeTurn) return;
  const o = { enabled: swipeOn.value && !nativeOn.value, anim: ANIM_CODE[turnAnim.value], canPrev: !atStart.value, canNext: !atEnd.value, footer: measureFoot() };
  const key = JSON.stringify(o);
  if (key === sentConfig) return;
  sentConfig = key;
  void mobileApi.pageTurnConfig(o).catch((e) => console.warn("翻页设置失败", e));
}

/**
 * 书页停稳一会儿后，先在后台排好前后两章，再让原生把前两页、后四页截好。
 * 翻页时直接用截好的图，手指一动页面就跟着走，新页也不会先空一下
 */
let prefetchTimer = 0;
function schedulePrefetch(delay = 300) {
  clearTimeout(prefetchTimer);
  if (!nativeTurn || pdfBook || scrolled.value) return;
  prefetchTimer = window.setTimeout(async () => {
    const busy = () => queuedTurns > 0 || nativeTurns > 0 || flipDepth > 0 || footFrozen || !swipeOn.value;
    if (busy()) return;
    const at = currentCfi.value;
    const r = view?.renderer;
    await Promise.race([Promise.all([r?.preload?.(1), r?.preload?.(-1)]), wait(3000)]).catch(() => {});
    if (busy() || at !== currentCfi.value) return;
    void mobileApi.pageTurnPrefetch().catch((e) => console.warn("预截前后页失败", e));
  }, delay);
}

async function startNativeTurn() {
  (window as TurnWindow).__sparkTurn = onNativeTurn;
  (window as TurnWindow).__sparkPeek = (dir: number, distance?: number) => view?.renderer?.peek?.(dir, distance) ?? false;
  (window as TurnWindow).__sparkUnpeek = unpeek;
  try {
    await mobileApi.pageTurnConfig({ enabled: false, anim: ANIM_CODE[turnAnim.value], canPrev: true, canNext: true });
    nativeTurn = true;
    syncTurnConfig();
    publishPicture();
    schedulePrefetch(120);
  } catch (e) {
    console.warn("安卓翻页动画不可用，直接换页", e);
  }
}

function stopNativeTurn() {
  clearTimeout(prefetchTimer);
  nativeAnimating = false;
  unpeek();
  delete (window as TurnWindow).__sparkTurn;
  delete (window as TurnWindow).__sparkPeek;
  delete (window as TurnWindow).__sparkUnpeek;
  if (nativeTurn) void mobileApi.pageTurnStop().catch((e) => console.warn("收起翻页动画失败", e));
  nativeTurn = false;
}

type NativeBridge = {
  setVisible: (on: boolean) => void;
  setFrame: (l: number, t: number, w: number, h: number) => void;
  setStyle: (bg: string, fg: string, sizePx: number, leading: number, margin: number, anim: string, font: string) => void;
  setMode: (mode: string) => void;
  setKind: (index: number, kind: string) => void;
  setChapter: (index: number, json: string, anchor: number) => void;
  setEnds: (index: number, next: number, prev: number) => void;
  setMarks: (json: string) => void;
  setHoles: (json: string) => void;
  showAt: (index: number, charOffset: number) => void;
  setSelectKind: (kind: string) => void;
  clearSelect: () => void;
  copyText: (text: string) => boolean;
  clear: () => void;
};

type BookSection = { id?: unknown; linear?: string; size?: number; createDocument?: () => Promise<Document> };
/** 各格式的书取资源的办法不一样：EPUB 按包内路径取，AZW3 用 kindle: 地址，老 MOBI 用 recindex */
type BookLoader = {
  loadText?: (path: string) => Promise<string | null | undefined>;
  loadBlob?: (path: string, type?: string) => Promise<Blob | null | undefined>;
  loadResource?: (str: string) => Promise<string>;
  loadRecindex?: (recindex: string) => Promise<string>;
};

function nativeBridge(): NativeBridge | null {
  const bridge = (window as unknown as { NativePages?: NativeBridge }).NativePages;
  return bridge ?? null;
}

function bookSections(): BookSection[] {
  return (view?.book as { sections?: BookSection[] } | undefined)?.sections ?? [];
}

/** 没有正文的章（只有不认识的标签、空白页）。前后翻页时直接跳过，不能被下一次链接改回来 */
const emptySections = new Set<number>();

function nextLinear(index: number, dir: 1 | -1): number {
  const sections = bookSections();
  for (let i = index + dir; i >= 0 && i < sections.length; i += dir) {
    if (sections[i]?.linear !== "no" && !emptySections.has(i)) return i;
  }
  return -1;
}

const chapterJson = new Map<number, string>();
const chapterDocs = new Map<number, Document>();
const chapterBusy = new Set<number>();
const webChapters = new Set<number>();
/**
 * 原生已经拿到正文的章。网页模式下先排好的章只缓存不发，切回原生后要补发，
 * 否则原生翻到章末一直等这一章，就翻不动了
 */
const sentChapters = new Set<number>();

/** 书里的相对路径按这一章的位置换成包内路径 */
function packagePath(href: string, base: unknown): string | null {
  if (typeof base !== "string") return null;
  try {
    return decodeURIComponent(new URL(href, `https://book.invalid/${base}`).pathname.slice(1));
  } catch {
    return null;
  }
}

/** 图的原始地址换成网页能取的地址。新建的 blob 地址记进 made，用完由调用方释放 */
async function imageUrl(index: number, raw: string, made: string[]): Promise<string | null> {
  const book = view?.book as BookLoader | undefined;
  if (/^(data|blob):/i.test(raw)) return raw;
  if (raw.startsWith("recindex:")) return book?.loadRecindex ? await book.loadRecindex(raw.slice("recindex:".length)) : null;
  if (raw.startsWith("kindle:")) return book?.loadResource ? await book.loadResource(raw) : null;
  if (/^https?:/i.test(raw)) return raw;
  const path = packagePath(raw, bookSections()[index]?.id);
  if (book?.loadBlob && path) {
    const blob = await book.loadBlob(path);
    if (!blob) return null;
    const url = URL.createObjectURL(blob);
    made.push(url);
    return url;
  }
  return null;
}

const cssTexts = new Map<string, Promise<string>>();

function cssText(href: string, base: unknown): Promise<string> {
  const book = view?.book as BookLoader | undefined;
  const key = href.startsWith("kindle:") ? href : packagePath(href, base);
  if (!key || !book) return Promise.resolve("");
  let hit = cssTexts.get(key);
  if (!hit) {
    hit = (async () => {
      try {
        if (key.startsWith("kindle:")) {
          if (!book.loadResource) return "";
          const res = await fetch(await book.loadResource(key));
          return res.ok ? await res.text() : "";
        }
        return book.loadText ? ((await book.loadText(key)) ?? "") : "";
      } catch {
        return "";
      }
    })();
    cssTexts.set(key, hit);
  }
  return hit;
}

/** 这一章用到的样式表（内嵌的和链接的），原生排版靠它认出标题、居中 */
async function stylesFor(index: number, doc: Document): Promise<StyleOf | undefined> {
  const texts = Array.from(doc.querySelectorAll("style")).map((el) => el.textContent ?? "");
  const base = bookSections()[index]?.id;
  for (const link of Array.from(doc.querySelectorAll("link"))) {
    const href = link.getAttribute("href");
    if (href && /stylesheet/i.test(link.getAttribute("rel") ?? "")) texts.push(await cssText(href, base));
  }
  const usable = texts.filter((text) => text.trim());
  return usable.length ? styleResolver(usable) : undefined;
}

function sendChapter(index: number, json: string, anchor: number) {
  const bridge = nativeBridge();
  if (!bridge) return;
  bridge.setChapter(index, json, anchor);
  sentChapters.add(index);
}
let nativeFollow = false;
/** 原生页当前落在哪一章的哪个字上。滚动、PDF 不用它 */
let nativeSpot: { index: number; offset: number } | null = null;
/** 打开书时已有字符偏移，第一次 relocate 用它，不用全书百分比猜页 */
let restoreNative: { index: number; offset: number } | null = null;

function readingPoint(cfi: string, frac: number): ReadPoint {
  const point: ReadPoint = { cfi, fraction: frac, updatedMs: Date.now() };
  if (nativeOn.value && nativeSpot) {
    point.section = nativeSpot.index;
    point.charOffset = nativeSpot.offset;
  }
  return point;
}

function rememberCfi(index: number, offset: number) {
  const doc = chapterDocs.get(index);
  if (!doc || !view) return;
  const range = rangeAtOffset(doc, offset);
  if (!range) return;
  try {
    const cfi = view.getCFI(index, range);
    if (cfi) currentCfi.value = cfi;
  } catch (e) {
    console.warn("记录阅读位置失败", e);
  }
}

function readingWeightsNow(): number[] {
  return readingWeights(bookSections());
}

function sectionWithin(index: number, bookFraction: number): number {
  return withinSection(readingWeightsNow(), index, bookFraction);
}

function syncNativeMode() {
  try {
    nativeBridge()?.setMode(scrolled.value ? "scroll" : "page");
  } catch {
    /* 桌面没有这个接口 */
  }
}

function chapterKind(doc: Document): "web" | "native" {
  const el = doc.body ?? doc.documentElement;
  let vertical = false;
  let rtl = false;
  try {
    vertical = /vertical/.test(getComputedStyle(el).writingMode);
    rtl = doc.documentElement.dir === "rtl" || el.dir === "rtl";
  } catch {
    /* 文档还没挂到窗口上就按横排 */
  }
  if (vertical || rtl) return "web";
  if (doc.querySelector("table, math, ruby")) return "web";
  // 只包着一张图的 SVG（整页插图）原生也能排，不必切到网页
  if (Array.from(doc.querySelectorAll("svg")).some((svg) => !isImageSvg(svg))) return "web";
  return "native";
}

function markKind(index: number, kind: "web" | "native") {
  if (kind === "web") webChapters.add(index);
  else webChapters.delete(index);
  try {
    nativeBridge()?.setKind(index, kind);
  } catch {
    /* 桌面没有这个接口 */
  }
}

/** 进度条要落到的章内位置。复杂章切回网页时用它，不用章首把这次跳转盖掉 */
let scrubAnchor: { index: number; within: number } | null = null;
/** 正在按字符偏移回到拖动前的页。复杂章不要再被拉回章首 */
let keepWebPlace = false;

/** 复杂章回到网页。往后翻进来落在这一章开头，往回翻进来落在末尾。进度条指定了章内位置时落到那里 */
function handoffWeb(index: number, dir = 1) {
  if (keepWebPlace) {
    nativeFollow = true;
    nativeOn.value = false;
    try {
      nativeBridge()?.setVisible(false);
    } catch {
      /* 桌面没有这个接口 */
    }
    return;
  }
  const aimed = scrubAnchor?.index === index ? scrubAnchor.within : null;
  if (aimed != null) scrubAnchor = null;
  nativeFollow = true;
  nativeOn.value = false;
  try {
    nativeBridge()?.setVisible(false);
  } catch {
    /* 桌面没有这个接口 */
  }
  void syncFoliate(index, aimed != null ? aimed : dir < 0 ? 1 : 0);
}

function syncNativeFrame() {
  void nextTick(() => applyNativeFrame());
}

function applyNativeFrame() {
  const bridge = nativeBridge();
  if (!bridge) return;
  const obscured = !!sheet.value || (!!pick.value && !nativeOn.value) || !!editing.value || editingSummary.value || !!currentOverlay.value || !!asking.value;
  if (!nativeOn.value || obscured || pdfBook) {
    bridge.setVisible(false);
    return;
  }
  const rect = host.value?.getBoundingClientRect();
  if (!rect || rect.width < 2 || rect.height < 2) return;
  // 菜单盖在书页上。页面高度保持不变，文字不重排、不缩放。
  const foot = measureFoot();
  // 上下滚动时书页容器本来就让出了页脚的位置，不能再减一次；一直铺到页脚上沿，中间不留空白
  const footTop = document.querySelector(".ebook-foot")?.getBoundingClientRect().top ?? 0;
  const frameH = scrolled.value && footTop > rect.top + 2
    ? Math.max(1, footTop - rect.top)
    : Math.max(1, rect.height - (foot > 0 ? foot : 0));
  bridge.setFrame(rect.left, rect.top, rect.width, frameH);
  bridge.setHoles(JSON.stringify(nativeHoles(rect, frameH)));
  bridge.setVisible(true);
}

/** 只取平移。菜单滑入时镂空仍按停住后的位置，不跟这一帧的 transform */
function cssTranslate(transform: string): { x: number; y: number } {
  const m = /matrix(?:3d)?\(([^)]+)\)/.exec(transform);
  if (!m) return { x: 0, y: 0 };
  const p = m[1].split(",").map((n) => Number(n.trim()));
  const d3 = m[0].startsWith("matrix3d");
  const x = d3 ? p[12] : p[4];
  const y = d3 ? p[13] : p[5];
  return { x: Number.isFinite(x) ? x : 0, y: Number.isFinite(y) ? y : 0 };
}

function nativeHoles(host: DOMRect, frameH: number) {
  const holes: { x: number; y: number; w: number; h: number }[] = [];
  const push = (left: number, top: number, right: number, bottom: number) => {
    const x0 = Math.max(0, left - host.left);
    const y0 = Math.max(0, top - host.top);
    const x1 = Math.min(host.width, right - host.left);
    const y1 = Math.min(frameH, bottom - host.top);
    if (x1 - x0 > 1 && y1 - y0 > 1) holes.push({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
  };
  if (chrome.value) {
    const topH = Math.max(52, (document.querySelector(".ebook-top") as HTMLElement | null)?.offsetHeight ?? 0);
    push(host.left, host.top, host.right, host.top + topH);
    const botH = (document.querySelector(".ebook-bottom") as HTMLElement | null)?.offsetHeight ?? 0;
    if (botH > 0) push(host.left, host.bottom - botH, host.right, host.bottom);
    // 按钮在菜单外面，单独镂空才能点到；不把它算进菜单高度
    const backEl = document.querySelector(".ebook-back");
    if (backEl instanceof HTMLElement && backEl.parentElement) {
      const rect = backEl.getBoundingClientRect();
      const shift = cssTranslate(getComputedStyle(backEl.parentElement).transform);
      if (rect.width > 1 && rect.height > 1) push(rect.left - shift.x, rect.top - shift.y, rect.right - shift.x, rect.bottom - shift.y);
    }
  }
  if (pick.value) {
    const menu = document.querySelector(".sel-menu")?.getBoundingClientRect();
    if (menu) push(menu.left - 12, menu.top - 14, menu.right + 12, menu.bottom + 14);
  }
  // 提示是网页元素，位置是固定的（只有透明度在变）。镂空后露出的底是阅读页背景，和书页同色
  if (toastMessage.value) {
    const tip = document.querySelector(".m-toast")?.getBoundingClientRect();
    if (tip && tip.width > 1 && tip.height > 1) push(tip.left, tip.top, tip.right, tip.bottom);
  }
  return holes;
}

let styleKey = "";
function syncNativeStyle() {
  const bridge = nativeBridge();
  if (!bridge || !nativeOn.value) return;
  const gap = margin.value === "窄" ? 0.04 : margin.value === "宽" ? 0.12 : 0.07;
  const face = font.value === "楷体" ? "kai" : font.value === "宋体" ? "serif" : "";
  const key = `${palette.value.bg}|${palette.value.fg}|${size.value}|${LEADING[leading.value]}|${gap}|${ANIM_CODE[turnAnim.value]}|${face}`;
  if (key === styleKey) return;
  styleKey = key;
  bridge.setStyle(palette.value.bg, palette.value.fg, size.value, Number(LEADING[leading.value]), gap, ANIM_CODE[turnAnim.value], face);
  syncNativeMarks();
}

async function pushChapter(index: number, anchor: number, warm = false) {
  const bridge = nativeBridge();
  const section = bookSections()[index];
  if (!bridge || !section?.createDocument || section.linear === "no") return;
  if (webChapters.has(index)) {
    if (anchor >= 0) handoffWeb(index);
    return;
  }
  let json = chapterJson.get(index);
  if (json && anchor < 0) {
    if (nativeOn.value && !sentChapters.has(index)) sendChapter(index, json, -1);
    if (warm) prefetchAround(index);
    return;
  }
  if (!json && anchor < 0 && chapterBusy.has(index)) return;
  if (!json) {
    if (anchor < 0) chapterBusy.add(index);
    try {
      const doc = chapterDocs.get(index) ?? (await section.createDocument());
      chapterDocs.set(index, doc);
      const kind = chapterKind(doc);
      markKind(index, kind);
      if (kind === "web") {
        if (anchor >= 0) handoffWeb(index);
        return;
      }
      const blocks = blocksFrom(doc, await stylesFor(index, doc));
      if (!blocks.length) {
        emptySections.add(index);
        const next = nextLinear(index, 1);
        const prev = nextLinear(index, -1);
        if (prev >= 0) linkChapter(prev);
        if (next >= 0) linkChapter(next);
        if (next >= 0 && anchor < 0) void pushChapter(next, -1);
        return;
      }
      // 先只发字，图还没取到时不把书里的原始地址交给原生
      const firstJson = JSON.stringify(blocks.filter((block) => !("img" in block)));
      if (anchor >= 0) nativeOn.value = true;
      if (nativeOn.value) sendChapter(index, firstJson, anchor);
      // 纯文本一上屏就准备前后章，不等这章的图
      if (anchor >= 0 || warm) prefetchAround(index);
      const made: string[] = [];
      let full: typeof blocks;
      try {
        full = await withImages(blocks, (raw) => imageUrl(index, raw, made));
      } finally {
        for (const url of made) URL.revokeObjectURL(url);
      }
      json = JSON.stringify(full);
      chapterJson.set(index, json);
      if (!nativeOn.value) return;
      if (json !== firstJson || !sentChapters.has(index)) sendChapter(index, json, -1);
    } catch (e) {
      console.warn("准备章节失败", e);
    } finally {
      if (anchor < 0) chapterBusy.delete(index);
    }
    return;
  }
  if (anchor >= 0) nativeOn.value = true;
  if (!nativeOn.value) return;
  sendChapter(index, json, anchor);
  if (anchor >= 0 || warm) prefetchAround(index);
}

function linkChapter(index: number) {
  const bridge = nativeBridge();
  if (!bridge || index < 0) return;
  try {
    bridge.setEnds(index, nextLinear(index, 1), nextLinear(index, -1));
  } catch {
    /* 桌面没有这个接口 */
  }
}

function prefetchAround(index: number) {
  linkChapter(index);
  let next = index;
  for (let step = 0; step < 2; step++) {
    next = nextLinear(next, 1);
    if (next < 0) break;
    linkChapter(next);
    void pushChapter(next, -1);
  }
  const prev = nextLinear(index, -1);
  if (prev >= 0) {
    linkChapter(prev);
    void pushChapter(prev, -1);
  }
}

async function showNativeAt(index: number, within: number) {
  await pushChapter(index, within);
  if (scrubAnchor?.index === index) scrubAnchor = null;
  prefetchAround(index);
  syncNativeStyle();
  syncNativeFrame();
}

/** 按章节和字符偏移打开原生页，不用全书百分比换算页码 */
async function openAtOffset(index: number, offset: number) {
  bindNativeCallbacks();
  nativeSpot = { index, offset };
  await pushChapter(index, 0);
  if (!nativeOn.value) return;
  try {
    nativeBridge()?.showAt(index, offset);
  } catch {
    /* 桌面没有这个接口 */
  }
  prefetchAround(index);
  syncNativeStyle();
  syncNativeFrame();
}

function armNative(index: number, within: number) {
  if (!nativeBridge() || pdfBook || webChapters.has(index) || index < 0) return;
  bindNativeCallbacks();
  syncNativeMode();
  syncTurnConfig();
  void showNativeAt(index, within);
}

function bindNativeCallbacks() {
  const w = window as unknown as {
    __sparkNativeTap?: (zone: string) => void;
    __sparkNativeEdge?: (dir: number) => void;
    __sparkNativePage?: (index: number, page: number, pages: number, offset?: number) => void;
    __sparkNeedChapter?: (index: number, dir: number) => void;
    __sparkNativeSelect?: (index: number, text: string, nth: number, boxTop?: number, boxBottom?: number, boxCenter?: number, start?: number, end?: number) => void;
    __sparkNativeSelectClear?: () => void;
    __sparkNativeAction?: (action: string) => void;
    __sparkHandoff?: (index: number, dir?: number) => void;
  };
  w.__sparkNativeTap = (zone) => {
    if (zone === "menu") chrome.value = !chrome.value;
    syncNativeFrame();
  };
  w.__sparkNativeEdge = (dir) => {
    toast(dir > 0 ? "最后一页" : "第一页");
  };
  w.__sparkNativePage = (index, page, pages, offset) => {
    if (scrubAnchor?.index === index) scrubAnchor = null;
    const at = Math.max(0, offset ?? 0);
    nativeSpot = { index, offset: at };
    shownPage.value = page + 1;
    shownPages.value = Math.max(pages, 1);
    const within = pages <= 1 ? 0 : page / (pages - 1);
    fraction.value = bookFractionAt(readingWeightsNow(), index, within);
    // 原生翻进下一章时页脚马上换章节名，不等网页那边同步位置
    const title = sectionTitle(index);
    if (title?.label) {
      chapter.value = title.label;
      chapterHref.value = title.href;
      chapterTocId.value = title.id;
    }
    showFoot();
    rememberCfi(index, at);
    scheduleSave(readingPoint(currentCfi.value, fraction.value));
    scheduleFoliateSync(index, within);
  };
  w.__sparkNeedChapter = (index, dir) => {
    linkChapter(index);
    const step: 1 | -1 = dir < 0 ? -1 : 1;
    let cursor = index;
    for (let i = 0; i < 2; i++) {
      cursor = nextLinear(cursor, step);
      if (cursor < 0) break;
      linkChapter(cursor);
      void pushChapter(cursor, -1);
    }
  };
  w.__sparkNativeSelect = (index, text, nth, boxTop, boxBottom, boxCenter, start, end) => {
    const doc = chapterDocs.get(index);
    const sentence = decodeNativeText(text);
    if (!doc || !view || !sentence) return;
    let range = rangeOfOccurrence(doc, sentence, nth);
    if (typeof start === "number" && typeof end === "number" && end > start) {
      const from = rangeAtOffset(doc, start);
      const to = rangeAtOffset(doc, end);
      if (from && to) {
        const span = doc.createRange();
        try {
          span.setStart(from.startContainer, from.startOffset);
          span.setEnd(to.startContainer, to.startOffset);
          if (!span.collapsed) range = span;
        } catch {
          /* 两端对不齐时仍用句子出现的位置 */
        }
      }
    }
    if (!range) {
      pendingNativeAction = "";
      toast("找不到这句");
      try {
        nativeBridge()?.clearSelect();
      } catch {
        /* 桌面没有这个接口 */
      }
      return;
    }
    const hostRect = host.value?.getBoundingClientRect();
    const top = boxTop ?? 80;
    const bottom = boxBottom ?? top + 24;
    const center = boxCenter ?? (hostRect?.width ?? window.innerWidth) / 2;
    const cfi = view.getCFI(index, range);
    const span = typeof start === "number" && typeof end === "number" && end > start ? { section: index, start, end } : undefined;
    // 菜单栏还开着时，选区工具条会和它叠在一起，点按钮会点到菜单上
    chrome.value = false;
    placePick(cfi, sentence, { top, bottom, left: center, width: 0 } as DOMRect, {
      left: hostRect?.left ?? 0,
      top: hostRect?.top ?? 0,
    }, span);
    flushNativeAction();
    const kind = annos.value.some((anno) => anno.cfi === cfi || (span && anno.section === span.section && anno.start === span.start && anno.end === span.end)) ? "anno" : "new";
    try {
      nativeBridge()?.setSelectKind(kind);
    } catch {
      /* 桌面没有这个接口 */
    }
    syncNativeFrame();
  };
  w.__sparkNativeAction = (action) => runNativeAction(action);
  w.__sparkNativeSelectClear = () => {
    pendingNativeAction = "";
    pick.value = null;
  };
  w.__sparkHandoff = (index, dir) => handoffWeb(index, dir ?? 1);
}

function decodeNativeText(b64: string): string {
  try {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch {
    return "";
  }
}

let syncingMarks = false;
/** 正在把笔记读进内存。这期间不要跟着 annos 再去同步划线，避免和补原文抢着写文件 */
let suspendMarkSync = false;

function offsetsOf(doc: Document, range: Range): { start: number; end: number } {
  const start = offsetOfAnchor(doc, () => range);
  const endRange = doc.createRange();
  try {
    endRange.setStart(range.endContainer, range.endOffset);
    endRange.collapse(true);
  } catch {
    return { start, end: start };
  }
  return { start, end: Math.max(offsetOfAnchor(doc, () => endRange), start) };
}

async function spanFromCfi(cfi: string): Promise<{ section: number; start: number; end: number } | null> {
  if (!view || !cfi) return null;
  type NavHit = { index?: number; anchor?: (doc: Document) => unknown };
  const pending = view.resolveNavigation(cfi) as NavHit | Promise<NavHit> | undefined;
  const resolved = (pending && typeof (pending as Promise<NavHit>).then === "function" ? await (pending as Promise<NavHit>) : pending) as NavHit | undefined;
  if (!resolved || typeof resolved.index !== "number") return null;
  const index = resolved.index;
  let doc = chapterDocs.get(index);
  if (!doc) {
    const section = bookSections()[index];
    if (!section?.createDocument) return null;
    try {
      doc = await section.createDocument();
      chapterDocs.set(index, doc);
    } catch {
      return null;
    }
  }
  let frag: unknown = null;
  try {
    frag = typeof resolved.anchor === "function" ? resolved.anchor(doc) : null;
  } catch {
    frag = null;
  }
  if (!(frag instanceof (doc.defaultView?.Range ?? Range))) return null;
  const span = offsetsOf(doc, frag);
  if (span.end <= span.start) return null;
  return { section: index, start: span.start, end: span.end };
}

async function syncNativeMarks() {
  const bridge = nativeBridge();
  if (!bridge || !nativeOn.value || syncingMarks) return;
  syncingMarks = true;
  try {
    const spans: { s: number; a: number; b: number }[] = [];
    const missing: Anno[] = [];
    for (const anno of annos.value) {
      // 底部「笔记」记的是当前页位置，那一页的范围很大，不能拿来画线
      if (isPageNote(anno)) continue;
      const section = anno.section;
      const start = anno.start;
      const end = anno.end;
      if (section != null && start != null && end != null && end > start) spans.push({ s: section, a: start, b: end });
      else if (anno.cfi) missing.push(anno);
    }
    // 已经知道位置的先画上。按 CFI 找位置要打开章节，不能挡在这一下前面
    try {
      bridge.setMarks(JSON.stringify(spans));
    } catch {
      /* 桌面没有这个接口 */
    }
    const gained: Anno[] = [];
    for (const anno of missing) {
      const span = await spanFromCfi(anno.cfi);
      if (!span) continue;
      spans.push({ s: span.section, a: span.start, b: span.end });
      gained.push({ ...anno, section: span.section, start: span.start, end: span.end });
    }
    if (missing.length) {
      try {
        bridge.setMarks(JSON.stringify(spans));
      } catch {
        /* 桌面没有这个接口 */
      }
    }
    if (gained.length) {
      await commit((doc) => {
        for (const next of gained) {
          const hit = doc.annos.find((item) => item.id === next.id);
          if (!hit || (hit.section === next.section && hit.start === next.start && hit.end === next.end)) continue;
          hit.section = next.section;
          hit.start = next.start;
          hit.end = next.end;
        }
      });
    }
  } catch (e) {
    console.warn("同步划线失败", e);
  } finally {
    syncingMarks = false;
  }
}

let foliateSyncTimer = 0;
let foliateSynced = "";
/** 进度条或「回到原页」开始之后，还在飞的同步不能再把页拉走 */
let foliateGen = 0;
let foliateFlight: Promise<void> = Promise.resolve();

function cancelFoliateSync() {
  foliateGen += 1;
  clearTimeout(foliateSyncTimer);
  foliateSynced = "";
}

function scheduleFoliateSync(index: number, within: number) {
  const key = `${index}:${within.toFixed(3)}`;
  if (key === foliateSynced) return;
  clearTimeout(foliateSyncTimer);
  const gen = foliateGen;
  foliateSyncTimer = window.setTimeout(() => {
    if (gen !== foliateGen) return;
    foliateSynced = key;
    void syncFoliate(index, within);
  }, 1500);
}

async function syncFoliate(index: number, within: number) {
  const gen = foliateGen;
  const renderer = view?.renderer as { goTo?: (target: { index: number; anchor: number }) => Promise<void> } | undefined;
  const goTo = renderer?.goTo?.bind(renderer);
  if (!goTo || gen !== foliateGen) return;
  const run = (async () => {
    if (gen !== foliateGen) return;
    try {
      await goTo({ index, anchor: within });
    } catch (e) {
      console.warn("同步阅读位置失败", e);
    }
  })();
  foliateFlight = run;
  await run;
}

async function goToAnchor(index: number, within: number): Promise<boolean> {
  const renderer = view?.renderer as { goTo?: (target: { index: number; anchor: number }) => Promise<void> } | undefined;
  if (!renderer?.goTo) return false;
  let ok = true;
  const run = renderer.goTo({ index, anchor: within }).then(
    () => undefined,
    (e) => {
      ok = false;
      console.warn("跳转进度失败", e);
    },
  );
  foliateFlight = run;
  await run;
  return ok;
}

function stopNativePages() {
  cancelFoliateSync();
  scrubAnchor = null;
  nativeOn.value = false;
  nativeSpot = null;
  shownPage.value = 0;
  shownPages.value = 0;
  chapterJson.clear();
  chapterDocs.clear();
  sentChapters.clear();
  try {
    nativeBridge()?.clear();
  } catch {
    /* 桌面没有这个接口 */
  }
  syncTurnConfig();
}

watch([swipeOn, turnAnim, atStart, atEnd, nativeOn], syncTurnConfig);
watch([chrome, sheet, pick, editing, editingSummary, flow, currentOverlay, asking], () => {
  if (pdfBook) {
    if (nativeOn.value) stopNativePages();
    syncPdfFrame();
    return;
  }
  syncNativeMode();
  syncNativeFrame();
});
watch(toastMessage, () => {
  if (pdfBook) syncPdfFrame();
  else syncNativeFrame();
});
watch(returnSpot, () => {
  if (pdfBook) syncPdfFrame();
  else syncNativeFrame();
});
watch([size, leading, margin, theme, font, turnAnim], () => {
  if (pdfOn.value) pdfBridge()?.setColor(palette.value.bg);
  if (!nativeOn.value || pdfBook) return;
  syncNativeStyle();
});
watch(annos, () => {
  if (syncingMarks || suspendMarkSync) return;
  void syncNativeMarks();
}, { deep: true });
// 菜单、面板收起后画面回到书页，截好的前后页可能还能用，不能用的话重新截
watch([swipeOn, turnAnim], () => schedulePrefetch());

function hasSelection(doc: Document) {
  const sel = doc.getSelection();
  return !!sel && !sel.isCollapsed;
}

/** 告诉原生这一页正在选字。要在下一次触摸之前设好，拖选区换行才不会被当成翻页 */
function reportSelecting(on: boolean) {
  const bridge = (window as unknown as { SparkSelecting?: { set: (v: boolean) => void } }).SparkSelecting;
  try {
    bridge?.set(on);
  } catch {
    /* 不在安卓里就没有这个接口 */
  }
}

/**
 * 阅读器自带的拖动翻页不用（它一帧帧改滚动位置，会和这里的翻页打架），在它之前把触摸拦下。
 * 原生接管滑动时这里只拦不管；不在安卓上时按松手的位置判断是不是左右滑。上下滚动和 PDF 交给阅读器自己。
 */
function watchSwipe(doc: Document) {
  const opts = { capture: true, passive: true } as const;
  doc.addEventListener("touchstart", (e: TouchEvent) => {
    if (pdfBook || (scrolled.value && !nativeOn.value)) return;
    e.stopPropagation();
    const t = e.touches[0];
    gesture = nativeTurn || e.touches.length > 1 ? null : { x: t.screenX, y: t.screenY };
  }, opts);
  doc.addEventListener("touchmove", (e: TouchEvent) => {
    if (pdfBook || (scrolled.value && !nativeOn.value)) return;
    e.stopPropagation();
  }, opts);
  const end = (e: TouchEvent) => {
    if (pdfBook || (scrolled.value && !nativeOn.value)) return;
    e.stopPropagation();
    const g = gesture;
    gesture = null;
    if (!g || e.type === "touchcancel" || hasSelection(doc)) return;
    const t = e.changedTouches[0];
    const dx = t.screenX - g.x;
    if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(t.screenY - g.y) * 1.5) queueSwipe(dx < 0 ? 1 : -1);
  };
  doc.addEventListener("touchend", end, opts);
  doc.addEventListener("touchcancel", end, opts);
}
function runNativeAction(action: string) {
  if (!pick.value) {
    pendingNativeAction = action;
    return;
  }
  if (action === "mark") void highlight(false);
  else if (action === "note") void highlight(true);
  else if (action === "copy") void copyPick();
  else if (action === "ai") askAi(pick.value.text);
  else if (action === "delete") {
    const anno = annoAtPick();
    if (anno) void removeAnno(anno);
  }
}

function flushNativeAction() {
  const action = pendingNativeAction;
  if (!action || !pick.value) return;
  pendingNativeAction = "";
  runNativeAction(action);
}

function clearPick() {
  pendingNativeAction = "";
  pick.value = null;
  reportSelecting(false);
  try {
    nativeBridge()?.clearSelect();
  } catch {
    /* 桌面没有这个接口 */
  }
  try {
    activeDoc?.getSelection()?.removeAllRanges();
    view?.deselect?.();
  } catch {
    /* 书页已经换掉时没什么可清的 */
  }
}

/** 当前这一页在书页 iframe 里的可见范围。左右翻页时旁边是下一页，上下滚动时屏幕下面是下一页 */
function pageBox(doc: Document): SelBox | null {
  const frame = doc.defaultView?.frameElement as HTMLElement | null;
  if (!frame) return null;
  const frameRect = frame.getBoundingClientRect();
  let left = frameRect.left;
  let right = frameRect.right;
  let top = frameRect.top;
  let bottom = frameRect.bottom;
  let clip: HTMLElement | null = frame.parentElement;
  while (clip) {
    const style = getComputedStyle(clip);
    const rect = clip.getBoundingClientRect();
    const clipX = style.overflowX === "hidden" || style.overflowX === "clip" || style.overflowX === "auto" || style.overflowX === "scroll";
    const clipY = style.overflowY === "hidden" || style.overflowY === "clip" || style.overflowY === "auto" || style.overflowY === "scroll";
    if (rect.width > 1 && rect.height > 1) {
      if (clipX && rect.width < frameRect.width - 1) {
        left = Math.max(left, rect.left);
        right = Math.min(right, rect.right);
      }
      if (clipY && rect.height < frameRect.height - 1) {
        top = Math.max(top, rect.top);
        bottom = Math.min(bottom, rect.bottom);
      }
    }
    const root = clip.getRootNode();
    clip = clip.parentElement ?? (root instanceof ShadowRoot ? (root.host as HTMLElement) : null);
  }
  top = Math.max(top, 0);
  bottom = Math.min(bottom, window.innerHeight);
  left = Math.max(left, 0);
  right = Math.min(right, window.innerWidth);
  const box = {
    left: left - frameRect.left,
    right: right - frameRect.left,
    top: top - frameRect.top,
    bottom: bottom - frameRect.top,
  };
  if (box.right - box.left < 20 || box.bottom - box.top < 20) return null;
  return box;
}

function rangeOnPage(range: Range, box: SelBox): boolean {
  return selectionFits(Array.from(range.getClientRects()), box);
}

function adjacentText(node: Node, dir: 1 | -1): Text | null {
  const root = node.ownerDocument?.body;
  if (!root) return null;
  const walker = node.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  walker.currentNode = node.nodeType === Node.TEXT_NODE ? node : (node.parentNode ?? root);
  const next = dir < 0 ? walker.previousNode() : walker.nextNode();
  return next?.nodeType === Node.TEXT_NODE ? next as Text : null;
}

/** 选区伸进了上一页或下一页时，把伸出去的那一头收回来 */
function shrinkOntoPage(range: Range, box: SelBox, backward: boolean): Range | null {
  try {
    const next = range.cloneRange();
    for (let guard = 0; guard < 240 && !rangeOnPage(next, box); guard++) {
      if (next.collapsed) return null;
      if (backward) {
        const node = next.startContainer;
        if (node.nodeType === Node.TEXT_NODE && next.startOffset < (node.textContent?.length ?? 0)) {
          let lo = next.startOffset;
          let hi = node.textContent?.length ?? lo;
          while (lo < hi) {
            const mid = Math.ceil((lo + hi) / 2);
            next.setStart(node, mid);
            if (rangeOnPage(next, box)) hi = mid - 1;
            else lo = mid;
          }
          next.setStart(node, Math.min((node.textContent?.length ?? lo), lo + 1));
        }
        if (!rangeOnPage(next, box)) {
          const nxt = adjacentText(node, 1);
          if (!nxt) return null;
          next.setStart(nxt, 0);
        }
      } else {
        const node = next.endContainer;
        if (node.nodeType === Node.TEXT_NODE && next.endOffset > 0) {
          const len = node.textContent?.length ?? 0;
          let lo = 0;
          let hi = Math.min(next.endOffset, len);
          while (lo < hi) {
            const mid = Math.ceil((lo + hi) / 2);
            next.setEnd(node, mid);
            if (rangeOnPage(next, box)) lo = mid;
            else hi = mid - 1;
          }
          next.setEnd(node, Math.max(0, Math.min(lo, len)));
        }
        if (!rangeOnPage(next, box)) {
          const prev = adjacentText(node, -1);
          if (!prev) return null;
          next.setEnd(prev, prev.textContent?.length ?? 0);
        }
      }
      if (next.collapsed) return null;
    }
    return rangeOnPage(next, box) && !next.collapsed ? next : null;
  } catch {
    return null;
  }
}

/** 选字：用 selectionchange 跟着把手更新，菜单放在选区上方，太靠上时放到下方 */
let selTimer = 0;
let clampingSel = false;
let keptSel: Range | null = null;

/** 选区伸出这一页的左右距离。只在已经越界时算，避免每次选字都再量一遍 */
function overflowOf(range: Range, box: SelBox): { left: number; right: number } {
  let minL = Infinity;
  let maxR = -Infinity;
  for (const r of range.getClientRects()) {
    if (r.width < 0.5 || r.height < 0.5) continue;
    if (r.left < minL) minL = r.left;
    if (r.right > maxR) maxR = r.right;
  }
  return {
    left: minL < Infinity ? box.left - minL : 0,
    right: maxR > -Infinity ? maxR - box.right : 0,
  };
}

function scrollerOf(doc: Document): HTMLElement | null {
  const frame = doc.defaultView?.frameElement as HTMLElement | null;
  return frame?.parentElement?.parentElement ?? null;
}

/** 选字开始时的滚动位置。拖到页边时浏览器会把下一页滚进来，这里把它按回去 */
let pageHold: { el: HTMLElement; left: number; top: number } | null = null;

function rememberPage(doc: Document) {
  const el = scrollerOf(doc);
  if (!el) return;
  pageHold = { el, left: el.scrollLeft, top: el.scrollTop };
}

function pinPage(doc: Document) {
  const el = scrollerOf(doc);
  if (!el) return;
  if (!pageHold || pageHold.el !== el) pageHold = { el, left: el.scrollLeft, top: el.scrollTop };
  if (el.scrollLeft !== pageHold.left) el.scrollLeft = pageHold.left;
  if (el.scrollTop !== pageHold.top) el.scrollTop = pageHold.top;
}

function caretPoint(doc: Document, x: number, y: number): Range | null {
  const view = doc.defaultView as (Window & { caretRangeFromPoint?: (x: number, y: number) => Range | null }) | null;
  try {
    return view?.caretRangeFromPoint?.(x, y) ?? null;
  } catch {
    return null;
  }
}

function charOnPage(text: Text, index: number, box: SelBox): boolean {
  const len = text.data.length;
  if (index < 0 || index >= len) return false;
  const sample = text.ownerDocument.createRange();
  sample.setStart(text, index);
  sample.setEnd(text, index + 1);
  return rangeOnPage(sample, box);
}

/** 按超出的那一头，把选区收到这一页。一个文字节点跨到下一页时，按每个字的中心切 */
function trimToPage(range: Range, box: SelBox, backward: boolean): Range | null {
  const next = range.cloneRange();
  try {
    for (let guard = 0; guard < 80 && !rangeOnPage(next, box); guard++) {
      if (next.collapsed) return null;
      if (backward) {
        const node = next.startContainer;
        if (node.nodeType === Node.TEXT_NODE) {
          const text = node as Text;
          const len = text.data.length;
          let lo = next.startOffset;
          let hi = len;
          let best = -1;
          while (lo < hi) {
            const mid = Math.ceil((lo + hi) / 2);
            if (charOnPage(text, mid, box)) {
              best = mid;
              hi = mid - 1;
            } else lo = mid;
          }
          if (best >= 0 && (next.endContainer !== text || best < next.endOffset)) next.setStart(text, best);
        }
        if (!rangeOnPage(next, box)) {
          const nxt = adjacentText(node, 1);
          if (!nxt) return null;
          next.setStart(nxt, 0);
        }
      } else {
        const node = next.endContainer;
        if (node.nodeType === Node.TEXT_NODE && next.endOffset > 0) {
          const text = node as Text;
          let lo = next.startContainer === text ? next.startOffset : 0;
          let hi = next.endOffset;
          let best = -1;
          while (lo < hi) {
            const mid = Math.ceil((lo + hi) / 2);
            if (charOnPage(text, mid - 1, box)) {
              best = mid;
              lo = mid;
            } else hi = mid - 1;
          }
          if (best > 0 && (next.startContainer !== text || next.startOffset < best)) next.setEnd(text, best);
        }
        if (!rangeOnPage(next, box)) {
          const prev = adjacentText(node, -1);
          if (!prev) return null;
          const len = prev.data.length;
          if (next.startContainer === prev && next.startOffset >= len) return null;
          next.setEnd(prev, len);
        }
      }
      if (next.collapsed) return null;
    }
  } catch {
    return null;
  }
  return rangeOnPage(next, box) && !next.collapsed ? next : null;
}

/** 用这一页上能点到的字，把选区两头收到页内 */
function clipToPage(range: Range, doc: Document, box: SelBox): Range | null {
  const ys: number[] = [];
  const span = box.bottom - box.top;
  const step = Math.max(24, span / 12);
  for (let y = box.top + 20; y <= box.bottom - 16; y += step) ys.push(y);
  const xs = [box.left + 12, (box.left + box.right) / 2, box.right - 12];
  let start: Range | null = null;
  let end: Range | null = null;
  for (const y of ys) {
    for (const x of xs) {
      const c = caretPoint(doc, x, y);
      if (!c) continue;
      if (!start || c.compareBoundaryPoints(Range.START_TO_START, start) < 0) start = c;
      if (!end || c.compareBoundaryPoints(Range.END_TO_END, end) > 0) end = c;
    }
  }
  if (!start || !end) return null;
  const next = range.cloneRange();
  try {
    if (next.compareBoundaryPoints(Range.START_TO_START, start) < 0) next.setStart(start.startContainer, start.startOffset);
    if (next.compareBoundaryPoints(Range.END_TO_END, end) > 0) next.setEnd(end.endContainer, end.endOffset);
  } catch {
    return null;
  }
  if (next.collapsed || !rangeOnPage(next, box)) return null;
  return next;
}

const watchedSel = new WeakSet<Document>();
function watchSelection(doc: Document, index: number) {
  if (watchedSel.has(doc)) return;
  watchedSel.add(doc);
  doc.addEventListener("pointerdown", () => rememberPage(doc));
  scrollerOf(doc)?.addEventListener("scroll", () => {
    const sel = doc.getSelection();
    if (!sel || sel.isCollapsed) return;
    pinPage(doc);
  });
  doc.addEventListener("selectionchange", () => {
    if (clampingSel) return;
    const sel = doc.getSelection();
    const on = !!sel && !sel.isCollapsed;
    selecting.value = on;
    reportSelecting(on);
    if (on) pinPage(doc);
    else pageHold = null;
    try {
      if (sel && !sel.isCollapsed && sel.rangeCount) {
        if (keptSel && keptSel.startContainer.ownerDocument !== doc) keptSel = null;
        const range = sel.getRangeAt(0);
        const box = pageBox(doc);
        if (box && !rangeOnPage(range, box)) {
          const side = overflowOf(range, box);
          const backward = side.left > 8 && side.right <= 8;
          const next = trimToPage(range, box, backward) ?? shrinkOntoPage(range, box, backward);
          if (next && !next.collapsed && rangeOnPage(next, box)) {
            clampingSel = true;
            try {
              sel.removeAllRanges();
              sel.addRange(next);
              keptSel = next.cloneRange();
            } finally {
              clampingSel = false;
            }
          }
        } else {
          keptSel = range.cloneRange();
        }
      } else {
        keptSel = null;
      }
    } catch {
      clampingSel = false;
    }
    clearTimeout(selTimer);
    selTimer = window.setTimeout(() => captureSelection(doc, index), 220);
  });
}

function captureSelection(doc: Document, index: number) {
  const sel = doc.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount || !view) {
    if (pick.value && !annos.value.some((a) => a.cfi === pick.value?.cfi)) pick.value = null;
    return;
  }
  let range = sel.getRangeAt(0);
  const box = pageBox(doc);
  if (box && !rangeOnPage(range, box)) {
    const clipped = clipToPage(range, doc, box) ?? shrinkOntoPage(range, box, false);
    if (clipped) {
      clampingSel = true;
      try {
        sel.removeAllRanges();
        sel.addRange(clipped);
        range = clipped;
      } finally {
        clampingSel = false;
      }
    }
  }
  const text = range.toString().replace(/\s+/g, " ").trim();
  if (!text) return;
  activeDoc = doc;
  chrome.value = false;
  const rect = range.getBoundingClientRect();
  const off = frameOffset(doc);
  const span = offsetsOf(doc, range);
  placePick(view.getCFI(index, range), text, rect, off, span.end > span.start ? { section: index, ...span } : undefined);
}

function placePick(cfi: string, text: string, rect: DOMRect, off: { left: number; top: number }, span?: { section: number; start: number; end: number }) {
  const top = rect.top + off.top;
  const bottom = rect.bottom + off.top;
  const below = top < 72;
  const centre = rect.left + off.left + rect.width / 2;
  const half = Math.min(150, window.innerWidth / 2 - 8);
  pick.value = {
    cfi,
    text,
    below,
    top: below ? bottom + 12 : top - 52,
    left: Math.min(Math.max(centre, half + 8), window.innerWidth - half - 8),
    section: span?.section,
    start: span?.start,
    end: span?.end,
  };
}

function scheduleSave(point: ReadPoint) {
  pending = point;
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    void mobileApi.shelfSavePoint(props.id, point).catch((e) => toast(e instanceof Error ? e.message : String(e)));
  }, 2000);
}

async function flush() {
  clearTimeout(saveTimer);
  if (ready.value && !error.value && pending) shelf.rememberReading(props.id, chapter.value, pending.fraction);
  if (pending) {
    try {
      await mobileApi.shelfSavePoint(props.id, pending);
    } catch (e) {
      toast(`阅读进度保存失败：${e instanceof Error ? e.message : String(e)}`);
      return;
    }
  }
  if (shelf.vaultId) await mobileApi.shelfPushPoint(shelf.vaultId, shelf.remoteDir, props.id).catch((e) => toast(e instanceof Error ? e.message : String(e)));
}

function onHide() {
  if (document.visibilityState === "hidden") void flush();
}

/** 返回键先收起选字菜单、面板、菜单，再离开阅读页 */
const removeBack = addBackInterceptor(() => {
  if (pick.value) clearPick();
  else if (editing.value || editingSummary.value) closeEditor();
  else if (sheet.value) sheet.value = "";
  else if (chrome.value) chrome.value = false;
  else return false;
  return true;
});

const pdfOn = ref(false);
let bookPath = "";

type PdfBridge = {
  open: (path: string) => void;
  close: () => void;
  setVisible: (on: boolean) => void;
  setFrame: (l: number, t: number, w: number, h: number) => void;
  setHoles: (json: string) => void;
  setPage: (index: number) => void;
  turn: (dir: number) => void;
  setColor: (hex: string) => void;
};

function pdfBridge(): PdfBridge | null {
  return (window as unknown as { PdfTiles?: PdfBridge }).PdfTiles ?? null;
}

/** PDF 页画在网页上面。面板、输入框打开时收起；菜单栏和页脚的位置留空，不被盖住 */
function syncPdfFrame() {
  void nextTick(() => {
    const bridge = pdfBridge();
    if (!bridge || !pdfOn.value) return;
    const obscured = !!sheet.value || !!editing.value || editingSummary.value || !!currentOverlay.value || !!asking.value;
    if (obscured) {
      bridge.setVisible(false);
      return;
    }
    const rect = host.value?.getBoundingClientRect();
    if (!rect || rect.width < 2 || rect.height < 2) return;
    const foot = measureFoot();
    const frameH = Math.max(1, rect.height - (foot > 0 ? foot : 0));
    bridge.setFrame(rect.left, rect.top, rect.width, frameH);
    bridge.setHoles(JSON.stringify(nativeHoles(rect, frameH)));
    bridge.setVisible(true);
  });
}

/** 原生已经在画 PDF。去掉画布回调，避免阅读器再光栅同一页。 */
function stripPdfPaint(book: { sections?: { load?: () => Promise<unknown> }[] }) {
  for (const section of book.sections ?? []) {
    const load = section.load;
    if (!load) continue;
    section.load = async () => {
      const page = await load();
      if (page && typeof page === "object" && "onZoom" in page) {
        const { onZoom: _omit, ...rest } = page as { onZoom?: unknown };
        return rest;
      }
      return page;
    };
  }
}

function startPdf(path: string) {
  const bridge = pdfBridge();
  if (!bridge) return;
  const w = window as unknown as {
    __sparkPdfPage?: (index: number, count: number) => void;
    __sparkPdfTap?: (zone?: string) => void;
    __sparkPdfEdge?: (dir: number) => void;
  };
  w.__sparkPdfPage = (index, count) => {
    pdfOn.value = true;
    shownPage.value = index + 1;
    shownPages.value = Math.max(count, 1);
    fraction.value = count <= 1 ? 0 : index / (count - 1);
    currentCfi.value = `pdf:${index}`;
    const title = sectionTitle(index);
    if (title?.label) {
      chapter.value = title.label;
      chapterHref.value = title.href;
      chapterTocId.value = title.id;
    }
    showFoot();
    scheduleSave({ cfi: currentCfi.value, fraction: fraction.value, updatedMs: Date.now(), section: index, charOffset: 0 });
  };
  // 和别的书一样：菜单开着时点哪里都先收起，中间呼出菜单，两侧翻页
  w.__sparkPdfTap = (zone) => {
    if (chrome.value) chrome.value = false;
    else if (zone === "prev" || zone === "next") pdfBridge()?.turn(zone === "next" ? 1 : -1);
    else chrome.value = true;
  };
  w.__sparkPdfEdge = (dir) => edgeToast(dir < 0 ? -1 : 1);
  bridge.setColor(palette.value.bg);
  bridge.open(path);
  pdfOn.value = true;
  syncPdfFrame();
}

function stopPdf() {
  pdfOn.value = false;
  try {
    pdfBridge()?.close();
  } catch {
    /* 桌面没有这个接口 */
  }
}

onMounted(async () => {
  try {
    const saved = JSON.parse(localStorage.getItem(PREFS) ?? "{}") as Partial<{ size: number; leading: typeof leading.value; margin: typeof margin.value; theme: ReaderTheme; flow: typeof flow.value; font: unknown; turnAnim: unknown }>;
    if (saved.size) size.value = saved.size;
    if (saved.leading) leading.value = saved.leading;
    if (saved.margin) margin.value = saved.margin;
    if (saved.theme && saved.theme in READER_THEMES) theme.value = saved.theme;
    if (saved.flow) flow.value = saved.flow;
    if (isReaderFont(saved.font)) font.value = saved.font;
    if (TURN_ANIMS.includes(saved.turnAnim as (typeof TURN_ANIMS)[number])) turnAnim.value = saved.turnAnim as (typeof TURN_ANIMS)[number];
  } catch { /* 设置坏了就用默认值 */ }
  document.addEventListener("visibilitychange", onHide);
  void mobileApi.selectionMenu(true).catch(() => {});
  void startNativeTurn();
  lockZoom();
  syncPageColor();
  const el = host.value;
  if (!el) return;
  try {
    const opened = await mobileApi.shelfBookFile(props.id);
    if (readerGone) return;
    title.value = bookStem(opened.name);
    pdfBook = opened.name.toLowerCase().endsWith(".pdf");
    pdfMode.value = pdfBook;
    bookPath = opened.path;
    // 先读上次的位置。PDF 一打开原生就报第 1 页，晚读的话进度已经被它存成第 1 页了
    const local = await mobileApi.shelfReadPoint(props.id).catch(() => null);
    if (readerGone) return;
    if (pdfBook) {
      if (local && typeof local.section === "number" && local.section >= 0) pdfBridge()?.setPage(local.section);
      startPdf(bookPath);
    }
    const url = convertFileSrc(opened.path);
    // foliate-js 是没有类型声明的浏览器模块
    // @ts-expect-error 见上一行
    const mod = await import("../../../vendor/foliate-js/view.js");
    if (readerGone) return;
    const node = document.createElement("foliate-view") as unknown as FoliateView;
    node.style.cssText = "display:block;height:100%;width:100%";
    el.append(node);
    view = node;
    // 书页 iframe 外面（页边、跨章时短暂停留的空白页）的点按也一样翻页、呼出菜单，连点时不会丢掉一下
    node.addEventListener("pointerdown", onPointerDown);
    node.addEventListener("pointerup", (ev) => onPointerUp(ev, document));
    node.addEventListener("click", (ev) => onFrameClick(ev, document));
    // 先登记 load，第一页加载出来时就能接上点按和选字
    view.addEventListener("load", ((e: Event) => {
      const detail = (e as CustomEvent<{ doc: Document; index: number }>).detail;
      const doc = detail.doc;
      activeDoc = doc;
      doc.addEventListener("pointerdown", onPointerDown);
      doc.addEventListener("pointerup", (ev) => onPointerUp(ev, doc));
      doc.addEventListener("click", (ev) => onFrameClick(ev, doc));
      if (pdfBook) bindPdfGestures(doc);
      watchSelection(doc, detail.index);
      watchSwipe(doc);
      void paint();
    }) as EventListener);
    let openedSource = false;
    await sourceLibrary.init();
    if (readerGone) return;
    if (sourceLibrary.record(props.id)) {
      // 书源书按章打开。失败就停在错误页，不能改去读那本还没有正文的 txt
      await sourceLibrary.hydrate(props.id);
      if (readerGone) return;
      sourceLinked.value = true;
      await view.open(sourceLibrary.readerBook(props.id));
      openedSource = true;
    }
    if (!openedSource && opened.name.toLowerCase().endsWith(".txt")) {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`读取书籍失败：HTTP ${res.status}`);
      const bytes = await res.arrayBuffer();
      if (readerGone) return;
      await view.open(txtBook(decodeTxt(new Uint8Array(bytes)), opened.name));
    } else if (!openedSource) {
      const book = await mod.makeBook(url);
      if (readerGone) return book.destroy?.();
      book.transformTarget?.addEventListener("data", (ev: Event & { detail?: { data?: unknown } }) => {
        if (typeof ev.detail?.data === "string") ev.detail.data = ev.detail.data.replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, "");
      });
      if (pdfBook && pdfBridge()) stripPdfPaint(book);
      await view.open(book);
    }
    if (readerGone) return node.close();
    view.addEventListener("draw-annotation", ((e: Event) => {
      const draw = (e as CustomEvent<{ draw: (fn: unknown, opts: unknown) => void }>).detail.draw;
      draw(underline, { color: palette.value.accent, width: 2 });
    }) as EventListener);
    view.addEventListener("show-annotation", ((e: Event) => {
      const d = (e as CustomEvent<{ value?: string; range?: Range; index?: number }>).detail;
      const cfi = d.value ?? "";
      const anno = annos.value.find((a) => a.cfi === cfi);
      if (!anno) return;
      const rect = d.range?.getBoundingClientRect();
      const doc = d.range?.startContainer.ownerDocument ?? activeDoc;
      const fromRange = d.range?.toString?.().replace(/\s+/g, " ").trim() ?? "";
      const text = fromRange || anno.note;
      if (rect && doc) placePick(cfi, text, rect, frameOffset(doc));
      else pick.value = { cfi, text, top: 80, left: window.innerWidth / 2, below: true };
    }) as EventListener);
    view.addEventListener("relocate", ((e: Event) => {
      const d = (e as CustomEvent<{ fraction?: number; cfi?: string; section?: { current?: number }; tocItem?: { id?: number; label?: string; href?: unknown }; range?: Range }>).detail;
      // PDF 的页由原生画，网页阅读器停在哪页不算数，也不能拿它覆盖进度
      if (readerGone || pdfOn.value) return;
      // 进度条已经按全书比例写好目标。还停在目标章时，不用这次回报盖掉它
      if (scrubAnchor?.index !== d.section?.current) fraction.value = d.fraction ?? fraction.value;
      chapter.value = d.tocItem?.label ? horizontalPunct(d.tocItem.label.trim()) : chapter.value;
      if (d.tocItem?.href != null) chapterHref.value = String(d.tocItem.href);
      if (typeof d.tocItem?.id === "number") chapterTocId.value = d.tocItem.id;
      currentCfi.value = d.cfi ?? currentCfi.value;
      let snippet = horizontalPunct(d.range?.toString?.().replace(/\s+/g, " ").trim() ?? "");
      // 一章的第一页开头是章节名，书签摘要和页面笔记的引用里不要它
      if (chapter.value && snippet.startsWith(chapter.value)) snippet = snippet.slice(chapter.value.length).trim();
      if (snippet) excerpt.value = snippet.slice(0, 42);
      if (pick.value && !annos.value.some((a) => a.cfi === pick.value?.cfi)) pick.value = null;
      atStart.value = atEdge(-1);
      atEnd.value = atEdge(1);
      if (!footFrozen) {
        if (scrolled.value) queueFoot();
        else snapshotFoot();
      } else if (!onBlankPage()) showFoot();
      if (!onBlankPage()) {
        const waiting = relocateWaiters;
        relocateWaiters = [];
        for (const done of waiting) done();
      }
      const sectionIndex = d.section?.current;
      if (sourceLinked.value && typeof sectionIndex === "number") sourceLibrary.warmAround(props.id, sectionIndex);
      const arm = typeof sectionIndex === "number" && !pdfBook && !webChapters.has(sectionIndex) && (!nativeOn.value || nativeFollow);
      if (restoreNative && !pdfBook && nativeBridge() && !webChapters.has(restoreNative.index)) {
        const target = restoreNative;
        restoreNative = null;
        nativeFollow = false;
        scrubAnchor = null;
        void openAtOffset(target.index, target.offset);
      } else if (arm && typeof sectionIndex === "number") {
        nativeFollow = false;
        const aimed = scrubAnchor?.index === sectionIndex ? scrubAnchor.within : null;
        armNative(sectionIndex, aimed ?? sectionWithin(sectionIndex, fraction.value));
      }
      schedulePrefetch();
      scheduleSave(readingPoint(d.cfi ?? "", fraction.value));
    }) as EventListener);
    applyLayout();
    toc.value = withPercent(flatToc(view.book.toc));
    // 先用手机上记下的位置打开，不等网络；云端的进度在后台对比，更新时再跳过去
    if (local && !pdfBook && typeof local.section === "number" && local.section >= 0 && typeof local.charOffset === "number" && local.charOffset >= 0) {
      restoreNative = { index: local.section, offset: local.charOffset };
    }
    // PDF 的进度记的是原生页码（pdf:N），阅读器认不得，交给它会直接报错
    const lastLocation = local?.cfi && !local.cfi.startsWith("pdf:") ? local.cfi : "";
    // 有 PdfTiles 时不 init：固定版式会把同一页再画进 WebView。目录和进度仍用上面打开的文档。
    if (!(pdfBook && pdfBridge())) {
      if (lastLocation) await view.init({ lastLocation });
      else await view.init({ showTextStart: true });
    }
    if (readerGone) return node.close();
    await revealWhenStyled();
    if (readerGone) return;
    const atSync = pending;
    void mobileApi
      .shelfSyncPoint(shelf.vaultId ?? "", shelf.remoteDir, props.id)
      .then(async (synced) => {
        if (readerGone || !synced.fromCloud || !synced.point || !view) return;
        // 等待云端期间用户已经翻页，保留新位置，不再跳回旧页。
        if (pending !== atSync && pending) {
          scheduleSave(pending);
          return;
        }
        const sameCfi = !!synced.point.cfi && synced.point.cfi === local?.cfi;
        const sameOffset = synced.point.section === local?.section && synced.point.charOffset === local?.charOffset;
        if (sameCfi && (synced.point.section == null || sameOffset)) return;
        if (pdfBook) {
          if (typeof synced.point.section !== "number" || synced.point.section < 0) return;
          pdfBridge()?.setPage(synced.point.section);
        } else if (nativeBridge() && typeof synced.point.section === "number" && synced.point.section >= 0 && typeof synced.point.charOffset === "number" && synced.point.charOffset >= 0 && !webChapters.has(synced.point.section)) {
          nativeFollow = false;
          await openAtOffset(synced.point.section, synced.point.charOffset);
        } else if (synced.point.cfi) {
          nativeFollow = true;
          await view.goTo(synced.point.cfi);
        } else return;
        toast(chapter.value ? `回到 ${chapter.value}` : "回到上次的位置");
      })
      .catch(() => {});
    if (readerGone) return;
    fileName = opened.name;
    authorName = textOf(view.book.metadata?.author);
    await loadNotes().catch((e) => toast(e instanceof Error ? e.message : String(e)));
    await loadMarks().catch((e) => toast(e instanceof Error ? e.message : String(e)));
    await paint();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
    ready.value = true;
  }
});

/**
 * 书页排好、字体加载完才显示，避免先用书自带的字体排一遍、再换成阅读设置的字体时跳一下。
 * 最多等 1.5 秒，字体出问题也不会一直空白
 */
async function revealWhenStyled() {
  const doc = activeDoc;
  if (doc?.fonts) await Promise.race([doc.fonts.ready, wait(1500)]);
  await frame();
  ready.value = true;
}

onBeforeUnmount(() => {
  readerGone = true;
  sourceLibrary.stopWarm(props.id);
  stopSourceSeek();
  indexGen++;
  indexing.value = false;
  window.clearTimeout(footTimer);
  removeBack();
  document.removeEventListener("visibilitychange", onHide);
  void mobileApi.selectionMenu(false).catch(() => {});
  stopNativeTurn();
  stopNativePages();
  stopPdf();
  thawFoot();
  unlockZoom();
  restorePageColor();
  void flush();
  view?.close();
});

watch([size, leading, margin, theme, font, flow, turnAnim], () => {
  localStorage.setItem(PREFS, JSON.stringify({ size: size.value, leading: leading.value, margin: margin.value, theme: theme.value, flow: flow.value, font: font.value, turnAnim: turnAnim.value }));
  applyLayout();
});

/** 左上角返回：直接离开阅读页（返回键会先收起菜单，这里不用）。进度在离开时保存 */
function leave() {
  pick.value = null;
  closeEditor();
  sheet.value = "";
  chrome.value = false;
  back();
}

/** PDF 的页由原生画，进度条、目录都直接换原生的页 */
function pdfToFraction(value: number): boolean {
  if (!pdfOn.value || !pdfBridge()) return false;
  const count = Math.max(shownPages.value, 1);
  pdfBridge()?.setPage(Math.round(Math.min(1, Math.max(0, value)) * (count - 1)));
  return true;
}

/** 这一次拖动开始时的那一页。松手后的进度更新不能改它 */
let scrubOrigin: (HeldSpot & { pdfPage: number | null }) | null = null;
/** 松手后滑条会被绑回全书百分比，浏览器会再发一次 input/change，这次不能当成新的拖动 */
let scrubbing = false;

function captureReturn(): HeldSpot & { pdfPage: number | null } {
  const held = holdReadingSpot({
    fraction: fraction.value,
    cfi: currentCfi.value,
    section: nativeOn.value && nativeSpot ? nativeSpot.index : null,
    charOffset: nativeOn.value && nativeSpot ? nativeSpot.offset : null,
  });
  return { ...held, pdfPage: pdfOn.value ? Math.max(0, shownPage.value - 1) : null };
}

function scrubLabel(percent: number): string {
  const shown = Math.max(0, Math.min(100, Math.round(percent)));
  if (pdfOn.value || pdfBook) {
    const count = Math.max(shownPages.value, 1);
    const index = count <= 1 ? 0 : Math.round((shown / 100) * (count - 1));
    return `${sectionLabel(index) || "进度"} · ${shown}%`;
  }
  const place = locateBookFraction(readingWeightsNow(), shown / 100);
  return `${sectionLabel(place.index) || "进度"} · ${shown}%`;
}

const scrubText = computed(() => (dragging.value == null ? "" : scrubLabel(dragging.value)));

function onScrub(event: Event) {
  if (scrubbing || !event.isTrusted) return;
  const value = Number((event.target as HTMLInputElement).value);
  if (!Number.isFinite(value)) return;
  if (!scrubOrigin) scrubOrigin = captureReturn();
  dragging.value = value;
}

async function seekBook(next: number): Promise<boolean> {
  const clamped = Math.min(1, Math.max(0, next));
  if (pdfBook) {
    if (pdfToFraction(clamped)) return true;
    cancelFoliateSync();
    await foliateFlight;
    nativeFollow = true;
    try {
      await view?.goToFraction(clamped);
      return true;
    } catch (e) {
      console.warn("跳转进度失败", e);
      return false;
    }
  }
  const place = locateBookFraction(readingWeightsNow(), clamped);
  const previousFraction = fraction.value;
  const previousChapter = chapter.value;
  const previousHref = chapterHref.value;
  const previousTocId = chapterTocId.value;
  cancelFoliateSync();
  await foliateFlight;
  fraction.value = bookFractionAt(readingWeightsNow(), place.index, place.within);
  const title = sectionTitle(place.index);
  if (title?.label) {
    chapter.value = title.label;
    chapterHref.value = title.href;
    chapterTocId.value = title.id;
  }
  const revert = () => {
    fraction.value = previousFraction;
    chapter.value = previousChapter;
    chapterHref.value = previousHref;
    chapterTocId.value = previousTocId;
  };
  if (webChapters.has(place.index)) {
    nativeFollow = true;
    nativeOn.value = false;
    scrubAnchor = null;
    try {
      nativeBridge()?.setVisible(false);
    } catch {
      /* 桌面没有这个接口 */
    }
    if (!(await goToAnchor(place.index, place.within))) {
      revert();
      return false;
    }
    return true;
  }
  scrubAnchor = place;
  nativeFollow = true;
  const landed = await goToAnchor(place.index, place.within);
  if (!nativeBridge() && scrubAnchor === place) scrubAnchor = null;
  if (!landed) {
    if (scrubAnchor === place) scrubAnchor = null;
    revert();
    return false;
  }
  return true;
}

async function onScrubEnd(event: Event) {
  if (scrubbing || !event.isTrusted) return;
  scrubbing = true;
  const value = Number((event.target as HTMLInputElement).value);
  const origin = scrubOrigin ?? captureReturn();
  scrubOrigin = null;
  dragging.value = null;
  if (!Number.isFinite(value)) {
    await nextTick();
    scrubbing = false;
    return;
  }
  returnSpot.value = origin;
  window.setTimeout(() => {
    if (returnSpot.value === origin) returnSpot.value = null;
  }, 4000);
  try {
    const moved = await seekBook(value / 100);
    if (!moved && returnSpot.value === origin) returnSpot.value = null;
  } finally {
    await nextTick();
    scrubbing = false;
  }
}

async function applyReturn(spot: HeldSpot & { pdfPage: number | null }) {
  if (spot.pdfPage != null && pdfBridge()) {
    pdfBridge()?.setPage(spot.pdfPage);
    return;
  }
  const target = restoreTarget(spot);
  if (target.kind === "offset" && nativeBridge() && !pdfBook && !webChapters.has(target.section)) {
    restoreNative = { index: target.section, offset: target.charOffset };
    nativeFollow = false;
    scrubAnchor = null;
    keepWebPlace = true;
    try {
      if (spot.cfi && view) {
        try {
          await view.goTo(spot.cfi);
        } catch (e) {
          console.warn("回到原页失败", e);
        }
      }
      if (restoreNative) {
        const pending = restoreNative;
        restoreNative = null;
        await openAtOffset(pending.index, pending.offset);
      }
    } finally {
      keepWebPlace = false;
    }
    return;
  }
  nativeFollow = true;
  scrubAnchor = null;
  if (spot.cfi && view) {
    try {
      await view.goTo(spot.cfi);
    } catch (e) {
      console.warn("回到原页失败", e);
    }
    return;
  }
  const fractionBack = target.kind === "fraction" ? target.fraction : spot.fraction;
  try {
    await view?.goToFraction(fractionBack);
  } catch (e) {
    console.warn("回到原页失败", e);
    const place = locateBookFraction(readingWeightsNow(), fractionBack);
    await goToAnchor(place.index, place.within);
  }
}

function restore() {
  const spot = returnSpot.value;
  if (!spot) return;
  returnSpot.value = null;
  scrubOrigin = null;
  void (async () => {
    scrubbing = true;
    try {
      cancelFoliateSync();
      await foliateFlight;
      await applyReturn(spot);
    } finally {
      await nextTick();
      scrubbing = false;
    }
  })();
}

function goTo(target: string) {
  sheet.value = "";
  chrome.value = false;
  if (pdfOn.value && pdfBridge()) {
    void pdfGoTo(target);
    return;
  }
  if (!pdfBook && nativeBridge()) {
    void landNative(target);
    return;
  }
  nativeFollow = true;
  void view?.goTo(target);
}

/** PDF 目录的目标页要异步解析；书签记的是原生页码（pdf:N） */
async function pdfGoTo(target: string) {
  const page = /^pdf:(\d+)$/.exec(target);
  if (page) {
    pdfBridge()?.setPage(Number(page[1]));
    return;
  }
  try {
    const nav = view?.resolveNavigation(target) as { index?: number } | Promise<{ index?: number }> | undefined;
    const resolved = nav && typeof (nav as Promise<unknown>).then === "function" ? await nav : (nav as { index?: number } | undefined);
    if (typeof resolved?.index === "number") {
      pdfBridge()?.setPage(resolved.index);
      return;
    }
  } catch {
    /* 解析不了就停在当前页。有原生画布时不能再交给固定版式，否则会画第二遍。 */
  }
  if (!(pdfBook && pdfBridge())) void view?.goTo(target);
}

/** 目录和书签按锚点落到原生页，不再用整本书的进度去估算页码 */
async function landNative(target: string) {
  type NavHit = { index?: number; anchor?: (doc: Document) => unknown };
  const pending = view?.resolveNavigation(target) as NavHit | Promise<NavHit> | undefined;
  const resolved = (pending && typeof (pending as Promise<NavHit>).then === "function" ? await (pending as Promise<NavHit>) : pending) as NavHit | undefined;
  const index = resolved?.index;
  const section = typeof index === "number" ? bookSections()[index] : undefined;
  if (index == null || !section?.createDocument || section.linear === "no") {
    nativeFollow = true;
    void view?.goTo(target);
    return;
  }
  let doc = chapterDocs.get(index);
  if (!doc) {
    doc = await section.createDocument();
    chapterDocs.set(index, doc);
  }
  const kind = chapterKind(doc);
  markKind(index, kind);
  if (kind === "web") {
    nativeFollow = true;
    nativeOn.value = false;
    try {
      nativeBridge()?.setVisible(false);
    } catch {
      /* 桌面没有这个接口 */
    }
    void view?.goTo(target);
    return;
  }
  const offset = locateAnchor(doc, target, typeof resolved?.anchor === "function" ? resolved.anchor : undefined);
  nativeFollow = false;
  const hit = toc.value.find((item) => item.href === target);
  if (hit?.label) chapter.value = hit.label;
  chapterHref.value = target;
  chapterTocId.value = hit?.id ?? null;
  if (!chapterJson.has(index)) await pushChapter(index, -1, true);
  else prefetchAround(index);
  try {
    nativeBridge()?.showAt(index, offset);
  } catch {
    /* 桌面没有这个接口 */
  }
  prefetchAround(index);
  syncNativeStyle();
  syncNativeFrame();
  nativeFollow = false;
  void view?.goTo(target);
}

const currentTocIndex = computed(() => {
  if (chapterTocId.value != null) {
    const byId = toc.value.findIndex((t) => t.id === chapterTocId.value);
    if (byId >= 0) return byId;
  }
  const byHref = toc.value.findIndex((t) => t.href === chapterHref.value);
  return byHref >= 0 ? byHref : toc.value.findIndex((t) => t.label === chapter.value);
});

function sourceChapterIndex(): number {
  const href = chapterHref.value;
  const n = Number(href);
  if (href !== "" && Number.isInteger(n) && n >= 0) return n;
  return currentTocIndex.value >= 0 ? currentTocIndex.value : 0;
}

async function downloadRest() {
  if (sourceSwitching.value) return;
  try {
    await sourceLibrary.download(props.id, "rest", sourceChapterIndex());
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e));
  }
}

async function downloadWhole() {
  if (sourceSwitching.value) return;
  try {
    await sourceLibrary.download(props.id, "all", 0);
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e));
  }
}

function stopSourceSeek() {
  seekSerial += 1;
  seekHandle?.cancel();
  seekHandle = null;
}

/** 打开下载面板时按书名去其他已启用书源里找。同一个网址只留一行，点一行才拉目录。 */
async function startSourceSeek() {
  stopSourceSeek();
  const serial = seekSerial;
  const meta = sourceLibrary.record(props.id);
  sourceHits.value = [];
  sourceSeekDone.value = 0;
  sourceSeekTotal.value = 0;
  if (!meta?.name.trim()) return;
  const bookName = meta.name.trim();
  try {
    await bookSources.init();
  } catch (e) {
    if (serial !== seekSerial) return;
    toast(e instanceof Error ? e.message : String(e));
    return;
  }
  if (serial !== seekSerial) return;
  const currentUrl = meta.sourceUrl.trim();
  const seenUrl = new Set<string>();
  const others = bookSources.sources.value.filter((item) => {
    if (item.enabled === false || (item.bookSourceType ?? 0) !== 0) return false;
    const url = item.bookSourceUrl.trim();
    if (!url || url === currentUrl || seenUrl.has(url)) return false;
    seenUrl.add(url);
    return true;
  });
  sourceSeekTotal.value = others.length;
  if (!others.length) return;
  const wanted = plainText(bookName) || bookName;
  const handle = startLiveSearch(others, bookName, {
    onHits: (added) => {
      if (serial !== seekSerial) return;
      const shown = added.map((hit) => ({
        ...hit,
        name: plainText(hit.name) || hit.name,
        author: plainText(hit.author),
        intro: plainText(hit.intro),
        lastChapter: plainText(hit.lastChapter),
      }));
      sourceHits.value = rankSourceHits(wanted, sourceHits.value.concat(shown), currentUrl);
    },
    onProgress: (done, total) => {
      if (serial !== seekSerial) return;
      sourceSeekDone.value = done;
      sourceSeekTotal.value = total;
    },
    onFailure: () => {},
  });
  if (serial !== seekSerial) {
    handle.cancel();
    return;
  }
  seekHandle = handle;
}

watch(sheet, (value) => {
  if (value === "download") void startSourceSeek();
  else stopSourceSeek();
});

/** 书源书才区分：已经有正文的用现在的正文色，还没有的用灰色。 */
function sourceLater(href: string): boolean {
  if (!sourceLinked.value) return false;
  const index = Number(href);
  if (!Number.isInteger(index) || href !== String(index)) return false;
  return !sourceLibrary.have[props.id]?.[index];
}

function clearSourceCaches() {
  chapterJson.clear();
  chapterDocs.clear();
  chapterBusy.clear();
  sentChapters.clear();
  webChapters.clear();
  emptySections.clear();
  indexed.value = [];
  indexGen += 1;
  searchFrom = 0;
  indexing.value = false;
  restoreNative = null;
  nativeFollow = true;
}

/** 新目录接上当前阅读页。先让旧的一页留着，新章节准备好再换，不盖住整页。 */
async function retargetSourceBook(index: number) {
  const node = view;
  if (readerGone || !node || pdfBook) {
    sourceLibrary.releaseStale(props.id);
    return;
  }
  const book = sourceLibrary.readerBook(props.id);
  const last = Math.max(0, book.sections.length - 1);
  const target = Math.min(Math.max(0, index), last);
  const showNow = () => {
    clearSourceCaches();
    toc.value = withPercent(flatToc(node.book?.toc));
    const label = toc.value[target]?.label;
    if (label) chapter.value = label;
    chapterHref.value = String(target);
    chapterTocId.value = toc.value[target]?.id ?? null;
  };
  try {
    try {
      await node.replaceBook(book, target, showNow);
    } catch (e) {
      console.warn("换书源后重开阅读页", e);
      if (readerGone) return;
      node.close();
      await node.open(book);
      applyLayout();
      showNow();
      await node.goTo(target);
    }
    if (readerGone) return;
    applyLayout();
    toc.value = withPercent(flatToc(node.book?.toc));
    void paint();
  } finally {
    sourceLibrary.releaseStale(props.id);
  }
}

function switchNotice(result: SwitchSourceResult, name: string): string {
  const head = `已换到${name}`;
  if (!result.aligned) {
    if (result.kept > 0) return `${head}。当前章对不上新目录，从附近继续，对得上的 ${result.kept} 章正文留着`;
    if (result.had) return `${head}。章节对不上，已下载的正文没法沿用，从当前章节附近继续`;
    return `${head}。章节对不上，从当前章节附近继续`;
  }
  if (result.kept > 0) return `${head}，留下 ${result.kept} 章已下载的正文`;
  return head;
}

async function switchSourceHit(hit: Hit) {
  if (sourceSwitching.value) return;
  if (!sourceLibrary.record(props.id)) return;
  sourceSwitching.value = true;
  try {
    const result = await sourceLibrary.switchSource(
      props.id,
      { source: hit.source, bookUrl: hit.bookUrl, name: plainText(hit.name) || hit.name, author: plainText(hit.author), intro: plainText(hit.intro) },
      () => sourceChapterIndex(),
    );
    if (readerGone) {
      sourceLibrary.releaseStale(props.id);
      return;
    }
    await retargetSourceBook(result.index);
    if (readerGone) return;
    toast(switchNotice(result, plainText(hit.source.bookSourceName) || hit.source.bookSourceName));
    if (sheet.value === "download") void startSourceSeek();
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e));
  } finally {
    sourceSwitching.value = false;
  }
}

function stopSourceDownload() {
  sourceLibrary.stop(props.id);
  toast("已停止下载");
}

function stepChapter(dir: number) {
  const items = toc.value;
  if (!items.length) return;
  const i = Math.min(Math.max(currentTocIndex.value + dir, 0), items.length - 1);
  const href = items[i]?.href;
  if (typeof href === "string") goTo(href);
}

const tocList = ref<HTMLElement | null>(null);
async function openPanel(which: "toc" | "notes" | "marks" | "search") {
  tab.value = which;
  sheet.value = "panel";
  if (which === "search") {
    if (!indexing.value && searchFrom < bookSections().length) void indexBook();
    await nextTick();
    findInput.value?.focus();
    return;
  }
  if (which !== "toc") return;
  await nextTick();
  scrollItemToCenter(tocList.value?.parentElement, tocList.value?.querySelector<HTMLElement>(".toc-row.on"));
}

/**
 * 每一章属于哪条目录：目录项先各解析一次，章节取它前面最近的那条。
 * 不能每次都把整份目录解析一遍，上千章的书搜索时会卡死
 */
const sectionTitles = shallowRef<{ id: number | null; label: string; href: string }[] | null>(null);
let titlesGen = 0;
watch(toc, () => {
  sectionTitles.value = null;
  void buildSectionTitles();
});

/** AZW3、PDF 的目录项要异步解析，建好之前章节名先空着 */
async function buildSectionTitles() {
  const gen = ++titlesGen;
  const count = bookSections().length;
  const own: ({ id: number | null; label: string; href: string; depth: number } | undefined)[] = new Array(count);
  for (const item of toc.value) {
    let index: number | undefined;
    try {
      type Nav = { index?: number } | undefined;
      const nav = view?.resolveNavigation(item.href) as Nav | Promise<Nav>;
      index = (nav && typeof (nav as Promise<Nav>).then === "function" ? await nav : (nav as Nav))?.index;
    } catch {
      index = undefined;
    }
    if (gen !== titlesGen) return;
    if (typeof index === "number" && index >= 0 && index < count) {
      const prev = own[index];
      if (!prev || item.depth > prev.depth) {
        own[index] = { id: item.id, label: item.label, href: item.href, depth: item.depth };
      }
    }
  }
  const out: { id: number | null; label: string; href: string }[] = [];
  let last: { id: number | null; label: string; href: string } = { id: null, label: "", href: "" };
  for (let i = 0; i < count; i++) {
    const cur = own[i];
    if (cur) last = { id: cur.id, label: cur.label, href: cur.href };
    out.push(last);
  }
  sectionTitles.value = out;
  // 原生页、PDF 可能在目录建好之前就报了页，这时补上章节名
  const at = pdfOn.value ? shownPage.value - 1 : nativeOn.value ? (nativeSpot?.index ?? -1) : -1;
  const title = at >= 0 ? out[at] : undefined;
  if (title?.label) {
    chapter.value = title.label;
    chapterHref.value = title.href;
    chapterTocId.value = title.id;
    showFoot();
  }
}

function sectionTitle(index: number): { id: number | null; label: string; href: string } | null {
  return sectionTitles.value?.[index] ?? null;
}

function sectionLabel(index: number): string {
  return sectionTitle(index)?.label ?? "";
}

let searchTimer = 0;
watch(query, (q) => {
  clearTimeout(searchTimer);
  searchTimer = window.setTimeout(() => (searchFor.value = q.trim()), q.trim() ? 250 : 0);
});

const SEARCH_LIMIT = 60;

const searchHits = computed(() => {
  const q = horizontalPunct(searchFor.value);
  if (!q) return [];
  const out: { index: number; offset: number; excerpt: string; chapter: string }[] = [];
  for (const chapter of indexed.value) {
    if (out.length >= SEARCH_LIMIT) break;
    const hits = findInPlain(chapter.plain, q, SEARCH_LIMIT - out.length, chapter.fold);
    if (!hits.length) continue;
    const label = sectionLabel(chapter.index);
    for (const hit of hits) out.push({ index: chapter.index, offset: hit.offset, excerpt: horizontalPunct(hit.excerpt), chapter: label });
  }
  return out;
});

/**
 * 第一次打开搜索时才读正文。书源书只搜已经下载的章，缺的章不会去抓。
 * 关掉搜索面板或离开阅读页就停，不再打开后面的章。已经索引的范围留着，不另存一份全书。
 */
async function indexBook() {
  if (indexing.value) return;
  const gen = ++indexGen;
  indexing.value = true;
  const sections = bookSections();
  if (searchFrom === 0) indexed.value = [];
  const found = indexed.value.slice();
  let shownAt = performance.now();
  const fromShelf = sourceLinked.value;
  await walkSearchChapters({
    count: sections.length,
    start: searchFrom,
    cancelled: () => gen !== indexGen || sheet.value !== "panel" || tab.value !== "search",
    sourceText: fromShelf ? (index) => sourceLibrary.chapterText(props.id, index) : undefined,
    load: fromShelf
      ? undefined
      : async (index) => {
          const section = sections[index];
          if (!section?.createDocument || section.linear === "no") return undefined;
          let doc = chapterDocs.get(index);
          if (!doc) {
            try {
              doc = await section.createDocument();
            } catch {
              return undefined;
            }
          }
          const plain = plainOf(doc);
          doc = undefined;
          return plain;
        },
    wait: () => wait(0),
    stepped: (index) => {
      searchFrom = index + 1;
    },
    accept: (index, plain) => {
      // 竖排标点换成横排再搜，输入的《》也能找到正文里的︽︾。长度不变，偏移照旧
      const fold = horizontalPunct(plain.toLowerCase());
      found.push(fold.length === plain.length ? { index, plain, fold } : { index, plain });
      if (performance.now() - shownAt > 400) {
        indexed.value = found.slice();
        shownAt = performance.now();
      }
    },
  });
  if (gen !== indexGen) return;
  indexed.value = found;
  indexing.value = false;
}

async function goSearchHit(hit: { index: number; offset: number }) {
  sheet.value = "";
  chrome.value = false;
  if (pdfBook && pdfBridge()) {
    pdfBridge()?.setPage(hit.index);
    return;
  }
  if (!pdfBook && nativeBridge() && !webChapters.has(hit.index)) {
    nativeFollow = false;
    await openAtOffset(hit.index, hit.offset);
    if (nativeOn.value) return;
  }
  let doc = chapterDocs.get(hit.index);
  if (!doc) {
    try {
      doc = await bookSections()[hit.index]?.createDocument?.();
    } catch {
      doc = undefined;
    }
    if (doc) chapterDocs.set(hit.index, doc);
  }
  if (!doc || !view) return;
  const range = rangeAtOffset(doc, hit.offset);
  if (!range) return;
  nativeFollow = true;
  try {
    await view.goTo(view.getCFI(hit.index, range));
  } catch (e) {
    console.warn("跳到搜索结果失败", e);
  }
}

/** 划线都列出来；底部「笔记」写的想法没有原文，有字才列出。一条里划线和想法算一条 */
const noteItems = computed(() => annos.value.filter((a) => !isPageNote(a) || a.note.trim()));
const openedNote = computed(() => noteItems.value.find((anno) => anno.id === openedNoteId.value) ?? null);
const noteCount = computed(() => noteItems.value.length + (summary.value.trim() ? 1 : 0));

function annoAtPick(): Anno | null {
  const chosen = pick.value;
  if (!chosen) return null;
  return annos.value.find((item) => item.cfi === chosen.cfi || (chosen.section != null && chosen.start != null && chosen.end != null && item.section === chosen.section && item.start === chosen.start && item.end === chosen.end)) ?? null;
}

function underline(rects: DOMRect[], options: { color?: string; width?: number } = {}) {
  const svg = "http://www.w3.org/2000/svg";
  const g = document.createElementNS(svg, "g");
  g.setAttribute("fill", options.color ?? "#c4a35a");
  for (const { left, bottom, width } of rects) {
    const el = document.createElementNS(svg, "rect");
    el.setAttribute("x", String(left));
    el.setAttribute("y", String(bottom - (options.width ?? 2)));
    el.setAttribute("height", String(options.width ?? 2));
    el.setAttribute("width", String(width));
    g.append(el);
  }
  return g;
}

/** 页面笔记（底部“笔记”按钮写的）只记位置，不在书里画线 */
const isPageNote = (anno: Anno) => anno.id.startsWith("n");

async function paint() {
  const lost = new Set<string>();
  for (const anno of annos.value) {
    if (isPageNote(anno)) continue;
    try {
      await view?.addAnnotation({ value: anno.cfi });
    } catch {
      lost.add(anno.id);
    }
  }
  missing.value = lost;
  schedulePrefetch();
}

function blankNote(): ReadingDoc {
  return { book: fileName, title: title.value, author: authorName, preamble: "", summary: "", annos: [] };
}

function applyNote(doc: ReadingDoc) {
  noteDoc = {
    book: doc.book || fileName,
    title: doc.title || title.value,
    author: doc.author || authorName,
    preamble: doc.preamble ?? "",
    summary: doc.summary ?? "",
    annos: Array.isArray(doc.annos) ? doc.annos : [],
  };
  annos.value = noteDoc.annos;
  summary.value = noteDoc.summary;
}

/** 以前写在笔记库里的那一篇。只读一次，搬到手机上，不再改那个文件 */
async function importLegacyNote(): Promise<ReadingDoc | null> {
  if (!shelf.vaultId || !fileName) return null;
  const rel = readingNoteRel(title.value || bookStem(fileName), fileName, []);
  try {
    const md = await mobileApi.vaultTextRead(shelf.vaultId, rel);
    if (!md.trim()) return null;
    const doc = parseReadingNote(md);
    if (!doc.annos.length && !doc.summary.trim()) return null;
    return doc;
  } catch {
    return null;
  }
}

async function loadNotes() {
  if (!fileName) return;
  const epoch = ++notesEpoch;
  suspendMarkSync = true;
  try {
    const raw = await mobileApi.shelfReadNotes(props.id);
    if (epoch !== notesEpoch) return;
    if (raw.trim()) {
      applyNote(JSON.parse(raw) as ReadingDoc);
    } else {
      const legacy = await importLegacyNote();
      if (epoch !== notesEpoch) return;
      applyNote(legacy ?? blankNote());
      if (legacy) await mobileApi.shelfSaveNotes(props.id, JSON.stringify(noteDoc));
    }
  } catch (e) {
    if (epoch === notesEpoch) suspendMarkSync = false;
    throw e;
  } finally {
    if (epoch === notesEpoch) void finishNotes();
  }
}

async function finishNotes() {
  try {
    await backfillQuotes();
  } catch (e) {
    console.warn("补回划线原文失败", e);
  } finally {
    suspendMarkSync = false;
    void syncNativeMarks();
  }
}

/** 以前保存时把原文清掉了。还有章节偏移的话，按偏移从这一章把字补回去 */
async function backfillQuotes() {
  const targets = annos.value.filter((anno) => !isPageNote(anno) && !anno.quote.trim());
  if (!targets.length) return;
  const found: { id: string; quote: string; section: number; start: number; end: number }[] = [];
  for (const anno of targets) {
    let section = anno.section;
    let start = anno.start;
    let end = anno.end;
    if (section == null || start == null || end == null || end <= start) {
      const span = anno.cfi ? await spanFromCfi(anno.cfi) : null;
      if (!span) continue;
      section = span.section;
      start = span.start;
      end = span.end;
    }
    const quote = await quoteFromSpan(section, start, end);
    if (!quote) continue;
    found.push({ id: anno.id, quote, section, start, end });
  }
  if (!found.length) return;
  await commit((doc) => {
    for (const next of found) {
      const hit = doc.annos.find((item) => item.id === next.id);
      if (!hit || hit.quote.trim()) continue;
      hit.quote = next.quote;
      if (hit.section == null || hit.start == null || hit.end == null) {
        hit.section = next.section;
        hit.start = next.start;
        hit.end = next.end;
      }
    }
  });
}

async function quoteFromSpan(section: number, start: number, end: number): Promise<string> {
  if (end <= start || start < 0) return "";
  const sec = bookSections()[section];
  if (!sec?.createDocument) return "";
  let doc = chapterDocs.get(section);
  if (!doc) {
    try {
      doc = await sec.createDocument();
      chapterDocs.set(section, doc);
    } catch {
      return "";
    }
  }
  const plain = plainOf(doc);
  if (end > plain.length) return "";
  return plain.slice(start, end).replace(/[ \t]+\n/g, "\n").trim();
}

let noteWrite: Promise<unknown> = Promise.resolve();
function commit(change: (doc: ReadingDoc) => void) {
  const interrupted = suspendMarkSync;
  notesEpoch++;
  const run = noteWrite.then(async () => {
    if (!noteDoc.book) noteDoc.book = fileName;
    change(noteDoc);
    for (const anno of noteDoc.annos) {
      if (!anno.id.startsWith("n")) continue;
      delete anno.section;
      delete anno.start;
      delete anno.end;
    }
    await mobileApi.shelfSaveNotes(props.id, JSON.stringify(noteDoc));
    const next = noteDoc.annos.map((item) => ({ ...item }));
    noteDoc.annos = next;
    annos.value = next;
    summary.value = noteDoc.summary;
    if (interrupted) {
      suspendMarkSync = false;
      void syncNativeMarks();
    }
  });
  noteWrite = run.then(() => {}, () => {});
  return run;
}

const pickedAnno = computed(() => annoAtPick());

async function highlight(write: boolean) {
  const chosen = pick.value;
  if (!chosen) return;
  const old = pickedAnno.value;
  if (old) {
    clearPick();
    if (write) startEdit(old, false);
    return;
  }
  const anno: Anno = {
    id: `a${Date.now().toString(36)}`,
    cfi: chosen.cfi,
    time: new Date().toISOString(),
    quote: chosen.text,
    note: "",
    chapter: chapter.value || "正文",
    section: chosen.section,
    start: chosen.start,
    end: chosen.end,
  };
  clearPick();
  // 先在书页上画出并提示。写进云端要等网络，第一次还会建目录，等完再画就像点了没反应
  suspendMarkSync = true;
  annos.value = [...annos.value, anno];
  paintKnownMarks();
  if (write) startEdit(anno, false);
  else toast("已划线");
  try {
    await commit((doc) => {
      if (!doc.annos.some((item) => item.id === anno.id)) doc.annos.push(anno);
    });
    const painted = view?.addAnnotation({ value: anno.cfi });
    if (nativeOn.value) void painted?.catch((e) => console.warn("书页划线失败", e));
    else await painted;
  } catch (e) {
    annos.value = annos.value.filter((item) => item.id !== anno.id);
    paintKnownMarks();
    if (write) closeEditor();
    toast(e instanceof Error ? e.message : String(e));
  } finally {
    suspendMarkSync = false;
    void syncNativeMarks();
  }
}

/** 用已经记下的字符位置马上画黄线，不等按 CFI 再找一遍 */
function paintKnownMarks() {
  const bridge = nativeBridge();
  if (!bridge || !nativeOn.value) return;
  const spans = annos.value.flatMap((anno) =>
    !isPageNote(anno) && anno.section != null && anno.start != null && anno.end != null && anno.end > anno.start
      ? [{ s: anno.section, a: anno.start, b: anno.end }]
      : [],
  );
  try {
    bridge.setMarks(JSON.stringify(spans));
  } catch {
    /* 桌面没有这个接口 */
  }
}

function closeEditor() {
  editing.value = null;
  editingSummary.value = false;
}

function startEdit(anno: Anno, isNew: boolean) {
  editingSummary.value = false;
  editing.value = { anno, isNew };
  draft.value = anno.note;
}

function editSummary() {
  sheet.value = "";
  chrome.value = false;
  editing.value = null;
  editingSummary.value = true;
  draft.value = summary.value;
}

/** 底部“笔记”：写一条感悟，不摘录这一页的原文，也不在书里画线 */
function writePageNote() {
  if (!currentCfi.value) {
    toast("书还在打开");
    return;
  }
  chrome.value = false;
  startEdit(
    {
      id: `n${Date.now().toString(36)}`,
      cfi: currentCfi.value,
      time: new Date().toISOString(),
      quote: "",
      note: "",
      chapter: chapter.value || "正文",
    },
    true,
  );
}

async function saveDraft() {
  if (editingSummary.value) {
    const text = draft.value.trim();
    try {
      await commit((doc) => {
        doc.summary = text;
      });
      closeEditor();
      toast(text ? "已保存" : "已清空");
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e));
    }
    return;
  }
  const current = editing.value;
  if (!current) return;
  const text = draft.value.trim();
  if (current.isNew && !text) {
    toast("先写一点内容");
    return;
  }
  try {
    await commit((doc) => {
      if (current.isNew) {
        doc.annos.push({ ...current.anno, note: text });
        return;
      }
      const hit = doc.annos.find((a) => a.id === current.anno.id);
      if (hit) hit.note = text;
    });
    closeEditor();
    toast("已保存");
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e));
  }
}

async function removeAnno(anno: Anno) {
  const line = !isPageNote(anno);
  const ok = await ask({
    title: line ? "删除这条划线？" : "删除这条心得？",
    message: line ? "划线和心得会一起删掉。" : "这条心得会删掉。",
    ok: "删除",
    danger: true,
  });
  if (!ok) return;
  clearPick();
  try {
    await commit((doc) => {
      doc.annos = doc.annos.filter((a) => a.id !== anno.id);
    });
    if (!isPageNote(anno)) await view?.deleteAnnotation({ value: anno.cfi });
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e));
  }
}

/** 以前写在云端书架 .spark/bookmarks.json 里、按文件名分组的书签。只读一次 */
async function importLegacyMarks(): Promise<Bookmark[]> {
  if (!shelf.vaultId || !fileName) return [];
  try {
    const raw = await mobileApi.shelfTextRead(shelf.vaultId, shelf.remoteDir, ".spark/bookmarks.json");
    if (!raw.trim()) return [];
    const all = JSON.parse(raw) as Record<string, Bookmark[]>;
    return Array.isArray(all[fileName]) ? all[fileName] : [];
  } catch {
    return [];
  }
}

async function loadMarks() {
  if (!fileName) return;
  const raw = await mobileApi.shelfReadBookmarks(props.id);
  if (raw.trim()) {
    const parsed = JSON.parse(raw) as Bookmark[];
    marks.value = Array.isArray(parsed) ? parsed : [];
    return;
  }
  const legacy = await importLegacyMarks();
  marks.value = legacy;
  if (legacy.length) await mobileApi.shelfSaveBookmarks(props.id, JSON.stringify(legacy));
}

async function saveMarks(next: Bookmark[], prev: Bookmark[]) {
  try {
    await mobileApi.shelfSaveBookmarks(props.id, JSON.stringify(next));
  } catch (e) {
    marks.value = prev;
    toast(e instanceof Error ? e.message : String(e));
  }
}

const marked = computed(() => marks.value.some((b) => b.cfi === currentCfi.value));

function onNoteClick(anno: Anno) {
  if (swiped.value === anno.id) {
    swiped.value = null;
    return;
  }
  openedNoteId.value = anno.id;
}

async function onBookmark() {
  if (!currentCfi.value) {
    toast("书还在打开");
    return;
  }
  const prev = marks.value;
  const adding = !marked.value;
  const next = toggleBookmark(prev, {
    cfi: currentCfi.value,
    label: chapter.value || "正文",
    excerpt: excerpt.value,
    fraction: fraction.value,
    createdMs: Date.now(),
  });
  marks.value = next;
  toast(adding ? "已加书签" : "已去掉书签");
  await saveMarks(next, prev);
}

async function removeMark(mark: Bookmark) {
  swiped.value = null;
  const prev = marks.value;
  const next = prev.filter((b) => b.id !== mark.id);
  marks.value = next;
  await saveMarks(next, prev);
}

/* 书签左滑：这一行跟着手指走，松手时超过一半就停在露出“删除”的位置 */
const MARK_DEL = 84;
const markDrag = ref<{ id: string; x: number; y: number; dx: number; horizontal: boolean | null } | null>(null);
function markStart(e: TouchEvent, id: string) {
  if (swiped.value && swiped.value !== id) swiped.value = null;
  const t = e.touches[0];
  markDrag.value = { id, x: t.clientX, y: t.clientY, dx: swiped.value === id ? -MARK_DEL : 0, horizontal: null };
}
function markMove(e: TouchEvent) {
  const d = markDrag.value;
  if (!d) return;
  const t = e.touches[0];
  const dx = t.clientX - d.x;
  const dy = t.clientY - d.y;
  if (d.horizontal == null) {
    if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
    d.horizontal = Math.abs(dx) > Math.abs(dy);
  }
  if (!d.horizontal) return;
  e.preventDefault();
  const base = swiped.value === d.id ? -MARK_DEL : 0;
  d.dx = Math.min(0, Math.max(-MARK_DEL - 24, base + dx));
}
function markEnd() {
  const d = markDrag.value;
  markDrag.value = null;
  if (!d?.horizontal) return;
  swiped.value = d.dx < -MARK_DEL / 2 ? d.id : null;
}
function markShift(id: string): string {
  const d = markDrag.value;
  if (d?.id === id && d.horizontal) return `translateX(${d.dx}px)`;
  return swiped.value === id ? `translateX(-${MARK_DEL}px)` : "";
}

function askAi(text: string) {
  clearPick();
  open({ t: "ai", quote: text });
}

async function copyPick() {
  const text = pick.value?.text ?? "";
  clearPick();
  const copied = await copyPlainText(text);
  toast(copied.ok ? "已复制" : `复制失败：${copied.reason}`);
}

function toggleNight() {
  theme.value = palette.value.dark ? "浅色" : "夜读";
}

function dateLabel(iso: string) {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? timeLabel(ms) : "";
}
</script>

<template>
  <div class="page bare ebook" :class="{ scrolled, chromed: chrome }" :style="themeVars">
    <div ref="host" class="ebook-view" :class="{ hidden: !ready, native: nativeOn }"></div>
    <div v-if="!ready && !error" class="ebook-loading">正在打开…</div>
    <div v-if="error" class="m-empty">打不开这本书：{{ error }}</div>
    <div v-if="shownRibbon && !chrome" class="ebook-ribbon" aria-hidden="true"></div>

    <Transition name="ebook-top">
      <div v-if="chrome" class="ebook-top">
        <button class="ib" title="返回书架" @click="leave"><Icon name="back" /></button>
        <b class="grow">{{ title }}</b>
        <button class="ib" :class="{ on: marked }" :title="marked ? '去掉书签' : '加书签'" @click="onBookmark">
          <Icon name="bookmark" :style="{ fill: marked ? 'currentColor' : 'none' }" />
        </button>
        <button class="ib ask" title="问 AI" @click="open({ t: 'ai' })"><Icon name="spark" /></button>
        <button v-if="sourceLinked" class="ib" :class="{ on: sourceJob?.running }" title="下载" @click="sheet = 'download'"><Icon name="down" /></button>
      </div>
    </Transition>

    <Transition name="ebook-bottom">
      <div v-if="chrome" class="ebook-bottom">
        <div class="reading-location"><span>{{ shownChapter }}</span><span>{{ shownPercent }}%</span></div>
        <div class="ebook-slider">
          <button @click="stepChapter(-1)">上一章</button>
          <span class="track">
            <input
              type="range"
              aria-label="全书阅读进度"
              min="0"
              max="100"
              :value="dragging ?? Math.round(fraction * 100)"
              @input="onScrub"
              @change="onScrubEnd"
            />
            <span v-if="dragging != null" class="ebook-bub" :style="{ left: dragging + '%' }">{{ scrubText }}</span>
          </span>
          <button @click="stepChapter(1)">下一章</button>
        </div>
        <button v-if="returnSpot" class="ebook-back" @click="restore">↩ 回到 {{ Math.round(returnSpot.fraction * 100) }}%</button>
        <div class="ebook-tools">
          <button @click="openPanel('toc')"><Icon name="outline" />目录</button>
          <button @click="writePageNote"><Icon name="pen" />笔记</button>
          <button @click="sheet = 'settings'"><Icon name="aa" />设置</button>
          <button @click="toggleNight"><Icon :name="palette.dark ? 'sun' : 'moon'" />{{ palette.dark ? "日间" : "夜读" }}</button>
        </div>
      </div>
    </Transition>

    <div v-if="!chrome" class="ebook-foot"><span>{{ shownChapter }}</span><span v-if="(nativeOn || pdfOn) && shownPages > 0">{{ shownPage }}/{{ shownPages }}</span><span v-else>{{ shownPercent }}%</span></div>

    <div v-if="pick && !nativeOn" class="sel-menu" :class="{ below: pick.below }" :style="{ top: pick.top + 'px', left: pick.left + 'px' }">
      <template v-if="pickedAnno">
        <button @click="highlight(true)">{{ pickedAnno.note ? "编辑想法" : "写想法" }}</button>
        <button @click="copyPick">复制</button>
        <button @click="askAi(pick.text)">问 AI</button>
        <button class="dgr" @click="removeAnno(pickedAnno)">删除划线</button>
      </template>
      <template v-else>
        <button @click="highlight(false)">划线</button>
        <button @click="highlight(true)">写想法</button>
        <button @click="copyPick">复制</button>
        <button @click="askAi(pick.text)">问 AI</button>
      </template>
    </div>

    <div v-if="editing || editingSummary" class="m-ovl">
      <div class="mask" @click="closeEditor"></div>
      <div class="sheet note-sheet">
        <div class="grab"></div>
        <textarea v-model="draft" class="note-input" rows="5" :placeholder="editingSummary ? '写下读完后的总结' : '写下感悟'" autofocus></textarea>
        <p class="note-hint">保存在这台手机</p>
        <div class="note-btns">
          <button class="btn" @click="closeEditor">取消</button>
          <button class="btn pri" @click="saveDraft">保存</button>
        </div>
      </div>
    </div>

    <div v-if="sheet" class="m-ovl">
      <div class="mask" @click="sheet = ''"></div>
      <div class="sheet" :class="{ 'panel-sheet': sheet === 'panel' }">
        <div class="grab"></div>
        <template v-if="sheet === 'panel'">
          <div class="seg panel-tabs">
            <button :class="{ on: tab === 'toc' }" @click="openPanel('toc')">目录</button>
            <button :class="{ on: tab === 'search' }" @click="openPanel('search')">搜索</button>
            <button :class="{ on: tab === 'notes' }" @click="tab = 'notes'; openedNoteId = null">笔记 {{ noteCount }}</button>
            <button :class="{ on: tab === 'marks' }" @click="tab = 'marks'">书签 {{ marks.length }}</button>
          </div>
          <div class="panel-body">
            <div v-if="tab === 'toc'" ref="tocList">
              <button
                v-for="(item, i) in toc"
                :key="item.href + i"
                class="toc-row"
                :class="{ on: i === currentTocIndex, later: sourceLater(item.href) }"
                :style="{ paddingLeft: 16 + item.depth * 16 + 'px' }"
                @click="goTo(item.href)"
              >
                <span class="t"><i v-if="i === currentTocIndex">●</i>{{ item.label }}</span>
                <span v-if="item.percent != null" class="pct">{{ item.percent }}%</span>
              </button>
              <p v-if="!toc.length" class="ghint">这本书没有目录</p>
            </div>
            <div v-else-if="tab === 'search'">
              <input ref="findInput" v-model="query" class="find-input" type="search" enterkeyhint="search" placeholder="在这本书里找" />
              <button v-for="(hit, i) in searchHits" :key="hit.index + ':' + hit.offset + ':' + i" class="note-row" @click="goSearchHit(hit)">
                <span class="n">{{ hit.excerpt }}</span>
                <span v-if="hit.chapter" class="hint">{{ hit.chapter }}</span>
              </button>
              <p v-if="!query.trim()" class="ghint">输入要找的字</p>
              <p v-else-if="query.trim() !== searchFor" class="ghint">正在找…</p>
              <p v-else-if="!searchHits.length && indexing" class="ghint">正在读后面的章节</p>
              <p v-else-if="!searchHits.length" class="ghint">没有找到</p>
              <p v-else-if="indexing" class="ghint">后面的章节还在读</p>
            </div>
            <div v-else-if="tab === 'notes' && openedNote" class="note-view">
              <button class="back" @click="openedNoteId = null">返回</button>
              <p class="hint">{{ openedNote.chapter || "正文" }} · {{ dateLabel(openedNote.time) }}</p>
              <p v-if="openedNote.quote.trim()" class="q">{{ openedNote.quote }}</p>
              <p v-if="openedNote.note.trim()" class="n">{{ `心得：\n${openedNote.note}` }}</p>
              <p v-if="!openedNote.quote.trim() && !openedNote.note.trim()" class="ghint">这条笔记没有文字</p>
            </div>
            <div v-else-if="tab === 'notes'">
              <div class="sec">总结</div>
              <button class="note-row" @click="editSummary">
                <span :class="summary.trim() ? 'n' : 'hint'">{{ summary.trim() || "读完后写一段总结" }}</span>
              </button>
              <div class="sec">笔记</div>
              <div v-for="anno in noteItems" :key="anno.id" class="mark-row" :class="{ open: swiped === anno.id, dragging: markDrag?.id === anno.id && markDrag.horizontal }">
                <button class="mark-del" @click="removeAnno(anno)"><Icon name="x" :size="18" />删除</button>
                <button
                  class="mark-main"
                  :class="{ lost: missing.has(anno.id) }"
                  :style="{ transform: markShift(anno.id) }"
                  @touchstart.passive="markStart($event, anno.id)"
                  @touchmove="markMove"
                  @touchend="markEnd"
                  @touchcancel="markEnd"
                  @contextmenu.prevent
                  @click="onNoteClick(anno)"
                >
                  <span v-if="anno.quote.trim()" class="q">{{ anno.quote }}</span>
                  <span v-if="anno.note.trim()" class="n">{{ `心得：\n${anno.note}` }}</span>
                  <span class="hint">{{ missing.has(anno.id) ? "在书中找不到这段文字" : dateLabel(anno.time) }}</span>
                </button>
              </div>
              <p v-if="!noteItems.length" class="ghint">还没有划线。选中文字可以划一下，也可以点底部「笔记」写一条。</p>
            </div>
            <div v-else>
              <div v-for="mark in marks" :key="mark.id" class="mark-row" :class="{ open: swiped === mark.id, dragging: markDrag?.id === mark.id && markDrag.horizontal }">
                <button class="mark-del" @click="removeMark(mark)"><Icon name="x" :size="18" />删除</button>
                <button
                  class="mark-main"
                  :style="{ transform: markShift(mark.id) }"
                  @touchstart.passive="markStart($event, mark.id)"
                  @touchmove="markMove"
                  @touchend="markEnd"
                  @touchcancel="markEnd"
                  @click="swiped === mark.id ? (swiped = null) : goTo(mark.cfi)"
                >
                  <span class="t">{{ mark.label }} · {{ Math.round(mark.fraction * 100) }}%</span>
                  <span class="hint">{{ mark.excerpt ? `“${mark.excerpt}…” · ` : "" }}{{ timeLabel(mark.createdMs) }}</span>
                </button>
              </div>
              <p v-if="!marks.length" class="ghint">还没有书签。点顶部的书签图标给当前页加书签。</p>
            </div>
          </div>
        </template>
        <template v-else-if="sheet === 'settings'">
          <div class="sheet-head">
            <h2>阅读设置</h2>
            <button class="ib" aria-label="关闭阅读设置" @click="sheet = ''"><Icon name="x" :size="19" /></button>
          </div>
          <div class="seglabel">字号</div>
          <div class="seg"><button @click="size = Math.max(12, size - 1)">A−</button><button class="on">{{ size }}</button><button @click="size = Math.min(32, size + 1)">A＋</button></div>
          <div class="seglabel">行距</div>
          <div class="seg"><button v-for="n in (['紧凑', '标准', '宽松'] as const)" :key="n" :class="{ on: leading === n }" @click="leading = n">{{ n }}</button></div>
          <div class="seglabel">页边距</div>
          <div class="seg"><button v-for="n in (['窄', '标准', '宽'] as const)" :key="n" :class="{ on: margin === n }" @click="margin = n">{{ n }}</button></div>
          <div class="seglabel">主题</div>
          <div class="theme-picker">
            <button v-for="(p, n) in READER_THEMES" :key="n" :aria-pressed="theme === n" @click="theme = n">
              <span :style="{ background: p.bg, color: p.accent }"><Icon v-if="theme === n" name="check" :size="20" /></span>
              {{ n }}
            </button>
          </div>
          <template v-if="!pdfBook">
            <div class="seglabel">翻页方式</div>
            <div class="seg"><button v-for="n in (['左右翻页', '上下滚动'] as const)" :key="n" :class="{ on: flow === n }" @click="flow = n">{{ n }}</button></div>
            <template v-if="flow === '左右翻页'">
              <div class="seglabel">翻页动画</div>
              <div class="seg"><button v-for="n in TURN_ANIMS" :key="n" :class="{ on: turnAnim === n }" @click="turnAnim = n">{{ n }}</button></div>
              <p class="ghint seg-hint">点屏幕两侧或左右滑动都能翻页。覆盖是旧页滑走，或上一页从左边盖上来</p>
            </template>
            <div class="seglabel">字体</div>
            <div class="seg"><button v-for="n in (['书籍自带', '宋体', '楷体'] as const)" :key="n" :class="{ on: font === n }" @click="font = n">{{ n }}</button></div>
          </template>
          <p v-if="pdfBook" class="ghint">PDF 按原样显示，左右滑动或点两侧翻页。双指捏合或双击可以放大，放大后单指拖动查看。字号、行距和页边距对它不起作用。</p>
          <div class="sheet-done"><button class="btn pri block" @click="sheet = ''">完成</button></div>
        </template>
        <template v-else-if="sheet === 'download'">
          <h2>下载</h2>
          <p v-if="sourceJob?.running" class="ghint" style="padding: 0 16px 8px">正在下载 {{ sourceJob.done }} / {{ sourceJob.total }}<template v-if="sourceJob.title"> · {{ sourceJob.title }}</template></p>
          <p v-else-if="sourceJob && sourceJob.failed" class="ghint" style="padding: 0 16px 8px">{{ sourceJob.failed }} 章失败，可以再下一次</p>
          <p v-else class="ghint" style="padding: 0 16px 8px">下载在后台进行，不用等下完再看。当前：{{ chapter || "开头" }}</p>
          <button class="row" :disabled="sourceSwitching" @click="downloadRest">
            <span class="main"><div class="name">从当前章节下载后续</div><div class="sub">从这一章开始，把还没下载的章节抓到本地</div></span>
          </button>
          <button class="row" :disabled="sourceSwitching" @click="downloadWhole">
            <span class="main"><div class="name">下载整本</div><div class="sub">从第一章开始，已经下过的会跳过</div></span>
          </button>
          <button v-if="sourceJob?.running" class="row dgr" @click="stopSourceDownload">停止下载</button>
          <div class="sec">切换书源</div>
          <p class="ghint" style="padding: 0 16px 8px">已搜 {{ sourceSeekDone }} / {{ sourceSeekTotal }}</p>
          <p v-if="sourceSwitching" class="ghint" style="padding: 0 16px 8px">正在换书源，这一页可以继续看</p>
          <button v-for="hit in sourceHits" :key="hit.source.bookSourceUrl" class="row" :disabled="sourceSwitching" @click="switchSourceHit(hit)">
            <span class="main">
              <div class="name">{{ plainText(hit.source.bookSourceName) || hit.source.bookSourceName }}</div>
              <div class="sub">{{ plainText(hit.name) || hit.name }}</div>
              <div v-if="plainText(hit.lastChapter)" class="sub">{{ plainText(hit.lastChapter) }}</div>
            </span>
          </button>
        </template>
      </div>
    </div>
    <div v-if="currentOverlay?.t === 'ai'" class="m-ovl"><AiSheet :quote="currentOverlay.quote" /></div>
  </div>
</template>
