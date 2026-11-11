import { describe, expect, it } from "vitest";
import { bookFractionAt, holdReadingSpot, locateBookFraction, readingWeights, restoreTarget, withinSection } from "./bookProgress";

describe("全书进度", () => {
  it("百分比对应全书位置，不是当前章内部的百分比", () => {
    const weights = readingWeights([{ size: 200 }, { size: 200 }]);
    // 第二章翻到一半是全书 75%，不是章内的 50%
    expect(bookFractionAt(weights, 1, 0.5)).toBeCloseTo(0.75);
    expect(locateBookFraction(weights, 0)).toEqual({ index: 0, within: 0 });
    expect(locateBookFraction(weights, 1)).toEqual({ index: 1, within: 1 });
    const middle = locateBookFraction(weights, 0.75);
    expect(middle.index).toBe(1);
    expect(middle.within).toBeCloseTo(0.5);
    // 全书 75% 不能再拿去当第一章的章内锚点
    expect(withinSection(weights, 0, 0.75)).toBe(1);
    expect(withinSection(weights, 1, 0.75)).toBeCloseTo(0.5);
  });

  it("书源书每章一样重，滑条仍从第一章铺到最后一章", () => {
    const weights = readingWeights([{ size: 1000 }, { size: 1000 }, { size: 1000 }, { size: 1000 }]);
    expect(bookFractionAt(weights, 0, 0)).toBe(0);
    expect(bookFractionAt(weights, 3, 1)).toBe(1);
    expect(locateBookFraction(weights, 0.5).index).toBe(2);
    expect(bookFractionAt(weights, 2, 0.5)).toBeCloseTo(0.625);
  });

  it("按字数加权时，长章占的全书比例更大", () => {
    const weights = readingWeights([{ size: 100 }, { size: 300 }, { size: 100 }]);
    expect(bookFractionAt(weights, 0, 1)).toBeCloseTo(0.2);
    expect(bookFractionAt(weights, 1, 0.5)).toBeCloseTo(0.5);
    expect(locateBookFraction(weights, 0.5).index).toBe(1);
    expect(bookFractionAt(weights, 2, 0)).toBeCloseTo(0.8);
  });

  it("没有长度时每章仍占一段，不把整根滑条都给当前章", () => {
    const weights = readingWeights([{ size: 0 }, { linear: "yes", size: 0 }, { size: 0 }]);
    expect(weights).toEqual([1, 1, 1]);
    expect(locateBookFraction(weights, 0).index).toBe(0);
    expect(locateBookFraction(weights, 1).index).toBe(2);
    expect(bookFractionAt(weights, 1, 0)).toBeCloseTo(1 / 3);
  });
});

describe("拖动前的页", () => {
  it("记住拖动前的字符位置，新进度盖不掉", () => {
    const before = { fraction: 0.2, cfi: "cfi-before", section: 1, charOffset: 80 };
    const spot = holdReadingSpot(before);
    before.fraction = 0.9;
    before.cfi = "cfi-after";
    before.section = 8;
    before.charOffset = 3;
    const after = holdReadingSpot(before);
    expect(restoreTarget(spot)).toEqual({ kind: "offset", section: 1, charOffset: 80 });
    expect(spot.fraction).toBeCloseTo(0.2);
    expect(spot.cfi).toBe("cfi-before");
    expect(restoreTarget(after)).toEqual({ kind: "offset", section: 8, charOffset: 3 });
  });

  it("没有字符偏移时用 cfi，再没有才用全书比例", () => {
    expect(restoreTarget(holdReadingSpot({ fraction: 0.4, cfi: "epubcfi(/6/4)", section: null, charOffset: null }))).toEqual({
      kind: "cfi",
      cfi: "epubcfi(/6/4)",
    });
    expect(restoreTarget(holdReadingSpot({ fraction: 0.4, cfi: "", section: null, charOffset: null }))).toEqual({
      kind: "fraction",
      fraction: 0.4,
    });
  });
});
