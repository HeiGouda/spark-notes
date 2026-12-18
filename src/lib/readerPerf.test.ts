import { describe, expect, it } from "vitest";
// @ts-expect-error foliate-js 的浏览器模块没有声明文件
import { search } from "../../vendor/foliate-js/search.js";
import { pagesToPaint, samePaintScale, samePixelBox, submittedFindQuery } from "./readerPerf";

describe("阅读排版不要跟着观察器空转", () => {
  it("整数像素没变就不再排", () => {
    expect(samePixelBox(null, 100, 200)).toBe(false);
    expect(samePixelBox(undefined, 100, 200)).toBe(false);
    expect(samePixelBox({ w: 100.2, h: 200.4 }, 100.4, 199.6)).toBe(true);
    expect(samePixelBox({ w: 100, h: 200 }, 101, 200)).toBe(false);
    expect(samePixelBox({ w: 100, h: 200 }, Number.NaN, 200)).toBe(false);
  });
});

describe("PDF 只在缩放变化时重画，并且只覆盖当前页和相邻页", () => {
  it("同一缩放不重画", () => {
    expect(samePaintScale(undefined, 1.25)).toBe(false);
    expect(samePaintScale(null, 1.25)).toBe(false);
    expect(samePaintScale(1.25, 1.2504)).toBe(true);
    expect(samePaintScale(1.25, 1.5)).toBe(false);
    expect(samePaintScale(1, 0)).toBe(false);
  });

  it("绘制窗口只有当前页和相邻页，不会带上全书", () => {
    expect(pagesToPaint(0, 10)).toEqual([0, 1]);
    expect(pagesToPaint(4, 10)).toEqual([3, 4, 5]);
    expect(pagesToPaint(9, 10)).toEqual([8, 9]);
    expect(pagesToPaint(3, 1)).toEqual([0]);
    expect(pagesToPaint(-2, 5)).toEqual([0, 1]);
    expect(pagesToPaint(0, 0)).toEqual([]);
    expect(pagesToPaint(1, 4).length).toBeLessThan(4);
  });
});

describe("查找在提交之前不扫书", () => {
  it("输入过程即使有字也不产生查询", () => {
    expect(submittedFindQuery("正文", false)).toBeNull();
    expect(submittedFindQuery("  正文  ", true)).toBe("正文");
    expect(submittedFindQuery("   ", true)).toBeNull();
  });
});

describe("书内正文查找", () => {
  it("跨文本节点、命中最后一个字符时仍然能生成正确摘要", () => {
    const [hit] = [...search(["起点甲", "乙", "丙"], "甲乙丙", { locales: "zh-CN" })];
    expect(hit.excerpt.match).toBe("甲乙丙");
    expect(hit.range).toEqual({ startIndex: 0, startOffset: 2, endIndex: 2, endOffset: 1 });
  });

  it("重复字符允许重叠，带重音的内容仍按原匹配规则处理", () => {
    expect([...search(["ab", "aba"], "ABA", { locales: "en" })]).toHaveLength(2);
    expect([...search(["café"], "cafe", { locales: "en" })]).toHaveLength(1);
  });
});
