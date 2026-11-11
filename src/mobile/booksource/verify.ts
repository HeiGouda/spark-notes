import { fetchPage } from "./fetch";
import { UnsupportedRuleError } from "./rule";
import { loadBookInfo, loadChapters, loadContent, searchSource } from "./engine";
import type { BookSource } from "./types";

export type VerifyStage = "search" | "info" | "toc" | "content";

export interface VerifyResult {
  ok: boolean;
  stage: VerifyStage | "";
  /** 给用户看的一句话，例如「搜索命中 0 条」 */
  reason: string;
  ms: number;
  hits: number;
  chapters: number;
  chars: number;
}

export interface VerifyProgress {
  done: number;
  total: number;
  url: string;
  ok: boolean;
  reason: string;
}

const STAGE_LABEL: Record<VerifyStage, string> = {
  search: "搜索",
  info: "详情页",
  toc: "目录",
  content: "正文",
};

export function stageLabel(stage: VerifyStage | ""): string {
  return stage ? STAGE_LABEL[stage] : "";
}

/**
 * 三步探测：搜索 → 目录 → 正文。
 * 任何一步失败都带着「哪一步」返回，列表上直接显示原因，用户能判断是规则坏了还是站点挂了。
 */
export async function verifySource(src: BookSource, keyword = "夜的命名术"): Promise<VerifyResult> {
  const started = Date.now();
  const fail = (stage: VerifyStage, reason: string): VerifyResult => ({
    ok: false,
    stage,
    reason,
    ms: Date.now() - started,
    hits: 0,
    chapters: 0,
    chars: 0,
  });

  let stage: VerifyStage = "search";
  try {
    const hits = await searchSource(src, keyword);
    if (!hits.length) return fail("search", "搜索命中 0 条");

    stage = "info";
    const info = await loadBookInfo(src, hits[0]);

    stage = "toc";
    // 第一页不够 3 章时再翻几页；短篇只有一两章也算有目录，正文长度再把关
    const chapters = await loadChapters(src, info.tocUrl || hits[0].bookUrl, fetchPage, { enough: 3, maxPages: 8 });
    if (!chapters.length) return fail("toc", "目录为空");

    stage = "content";
    const chapter = chapters[Math.min(1, chapters.length - 1)];
    const text = await loadContent(src, chapter.url);
    const chars = text.replace(/\s/g, "").length;
    if (chars < 200) return fail("content", `正文为空（${chars} 字）`);

    return { ok: true, stage: "", reason: "", ms: Date.now() - started, hits: hits.length, chapters: chapters.length, chars };
  } catch (e) {
    const reason =
      e instanceof UnsupportedRuleError
        ? "用了 JS 规则，暂不支持"
        : e instanceof Error && e.message
          ? e.message
          : "未知错误";
    return fail(stage, reason);
  }
}

/** 失败原因带上阶段，列表里直接显示 */
export function reasonText(result: VerifyResult): string {
  if (result.ok) return "";
  const stage = stageLabel(result.stage);
  return stage ? `${stage}：${result.reason}` : result.reason;
}

/**
 * 批量校验。并发固定 4：书源多为小站，并发再高既慢又容易被封。
 * `shouldStop` 让用户能中途取消（返回键/离开页面）。
 */
export async function verifyMany(
  sources: BookSource[],
  onProgress: (p: VerifyProgress) => void,
  options: { concurrency?: number; keyword?: string; shouldStop?: () => boolean } = {},
): Promise<void> {
  const total = sources.length;
  const concurrency = Math.max(1, Math.min(options.concurrency ?? 4, 6));
  let next = 0;
  let done = 0;

  const worker = async (): Promise<void> => {
    for (;;) {
      if (options.shouldStop?.()) return;
      const index = next++;
      if (index >= total) return;
      const src = sources[index];
      const result = await verifySource(src, options.keyword);
      done++;
      onProgress({ done, total, url: src.bookSourceUrl, ok: result.ok, reason: reasonText(result) });
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, total) }, worker));
}
