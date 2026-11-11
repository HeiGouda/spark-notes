/**
 * 书源目录的章节号和换源时的正文对位。
 * 只在加入书架、切换书源拿到新目录时用。搜索结果不走这里。
 */

const CHAPTER_UNIT = "章节回话集篇";

const CN_DIGIT: Record<string, number> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

const CN_UNIT: Record<string, number> = {
  十: 10,
  百: 100,
  千: 1000,
};

/** 去掉空白和全角数字，方便从标题里找「第12章」。 */
function flatTitle(title: string): string {
  return title.replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xff10 + 0x30)).replace(/[\s　]+/g, "");
}

/** 十二、一百二十三、两千零一。认不出就返回 null。 */
export function parseChineseNumber(raw: string): number | null {
  if (!raw) return null;
  let total = 0;
  let section = 0;
  let num = 0;
  let sawDigit = false;
  let saw = false;
  for (const ch of raw) {
    if (ch in CN_DIGIT) {
      num = CN_DIGIT[ch];
      sawDigit = true;
      saw = true;
      continue;
    }
    const unit = CN_UNIT[ch];
    if (unit) {
      section += (sawDigit ? num : 1) * unit;
      num = 0;
      sawDigit = false;
      saw = true;
      continue;
    }
    if (ch === "万") {
      section = (section + (sawDigit ? num : 0)) * 10000;
      total += section;
      section = 0;
      num = 0;
      sawDigit = false;
      saw = true;
      continue;
    }
    return null;
  }
  if (!saw) return null;
  return total + section + num;
}

/**
 * 从章节标题里取章节号。
 * 认「第12章 / 第12节 / 第十二章 / 12 / 一百二十三」。
 * 卷、年和普通句子里的数字不算。
 */
export function chapterNumber(title: string): number | null {
  const text = flatTitle(title);
  if (!text) return null;
  const marked = new RegExp(`第(\\d+|[零〇一二三四五六七八九十百千万两]+)[${CHAPTER_UNIT}]`).exec(text);
  if (marked) {
    const token = marked[1] ?? "";
    if (/^\d+$/.test(token)) {
      const n = Number(token);
      if (Number.isSafeInteger(n)) return n;
    } else {
      const n = parseChineseNumber(token);
      if (n != null) return n;
    }
  }
  const lead = text.match(/^[【\[（(「『《]*(\d+)[】\]）)」』》]*(.*)$/);
  if (lead) {
    const rest = lead[2] ?? "";
    if (rest === "" || /^[、.．，,，:：\-—]/.test(rest) || new RegExp(`^[${CHAPTER_UNIT}]`).test(rest)) {
      const n = Number(lead[1]);
      if (Number.isSafeInteger(n)) return n;
    }
  }
  const cn = text.match(/^([零〇一二三四五六七八九十百千万两]+)(.*)$/);
  if (cn) {
    const rest = cn[2] ?? "";
    if (rest === "" || /^[、.．，,，:：\-—]/.test(rest) || new RegExp(`^[${CHAPTER_UNIT}]`).test(rest)) {
      return parseChineseNumber(cn[1] ?? "");
    }
  }
  return null;
}

/**
 * 有章节号的按数字从小到大。
 * 认不出的保持原来的相对顺序，排在能排的那些后面。
 */
export function sortSourceChapters<T extends { title: string }>(chapters: readonly T[]): T[] {
  const numbered: { item: T; n: number; order: number }[] = [];
  const rest: T[] = [];
  chapters.forEach((item, order) => {
    const n = chapterNumber(item.title);
    if (n == null) rest.push(item);
    else numbered.push({ item, n, order });
  });
  numbered.sort((a, b) => a.n - b.n || a.order - b.order);
  return [...numbered.map((row) => row.item), ...rest];
}

export function normChapterTitle(title: string): string {
  return flatTitle(title).toLowerCase();
}

export interface RemapResult {
  texts: Map<number, string>;
  /** 旧下标 -> 新下标，只含留住正文的章 */
  moved: Map<number, number>;
  kept: number;
}

/** 已下载正文按标题对上新目录，对不上再按唯一的章节号。对不上的不搬。 */
export function remapDownloaded(
  oldChapters: readonly { title: string }[],
  texts: ReadonlyMap<number, string>,
  newChapters: readonly { title: string }[],
): RemapResult {
  const textsOut = new Map<number, string>();
  const moved = new Map<number, number>();
  const usedOld = new Set<number>();
  const byTitle = new Map<string, number[]>();
  for (let i = 0; i < oldChapters.length; i++) {
    if (!texts.has(i)) continue;
    const key = normChapterTitle(oldChapters[i]?.title ?? "");
    if (!key) continue;
    const list = byTitle.get(key) ?? [];
    list.push(i);
    byTitle.set(key, list);
  }
  for (let j = 0; j < newChapters.length; j++) {
    const key = normChapterTitle(newChapters[j]?.title ?? "");
    const list = key ? byTitle.get(key) : undefined;
    if (!list?.length) continue;
    const old = list.shift();
    if (old == null || usedOld.has(old)) continue;
    const body = texts.get(old);
    if (!body) continue;
    usedOld.add(old);
    textsOut.set(j, body);
    moved.set(old, j);
  }

  const oldByNum = new Map<number, number[]>();
  for (let i = 0; i < oldChapters.length; i++) {
    if (!texts.has(i) || usedOld.has(i)) continue;
    const n = chapterNumber(oldChapters[i]?.title ?? "");
    if (n == null) continue;
    const list = oldByNum.get(n) ?? [];
    list.push(i);
    oldByNum.set(n, list);
  }
  const newByNum = new Map<number, number[]>();
  for (let j = 0; j < newChapters.length; j++) {
    if (textsOut.has(j)) continue;
    const n = chapterNumber(newChapters[j]?.title ?? "");
    if (n == null) continue;
    const list = newByNum.get(n) ?? [];
    list.push(j);
    newByNum.set(n, list);
  }
  for (const [n, news] of newByNum) {
    const olds = oldByNum.get(n);
    if (!olds || olds.length !== 1 || news.length !== 1) continue;
    const old = olds[0];
    if (old == null || usedOld.has(old)) continue;
    const body = texts.get(old);
    if (!body) continue;
    usedOld.add(old);
    textsOut.set(news[0], body);
    moved.set(old, news[0]);
  }
  return { texts: textsOut, moved, kept: textsOut.size };
}

/**
 * 换源后从哪一章接着看。
 * 当前章的正文、标题或章节号能对上就去那一章；对不上就停在原来的下标附近。
 */
export function continueNear(
  from: number,
  oldChapters: readonly { title: string }[],
  newChapters: readonly { title: string }[],
  moved: ReadonlyMap<number, number>,
): { index: number; aligned: boolean } {
  const last = Math.max(0, newChapters.length - 1);
  const clamp = (n: number) => {
    const raw = Number.isFinite(n) ? Math.floor(n) : 0;
    return Math.min(Math.max(0, raw), last);
  };
  if (!newChapters.length) return { index: 0, aligned: false };
  const kept = moved.get(from);
  if (kept != null) return { index: kept, aligned: true };
  const old = oldChapters[from];
  if (old) {
    const key = normChapterTitle(old.title);
    if (key) {
      const byTitle = newChapters.findIndex((chapter) => normChapterTitle(chapter.title) === key);
      if (byTitle >= 0) return { index: byTitle, aligned: true };
    }
    const n = chapterNumber(old.title);
    if (n != null) {
      const hits: number[] = [];
      for (let i = 0; i < newChapters.length; i++) {
        if (chapterNumber(newChapters[i]?.title ?? "") === n) hits.push(i);
      }
      if (hits.length === 1) return { index: hits[0], aligned: true };
    }
  }
  return { index: clamp(from), aligned: false };
}

const EDITION_TAIL = /(?:精校全本|精校版|完整版|全文版|精排版|净化版|完结版|精校|无错版|无错|校对版|校对|修订版|修订|精排|净化|全文|全本|全集|完结|完本|最新|正版|新版|免费|txt)+$/i;

function normBookTitle(raw: string): string {
  let text = raw.trim().toLowerCase().replace(/[\s　]+/g, "");
  text = text.replace(/[（(]([^）)]*)[）)]/g, (_all, inner: string) => (/[0-9０-９一二三四五六七八九十]/.test(inner) ? inner : ""));
  text = text.replace(/[《》「」『』【】\[\]()（）·・\-—_:：,，.。!！?？'"“”‘’、]/g, "");
  text = text.replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xff10 + 0x30));
  return text;
}

function coreTitle(title: string): string {
  let cur = title;
  let prev = "";
  while (cur && cur !== prev) {
    prev = cur;
    cur = cur.replace(EDITION_TAIL, "");
  }
  return cur;
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_v, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
      cur[j] = Math.min(cur[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    prev = cur;
  }
  return prev[b.length] ?? 0;
}

function compactTitle(raw: string): string {
  return raw.replace(/[\s\u3000\u00a0]+/g, "");
}

/**
 * 换源列表的两档：去掉空白后书名相同是 0，只差精校 / 全文这类尾巴是 1。
 * 续作、书名对不上、去掉当前书名后还剩一长截的，都不进列表。
 */
function changeSourceTier(wanted: string, found: string): 0 | 1 | null {
  const exactWanted = compactTitle(wanted);
  const exactFound = compactTitle(found);
  if (!exactWanted || !exactFound) return null;
  if (exactWanted === exactFound) return 0;
  const ca = coreTitle(normBookTitle(wanted));
  const cb = coreTitle(normBookTitle(found));
  if (ca.length >= 2 && ca === cb) return 1;
  return null;
}

function sourceUrlOf(hit: { bookSourceUrl?: string; source?: { bookSourceUrl?: string } }): string {
  return String(hit.bookSourceUrl || hit.source?.bookSourceUrl || "").trim();
}

/** 有章节号的越大越新。只有一段文字时比空白新，但比任何章节号旧。 */
function chapterFreshness(last: string | undefined): number {
  const text = (last ?? "").trim();
  if (!text) return -1;
  const n = chapterNumber(text);
  if (n != null) return n;
  return -0.5;
}

type ListedHit = {
  name: string;
  lastChapter?: string;
  bookSourceUrl?: string;
  source?: { bookSourceUrl?: string };
};

function preferHit(prev: { tier: 0 | 1; fresh: number; name: string }, next: { tier: 0 | 1; fresh: number; name: string }): boolean {
  if (next.tier !== prev.tier) return next.tier < prev.tier;
  if (compactTitle(next.name) === compactTitle(prev.name)) return next.fresh > prev.fresh;
  const nextLen = normBookTitle(next.name).length;
  const prevLen = normBookTitle(prev.name).length;
  if (nextLen !== prevLen) return nextLen < prevLen;
  return next.fresh > prev.fresh;
}

/**
 * 换源列表：一个 bookSourceUrl 只留一行。
 * 去掉空白后书名相同的在前，只差精校 / 全文的随后。对不上的不收。
 * 列表阶段只用搜索结果里的书名和最新章节，不拉目录。
 */
export function rankSourceHits<T extends ListedHit>(wanted: string, hits: readonly T[], currentSourceUrl = ""): T[] {
  const current = currentSourceUrl.trim();
  const best = new Map<string, { hit: T; tier: 0 | 1; fresh: number; name: string; order: number }>();
  hits.forEach((hit, index) => {
    const url = sourceUrlOf(hit);
    if (current && url && url === current) return;
    const tier = changeSourceTier(wanted, hit.name);
    if (tier == null) return;
    const fresh = chapterFreshness(hit.lastChapter);
    const key = url || `\0${index}`;
    const prev = best.get(key);
    if (!prev) {
      best.set(key, { hit, tier, fresh, name: hit.name, order: index });
      return;
    }
    if (preferHit(prev, { tier, fresh, name: hit.name })) best.set(key, { hit, tier, fresh, name: hit.name, order: prev.order });
  });
  return [...best.values()].sort((a, b) => a.tier - b.tier || a.order - b.order).map((item) => item.hit);
}

/** 书名相同，或只差精校 / 全文这类尾巴，或长书名只差一个字。续集和带序号的不算。 */
export function titlesMatch(wanted: string, found: string): boolean {
  const a = normBookTitle(wanted);
  const b = normBookTitle(found);
  if (!a || !b) return false;
  if (a === b) return true;
  const ca = coreTitle(a);
  const cb = coreTitle(b);
  if (ca.length >= 2 && ca === cb) return true;
  const max = Math.max(a.length, b.length);
  if (max < 8 || max > 48) return false;
  const dist = levenshtein(a, b);
  return dist <= 1 || 1 - dist / max >= 0.92;
}
