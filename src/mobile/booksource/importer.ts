import { fetchPage } from "./fetch";
import { type BookSource, healthOf, ruleHash, splitGroups } from "./types";

export type ImportState = "new" | "update" | "same";

export interface ImportItem {
  source: BookSource;
  existing: BookSource | null;
  state: ImportState;
  checked: boolean;
}

export interface Payload {
  sources: BookSource[];
  /** `{"sourceUrls":[…]}` 清单里还没下载的地址 */
  sourceUrls: string[];
}

export interface ImportOptions {
  group: string;
  mode: "none" | "append" | "replace";
  keepName: boolean;
  keepGroup: boolean;
  keepEnable: boolean;
}

function asSource(raw: unknown): BookSource | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  const url = typeof rec.bookSourceUrl === "string" ? rec.bookSourceUrl.trim() : "";
  if (!/^https?:\/\//i.test(url)) return null;
  return {
    ...(rec as unknown as BookSource),
    bookSourceUrl: url,
    bookSourceName: typeof rec.bookSourceName === "string" && rec.bookSourceName.trim() ? rec.bookSourceName.trim() : url,
    enabled: rec.enabled !== false,
    lastUpdateTime: Number(rec.lastUpdateTime ?? 0) || 0,
  };
}

/** 去掉 BOM 和首尾空白：Windows/安卓导出时常带 BOM，JSON.parse 会直接报错 */
function cleanText(raw: string): string {
  return raw.replace(/^\uFEFF/, "").trim();
}

function parseJson(raw: string): Payload {
  const text = cleanText(raw);
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (e) {
    const detail = e instanceof Error ? e.message.replace(/^JSON\.parse: /, "") : "";
    throw new Error(detail ? `不是合法的 JSON（${detail}）` : "不是合法的 JSON");
  }
  if (Array.isArray(data)) {
    const sources = data.map(asSource).filter((s): s is BookSource => !!s);
    if (!sources.length) throw new Error("没有解析到书源（缺少 bookSourceUrl）");
    return { sources, sourceUrls: [] };
  }
  if (data && typeof data === "object") {
    const rec = data as Record<string, unknown>;
    if (Array.isArray(rec.sourceUrls)) {
      const urls = rec.sourceUrls.filter((u): u is string => typeof u === "string" && /^https?:\/\//i.test(u));
      if (!urls.length) throw new Error("sourceUrls 里没有有效地址");
      return { sources: [], sourceUrls: urls };
    }
    // 有些导出会把数组包一层：{"bookSources":[…]} / {"sources":[…]} / {"data":[…]}
    for (const key of ["bookSources", "sources", "data", "list"]) {
      const wrapped = rec[key];
      if (Array.isArray(wrapped)) {
        const sources = wrapped.map(asSource).filter((s): s is BookSource => !!s);
        if (sources.length) return { sources, sourceUrls: [] };
      }
    }
    const one = asSource(data);
    if (!one) throw new Error("没有解析到书源（缺少 bookSourceUrl）");
    return { sources: [one], sourceUrls: [] };
  }
  throw new Error("内容既不是书源数组，也不是单个书源");
}

/** 只解析文本里已经带上的书源，不下载 `sourceUrls`。没有可用书源时抛错。 */
export function parseBookSourceText(raw: string): BookSource[] {
  const payload = parseJson(raw);
  if (!payload.sources.length) throw new Error("没有解析到书源（缺少 bookSourceUrl）");
  return payload.sources;
}

/**
 * 把用户给的文本变成书源列表。
 * 支持：书源数组、单个书源、`{"sourceUrls":[…]} `清单、http(s) 地址（下载后再解析）。
 */
export async function readPayload(input: string): Promise<Payload> {
  const text = cleanText(input);
  if (!text) throw new Error("内容为空");
  if (/^https?:\/\//i.test(text)) {
    const page = await fetchPage(text);
    if (page.status >= 400) throw new Error(`下载失败：${page.status}`);
    return parseJson(page.text);
  }
  return parseJson(text);
}

/** 清单里还有地址：逐个下载，合并成一个列表 */
export async function expandPayload(payload: Payload): Promise<BookSource[]> {
  if (!payload.sourceUrls.length) return payload.sources;
  const out = [...payload.sources];
  for (const url of payload.sourceUrls) {
    try {
      const page = await fetchPage(url);
      if (page.status >= 400) continue;
      const nested = parseJson(page.text);
      out.push(...nested.sources);
    } catch {
      // 单个清单挂了不影响其它
    }
  }
  if (!out.length) throw new Error("清单里的地址都没有可用内容");
  return out;
}

/** 与本地库比对，算出三态 */
export function diffWith(existing: BookSource[], incoming: BookSource[]): ImportItem[] {
  const byUrl = new Map(existing.map((s) => [s.bookSourceUrl, s]));
  const seen = new Set<string>();
  const items: ImportItem[] = [];
  for (const source of incoming) {
    if (seen.has(source.bookSourceUrl)) continue;
    seen.add(source.bookSourceUrl);
    const old = byUrl.get(source.bookSourceUrl) ?? null;
    let state: ImportState = "new";
    if (old) {
      const changed = ruleHash(old) !== ruleHash(source);
      state = changed ? "update" : "same";
    }
    items.push({ source, existing: old, state, checked: state !== "same" });
  }
  return items;
}

function mergeGroup(current: string | null | undefined, next: string, mode: ImportOptions["mode"]): string {
  if (mode === "none") return String(current ?? "");
  if (mode === "replace") return next;
  const set = new Set(splitGroups(current));
  set.add(next);
  return [...set].join(",");
}

/** 按导入选项生成最终要写库的列表 */
export function applyImport(
  existing: BookSource[],
  items: ImportItem[],
  options: ImportOptions,
): { list: BookSource[]; added: number; updated: number } {
  const map = new Map(existing.map((s) => [s.bookSourceUrl, s]));
  const group = options.group.trim();
  let added = 0;
  let updated = 0;

  for (const item of items) {
    if (!item.checked) continue;
    const old = map.get(item.source.bookSourceUrl) ?? null;
    const next: BookSource = {
      ...item.source,
      bookSourceName: old && options.keepName ? old.bookSourceName : item.source.bookSourceName,
      bookSourceGroup: group
        ? mergeGroup(old && options.keepGroup ? old.bookSourceGroup : item.source.bookSourceGroup, group, options.mode)
        : (old && options.keepGroup ? old.bookSourceGroup : item.source.bookSourceGroup) ?? "",
      enabled: old && options.keepEnable ? old.enabled : true,
      health: {
        ...(old ? healthOf(old) : { failStreak: 0, lastCheckMs: 0, lastOkMs: 0, lastFailReason: "", state: "active" }),
        ruleHash: ruleHash(item.source),
        // 规则换新了，之前的失效标记就不算数了
        state: "active",
        failStreak: 0,
        lastFailReason: "",
      } as BookSource["health"],
    };
    map.set(next.bookSourceUrl, next);
    if (old) updated++;
    else added++;
  }
  return { list: [...map.values()], added, updated };
}
