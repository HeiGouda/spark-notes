/** 电脑端书架和阅读的纯逻辑。进度文字、书名和笔记库选择沿用手机端。 */

import { coverColor } from "../mobile/reader/cover";
import { deskLineHeightNumber, migrateDeskLeading, READ_LEADING_DEFAULT, READ_LEADING_MAX, READ_LEADING_MIN, READ_LEADING_STEP } from "../mobile/reader/style";
import { progressLabel } from "../mobile/shelf";

export { progressLabel };

/** 本机书架没有封面图时的底色和字色。颜色只由传入的书名决定，同一个书名每次相同。 */
export function shelfCoverStyle(name: string): { background: string; color: string } {
  const c = coverColor(name);
  return { background: c.bg, color: c.fg };
}

export interface CloudCoverFace {
  /** 非空时显示这张封面图 */
  src: string;
  /** 无图时与本机书架相同；有图时为 null */
  style: { background: string; color: string } | null;
}

/**
 * 云端卡片封面。有可用地址就出图；缺字段、空白或这张图加载失败时，用和本机书架相同的固定底色。
 */
export function cloudCoverFace(name: string, coverUrl: string | null | undefined, failed = false): CloudCoverFace {
  const src = typeof coverUrl === "string" ? coverUrl.trim() : "";
  if (src && !failed) return { src, style: null };
  return { src: "", style: shelfCoverStyle(name) };
}

export type DeskSort = "recent" | "name";
export type ReadFlow = "scroll" | "page";
export type ReadFont = "书籍自带" | "宋体" | "楷体";

/** 页边距是左右留白的像素。窄 8、标准 64、宽 104，和原来三档相同。数字越大留白越宽，步进 4。 */
export const READ_MARGIN_MIN = 8;
export const READ_MARGIN_MAX = 104;
export const READ_MARGIN_STEP = 4;
export const READ_MARGIN_DEFAULT = 64;

const ENUM_MARGIN_SIDE = { 窄: 8, 标准: 64, 宽: 104 } as const;
/** 上一版用一行大约多少个字表示页边距。字数越多，留白越窄。 */
const OLD_MARGIN_CHARS = { 窄: 56, 标准: 44, 宽: 32 } as const;
/** 更早的页边距是栏宽百分比。 */
const OLD_MARGIN_PERCENT = { 窄: 2, 标准: 9, 宽: 18 } as const;

export { READ_LEADING_MIN, READ_LEADING_MAX, READ_LEADING_STEP, READ_LEADING_DEFAULT, migrateDeskLeading };

/** 已经按左右留白像素存过。旧档位不再按这个标记重解释。 */
export const READ_PREFS_VERSION = 1;

export function formatDeskLeading(n: number): string {
  const text = (Math.round(n * 100) / 100).toFixed(2);
  return text.replace(/0+$/, "").replace(/\.$/, "");
}

function nearestTier<T extends string>(n: number, steps: Record<T, number>, fallback: T): T {
  let best = fallback;
  let dist = Number.POSITIVE_INFINITY;
  for (const key of Object.keys(steps) as T[]) {
    const d = Math.abs(n - steps[key]);
    if (d < dist) {
      dist = d;
      best = key;
    }
  }
  return best;
}

function finiteOf(raw: unknown): number {
  if (typeof raw === "number") return raw;
  if (typeof raw === "string" && raw.trim() !== "") return Number(raw);
  return Number.NaN;
}

/** 行距。档位换成排版数字，其它数字按步进夹在范围内，包括 1.35、1.9、2.7。 */
export function normalizeDeskLeading(raw: unknown): number {
  return deskLineHeightNumber(raw);
}

function snapMargin(side: number): number {
  const stepped = Math.round(side / READ_MARGIN_STEP) * READ_MARGIN_STEP;
  return Math.min(READ_MARGIN_MAX, Math.max(READ_MARGIN_MIN, stepped));
}

/** 旧的「一行字数」换成左右留白像素。56 字是窄（8px），44 字是标准（64px），32 字是宽（104px）。 */
function sideFromChars(chars: number): number {
  const c = Math.min(OLD_MARGIN_CHARS.窄, Math.max(OLD_MARGIN_CHARS.宽, chars));
  if (c >= OLD_MARGIN_CHARS.标准) {
    const t = (OLD_MARGIN_CHARS.窄 - c) / (OLD_MARGIN_CHARS.窄 - OLD_MARGIN_CHARS.标准);
    return Math.round(ENUM_MARGIN_SIDE.窄 + (ENUM_MARGIN_SIDE.标准 - ENUM_MARGIN_SIDE.窄) * t);
  }
  const t = (OLD_MARGIN_CHARS.标准 - c) / (OLD_MARGIN_CHARS.标准 - OLD_MARGIN_CHARS.宽);
  return Math.round(ENUM_MARGIN_SIDE.标准 + (ENUM_MARGIN_SIDE.宽 - ENUM_MARGIN_SIDE.标准) * t);
}

/** 页边距，单位是左右留白像素。数字越大留白越宽。 */
export function normalizeDeskMargin(raw: unknown): number {
  if (typeof raw === "string" && raw in ENUM_MARGIN_SIDE) return ENUM_MARGIN_SIDE[raw as keyof typeof ENUM_MARGIN_SIDE];
  const n = finiteOf(raw);
  if (!Number.isFinite(n)) return READ_MARGIN_DEFAULT;
  return snapMargin(n);
}

/** 第一次打开时把旧档位、旧百分比和按一行字数存的值换成左右留白像素。 */
export function migrateDeskMargin(raw: unknown): number {
  if (typeof raw === "string" && raw in ENUM_MARGIN_SIDE) return ENUM_MARGIN_SIDE[raw as keyof typeof ENUM_MARGIN_SIDE];
  const n = finiteOf(raw);
  if (!Number.isFinite(n)) return READ_MARGIN_DEFAULT;
  if (n < OLD_MARGIN_CHARS.宽) return ENUM_MARGIN_SIDE[nearestTier(n, OLD_MARGIN_PERCENT, "标准")];
  if (n <= OLD_MARGIN_CHARS.窄) return snapMargin(sideFromChars(n));
  return snapMargin(n);
}

export const BOOK_EXTS = ["epub", "txt", "mobi", "azw3", "pdf"] as const;
export const READ_FONT_MIN = 10;
export const READ_FONT_MAX = 52;
export const READ_FONT_DEFAULT = 16;

export interface SortableBook {
  id: string;
  name: string;
  addedMs: number;
}

/** 最近阅读：上次打开的在前；没打开过的排后面，再按导入时间。 */
export function sortDeskBooks<T extends SortableBook>(books: T[], opened: Record<string, number>, key: DeskSort): T[] {
  const out = [...books];
  if (key === "name") {
    out.sort((a, b) => a.name.localeCompare(b.name, "zh"));
    return out;
  }
  out.sort((a, b) => {
    const ao = opened[a.id] ?? 0;
    const bo = opened[b.id] ?? 0;
    if ((ao === 0) !== (bo === 0)) return ao === 0 ? 1 : -1;
    if (ao !== bo) return bo - ao;
    return b.addedMs - a.addedMs;
  });
  return out;
}

export function bookExt(name: string): string | null {
  const i = name.lastIndexOf(".");
  if (i <= 0) return null;
  const ext = name.slice(i + 1).toLowerCase();
  return (BOOK_EXTS as readonly string[]).includes(ext) ? ext : null;
}

/** 同名另存为「名字 (2)」。扩展名留在最后。 */
export function altName(name: string, n = 2): string {
  const i = name.lastIndexOf(".");
  if (i <= 0) return `${name} (${n})`;
  return `${name.slice(0, i)} (${n})${name.slice(i)}`;
}

export function splitImportNames(names: string[]): { ok: string[]; bad: string[] } {
  const ok: string[] = [];
  const bad: string[] = [];
  for (const name of names) (bookExt(name) ? ok : bad).push(name);
  return { ok, bad };
}

/** 没有 WebDAV 时不能上传、下载。返回要写给用户的原因；能用时是 null。 */
export function cloudBlockReason(o: { vault: string | null; mode: string; url: string; username: string; hasPassword: boolean }): string | null {
  if (!o.vault) return "还没有笔记库，不能上传或下载";
  if (o.mode !== "webdav") return "这个笔记库没有配置 WebDAV，不能上传或下载";
  if (!o.url.trim() || !o.username.trim()) return "这个笔记库的 WebDAV 还没填完整，不能上传或下载";
  if (!o.hasPassword) return "还没有保存 WebDAV 密码，不能上传或下载";
  return null;
}

/**
 * 页边距是左右留白像素。8 对应原来的窄（一行 56 字、上下 44），64 对应标准（44 字、上下 72），104 对应宽（32 字、上下 108）。
 * 中间的像素在这三档之间插值，窗口比这一行更窄时仍按侧边留白收窄。
 */
function marginBox(side: number): { chars: number; side: number; vert: number } {
  const s = Math.min(READ_MARGIN_MAX, Math.max(READ_MARGIN_MIN, side));
  if (s <= ENUM_MARGIN_SIDE.标准) {
    const t = (s - ENUM_MARGIN_SIDE.窄) / (ENUM_MARGIN_SIDE.标准 - ENUM_MARGIN_SIDE.窄);
    return {
      chars: Math.round(OLD_MARGIN_CHARS.窄 + (OLD_MARGIN_CHARS.标准 - OLD_MARGIN_CHARS.窄) * t),
      side: Math.round(s),
      vert: Math.round(44 + (72 - 44) * t),
    };
  }
  const t = (s - ENUM_MARGIN_SIDE.标准) / (ENUM_MARGIN_SIDE.宽 - ENUM_MARGIN_SIDE.标准);
  return {
    chars: Math.round(OLD_MARGIN_CHARS.标准 + (OLD_MARGIN_CHARS.宽 - OLD_MARGIN_CHARS.标准) * t),
    side: Math.round(s),
    vert: Math.round(72 + (108 - 72) * t),
  };
}

export function readingColumn(margin: unknown, fontSize = READ_FONT_DEFAULT, viewWidth = 0): { maxInline: string; vertMargin: string } {
  const font = clampReadSize(fontSize);
  const box = marginBox(normalizeDeskMargin(margin));
  const cap = box.chars * font;
  if (!(viewWidth > 0)) return { maxInline: `${cap}px`, vertMargin: `${box.vert}px` };
  const room = Math.max(Math.round(font * 12), Math.round(viewWidth) - box.side * 2);
  return { maxInline: `${Math.min(cap, room)}px`, vertMargin: `${box.vert}px` };
}

export function clampReadSize(n: number): number {
  if (!Number.isFinite(n)) return READ_FONT_DEFAULT;
  return Math.min(READ_FONT_MAX, Math.max(READ_FONT_MIN, Math.round(n)));
}

/** 固定版式和 PDF 不记翻页方式。没单独记过的可重排书默认左右翻页，记过的选择仍有效。 */
export function flowOf(saved: string | undefined, fixed: boolean): ReadFlow {
  if (fixed) return "page";
  return saved === "scroll" ? "scroll" : "page";
}

export type BookKeyAct =
  | { kind: "page"; dir: -1 | 1 }
  | { kind: "scroll"; x: number; y: number | "screen" | "-screen" }
  | { kind: "section"; dir: -1 | 1 }
  | { kind: "book"; edge: "start" | "end" };

/**
 * 大于适合整页约 2%，页面才会超出视口。和固定版式里允许平移的门槛相同。
 * 没写倍数、适合页宽、适合整页都算没放大。
 */
export function readerZoomed(zoom: string | null | undefined, fitScale: number): boolean {
  if (!zoom || zoom === "fit-width" || zoom === "fit-page") return false;
  const z = Number(zoom);
  return Number.isFinite(z) && fitScale > 0 && z > fitScale * 1.02;
}

/**
 * 只有放大后的 PDF，且焦点不在输入、查找或阅读设置、也没在选字时，空格才改成手型平移。
 */
export function pdfGrabEligible(o: {
  pdf: boolean;
  zoomed: boolean;
  typing: boolean;
  findFocused: boolean;
  settingsFocused: boolean;
  selecting: boolean;
}): boolean {
  return o.pdf && o.zoomed && !o.typing && !o.findFocused && !o.settingsFocused && !o.selecting;
}

export type PdfGrabAct = "arm" | "page" | "disarm" | "ignore";

/**
 * 按住空格才平移，不是开关。
 * 按下只进入手型，不翻页；按住时的重复键也不翻页。
 * 松开时如果没拖过、鼠标也没按着，才翻一页。拖过或仍按着鼠标就只结束，不翻页。
 * 焦点已经进输入框、查找栏或阅读设置时，松开也不翻页。
 */
export function pdfGrabAction(o: {
  eligible: boolean;
  phase: "down" | "repeat" | "up";
  armed: boolean;
  dragged: boolean;
  pointerDown: boolean;
  blocked: boolean;
}): PdfGrabAct {
  if (o.phase === "down") return o.eligible ? "arm" : "ignore";
  if (o.phase === "repeat") return o.armed ? "arm" : "ignore";
  if (!o.armed) return "ignore";
  if (o.dragged || o.pointerDown || o.blocked) return "disarm";
  return "page";
}

/** 手型拖动：画面跟着指针走，位移原样交给阅读器已有的 nudge。没移动就不动。 */
export function pdfGrabNudge(dx: number, dy: number): [number, number] | null {
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || (dx === 0 && dy === 0)) return null;
  return [dx, dy];
}

/**
 * 阅读区左右的上一页、下一页。左右翻页和 PDF 显示；上下滚动不显示。
 * 已经在第一页时上一页不可用，已经在最后一页时下一页不可用。
 * 这两个按钮不放在状态栏。
 */
export function pdfSideButtons(o: { pdf: boolean; mode?: ReadFlow; atStart: boolean; atEnd: boolean }): { show: boolean; prevDisabled: boolean; nextDisabled: boolean } {
  const show = o.pdf || o.mode === "page";
  if (!show) return { show: false, prevDisabled: true, nextDisabled: true };
  return { show: true, prevDisabled: o.atStart, nextDisabled: o.atEnd };
}

/** 再点一次「目录」就关掉。 */
export function nextTocOpen(open: boolean): boolean {
  return !open;
}

/** 目录开着时，点目录面板和目录按钮以外（含书页正文）就关闭。点在目录上则保持打开。 */
export function tocOpenAfterPointer(open: boolean, inTocChrome: boolean): boolean {
  return open && inTocChrome;
}

/** 状态栏不再放上一页、下一页。 */
export function statusShowsTurnButtons(): boolean {
  return false;
}

/**
 * 书页上的翻页键。正在选字时不翻页、也不滚动。
 * 上下滚动：方向键一小段，空格和 PageDown 约一屏向下，PageUp 约一屏向上。
 * 左右翻页和固定版式：这些键一次翻一页。
 * Ctrl+PageUp / Ctrl+PageDown 上一章 / 下一章。Home / End 到书首 / 书尾。
 * 放大后的 PDF 不在这里改空格，先走 pdfGrabAction。
 * 只在书页有焦点时由阅读页调用；输入框里的按键不要传进来。
 */
export function bookKeyAction(o: { key: string; mode: ReadFlow; fixed: boolean; selecting: boolean; ctrl?: boolean; meta?: boolean; alt?: boolean }): BookKeyAct | null {
  if (o.selecting || o.alt) return null;
  if (o.ctrl || o.meta) {
    if (o.key === "PageUp") return { kind: "section", dir: -1 };
    if (o.key === "PageDown") return { kind: "section", dir: 1 };
    return null;
  }
  if (o.key === "Home") return { kind: "book", edge: "start" };
  if (o.key === "End") return { kind: "book", edge: "end" };
  const page = o.fixed || o.mode === "page";
  if (page) {
    if (o.key === "ArrowRight" || o.key === "ArrowDown" || o.key === "PageDown" || o.key === " ") return { kind: "page", dir: 1 };
    if (o.key === "ArrowLeft" || o.key === "ArrowUp" || o.key === "PageUp") return { kind: "page", dir: -1 };
    return null;
  }
  if (o.key === "ArrowDown") return { kind: "scroll", x: 0, y: 48 };
  if (o.key === "ArrowUp") return { kind: "scroll", x: 0, y: -48 };
  if (o.key === "ArrowRight") return { kind: "scroll", x: 48, y: 0 };
  if (o.key === "ArrowLeft") return { kind: "scroll", x: -48, y: 0 };
  if (o.key === " " || o.key === "PageDown") return { kind: "scroll", x: 0, y: "screen" };
  if (o.key === "PageUp") return { kind: "scroll", x: 0, y: "-screen" };
  return null;
}

/**
 * 目录项在全书的百分比。算法与手机 `withPercent` 相同：用这一章所在节的起始比例，四舍五入。
 * 对不上节时不显示。
 */
export function tocItemPercent(index: number | null | undefined, fractions: ArrayLike<number | null | undefined>): number | null {
  if (typeof index !== "number" || fractions[index] == null) return null;
  const fraction = Number(fractions[index]);
  if (!Number.isFinite(fraction)) return null;
  return Math.round(fraction * 100);
}

export interface TocLocateEntry {
  id?: number | null;
  href: string;
  index?: number | null;
}

/**
 * 当前正在读的是目录里的哪一项。
 * 优先用 foliate 给每条目录编的唯一 id（卷标题和首章共用同一个 href 时能分清）；
 * 再按 href；都没有时按当前节号取不晚于它的最后一条。
 */
export function activeTocIndex(
  toc: readonly TocLocateEntry[],
  active: { id?: number | null; href?: string; section?: number | null },
): number {
  if (active.id != null) {
    const byId = toc.findIndex((item) => item.id === active.id);
    if (byId >= 0) return byId;
  }
  if (active.href) {
    const byHref = toc.findIndex((item) => item.href === active.href);
    if (byHref >= 0) return byHref;
  }
  if (typeof active.section === "number" && active.section >= 0) {
    let best = -1;
    let bestSection = -1;
    for (let i = 0; i < toc.length; i++) {
      const idx = toc[i].index;
      if (typeof idx === "number" && idx <= active.section && idx >= bestSection) {
        bestSection = idx;
        best = i;
      }
    }
    if (best >= 0) return best;
  }
  return -1;
}

/** 打开目录或大纲时，把当前项滚到面板正中，只改面板自身的 scrollTop，不牵动外层视口。 */
export function centerScrollTop(o: {
  scrollTop: number;
  clientHeight: number;
  scrollHeight: number;
  containerTop: number;
  itemTop: number;
  itemHeight: number;
}): number {
  if (!(o.clientHeight > 0)) return o.scrollTop;
  const maxTop = Math.max(0, o.scrollHeight - o.clientHeight);
  const raw = o.scrollTop + (o.itemTop - o.containerTop) - o.clientHeight / 2 + o.itemHeight / 2;
  return Math.min(maxTop, Math.max(0, Math.round(raw)));
}

export function scrollItemToCenter(
  container: HTMLElement | null | undefined,
  item: HTMLElement | null | undefined,
): void {
  if (!container || !item) return;
  if (container.clientHeight > 0) {
    const cRect = container.getBoundingClientRect();
    const iRect = item.getBoundingClientRect();
    container.scrollTop = centerScrollTop({
      scrollTop: container.scrollTop,
      clientHeight: container.clientHeight,
      scrollHeight: container.scrollHeight,
      containerTop: cRect.top,
      itemTop: iRect.top,
      itemHeight: iRect.height,
    });
    return;
  }
  item.scrollIntoView?.({ block: "center" });
}

/**
 * 状态栏的章内位置。有页码就写「本章 2/8」；滚动没有页，写章内百分比。算不出来就空着。
 */
export function chapterPlace(o: { paged: boolean; page?: number | null; pages?: number | null; within?: number | null }): string {
  if (o.paged) {
    const pages = o.pages;
    const page = o.page;
    if (pages == null || page == null || pages < 1 || page < 1) return "";
    const total = Math.trunc(pages);
    const cur = Math.min(total, Math.trunc(page));
    return `本章 ${cur}/${total}`;
  }
  if (o.within == null || !Number.isFinite(o.within)) return "";
  const pct = Math.round(Math.min(1, Math.max(0, o.within)) * 100);
  return `本章 ${pct}%`;
}

/** 固定版式里，当前页落在哪一章、这一章有几页。目录没有这一页时不编造。 */
export function chapterSpan(index: number, starts: number[], count: number): { page: number; pages: number } | null {
  if (!Number.isFinite(index) || index < 0 || !Number.isFinite(count) || count < 1) return null;
  const total = Math.trunc(count);
  const marks = [...new Set(starts.filter((n) => Number.isFinite(n) && n >= 0 && n < total))].sort((a, b) => a - b);
  if (!marks.length || index < marks[0]) return null;
  let at = 0;
  for (let i = 0; i < marks.length; i++) if (marks[i] <= index) at = i;
  const start = marks[at];
  const end = at + 1 < marks.length ? marks[at + 1] : total;
  const pages = end - start;
  if (pages < 1) return null;
  return { page: index - start + 1, pages };
}

/** 换书时本机进度已经落盘。没配 WebDAV 就不要排队；配了就要按书串行合并，避免后一次 PUT 盖掉前一本。 */
export function progressHandoff(hasAccess: boolean): "skip" | "queue" {
  return hasAccess ? "queue" : "skip";
}

export function unsupportedMessage(names: string[]): string {
  const shown = names.slice(0, 3).join("、");
  const more = names.length > 3 ? ` 等 ${names.length} 个文件` : "";
  return `不支持${shown}${more}。只能导入 EPUB、MOBI、AZW3、PDF、TXT`;
}

export function openFailText(name: string, err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (/\.pdf$/i.test(name) && /password/i.test(msg)) return "这本 PDF 有打开密码，打不开";
  return msg || "打不开";
}

/** 连续翻页合并成一次本地写入。打开时的 relocate 不在这时间里。 */
export const PROGRESS_SAVE_MS = 400;

/** 打开时的 relocate 不写入。只有用户翻动位置后才用现在的时间。 */
export function progressWriteMs(userMoved: boolean, now: number): number | null {
  if (!userMoved) return null;
  return now;
}

export interface ShelfSnapshot {
  tabKey: string | null;
  sidebar: boolean;
}

/** 离开书架时用进入时记下的标签和侧栏，不看期间快捷键改过的当前值。标签已经没了就回到空白页。 */
export function restoreShelf(saved: ShelfSnapshot, tabExists: (key: string) => boolean): ShelfSnapshot {
  if (saved.tabKey && !tabExists(saved.tabKey)) return { tabKey: null, sidebar: saved.sidebar };
  return { tabKey: saved.tabKey, sidebar: saved.sidebar };
}

export type ReadingSurface = "notes" | "shelf" | "reading";

/**
 * 书架图标：笔记页进入书架；阅读页只回到书架，不回到笔记；书架页才回到进入前的笔记。
 */
export function shelfIconAction(surface: ReadingSurface): "enter-shelf" | "reading-to-shelf" | "leave-shelf" {
  if (surface === "reading") return "reading-to-shelf";
  if (surface === "shelf") return "leave-shelf";
  return "enter-shelf";
}

/** 空目录用默认名。`.`、`..` 和空段拒绝，避免写到笔记目录。 */
export function booksDirError(dir: string): string | null {
  const trimmed = dir.trim();
  if (!trimmed) return null;
  if (trimmed.split(/[/\\]/).some((part) => part === "" || part === "." || part === "..")) {
    return "云端目录不能包含 .、.. 或空段";
  }
  return null;
}

/**
 * 书还在书架上时，上传失败都要提示。
 * 用户已经删掉这本书，或上传确实被取消且书已经不在时，可以不弹。
 */
export function quietUploadFailure(message: string, bookStillOnShelf: boolean): boolean {
  if (bookStillOnShelf) return false;
  return message.includes("已取消") || message.includes("书架上没有这本书");
}

/**
 * 状态栏会一直留着最后一条提示。打开书架时，上一次「已删除《…》」不算这次操作，不要再冒出来。
 * 「已从云端删除」「已从这台电脑移除」是另一句话，不在这里清。
 */
export function isStaleDeleteNotice(text: string | null | undefined): boolean {
  return !!text && text.startsWith("已删除《");
}

/** 云端已经进回收站时，原样说明本机副本还在。 */
export function cloudDeleteNotice(message: string): string {
  if (message.includes("云端已删")) return message;
  return `删除失败：${message}`;
}

/** 外层文档和书页 iframe 里只要有一处选中文字，就不翻页。 */
export function textSelected(parts: { collapsed: boolean; text: string }[]): boolean {
  return parts.some((part) => !part.collapsed && part.text.length > 0);
}

/** 假 CFI `/6/2`、`/6/4` 对应第 0、1 节。 */
export function cfiSection(cfi: string): number | null {
  const matched = /\/6\/(\d+)/.exec(cfi);
  if (!matched) return null;
  const n = Number(matched[1]);
  if (!Number.isFinite(n) || n % 2 !== 0) return null;
  return n / 2 - 1;
}

/** 这一条命中是这一节里的第几次（从 0 开始）。 */
export function hitOccurrence(cfis: string[], index: number): number {
  const page = cfiSection(cfis[index] ?? "");
  if (page == null) return 0;
  let n = 0;
  for (let i = 0; i < index; i++) if (cfiSection(cfis[i] ?? "") === page) n += 1;
  return n;
}

/** 在拼好的正文里找第 nth 次出现，不区分大小写。 */
export function matchOffset(haystack: string, needle: string, nth: number): { start: number; end: number } | null {
  if (!needle || nth < 0) return null;
  const hay = haystack.toLocaleLowerCase();
  const want = needle.toLocaleLowerCase();
  let from = 0;
  let seen = 0;
  while (from <= hay.length) {
    const at = hay.indexOf(want, from);
    if (at < 0) return null;
    if (seen === nth) return { start: at, end: at + want.length };
    seen += 1;
    from = at + Math.max(want.length, 1);
  }
  return null;
}
