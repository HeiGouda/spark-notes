import { describe, expect, it } from "vitest";
import { initial, now, pause, settle, abandon } from "./clock";
import { convert } from "./paste";

describe("番茄钟", () => {
  it("休眠后只结算一次，按截止时间归档，不补跑休息", () => {
    const t = initial();
    for (let i = 1; i <= 4; i++) {
      t.deadline = i * 100;
      t.duration = 1500000;
      expect(settle(t, i * 100 - 1)).toBe(false);
      expect(settle(t, 10000)).toBe(true);
      expect(settle(t, 10000)).toBe(false);
      expect(t.phase).toBe(i === 4 ? 2 : 1);
      expect(t.history[i - 1]).toEqual({ end: i * 100, minutes: 25 });
      t.deadline = 1000;
      settle(t, 1100);
      expect(t.phase).toBe(0);
    }
    expect(t.history.length).toBe(4);
    expect(t.round).toBe(0);
  });
  it("暂停、放弃不记时", () => {
    const t = initial();
    t.deadline = now.value + 1500;
    pause(t);
    expect(t.left).toBe(1500);
    expect(settle(t, now.value + 3000)).toBe(false);
    abandon(t);
    expect(t.left).toBe(0);
    expect(t.history).toEqual([]);
  });
});
describe("粘贴助手", () => {
  it("整理 PDF 断行并保留段落", () =>
    expect(convert("学\r\n习\n\nNew\nYork", "合并断行")).toBe(
      "学习\n\nNew York",
    ));
  it("表格补列并转义竖线", () =>
    expect(convert("A\tB\n1|2\n", "表格")).toBe(
      "| A | B |\n| --- | --- |\n| 1\\|2 |  |",
    ));
  it("嵌套代码围栏", () =>
    expect(convert("```", "代码块")).toBe("````\n```\n````"));
  it("去重保持顺序", () => expect(convert("B\nA\nB", "行去重")).toBe("B\nA"));
});
