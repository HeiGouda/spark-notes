import { describe, expect, it } from "vitest";
import { nextZoom } from "./settings";

describe("界面缩放档位", () => {
  it("沿 80 到 150 的档位放大和缩小，到头后不动", () => {
    expect(nextZoom(100, 1)).toBe(110);
    expect(nextZoom(100, -1)).toBe(90);
    expect(nextZoom(80, -1)).toBe(80);
    expect(nextZoom(150, 1)).toBe(150);
  });

  it("不在档位上时靠向相邻档，超过最大档时放大不再变小", () => {
    expect(nextZoom(105, 1)).toBe(110);
    expect(nextZoom(105, -1)).toBe(100);
    expect(nextZoom(160, 1)).toBe(160);
    expect(nextZoom(160, -1)).toBe(150);
  });
});
