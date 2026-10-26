import { describe, expect, it } from "vitest";
import { detachedLaunch, detachedOrigin, detachedUrl, pointOutside } from "./detach";

describe("拖出标签", () => {
  it("指针离开窗口才算拖到外面，贴着边缘仍算在里面", () => {
    expect(pointOutside(10, 10, 0, 0, 100, 80)).toBe(false);
    expect(pointOutside(0, 0, 0, 0, 100, 80)).toBe(false);
    expect(pointOutside(99, 79, 0, 0, 100, 80)).toBe(false);
    expect(pointOutside(-1, 10, 0, 0, 100, 80)).toBe(true);
    expect(pointOutside(10, -1, 0, 0, 100, 80)).toBe(true);
    expect(pointOutside(100, 10, 0, 0, 100, 80)).toBe(true);
    expect(pointOutside(10, 80, 0, 0, 100, 80)).toBe(true);
    expect(pointOutside(10, 10, 0, 0, 0, 80)).toBe(false);
  });

  it("新窗口的左上角靠近松开的位置", () => {
    expect(detachedOrigin(400, 300)).toEqual({ x: 352, y: 288 });
  });

  it("启动参数只认笔记库和笔记都在的地址", () => {
    expect(detachedLaunch("")).toBeNull();
    expect(detachedLaunch("?vault=D:/v")).toBeNull();
    expect(detachedLaunch("?vault=D%3A%2Fv&doc=%E5%B7%A5%E4%BD%9C%2Fa.md")).toEqual({ vault: "D:/v", doc: "工作/a.md" });
  });

  it("新窗口沿用当前页面地址，并带上要打开的笔记", () => {
    expect(detachedUrl("http://localhost:1420/?old=1#x", "D:/库", "周报.md")).toBe(
      "http://localhost:1420/?vault=D%3A%2F%E5%BA%93&doc=%E5%91%A8%E6%8A%A5.md",
    );
  });
});
