import { describe, expect, it } from "vitest";
import { bundledCatalogText } from "./bundledCatalog";
import { applyImport, diffWith, parseBookSourceText } from "./importer";
import type { BookSource } from "./types";
import { healthOf } from "./types";

function src(url: string, patch: Partial<BookSource> = {}): BookSource {
  return {
    bookSourceUrl: url,
    bookSourceName: url.replace(/^https?:\/\//, ""),
    enabled: true,
    lastUpdateTime: 1000,
    searchUrl: "https://a.example/search?q={{key}}",
    ruleSearch: { bookList: "class.item@li" },
    ...patch,
  };
}

describe("diffWith", () => {
  it("本地没有就是新增", () => {
    const items = diffWith([], [src("https://a.example")]);
    expect(items).toHaveLength(1);
    expect(items[0].state).toBe("new");
    expect(items[0].checked).toBe(true);
  });

  it("规则没变就是已存在，默认不勾", () => {
    const old = src("https://a.example");
    const items = diffWith([old], [src("https://a.example")]);
    expect(items[0].state).toBe("same");
    expect(items[0].checked).toBe(false);
  });

  it("规则变了算更新", () => {
    const old = src("https://a.example");
    const next = src("https://a.example", { searchUrl: "https://a.example/s?kw={{key}}" });
    const items = diffWith([old], [next]);
    expect(items[0].state).toBe("update");
    expect(items[0].checked).toBe(true);
  });

  it("同一批里的重复 url 只留一条", () => {
    const items = diffWith([], [src("https://a.example"), src("https://a.example")]);
    expect(items).toHaveLength(1);
  });

  it("没有 bookSourceUrl 的条目直接扔掉", () => {
    const items = diffWith([], [src("https://a.example")]);
    expect(items[0].source.bookSourceUrl).toBe("https://a.example");
  });
});

describe("applyImport", () => {
  const options = { group: "", mode: "none" as const, keepName: false, keepGroup: false, keepEnable: false };

  it("新增的书源进列表", () => {
    const { list, added, updated } = applyImport([], diffWith([], [src("https://a.example")]), options);
    expect(added).toBe(1);
    expect(updated).toBe(0);
    expect(list.map((s) => s.bookSourceUrl)).toEqual(["https://a.example"]);
  });

  it("保留原名称 / 分组 / 启用状态", () => {
    const old = src("https://a.example", { bookSourceName: "我的名字", bookSourceGroup: "自用", enabled: false });
    const next = src("https://a.example", { bookSourceName: "新名字", bookSourceGroup: "社区", searchUrl: "x{{key}}" });
    const { list } = applyImport([old], diffWith([old], [next]), {
      group: "",
      mode: "none",
      keepName: true,
      keepGroup: true,
      keepEnable: true,
    });
    expect(list[0].bookSourceName).toBe("我的名字");
    expect(list[0].bookSourceGroup).toBe("自用");
    expect(list[0].enabled).toBe(false);
    // 规则永远用新的
    expect(list[0].searchUrl).toBe("x{{key}}");
  });

  it("分组追加不会丢原分组，覆盖只留新分组", () => {
    const old = src("https://a.example", { bookSourceGroup: "自用,精校" });
    const next = src("https://a.example", { bookSourceGroup: "社区", searchUrl: "y{{key}}" });
    // 没勾「保留原分组」时，以新文件里的分组为基准再追加（与阅读 / Legado 一致）
    const append = applyImport([old], diffWith([old], [next]), { ...options, group: "追更", mode: "append" });
    expect(append.list[0].bookSourceGroup?.split(",").sort()).toEqual(["社区", "追更"].sort());

    const keepAppend = applyImport([old], diffWith([old], [next]), { ...options, keepGroup: true, group: "追更", mode: "append" });
    expect(keepAppend.list[0].bookSourceGroup?.split(",").sort()).toEqual(["追更", "精校", "自用"].sort());

    const replace = applyImport([old], diffWith([old], [next]), { ...options, group: "只看这个", mode: "replace" });
    expect(replace.list[0].bookSourceGroup).toBe("只看这个");
  });

  it("导入会清掉旧的失效标记", () => {
    const old = src("https://a.example", {
      health: { failStreak: 2, lastCheckMs: 1, lastOkMs: 0, lastFailReason: "搜索：搜索命中 0 条", ruleHash: "old", state: "quarantined" },
    });
    const next = src("https://a.example", { searchUrl: "z{{key}}" });
    const { list } = applyImport([old], diffWith([old], [next]), options);
    expect(healthOf(list[0]).state).toBe("active");
    expect(healthOf(list[0]).failStreak).toBe(0);
  });

  it("没勾的不写库", () => {
    const items = diffWith([], [src("https://a.example")]);
    items[0].checked = false;
    const { list, added } = applyImport([src("https://b.example")], items, options);
    expect(added).toBe(0);
    expect(list.map((s) => s.bookSourceUrl)).toEqual(["https://b.example"]);
  });
});

describe("内置书源文件", () => {
  it("能解析出大于 0 条", () => {
    expect(parseBookSourceText(bundledCatalogText()).length).toBeGreaterThan(0);
  });
});
