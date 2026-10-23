/** 阅读排版的纯判断：避免观察器循环、重复光栅和未提交的全书查找。 */

/** 尺寸按整数像素比较。没变就不要再排，否则重排会把 ResizeObserver 打成循环。 */
export function samePixelBox(prev: { w: number; h: number } | null | undefined, w: number, h: number): boolean {
  if (!prev || !Number.isFinite(w) || !Number.isFinite(h)) return false;
  return Math.round(prev.w) === Math.round(w) && Math.round(prev.h) === Math.round(h);
}

/** 同一缩放（精确到千分之一）不必重新光栅。 */
export function samePaintScale(prev: number | null | undefined, scale: number): boolean {
  if (prev == null || !Number.isFinite(prev) || !Number.isFinite(scale) || scale <= 0) return false;
  return Math.round(prev * 1000) === Math.round(scale * 1000);
}

/**
 * PDF 只画当前页和相邻页。index 从 0 起。
 * 打开和翻页都不要为了把整页放进视口而去画全书。
 */
export function pagesToPaint(index: number, count: number): number[] {
  if (!Number.isFinite(count) || count <= 0 || !Number.isFinite(index)) return [];
  const total = Math.trunc(count);
  const i = Math.min(total - 1, Math.max(0, Math.trunc(index)));
  const out: number[] = [];
  for (const n of [i - 1, i, i + 1]) if (n >= 0 && n < total) out.push(n);
  return out;
}

/** 查找只在用户提交时发生。输入过程不扫全书；空字符串也不扫。 */
export function submittedFindQuery(raw: string, submit: boolean): string | null {
  if (!submit) return null;
  const q = raw.trim();
  return q.length ? q : null;
}
