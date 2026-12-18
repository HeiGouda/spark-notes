<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { convertFileSrc } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import Icon from "./Icon.vue";
import { deskApi, type ReadPoint } from "../lib/deskApi";
import { READ_FONT_MAX, READ_FONT_MIN, READ_LEADING_MAX, READ_LEADING_MIN, READ_LEADING_STEP, READ_MARGIN_MAX, READ_MARGIN_MIN, READ_MARGIN_STEP, activeTocIndex, bookKeyAction, chapterPlace, chapterSpan, cfiSection, formatDeskLeading, hitOccurrence, matchOffset, nextTocOpen, tocOpenAfterPointer, openFailText, pdfGrabAction, pdfGrabEligible, pdfGrabNudge, pdfSideButtons, progressWriteMs, readerZoomed, readingColumn, scrollItemToCenter, textSelected, tocItemPercent, type ReadFlow, type ReadFont } from "../lib/deskShelf";
import { submittedFindQuery } from "../lib/readerPerf";
import { bookStem } from "../mobile/shelf";
import { decodeTxt, txtBook } from "../mobile/reader/txt";
import { READER_THEMES, isReaderTheme, readerChromeVars, readerCss, type ReaderFont } from "../mobile/reader/style";
import { horizontalPunct } from "../mobile/reader/punct";
import serifFont from "../mobile/fonts/NotoSerifSC-Regular-gb2312.woff2?url";
import kaiFont from "../mobile/fonts/LXGWWenKai-Regular-gb2312.woff2?url";
import { dispatchShortcut, isEnabled, runCommand } from "../lib/commands";
import { useNoticeStore } from "../stores/notice";
import { useReadingStore } from "../stores/reading";
import { useSettingsStore } from "../stores/settings";
import { useUiStore } from "../stores/ui";

interface TocItem { id?: number; label?: string; href?: unknown; subitems?: TocItem[] }
interface FoliateView extends HTMLElement {
  open: (book: unknown) => Promise<void>;
  init: (o: { lastLocation?: string; showTextStart?: boolean }) => Promise<void>;
  goTo: (target: unknown) => Promise<void>;
  goToFraction: (frac: number) => Promise<void>;
  getSectionFractions?: () => number[];
  resolveNavigation: (target: string) => { index?: number } | Promise<{ index?: number } | null | undefined> | null | undefined;
  next: () => Promise<void>;
  prev: () => Promise<void>;
  close: () => void;
  search: (opts: { query: string }) => AsyncIterable<SearchYield>;
  clearSearch: () => void;
  addAnnotation: (a: { value: string }) => Promise<unknown>;
  deleteAnnotation: (a: { value: string }) => Promise<unknown>;
  book: { toc?: TocItem[]; rendition?: { layout?: string; spread?: string } };
  renderer?: HTMLElement & {
    getContents?: () => { index: number; doc: Document }[];
    setStyles?: (css: string) => void;
    scrollBy?: (x: number, y: number) => void;
    commitZoom?: (zoom: number, fx: number, fy: number, x: number, y: number) => void;
    nudge?: (dx: number, dy: number) => void;
    atStart?: boolean;
    atEnd?: boolean;
    page?: number;
    pages?: number;
    scrolled?: boolean;
    start?: number;
    viewSize?: number;
    index?: number;
    prevSection?: () => Promise<unknown>;
    nextSection?: () => Promise<unknown>;
  };
  isFixedLayout: boolean;
}
type Excerpt = { pre?: string; match?: string; post?: string };
type SearchYield =
  | "done"
  | { progress?: number; cfi?: string; excerpt?: Excerpt; label?: string; subitems?: { cfi: string; excerpt?: Excerpt }[] };
interface Hit { cfi: string; text: string }

const FONT_FILES = { serif: new URL(serifFont, location.href).href, kai: new URL(kaiFont, location.href).href };
const MARK = "foliate-search:";

const reading = useReadingStore();
const ui = useUiStore();
const settings = useSettingsStore();
const notice = useNoticeStore();
const tab = computed(() => reading.activeBook);
const host = ref<HTMLElement | null>(null);
const pageEl = ref<HTMLElement | null>(null);
const error = ref("");
const opening = ref(true);
const ready = ref(false);
const footnote = ref("");
const tocOpen = ref(false);
const tocEl = ref<HTMLElement | null>(null);
const settingsOpen = ref(false);
const findOpen = ref(false);
const findInput = ref<HTMLInputElement | null>(null);
const query = ref("");
const hits = ref<Hit[]>([]);
const hitAt = ref(0);
const finding = ref(false);
const searched = ref(false);
const toc = ref<{ id: number | null; label: string; href: string; depth: number; percent: number | null; index: number | null }[]>([]);
const chapterHref = ref("");
const chapterTocId = ref<number | null>(null);
const currentSection = ref<number | null>(null);
const currentTocIndex = computed(() =>
  activeTocIndex(toc.value, { id: chapterTocId.value, href: chapterHref.value, section: currentSection.value }),
);
const hint = ref("");
const zoomSrc = ref("");
const grabOn = ref(false);
const grabbing = ref(false);
const pageEdge = ref({ atStart: false, atEnd: false });
/** 翻页按钮占掉的左右空档。正文从这里往里排，不压到按钮上。 */
const TURN_LANE = 64;
const pdfSides = computed(() => pdfSideButtons({
  pdf: /\.pdf$/i.test(tab.value?.fileName ?? ""),
  mode: tab.value ? reading.bookFlow(tab.value.id, tab.value.fixed) : "scroll",
  atStart: pageEdge.value.atStart,
  atEnd: pageEdge.value.atEnd,
}));
const flowLabel = computed(() => (tab.value && reading.bookFlow(tab.value.id, tab.value.fixed) === "page" ? "左右翻页" : "上下滚动"));
const readPalette = computed(() => READER_THEMES[reading.readerTheme]);
const toolbarStyle = computed(() => ({ ...readerChromeVars(readPalette.value), background: readPalette.value.bg }));
const pageStyle = computed(() => ({ background: readPalette.value.bg, "--turn-lane": pdfSides.value.show ? `${TURN_LANE}px` : "0px" }));

let view: FoliateView | null = null;
let marked = "";
let hintTimer = 0;
let findGen = 0;
const findProgress = ref(0);
let submittedQuery = "";
let wheelAcc = 0;
let fontAcc = 0;
let alive = true;
let mountedId = "";
let userMoved = false;
let latestUser: ReadPoint | null = null;
let pdfMark: { query: string; nth: number; index: number } | null = null;
let grabDragged = false;
let grabX = 0;
let grabY = 0;
// 只访问渲染器当前持有的页，避免整本书读完后仍引用所有卸载的 iframe。
function visiblePages() {
  return view?.renderer?.getContents?.() ?? [];
}
const wiredDocs = new WeakSet<Document>();

function markMoved() {
  userMoved = true;
}

function closeSettings() {
  settingsOpen.value = false;
}

function onSettingsEsc(e: KeyboardEvent) {
  if (!settingsOpen.value) return;
  closeSettings();
  e.preventDefault();
  e.stopPropagation();
}

function pickTheme(name: string) {
  if (isReaderTheme(name)) void reading.setReaderTheme(name);
}

function showHint(text: string) {
  hint.value = text;
  window.clearTimeout(hintTimer);
  hintTimer = window.setTimeout(() => { hint.value = ""; }, 800);
}

function closePops() {
  tocOpen.value = settingsOpen.value = false;
  footnote.value = "";
}

function atBookEdge(dir: 1 | -1): boolean {
  const edge = view?.renderer;
  return !!(dir > 0 ? edge?.atEnd : edge?.atStart);
}

async function turnPage(dir: 1 | -1) {
  if (!view) return;
  if (atBookEdge(dir)) {
    showHint(dir > 0 ? "最后一页" : "第一页");
    return;
  }
  markMoved();
  await (dir > 0 ? view.next() : view.prev());
}

function chapterPlaceNow(fixedNow: boolean, paged: boolean, section?: { current?: number; total?: number }): string {
  const r = view?.renderer;
  if (!r) return "";
  if (fixedNow && typeof section?.current === "number" && typeof section.total === "number") {
    const starts = toc.value.map((item) => item.index).filter((n): n is number => typeof n === "number");
    const span = chapterSpan(section.current, starts, section.total);
    return span ? chapterPlace({ paged: true, page: span.page, pages: span.pages }) : "";
  }
  if (!fixedNow && r.scrolled) {
    const size = r.viewSize ?? 0;
    if (!(size > 0)) return "";
    return chapterPlace({ paged: false, within: (r.start ?? 0) / size });
  }
  if (paged && !fixedNow) {
    const pages = r.pages ?? 0;
    const page = r.page ?? 0;
    const total = pages - 2;
    if (total < 1 || page < 1 || page > total) return "";
    return chapterPlace({ paged: true, page, pages: total });
  }
  return "";
}

async function fillToc(node: FoliateView) {
  const items = flatToc(node.book.toc);
  const fractions = node.getSectionFractions?.() ?? [];
  const out: { id: number | null; label: string; href: string; depth: number; percent: number | null; index: number | null }[] = [];
  for (const item of items) {
    let index: number | null = null;
    try {
      const resolved = await Promise.resolve(node.resolveNavigation(item.href));
      if (resolved && typeof resolved.index === "number") index = resolved.index;
    } catch {
      index = null;
    }
    out.push({ ...item, index, percent: tocItemPercent(index, fractions) });
  }
  toc.value = out;
}

async function goSection(dir: 1 | -1) {
  if (!view) return;
  const at = currentTocIndex.value;
  if (at >= 0) {
    let step = at + dir;
    while (step >= 0 && step < toc.value.length && !toc.value[step].href) step += dir;
    const next = toc.value[step];
    if (!next) {
      showHint(dir < 0 ? "第一页" : "最后一页");
      return;
    }
    markMoved();
    await view.goTo(next.href);
    return;
  }
  const renderer = view.renderer;
  const hop = dir < 0 ? renderer?.prevSection : renderer?.nextSection;
  if (hop) {
    markMoved();
    await hop.call(renderer);
    return;
  }
  if (view.isFixedLayout) {
    const index = renderer?.index ?? 0;
    if (index + dir < 0) {
      showHint("第一页");
      return;
    }
    markMoved();
    await view.goTo(index + dir);
  }
}

async function goBookEdge(edge: "start" | "end") {
  if (!view) return;
  markMoved();
  await view.goToFraction(edge === "start" ? 0 : 1);
}

let laidView: FoliateView | null = null;
let layoutKey = "";

function applyLayout() {
  const r = view?.renderer;
  if (!r || !tab.value || !view) return;
  if (view !== laidView) {
    laidView = view;
    layoutKey = "";
  }
  const colors = READER_THEMES[reading.readerTheme];
  if (view.isFixedLayout) {
    const fixedKey = `fixed:${colors.bg}`;
    if (layoutKey === fixedKey) return;
    layoutKey = fixedKey;
    r.style.background = colors.bg;
    r.removeAttribute("data-leading");
    return;
  }
  const lane = pdfSides.value.show ? TURN_LANE : 0;
  const pageWidth = pageEl.value?.clientWidth ?? host.value?.clientWidth ?? 0;
  const box = readingColumn(reading.margin, reading.size, Math.max(0, pageWidth - lane * 2));
  const mode: ReadFlow = reading.bookFlow(tab.value.id, false);
  const key = `${box.maxInline}|${box.vertMargin}|${mode}|${reading.size}|${reading.leading}|${reading.font}|${reading.readerTheme}`;
  if (key === layoutKey) return;
  layoutKey = key;
  r.style.background = colors.bg;
  // 栏宽最后写。它会触发布局；行距样式要先写上，否则竖排书会按旧方向排完就不再重排
  r.setAttribute("data-leading", formatDeskLeading(reading.leading));
  r.setAttribute("flow", mode === "scroll" ? "scrolled" : "paginated");
  r.setAttribute("max-column-count", "1");
  r.setAttribute("gap", "0%");
  r.setAttribute("margin", box.vertMargin);
  r.removeAttribute("animated");
  r.setStyles?.(readerCss({
    palette: colors,
    size: reading.size,
    leading: reading.leading,
    font: reading.font as ReaderFont,
    files: reading.font === "书籍自带" ? undefined : FONT_FILES,
    horizontal: true,
    desk: true,
  }));
  r.setAttribute("max-inline-size", box.maxInline);
}

function zoomed(): boolean {
  const r = view?.renderer;
  if (!r) return false;
  return readerZoomed(r.getAttribute("zoom"), Number(r.dataset.fitScale) || 0);
}

function selecting(doc?: Document | null): boolean {
  const docs: Document[] = [];
  if (doc) docs.push(doc);
  for (const item of visiblePages()) if (item.doc !== doc) docs.push(item.doc);
  const outer = pageEl.value?.ownerDocument;
  if (outer) docs.push(outer);
  return textSelected(docs.map((item) => {
    const sel = item.getSelection();
    return { collapsed: !sel || sel.isCollapsed, text: sel?.toString() ?? "" };
  }));
}

// iframe 的元素和主窗口使用不同的构造函数，不能跨窗口用 instanceof 判断。
function frameElement(t: EventTarget | null): Element | null {
  return (t as Node | null)?.nodeType === Node.ELEMENT_NODE ? t as Element : null;
}

function typingTarget(t: EventTarget | null): boolean {
  return !!frameElement(t)?.closest("input, textarea");
}

function blocksBookKeys(t: EventTarget | null): boolean {
  return !!frameElement(t)?.closest("input, textarea, .book-find, .set-pop");
}

function flatToc(items: TocItem[] = [], depth = 0, out: { id: number | null; label: string; href: string; depth: number }[] = []) {
  for (const item of items) {
    out.push({
      id: typeof item.id === "number" ? item.id : null,
      label: horizontalPunct((item.label ?? "").trim()) || "（无标题）",
      href: String(item.href ?? ""),
      depth,
    });
    if (Array.isArray(item.subitems)) flatToc(item.subitems, depth + 1, out);
  }
  return out;
}

function excerptText(excerpt?: Excerpt): string {
  if (!excerpt) return "";
  return `${excerpt.pre ?? ""}${excerpt.match ?? ""}${excerpt.post ?? ""}`.replace(/\s+/g, " ").trim();
}

function clearPdfMarks() {
  for (const { doc } of visiblePages()) doc.querySelectorAll(".spark-hit").forEach((el) => el.remove());
}

function textParts(root: Node): { node: Text; start: number }[] {
  const doc = root.ownerDocument ?? document;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const parts: { node: Text; start: number }[] = [];
  let length = 0;
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    parts.push({ node, start: length });
    length += node.length;
  }
  return parts;
}

function pointIn(parts: { node: Text; start: number }[], offset: number, inclusiveEnd: boolean): { node: Text; offset: number } | null {
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    const len = part.node.data.length;
    const nodeEnd = part.start + len;
    const inside = inclusiveEnd ? offset > part.start && offset <= nodeEnd : offset >= part.start && offset < nodeEnd;
    if (inside) return { node: part.node, offset: offset - part.start };
    if (!inclusiveEnd && i === parts.length - 1 && offset === nodeEnd) return { node: part.node, offset: len };
  }
  if (inclusiveEnd && parts.length) {
    const last = parts[parts.length - 1];
    if (offset === last.start + last.node.data.length) return { node: last.node, offset: last.node.data.length };
  }
  return null;
}

function paintPdf(doc: Document, queryText: string, nth: number) {
  clearPdfMarks();
  const root = doc.querySelector(".textLayer") ?? doc.body;
  if (!root) return;
  const parts = textParts(root);
  const full = parts.map((part) => part.node.data).join("");
  const found = matchOffset(full, queryText, nth);
  if (!found) return;
  const start = pointIn(parts, found.start, false);
  const end = pointIn(parts, found.end, true);
  if (!start || !end) return;
  const range = doc.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  const host = root;
  const base = host.getBoundingClientRect();
  for (const rect of range.getClientRects()) {
    if (rect.width < 0.5 && rect.height < 0.5) continue;
    const mark = doc.createElement("div");
    mark.className = "spark-hit";
    mark.style.position = "absolute";
    mark.style.left = `${rect.left - base.left + host.scrollLeft}px`;
    mark.style.top = `${rect.top - base.top + host.scrollTop}px`;
    mark.style.width = `${rect.width}px`;
    mark.style.height = `${rect.height}px`;
    mark.style.background = "rgba(255, 196, 0, .45)";
    mark.style.pointerEvents = "none";
    mark.style.zIndex = "2";
    host.append(mark);
  }
}

function paintPdfWhenReady(section: number): Promise<void> {
  const doc = visiblePages().find(item => item.index === section)?.doc;
  if (!doc || !pdfMark) return Promise.resolve();
  const run = () => {
    if (!pdfMark || pdfMark.index !== section) return;
    paintPdf(doc, pdfMark.query, pdfMark.nth);
  };
  if (doc.querySelector(".textLayer span")) {
    run();
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => {
      doc.removeEventListener("spark-text-layer", done);
      resolve();
    }, 1500);
    function done() {
      window.clearTimeout(timer);
      run();
      resolve();
    }
    doc.addEventListener("spark-text-layer", done, { once: true });
  });
}

async function clearMark() {
  clearPdfMarks();
  if (!view || !marked) return;
  const value = marked;
  marked = "";
  try {
    await view.deleteAnnotation({ value });
  } catch (e) {
    notice.report("清除查找标记失败", e);
  }
}

async function showHit(index: number) {
  const hit = hits.value[index];
  if (!hit || !view) return;
  const gen = findGen;
  hitAt.value = index;
  try {
    await clearMark();
    if (!alive || gen !== findGen || hitAt.value !== index) return;
    markMoved();
    await view.goTo(hit.cfi);
    if (!alive || gen !== findGen || hitAt.value !== index) return;
    if (tab.value && /\.pdf$/i.test(tab.value.fileName)) {
      const section = cfiSection(hit.cfi) ?? 0;
      pdfMark = { query: submittedQuery, nth: hitOccurrence(hits.value.map((item) => item.cfi), index), index: section };
      await paintPdfWhenReady(section);
      return;
    }
    pdfMark = null;
    const value = MARK + hit.cfi;
    await view.addAnnotation({ value });
    marked = value;
  } catch (e) {
    if (alive && gen === findGen) notice.report("跳到查找结果失败", e);
  }
}

async function runFind(text: string) {
  const gen = ++findGen;
  pdfMark = null;
  hits.value = [];
  hitAt.value = 0;
  await clearMark();
  if (!alive || gen !== findGen) return;
  view?.clearSearch();
  const q = text.trim();
  if (!q || !view) {
    finding.value = false;
    searched.value = false;
    return;
  }
  searched.value = true;
  finding.value = true;
  submittedQuery = q;
  findProgress.value = 0;
  const found: Hit[] = [];
  try {
    for await (const item of view.search({ query: q })) {
      if (gen !== findGen) return;
      if (item === "done") break;
      if (item.progress != null) findProgress.value = Math.floor(100 * item.progress);
      if (item.subitems) {
        for (const sub of item.subitems) found.push({ cfi: sub.cfi, text: excerptText(sub.excerpt) || q });
      } else if (item.cfi) found.push({ cfi: item.cfi, text: excerptText(item.excerpt) || q });
    }
    if (gen !== findGen) return;
    view.clearSearch();
    hits.value = found;
    if (found.length) await showHit(0);
  } catch (e) {
    if (gen === findGen) notice.report("查找失败", e);
  } finally {
    if (gen === findGen) finding.value = false;
  }
}

function submitFind(event?: Event) {
  if (event instanceof KeyboardEvent && event.isComposing) return;
  void runFind(submittedFindQuery(query.value, true) ?? "");
}

function openFind() {
  closePops();
  findOpen.value = true;
  void nextTick(() => findInput.value?.focus());
}

function closeFind() {
  if (!findOpen.value) return;
  findOpen.value = false;
  findGen++;
  finding.value = false;
  pdfMark = null;
  void clearMark();
  view?.clearSearch();
  pageEl.value?.focus();
}

function toggleToc() {
  if (!tab.value) return;
  settingsOpen.value = false;
  tocOpen.value = nextTocOpen(tocOpen.value);
}

function toggleSettings() {
  if (!tab.value) return;
  tocOpen.value = false;
  settingsOpen.value = !settingsOpen.value;
}

function toggleFlow() {
  if (!tab.value) return;
  if (tab.value.fixed || view?.isFixedLayout) {
    notice.inform("这本书按原页显示，没有翻页方式");
    return;
  }
  tocOpen.value = false;
  settingsOpen.value = true;
}

async function pickFlow(next: ReadFlow) {
  if (!tab.value) return;
  await reading.setFlow(tab.value.id, next);
  applyLayout();
}

async function goChapter(href: string) {
  tocOpen.value = false;
  markMoved();
  try {
    await view?.goTo(href);
  } catch (e) {
    notice.report("跳转章节失败", e);
  }
}

function grabEligible(target: EventTarget | null, doc?: Document | null): boolean {
  const name = tab.value?.fileName ?? "";
  return pdfGrabEligible({
    pdf: /\.pdf$/i.test(name),
    zoomed: zoomed(),
    typing: typingTarget(target),
    findFocused: !!frameElement(target)?.closest(".book-find"),
    settingsFocused: !!frameElement(target)?.closest(".set-pop"),
    selecting: selecting(doc),
  });
}

function armGrab() {
  if (grabOn.value) return;
  grabOn.value = true;
  grabDragged = false;
  window.addEventListener("keyup", onGrabKeyUp, true);
  window.addEventListener("blur", onGrabBlur);
}

function disarmGrab() {
  grabOn.value = false;
  grabbing.value = false;
  grabDragged = false;
  window.removeEventListener("keyup", onGrabKeyUp, true);
  window.removeEventListener("blur", onGrabBlur);
}

function onGrabBlur() {
  if (grabOn.value) disarmGrab();
}

function onGrabKeyUp(e: KeyboardEvent) {
  if (e.key !== " " || !grabOn.value) return;
  const act = pdfGrabAction({
    eligible: false,
    phase: "up",
    armed: true,
    dragged: grabDragged,
    pointerDown: grabbing.value,
    blocked: blocksBookKeys(e.target),
  });
  e.preventDefault();
  e.stopPropagation();
  const page = act === "page";
  disarmGrab();
  if (page) runBookKey(" ");
}

function onPanDown(e: PointerEvent) {
  if (e.button !== 0 || !grabOn.value) return;
  e.preventDefault();
  e.stopPropagation();
  if (e.currentTarget instanceof HTMLElement) e.currentTarget.setPointerCapture(e.pointerId);
  grabbing.value = true;
  grabX = e.clientX;
  grabY = e.clientY;
}

function onPanMove(e: PointerEvent) {
  if (!grabbing.value) return;
  e.preventDefault();
  const delta = pdfGrabNudge(e.clientX - grabX, e.clientY - grabY);
  grabX = e.clientX;
  grabY = e.clientY;
  if (!delta) return;
  grabDragged = true;
  if (zoomed()) view?.renderer?.nudge?.(delta[0], delta[1]);
}

function onPanUp(e: PointerEvent) {
  if (!grabbing.value) return;
  if (e.currentTarget instanceof HTMLElement && e.currentTarget.hasPointerCapture(e.pointerId)) {
    e.currentTarget.releasePointerCapture(e.pointerId);
  }
  grabbing.value = false;
}

function runBookKey(key: string, doc?: Document | null, mod?: { ctrl?: boolean; meta?: boolean; alt?: boolean }): boolean {
  const current = tab.value;
  if (!current || !view) return false;
  const act = bookKeyAction({
    key,
    mode: reading.bookFlow(current.id, view.isFixedLayout),
    fixed: view.isFixedLayout,
    selecting: selecting(doc),
    ctrl: mod?.ctrl,
    meta: mod?.meta,
    alt: mod?.alt,
  });
  if (!act) return false;
  if (act.kind === "page") {
    void turnPage(act.dir).catch((err) => notice.report("翻页失败", err));
    return true;
  }
  if (act.kind === "section") {
    void goSection(act.dir).catch((err) => notice.report("跳转章节失败", err));
    return true;
  }
  if (act.kind === "book") {
    void goBookEdge(act.edge).catch((err) => notice.report("跳转失败", err));
    return true;
  }
  if (act.kind !== "scroll") return false;
  markMoved();
  const h = pageEl.value?.clientHeight ?? 640;
  const y = act.y === "screen" ? h * 0.9 : act.y === "-screen" ? -h * 0.9 : act.y;
  view.renderer?.scrollBy?.(act.x, y);
  return true;
}

/** 书页在 iframe 里，外层窗口收不到按键。全局快捷键在这里补上，避免把翻页组合键一起吃掉。 */
function takeAppShortcut(e: KeyboardEvent): boolean {
  if (ui.recording) return false;
  const cmd = dispatchShortcut(e);
  if (!cmd || !isEnabled(cmd.id)) return false;
  e.preventDefault();
  e.stopPropagation();
  runCommand(cmd.id).catch((err) => notice.report(`执行“${cmd.title}”失败`, err));
  return true;
}

function onBookKey(e: KeyboardEvent, doc?: Document | null) {
  if (e.key === "Escape") {
    if (zoomSrc.value) {
      zoomSrc.value = "";
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (footnote.value) {
      footnote.value = "";
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (tocOpen.value || settingsOpen.value || findOpen.value) {
      const closingFind = findOpen.value;
      closePops();
      if (closingFind) closeFind();
      e.preventDefault();
      e.stopPropagation();
    }
    return;
  }
  if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "f") {
    e.preventDefault();
    e.stopPropagation();
    openFind();
    return;
  }
  if (takeAppShortcut(e)) return;
  const chapterKey = (e.ctrlKey || e.metaKey) && !e.altKey && (e.key === "PageUp" || e.key === "PageDown");
  if (((e.ctrlKey || e.metaKey || e.altKey) && !chapterKey) || blocksBookKeys(e.target)) return;
  if (e.key === " ") {
    const act = pdfGrabAction({
      eligible: grabEligible(e.target, doc),
      phase: e.repeat ? "repeat" : "down",
      armed: grabOn.value,
      dragged: grabDragged,
      pointerDown: grabbing.value,
      blocked: false,
    });
    if (act === "arm") {
      e.preventDefault();
      e.stopPropagation();
      armGrab();
      return;
    }
  }
  if (!runBookKey(e.key, doc, { ctrl: e.ctrlKey, meta: e.metaKey, alt: e.altKey })) return;
  e.preventDefault();
}

function turnWheel(e: WheelEvent, doc?: Document | null) {
  if (selecting(doc)) return;
  if (Math.sign(e.deltaY) !== Math.sign(wheelAcc)) wheelAcc = 0;
  wheelAcc += e.deltaY;
  if (Math.abs(wheelAcc) < 40) return;
  const dir = wheelAcc > 0 ? 1 : -1;
  wheelAcc = 0;
  void turnPage(dir > 0 ? 1 : -1).catch((err) => notice.report("翻页失败", err));
}

function onWheel(e: WheelEvent, doc?: Document | null) {
  if (!view || typingTarget(e.target)) return;
  const fixed = view.isFixedLayout;
  if (e.ctrlKey || e.metaKey) {
    e.preventDefault();
    if (fixed) {
      const r = view.renderer;
      if (!r?.commitZoom) return;
      const fit = Number(r.dataset.fitScale) || 1;
      const attr = r.getAttribute("zoom");
      const cur = !attr || attr === "fit-width" || attr === "fit-page" ? fit : Number(attr);
      const next = cur * (e.deltaY < 0 ? 1.1 : 1 / 1.1);
      const hostBox = r.getBoundingClientRect();
      r.commitZoom(next, 0.5, 0.5, hostBox.left + hostBox.width / 2, hostBox.top + hostBox.height / 2);
      const snapped = fit > 0 && next <= fit * 1.02;
      showHint(snapped ? "100%" : `${Math.max(1, Math.round((next / fit) * 100))}%`);
      return;
    }
    if (Math.sign(e.deltaY) !== Math.sign(fontAcc)) fontAcc = 0;
    fontAcc += e.deltaY;
    if (Math.abs(fontAcc) < 50) return;
    const next = reading.size + (fontAcc < 0 ? 1 : -1);
    fontAcc = 0;
    void reading.setSize(next);
    showHint(String(reading.size));
    return;
  }
  const mode = tab.value ? reading.bookFlow(tab.value.id, fixed) : "scroll";
  if (fixed || mode === "page") {
    e.preventDefault();
    if (fixed && zoomed()) view.renderer?.nudge?.(-e.deltaX, -e.deltaY);
    else turnWheel(e, doc);
    return;
  }
  e.preventDefault();
  markMoved();
  view.renderer?.scrollBy?.(e.deltaX, e.deltaY);
}

async function zoomImage(img: HTMLImageElement) {
  try {
    const bitmap = await createImageBitmap(img);
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.getContext("2d")!.drawImage(bitmap, 0, 0);
    bitmap.close();
    zoomSrc.value = canvas.toDataURL("image/png");
  } catch (e) {
    notice.report("放大图片失败", e);
  }
}

function onDocClick(doc: Document) {
  doc.addEventListener("mousedown", closeFloatingFromBook, true);
  doc.addEventListener("click", (ev) => {
    const t = frameElement(ev.target);
    if (!t || t.closest("a[href]")) return;
    const img = t.closest("img");
    if (img) void zoomImage(img);
  });
  doc.addEventListener("keydown", (ev) => onBookKey(ev, doc), true);
  doc.addEventListener("wheel", (ev) => onWheel(ev, doc), { passive: false });
}

function pointerElement(t: EventTarget | null): Element | null {
  if (t instanceof Element) return t;
  if (t instanceof Node) return t.parentElement;
  return null;
}

/** 点在书页正文上。正文在 iframe 里，外层文档收不到这次点击。 */
function closeFloatingFromBook() {
  if (tocOpen.value) tocOpen.value = false;
  if (settingsOpen.value) settingsOpen.value = false;
  if (findOpen.value) closeFind();
  if (footnote.value) footnote.value = "";
}

function onPointerDown(e: MouseEvent) {
  const el = pointerElement(e.target);
  if (tocOpen.value) tocOpen.value = tocOpenAfterPointer(tocOpen.value, !!el?.closest(".book-toc, .book-toc-btn"));
  if (settingsOpen.value) settingsOpen.value = tocOpenAfterPointer(settingsOpen.value, !!el?.closest(".book-pop, .book-set-btn"));
  if (findOpen.value && !el?.closest(".book-find")) closeFind();
  if (footnote.value && !el?.closest(".book-note")) footnote.value = "";
}

function revealCurrentToc() {
  const container = tocEl.value;
  const active = container?.querySelector<HTMLElement>(".toc-item.on");
  scrollItemToCenter(container, active);
}

watch(tocOpen, async (open) => {
  if (!open) return;
  await nextTick();
  revealCurrentToc();
});

watch(currentTocIndex, async () => {
  if (!tocOpen.value) return;
  await nextTick();
  revealCurrentToc();
});

watch(() => [reading.size, reading.leading, reading.margin, reading.font, reading.readerTheme, tab.value ? reading.bookFlow(tab.value.id, tab.value.fixed) : ""] as const, () => {
  void nextTick(() => applyLayout());
});

onMounted(async () => {
  const current = tab.value;
  const el = host.value;
  if (!current || !el) return;
  mountedId = current.id;
  reading.bridge = {
    toggleToc, openFind, toggleFlow, toggleSettings,
    prev: () => { void turnPage(-1).catch((err) => notice.report("翻页失败", err)); },
    next: () => { void turnPage(1).catch((err) => notice.report("翻页失败", err)); },
  };
  document.addEventListener("mousedown", onPointerDown, true);
  try {
    const opened = await deskApi.bookFile(current.id);
    const local = await deskApi.readPoint(current.id).catch((e) => {
      notice.report("读取本机进度失败", e);
      return null;
    });
    const url = convertFileSrc(opened.path);
    // foliate-js 是没有类型声明的浏览器模块
    // @ts-expect-error 见上一行
    const mod = await import("../../vendor/foliate-js/view.js");
    if (!alive) return;
    const node = document.createElement("foliate-view") as unknown as FoliateView;
    node.style.cssText = "display:block;width:100%;height:100%";
    node.setAttribute("horizontal", "");
    el.append(node);
    view = node;
    // @ts-expect-error foliate-js 的脚注模块没有类型声明
    const notesMod = await import("../../vendor/foliate-js/footnotes.js") as { FootnoteHandler: new () => { handle: (book: unknown, ev: Event) => unknown; addEventListener: (type: string, fn: (ev: Event) => void) => void } };
    if (!alive) return;
    const notes = new notesMod.FootnoteHandler();
    notes.addEventListener("render", (ev: Event) => {
      const detail = (ev as CustomEvent<{ doc?: Document; view?: { close?: () => void } }>).detail;
      const text = detail?.doc?.body?.innerText?.trim() ?? "";
      try { detail?.view?.close?.(); } catch { /* 临时页只用来抽出脚注 */ }
      if (text) footnote.value = text;
    });
    node.addEventListener("link", ((ev: Event) => {
      Promise.resolve(notes.handle(node.book, ev)).catch((err) => notice.report("脚注打不开", err));
    }) as EventListener);
    node.addEventListener("load", ((e: Event) => {
      const detail = (e as CustomEvent<{ doc: Document; index?: number }>).detail;
      const doc = detail.doc;
      if (!alive || wiredDocs.has(doc)) return;
      wiredDocs.add(doc);
      onDocClick(doc);
      doc.addEventListener("spark-text-layer", () => {
        if (!pdfMark || pdfMark.index !== detail.index) return;
        paintPdf(doc, pdfMark.query, pdfMark.nth);
      });
    }) as EventListener);
    node.addEventListener("external-link", ((e: Event) => {
      e.preventDefault();
      const href = (e as CustomEvent<{ href_?: string }>).detail.href_ ?? "";
      if (/^https?:\/\//i.test(href)) openUrl(href).catch((err) => notice.report("打开链接失败", err));
      else notice.inform("打不开这个链接");
    }) as EventListener);
    node.addEventListener("relocate", ((e: Event) => {
      if (!alive) return;
      const d = (e as CustomEvent<{
        fraction?: number;
        cfi?: string;
        tocItem?: { id?: number; label?: string; href?: unknown };
        section?: { current?: number; total?: number };
        location?: { current: number; total: number };
      }>).detail;
      const fraction = typeof d.fraction === "number" ? d.fraction : 0;
      const chapter = d.tocItem?.label ? horizontalPunct(d.tocItem.label.trim()) : "";
      chapterHref.value = d.tocItem?.href != null ? String(d.tocItem.href) : "";
      chapterTocId.value = typeof d.tocItem?.id === "number" ? d.tocItem.id : null;
      currentSection.value = typeof d.section?.current === "number" ? d.section.current : null;
      const fixedNow = node.isFixedLayout;
      const paged = fixedNow || reading.bookFlow(current.id, fixedNow) === "page";
      let page = "";
      if (paged && fixedNow && typeof d.section?.current === "number" && typeof d.section.total === "number") page = `${d.section.current + 1} / ${d.section.total}`;
      else if (paged && d.location?.total) page = `${d.location.current + 1} / ${d.location.total}`;
      reading.readStatus = { chapter, page, percent: `${Math.round(fraction * 100)}%`, place: chapterPlaceNow(fixedNow, paged, d.section), paged };
      pageEdge.value = { atStart: !!node.renderer?.atStart, atEnd: !!node.renderer?.atEnd };
      const ms = progressWriteMs(userMoved, Date.now());
      if (!alive || ms == null) return;
      const point: ReadPoint = {
        cfi: d.cfi ?? "",
        fraction,
        updatedMs: ms,
        section: typeof d.section?.current === "number" ? d.section.current : null,
      };
      latestUser = point;
      reading.notePoint(current.id, point);
    }) as EventListener);
    if (/\.txt$/i.test(opened.name)) {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`读取书籍失败：HTTP ${res.status}`);
      const bytes = await res.arrayBuffer();
      if (!alive) return;
      await node.open(txtBook(decodeTxt(new Uint8Array(bytes)), opened.name));
    } else {
      const book = await mod.makeBook(url) as { destroy?: () => void; rendition?: { spread?: string }; transformTarget?: EventTarget };
      if (!alive) return book.destroy?.();
      if (book.rendition) book.rendition.spread = "none";
      book.transformTarget?.addEventListener("data", (ev: Event & { detail?: { data?: unknown } }) => {
        if (typeof ev.detail?.data === "string") ev.detail.data = ev.detail.data.replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, "");
      });
      await node.open(book);
    }
    if (!alive) {
      try { node.close(); } catch { /* 换书时这一本已经关掉 */ }
      return;
    }
    if (node.isFixedLayout !== current.fixed) reading.noteFixed(current.id, node.isFixedLayout);
    if (node.isFixedLayout) node.renderer?.setAttribute("zoom", "fit-page");
    applyLayout();
    await fillToc(node);
    if (!alive) {
      try { node.close(); } catch { /* 换书时这一本已经关掉 */ }
      return;
    }
    const last = local?.cfi && !local.cfi.startsWith("pdf:") ? local.cfi : "";
    if (last) await node.init({ lastLocation: last });
    else if (node.isFixedLayout && typeof local?.section === "number" && local.section >= 0) {
      await node.init({ showTextStart: true });
      await node.goTo(local.section);
    } else await node.init({ showTextStart: true });
    if (!alive) {
      try { node.close(); } catch { /* 换书时这一本已经关掉 */ }
      return;
    }
    ready.value = true;
    opening.value = false;
    pageEl.value?.focus();
    void pullCloud(current.id, local);
  } catch (e) {
    if (!alive) return;
    const message = openFailText(current.fileName, e);
    error.value = `《${bookStem(current.fileName)}》打不开：${message}`;
    opening.value = false;
    ready.value = false;
    notice.inform(error.value);
    try { view?.close(); } catch (err) { notice.report("关闭阅读器失败", err); }
    view = null;
  }
});

async function pullCloud(id: string, local: ReadPoint | null) {
  try {
    await reading.refreshAccess();
    const auth = reading.access;
    if (!alive || !view || !auth) return;
    const synced = await deskApi.pullPoint(auth, id);
    if (!alive || !view) return;
    if (userMoved) {
      if (latestUser) reading.notePoint(id, latestUser);
      return;
    }
    if (!synced.fromCloud || !synced.point) return;
    if (synced.point.cfi && synced.point.cfi === local?.cfi) return;
    if (synced.point.cfi && !synced.point.cfi.startsWith("pdf:")) await view.goTo(synced.point.cfi);
    else if (typeof synced.point.section === "number" && synced.point.section >= 0) await view.goTo(synced.point.section);
    else return;
    if (userMoved) {
      if (latestUser) reading.notePoint(id, latestUser);
      return;
    }
    reading.notePoint(id, synced.point);
    notice.inform("已跳到较新的云端进度");
  } catch (e) {
    if (alive) notice.inform(`没能读取云端进度：${e instanceof Error ? e.message : String(e)}`);
  }
}

onBeforeUnmount(() => {
  if (mountedId) void reading.saveLocal(mountedId).catch((e) => notice.report("保存阅读进度失败", e));
  alive = false;
  disarmGrab();
  findGen++;
  window.clearTimeout(hintTimer);
  document.removeEventListener("mousedown", onPointerDown, true);
  if (reading.bridge?.toggleToc === toggleToc) reading.bridge = null;
  reading.readStatus = null;
  try {
    view?.close();
  } catch (e) {
    notice.report("关闭阅读器失败", e);
  }
  view = null;
});
</script>

<template>
  <div v-if="tab" class="book-shell">
    <div v-if="settings.toolbarVisible" class="toolbar book-toolbar" :style="toolbarStyle">
      <button class="btn book-toc-btn" :class="{ 'is-active': tocOpen }" type="button" title="目录" aria-label="目录" @click="toggleToc">
        <Icon name="outline" />
      </button>
      <span class="tb-spacer" />
      <div class="hsel-wrap" @keydown.esc="onSettingsEsc">
        <button class="btn book-set-btn" :class="{ 'is-active': settingsOpen }" type="button" title="阅读设置" aria-label="阅读设置" @click="toggleSettings">
          <Icon name="settings" />
        </button>
        <div v-if="settingsOpen" class="menu book-pop set-pop" role="dialog" aria-label="阅读设置">
          <div v-if="!tab.fixed" class="set-row">
            <span class="set-label">翻页</span>
            <div class="set-choice" role="group" aria-label="翻页">
              <button type="button" :class="{ 'is-on': flowLabel === '上下滚动' }" :aria-pressed="flowLabel === '上下滚动'" @click="pickFlow('scroll')">上下滚动</button>
              <button type="button" :class="{ 'is-on': flowLabel === '左右翻页' }" :aria-pressed="flowLabel === '左右翻页'" @click="pickFlow('page')">左右翻页</button>
            </div>
          </div>
          <div class="set-row">
            <span class="set-label">背景</span>
            <div class="set-swatches" role="group" aria-label="背景">
              <button v-for="(p, name) in READER_THEMES" :key="name" class="set-swatch" :class="{ 'is-on': reading.readerTheme === name }" type="button" :style="{ background: p.bg }" :title="String(name)" :aria-label="String(name)" :aria-pressed="reading.readerTheme === name" @click="pickTheme(String(name))" />
            </div>
          </div>
          <p v-if="tab.fixed" class="set-note">固定版式按原页显示，字号、行距、页边距和字体不起作用。</p>
          <template v-else>
            <div class="set-row">
              <span class="set-label">字号</span>
              <div class="set-step" role="group" aria-label="字号">
                <button type="button" aria-label="减小字号" :disabled="reading.size <= READ_FONT_MIN" @click="reading.setSize(reading.size - 1)">－</button>
                <span class="set-num">{{ reading.size }}</span>
                <button type="button" aria-label="增大字号" :disabled="reading.size >= READ_FONT_MAX" @click="reading.setSize(reading.size + 1)">＋</button>
              </div>
            </div>
            <div class="set-row">
              <span class="set-label">行距</span>
              <div class="set-step" role="group" aria-label="行距">
                <button type="button" aria-label="减小行距" :disabled="reading.leading <= READ_LEADING_MIN" @click="reading.setLeading(reading.leading - READ_LEADING_STEP)">－</button>
                <span class="set-num">{{ formatDeskLeading(reading.leading) }}</span>
                <button type="button" aria-label="增大行距" :disabled="reading.leading >= READ_LEADING_MAX" @click="reading.setLeading(reading.leading + READ_LEADING_STEP)">＋</button>
              </div>
            </div>
            <div class="set-row">
              <span class="set-label">页边距</span>
              <div class="set-step" role="group" aria-label="页边距">
                <button type="button" aria-label="减小页边距" :disabled="reading.margin <= READ_MARGIN_MIN" @click="reading.setMargin(reading.margin - READ_MARGIN_STEP)">－</button>
                <span class="set-num">{{ reading.margin }}</span>
                <button type="button" aria-label="增大页边距" :disabled="reading.margin >= READ_MARGIN_MAX" @click="reading.setMargin(reading.margin + READ_MARGIN_STEP)">＋</button>
              </div>
            </div>
            <div class="set-row">
              <span class="set-label">字体</span>
              <div class="set-choice" role="group" aria-label="字体">
                <button v-for="item in (['书籍自带', '宋体', '楷体'] as ReadFont[])" :key="item" type="button" :class="{ 'is-on': reading.font === item }" :aria-pressed="reading.font === item" @click="reading.setFont(item)">{{ item }}</button>
              </div>
            </div>
          </template>
        </div>
      </div>
      <button v-if="!findOpen" class="btn book-find-open" type="button" title="查找" aria-label="查找" @click="openFind"><Icon name="search" /></button>
    </div>
    <div class="book-stage">
    <div ref="pageEl" class="book-page" :class="{ 'has-sides': pdfSides.show }" :style="pageStyle" tabindex="0" @wheel="onWheel" @keydown="onBookKey($event)">
      <button v-if="pdfSides.show" class="book-turn book-turn-prev" type="button" title="上一页" aria-label="上一页" :disabled="pdfSides.prevDisabled" @mousedown.prevent @click="reading.bridge?.prev()"><Icon name="left" /></button>
      <div v-if="findOpen" class="book-find">
        <div class="book-find-row">
          <input ref="findInput" v-model="query" type="text" placeholder="查找" aria-label="在这本书里查找" @keydown.enter.prevent="submitFind" @keydown.esc.prevent="closeFind" />
          <button class="book-find-go" type="button" @click="submitFind">搜索</button>
          <button class="book-find-x" type="button" title="关闭" aria-label="关闭查找" @click="closeFind">关闭</button>
        </div>
        <span class="book-find-n">{{ finding ? `查找中 ${findProgress}%` : searched ? (hits.length ? `${hitAt + 1} / ${hits.length}` : "无结果") : "" }}</span>
        <ul v-if="hits.length" class="book-hits">
          <li v-for="(hit, i) in hits" :key="hit.cfi + i"><button type="button" :class="{ on: i === hitAt }" @click="showHit(i)">{{ hit.text }}</button></li>
        </ul>
      </div>
      <div ref="host" class="book-host" :class="{ 'is-pending': !ready }" />
      <button v-if="pdfSides.show" class="book-turn book-turn-next" type="button" title="下一页" aria-label="下一页" :disabled="pdfSides.nextDisabled" @mousedown.prevent @click="reading.bridge?.next()"><Icon name="right" /></button>
      <div v-if="grabOn" class="book-pan" :class="{ 'is-grabbing': grabbing }" @pointerdown="onPanDown" @pointermove="onPanMove" @pointerup="onPanUp" @pointercancel="onPanUp" @click.prevent.stop />
      <p v-if="opening && !error" class="book-error is-opening">正在打开…</p>
      <p v-if="error" class="book-error">{{ error }}</p>
      <div v-if="footnote" class="book-note" role="dialog" aria-label="脚注">
        <p>{{ footnote }}</p>
        <button class="book-find-x" type="button" @click="footnote = ''">关闭</button>
      </div>
      <div v-if="hint" class="book-hint">{{ hint }}</div>
      <button v-if="zoomSrc" class="book-zoom" type="button" aria-label="关闭图片" @click="zoomSrc = ''">
        <img :src="zoomSrc" alt="" />
      </button>
    </div>
    <aside v-if="tocOpen" ref="tocEl" class="book-toc" aria-label="目录">
      <button v-for="(item, i) in toc" :key="i" class="menu-item toc-item" :class="{ on: i === currentTocIndex }" type="button" :style="{ paddingLeft: `${10 + item.depth * 14}px` }" @click="goChapter(item.href)">
        <span class="label">{{ item.label }}</span>
        <span v-if="item.percent != null" class="hint">{{ item.percent }}%</span>
      </button>
      <p v-if="!toc.length" class="pal-empty">这本书没有目录</p>
    </aside>
    </div>
  </div>
</template>
