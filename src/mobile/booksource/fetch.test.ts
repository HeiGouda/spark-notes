import { describe, expect, it } from "vitest";
import { decodePageBytes, headersOf } from "./fetch";

const GBK_ZHONGWEN = Uint8Array.from([0xd6, 0xd0, 0xce, 0xc4]);

describe("decodePageBytes", () => {
  it("没声明编码、又不是合法 utf-8 时按 gbk 解", () => {
    expect(decodePageBytes(GBK_ZHONGWEN, "text/html")).toBe("中文");
  });

  it("meta 和响应头里的 charset 优先", () => {
    const head = new TextEncoder().encode('<meta charset="gbk">');
    const bytes = new Uint8Array(head.length + GBK_ZHONGWEN.length);
    bytes.set(head, 0);
    bytes.set(GBK_ZHONGWEN, head.length);
    expect(decodePageBytes(bytes, "text/html")).toContain("中文");
    expect(decodePageBytes(GBK_ZHONGWEN, "text/html; charset=gbk")).toBe("中文");
  });

  it("已经声明 utf-8 时不改判成 gbk", () => {
    const text = decodePageBytes(GBK_ZHONGWEN, "text/html", "utf-8");
    expect(text).not.toBe("中文");
  });
});

describe("headersOf", () => {
  it("对象和 JSON 字符串都能读出请求头", () => {
    expect(headersOf({ "User-Agent": "spark", Referer: 1 })).toEqual({ "User-Agent": "spark", Referer: "1" });
    expect(headersOf('{"User-Agent":"spark"}')).toEqual({ "User-Agent": "spark" });
    expect(headersOf("不是 json")).toEqual({});
  });
});
