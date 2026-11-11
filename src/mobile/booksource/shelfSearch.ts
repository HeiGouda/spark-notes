import { reactive } from "vue";
import { sortSearchHits, uniqueByBookName, startLiveSearch, type Hit, type SearchFailure, type SourceSearchFn } from "./search";
import type { BookSource } from "./types";

/**
 * 书架上这一轮书源搜索。
 * 放在模块里：点进详情时书架页会卸掉，回来还要看到已经追加的结果，没搜完的那一轮也继续。
 */
export type ShelfSearchPhase = "idle" | "running" | "done" | "stopped";

export const shelfSearch = reactive({
  searchOpen: false,
  /** 输入框里的字，还没提交 */
  query: "",
  /** 正在搜的关键词 */
  keyword: "",
  hits: [] as Hit[],
  failures: [] as SearchFailure[],
  done: 0,
  total: 0,
  phase: "idle" as ShelfSearchPhase,
  showFails: false,
});

export interface ShelfSearchOptions {
  search?: SourceSearchFn;
  onDone?: (result: { hits: number; failures: number }) => void;
}

let generation = 0;
let current: { cancel: () => void } | null = null;

function dropCurrent() {
  current?.cancel();
  current = null;
  generation += 1;
}

/** 换关键词会先清掉上一轮的结果，旧请求晚到也不再写进来 */
export function startShelfSearch(sources: BookSource[], keyword: string, options: ShelfSearchOptions = {}): void {
  const kw = keyword.trim();
  if (!kw) return;
  dropCurrent();
  const gen = generation;
  const enabled = sources.filter((s) => s.enabled !== false);
  shelfSearch.keyword = kw;
  shelfSearch.hits = [];
  shelfSearch.failures = [];
  shelfSearch.done = 0;
  shelfSearch.total = enabled.length;
  shelfSearch.showFails = false;

  if (!enabled.length) {
    shelfSearch.phase = "done";
    options.onDone?.({ hits: 0, failures: 0 });
    return;
  }

  shelfSearch.phase = "running";
  current = startLiveSearch(
    enabled,
    kw,
    {
      onHits(added) {
        if (gen !== generation) return;
        // 每来一批就重排，不等全部源结束；同档保持已有先后
        shelfSearch.hits = uniqueByBookName(sortSearchHits([...shelfSearch.hits, ...added], kw));
      },
      onProgress(done, total) {
        if (gen !== generation) return;
        shelfSearch.done = done;
        shelfSearch.total = total;
      },
      onFailure(failure) {
        if (gen !== generation) return;
        shelfSearch.failures.push(failure);
      },
      onDone() {
        if (gen !== generation) return;
        shelfSearch.phase = "done";
        current = null;
        options.onDone?.({ hits: shelfSearch.hits.length, failures: shelfSearch.failures.length });
      },
    },
    options.search,
  );
}

/** 停止后保留已经出现的结果，在途的源不再追加 */
export function stopShelfSearch(): void {
  if (shelfSearch.phase !== "running") return;
  dropCurrent();
  shelfSearch.phase = "stopped";
}

/** 收起搜索框和结果，并停掉还在进行的搜索。晚到的结果不再写入。 */
export function closeShelfSearch(): void {
  dropCurrent();
  shelfSearch.searchOpen = false;
  shelfSearch.query = "";
  shelfSearch.keyword = "";
  shelfSearch.hits = [];
  shelfSearch.failures = [];
  shelfSearch.done = 0;
  shelfSearch.total = 0;
  shelfSearch.phase = "idle";
  shelfSearch.showFails = false;
}
