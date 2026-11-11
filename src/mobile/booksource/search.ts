import { searchSource, type SearchHit } from "./engine";
import type { BookSource } from "./types";

export interface Hit {
  source: BookSource;
  name: string;
  author: string;
  bookUrl: string;
  coverUrl: string;
  intro: string;
  lastChapter: string;
  kind: string;
  /** 搜索耗时，列表上按它排序也不突兀 */
  ms: number;
}

export interface SearchFailure {
  source: BookSource;
  reason: string;
}

export interface SearchRun {
  hits: Hit[];
  failures: SearchFailure[];
  /** 被搜索的源数量 */
  total: number;
}

/**
 * 并发搜所有启用的源。
 * 并发固定 4：小站扛不住更多，而且源多了容易被一起封。
 */
export async function searchSources(
  sources: BookSource[],
  key: string,
  onProgress: (done: number, total: number, hitCount: number, label: string, found?: Hit[]) => void,
  shouldStop: () => boolean = () => false,
): Promise<SearchRun> {
  const enabled = sources.filter((s) => s.enabled !== false);
  const total = enabled.length;
  const hits: Hit[] = [];
  const failures: SearchFailure[] = [];
  let done = 0;
  let cursor = 0;

  const worker = async () => {
    for (;;) {
      if (shouldStop()) return;
      const index = cursor++;
      if (index >= total) return;
      const source = enabled[index];
      const started = Date.now();
      try {
        const found = await searchSource(source, key);
        for (const item of found) {
          hits.push({ ...item, source, ms: Date.now() - started });
        }
        done++;
        onProgress(done, total, hits.length, source.bookSourceName, hits.slice());
      } catch (e) {
        const reason = e instanceof Error && e.message ? e.message : "搜索失败";
        failures.push({ source, reason });
        done++;
        onProgress(done, total, hits.length, source.bookSourceName, hits.slice());
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(4, total) }, worker));
  return { hits, failures, total };
}

/** 一个书源一次搜完就回调，不等其他源。并发和 `searchSources` 一样是 4。 */
const LIVE_CONCURRENCY = 4;

export type SourceSearchFn = (source: BookSource, key: string) => Promise<SearchHit[]>;

export interface LiveSearchHooks {
  /** 这个源刚搜到的新结果（已经去掉同一源里重复的 bookUrl） */
  onHits: (added: Hit[]) => void;
  onProgress: (done: number, total: number, label: string) => void;
  onFailure: (failure: SearchFailure) => void;
  onDone?: () => void;
}

export interface LiveSearchHandle {
  /** 不再派发新的源，已经发出去的请求回来后也不再回调 */
  cancel: () => void;
}

/**
 * 逐源搜索。某个源一返回就 `onHits`，取消之后那次请求的结果直接丢掉。
 * 解析仍走 `searchSource`，这里只负责并发、去重和取消。
 */
export function startLiveSearch(
  sources: BookSource[],
  key: string,
  hooks: LiveSearchHooks,
  search: SourceSearchFn = searchSource,
): LiveSearchHandle {
  const enabled = sources.filter((s) => s.enabled !== false);
  const total = enabled.length;
  let cancelled = false;
  let cursor = 0;
  let done = 0;
  const seen = new Set<string>();

  const finish = (label: string) => {
    done++;
    hooks.onProgress(done, total, label);
  };

  const worker = async () => {
    for (;;) {
      if (cancelled) return;
      const index = cursor++;
      if (index >= total) return;
      const source = enabled[index];
      const started = Date.now();
      try {
        const found = await search(source, key);
        if (cancelled) return;
        const added: Hit[] = [];
        for (const item of found) {
          if (!item.name || !item.bookUrl) continue;
          const id = `${source.bookSourceUrl}\n${item.bookUrl}`;
          if (seen.has(id)) continue;
          seen.add(id);
          added.push({ ...item, source, ms: Date.now() - started });
        }
        if (added.length) hooks.onHits(added);
        if (cancelled) return;
        finish(source.bookSourceName);
      } catch (e) {
        if (cancelled) return;
        const reason = e instanceof Error && e.message ? e.message : "搜索失败";
        hooks.onFailure({ source, reason });
        if (cancelled) return;
        finish(source.bookSourceName);
      }
    }
  };

  const handle: LiveSearchHandle = {
    cancel: () => {
      cancelled = true;
    },
  };

  if (!total) {
    queueMicrotask(() => {
      if (!cancelled) hooks.onDone?.();
    });
    return handle;
  }

  void Promise.all(Array.from({ length: Math.min(LIVE_CONCURRENCY, total) }, () => worker())).then(() => {
    if (!cancelled) hooks.onDone?.();
  });

  return handle;
}

/** 比较书名、作者时去掉空白，英文不分大小写 */
function matchText(value: string): string {
  return value.toLowerCase().replace(/[\s\u3000\u00a0]+/g, "");
}

/**
 * 匹配档位，数字越小越靠前：
 * 书名完全相等 > 作者完全相等（书名和作者拼起来等于关键词也算）> 书名以关键词开头 > 书名包含关键词 > 其余。
 */
function searchMatchTier(hit: { name: string; author: string }, keyword: string): number {
  const key = matchText(keyword);
  if (!key) return 4;
  const name = matchText(hit.name);
  const author = matchText(hit.author);
  if (name === key) return 0;
  if (author === key) return 1;
  if (name && author && (name + author === key || author + name === key)) return 1;
  if (name.startsWith(key)) return 2;
  if (name.includes(key)) return 3;
  return 4;
}

/** 比较书名时只去掉空白，大小写和其余字都要一样才算同一本 */
export function bookNameKey(name: string): string {
  return name.replace(/[\s\u3000\u00a0]+/g, "");
}

/**
 * 先按匹配度排好再调用。
 * 书名去掉空白后完全相同的只留一条：匹配度最高，同档则先到的那条。
 */
export function uniqueByBookName<T extends { name: string }>(hits: readonly T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const hit of hits) {
    const key = bookNameKey(hit.name);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(hit);
  }
  return out;
}

/** 按匹配度排。同一档保持原来的相对顺序，后到的同档结果跟在后面。 */
export function sortSearchHits<T extends { name: string; author: string }>(hits: readonly T[], keyword: string): T[] {
  return hits
    .map((hit, index) => ({ hit, index, tier: searchMatchTier(hit, keyword) }))
    .sort((a, b) => a.tier - b.tier || a.index - b.index)
    .map((item) => item.hit);
}

/** 同一本书在多个源里出现时，先按名字归堆，方便「换个源看」 */
export function groupByName(hits: Hit[]): { name: string; items: Hit[] }[] {
  const map = new Map<string, Hit[]>();
  for (const hit of hits) {
    const list = map.get(hit.name) ?? [];
    list.push(hit);
    map.set(hit.name, list);
  }
  return [...map.entries()].map(([name, items]) => ({ name, items }));
}
