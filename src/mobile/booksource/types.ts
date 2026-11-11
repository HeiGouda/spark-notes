/**
 * 书源模型。
 *
 * 字段名与 Legado / 阅读 3.x 的 `bookSource*` 完全一致，目的是**能直接吃下社区现成的书源 JSON**，
 * 所以这里不做改名、不加前缀；只有 spark 自己的治理字段放在 `health` 里，导出时忽略。
 */

export interface RuleSearch {
  bookList?: string;
  name?: string;
  author?: string;
  bookUrl?: string;
  coverUrl?: string;
  intro?: string;
  lastChapter?: string;
  updateTime?: string;
  wordCount?: string;
  kind?: string;
  /** 搜索结果页里必须出现的关键词，防止被重定向到首页还当成成功 */
  checkKeyWord?: string;
}

export interface RuleBookInfo {
  init?: string;
  name?: string;
  author?: string;
  intro?: string;
  coverUrl?: string;
  tocUrl?: string;
  wordCount?: string;
  lastChapter?: string;
  updateTime?: string;
  kind?: string;
}

export interface RuleToc {
  chapterList?: string;
  chapterName?: string;
  chapterUrl?: string;
  updateTime?: string;
  nextTocUrl?: string;
  isVip?: string;
  isPay?: string;
  isVolume?: string;
}

export interface RuleContent {
  content?: string;
  title?: string;
  nextContentUrl?: string;
  sourceRegex?: string;
  replaceRegex?: string;
}

/** 书源健康状态：每次「检测」都会刷新 */
export interface SourceHealth {
  /** 连续失败次数，成功一次就清零 */
  failStreak: number;
  lastCheckMs: number;
  lastOkMs: number;
  /** 最近一次失败原因，列表上直接显示 */
  lastFailReason: string;
  /** 规则字段的指纹，用来判断「上游到底改没改」 */
  ruleHash: string;
  /** quarantined = 已停用的失效源，仍留在列表里等你处理 */
  state: "active" | "quarantined";
}

export interface BookSource {
  bookSourceUrl: string;
  bookSourceName: string;
  bookSourceGroup?: string | null;
  /** 0 文本 / 1 音频 / 2 图片 / 3 文件 */
  bookSourceType?: number;
  enabled?: boolean;
  enabledExplore?: boolean;
  lastUpdateTime?: number;
  header?: string | Record<string, unknown> | null;
  concurrentRate?: string | null;
  loginUrl?: string | null;
  loginCheckJs?: string | null;
  searchUrl?: string | null;
  ruleSearch?: RuleSearch | null;
  ruleBookInfo?: RuleBookInfo | null;
  ruleToc?: RuleToc | null;
  ruleContent?: RuleContent | null;
  bookSourceComment?: string | null;
  health?: SourceHealth | null;
}

export const EMPTY_HEALTH: SourceHealth = {
  failStreak: 0,
  lastCheckMs: 0,
  lastOkMs: 0,
  lastFailReason: "",
  ruleHash: "",
  state: "active",
};

export function healthOf(src: BookSource): SourceHealth {
  return src.health ?? EMPTY_HEALTH;
}

/** 分组字段是逗号分隔的多值字符串（和 Legado 一致） */
export function splitGroups(value: string | null | undefined): string[] {
  return String(value ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function groupsOf(src: BookSource): string[] {
  return splitGroups(src.bookSourceGroup);
}

/** 是不是「已知失效」：停用 + 有失败原因 */
export function isBroken(src: BookSource): boolean {
  const h = healthOf(src);
  return h.state === "quarantined" || (!src.enabled && h.failStreak > 0);
}

export function typeLabel(t: number | undefined): string {
  return ({ 0: "文本", 1: "音频", 2: "图片", 3: "文件" } as Record<number, string>)[t ?? 0] ?? "文本";
}

/** 只对规则字段做指纹，避免「改了个备注」也被当成更新 */
export function ruleHash(src: BookSource): string {
  const payload = JSON.stringify([
    src.searchUrl ?? "",
    src.ruleSearch ?? null,
    src.ruleBookInfo ?? null,
    src.ruleToc ?? null,
    src.ruleContent ?? null,
    src.header ?? "",
    src.loginUrl ?? "",
    src.loginCheckJs ?? "",
  ]);
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < payload.length; i++) {
    const c = payload.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 + c, 0x85ebca6b) >>> 0;
  }
  return h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0");
}
