import { parseBookSourceText } from "./importer";
import { legacyFeaturedUrls } from "./legacyFeaturedUrls";
import type { BookSource } from "./types";

/** 只补本地还没有的 bookSourceUrl。已有的那一条原样留下，不改启用、分组和名字。 */
export function mergeMissingSources(existing: BookSource[], incoming: BookSource[]): { list: BookSource[]; added: number } {
  const seen = new Set(existing.map((s) => s.bookSourceUrl));
  const extra: BookSource[] = [];
  for (const src of incoming) {
    if (seen.has(src.bookSourceUrl)) continue;
    seen.add(src.bookSourceUrl);
    extra.push(src);
  }
  if (!extra.length) return { list: existing, added: 0 };
  return { list: [...existing, ...extra], added: extra.length };
}

/**
 * 把内置清单合并进已有书源。
 * 清单不是合法书源、或一条都解析不出来时，原样返回已有列表，不删除、不写盘。
 * 解析成功后：只删「属于旧内置地址、且不在新清单里」的书源；用户另外导入的留下。
 * 新旧清单都有的地址保留原对象。新清单里本地没有的地址补到末尾。
 */
export function applyDefaultCatalog(
  existing: BookSource[],
  catalogText: string,
  legacyUrls?: Iterable<string>,
): { list: BookSource[]; added: number; removed: number } {
  let incoming: BookSource[];
  try {
    incoming = parseBookSourceText(catalogText);
  } catch {
    return { list: existing, added: 0, removed: 0 };
  }

  const incomingUrls = new Set(incoming.map((src) => src.bookSourceUrl));
  const legacy = new Set(legacyUrls ?? legacyFeaturedUrls());
  let removed = 0;
  let kept: BookSource[] | null = null;
  for (let i = 0; i < existing.length; i++) {
    const src = existing[i];
    if (legacy.has(src.bookSourceUrl) && !incomingUrls.has(src.bookSourceUrl)) {
      removed += 1;
      if (!kept) kept = existing.slice(0, i);
      continue;
    }
    kept?.push(src);
  }

  const merged = mergeMissingSources(kept ?? existing, incoming);
  return { list: merged.list, added: merged.added, removed };
}
