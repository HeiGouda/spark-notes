/** 底部进度条用的全书位置。0 是开头，1 是结尾，不把某一章内部再当成 0–100。 */

export interface HeldSpot {
  /** 拖动前的全书比例，只用来写「回到 N%」 */
  fraction: number;
  cfi: string;
  /** 原生页的章节号。没有就不猜 */
  section: number | null;
  /** 这一章正文里的字符偏移，能回到原来那一页 */
  charOffset: number | null;
}

export type RestoreTarget =
  | { kind: "offset"; section: number; charOffset: number }
  | { kind: "cfi"; cfi: string }
  | { kind: "fraction"; fraction: number };

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

/**
 * 和阅读器 SectionProgress 同一套权重：正文字节或字数。
 * linear 不是正文的记 0。整本都没有长度时每章记 1，进度仍能从第一章铺到最后一章。
 */
export function readingWeights(sections: readonly { linear?: string; size?: number }[]): number[] {
  const sizes = sections.map((section) => {
    if (section.linear === "no") return 0;
    const size = section.size ?? 0;
    return Number.isFinite(size) && size > 0 ? size : 0;
  });
  const total = sizes.reduce((sum, size) => sum + size, 0);
  if (total > 0) return sizes;
  return sizes.length ? sizes.map(() => 1) : [1];
}

/** 某一章内部的位置（0–1）落在全书的哪一比例 */
export function bookFractionAt(weights: readonly number[], index: number, within: number): number {
  const sizes = weights.map((size) => (size > 0 ? size : 0));
  const total = sizes.reduce((sum, size) => sum + size, 0);
  if (!(total > 0) || sizes.length === 0) return clamp01(within);
  const at = Math.min(sizes.length - 1, Math.max(0, Math.trunc(index)));
  let before = 0;
  for (let i = 0; i < at; i += 1) before += sizes[i];
  const span = sizes[at];
  const place = clamp01(within);
  if (!(span > 0)) return before / total;
  return clamp01((before + span * place) / total);
}

/**
 * 全书比例落在哪一章、章内哪里。
 * 边界处理和 foliate SectionProgress.getSection 一致，跳过去的章和气泡上的章是同一章。
 */
export function locateBookFraction(weights: readonly number[], fraction: number): { index: number; within: number } {
  const sizes = weights.map((size) => (size > 0 ? size : 0));
  const count = sizes.length;
  if (count === 0) return { index: 0, within: 0 };
  if (fraction <= 0) return { index: 0, within: 0 };
  if (fraction >= 1) return { index: count - 1, within: 1 };
  const total = sizes.reduce((sum, size) => sum + size, 0);
  if (!(total > 0)) {
    const index = Math.min(count - 1, Math.floor(fraction * count));
    return { index, within: clamp01(fraction * count - index) };
  }
  const marks = [0];
  let sum = 0;
  for (const size of sizes) marks.push((sum += size) / total);
  const probe = fraction + Number.EPSILON;
  let index = marks.findIndex((mark) => mark > probe) - 1;
  if (index < 0) return { index: 0, within: 0 };
  while (index < count && !sizes[index]) index += 1;
  if (index >= count) return { index: count - 1, within: 1 };
  const span = sizes[index] / total;
  const within = span > 0 ? (probe - marks[index]) / span : 0;
  return { index, within: clamp01(within) };
}

/** 把全书比例换回某一章内部的 0–1。对不上这一章时贴在这一章的头或尾，不再把全书比例当成章内比例 */
export function withinSection(weights: readonly number[], index: number, fraction: number): number {
  const place = locateBookFraction(weights, fraction);
  if (place.index === index) return place.within;
  const start = bookFractionAt(weights, index, 0);
  const end = bookFractionAt(weights, index, 1);
  if (!(end > start)) return 0;
  return clamp01((clamp01(fraction) - start) / (end - start));
}

/** 拖动开始时抄一份。后面的进度写进别的对象，盖不到这一份 */
export function holdReadingSpot(input: { fraction: number; cfi?: string | null; section?: number | null; charOffset?: number | null }): HeldSpot {
  const section = typeof input.section === "number" && Number.isFinite(input.section) && input.section >= 0 ? Math.trunc(input.section) : null;
  const charOffset = typeof input.charOffset === "number" && Number.isFinite(input.charOffset) && input.charOffset >= 0 ? input.charOffset : null;
  return {
    fraction: clamp01(input.fraction),
    cfi: input.cfi ?? "",
    section,
    charOffset,
  };
}

/** 有字符偏移就回那一页；否则用 cfi；最后才用全书比例 */
export function restoreTarget(spot: HeldSpot): RestoreTarget {
  if (spot.section != null && spot.charOffset != null) return { kind: "offset", section: spot.section, charOffset: spot.charOffset };
  if (spot.cfi) return { kind: "cfi", cfi: spot.cfi };
  return { kind: "fraction", fraction: spot.fraction };
}
