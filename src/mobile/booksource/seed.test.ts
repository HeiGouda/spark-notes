import { beforeEach, describe, expect, it, vi } from "vitest";
import fixtureText from "./fixtures/default-catalog.json?raw";
import { applyDefaultCatalog } from "./seed";
import type { BookSource } from "./types";

const io = vi.hoisted(() => ({
  disk: "[]",
  readError: "",
  saves: [] as string[],
  catalog: "",
  legacy: [] as string[],
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, args?: { json?: string }) => {
    if (cmd === "bs_load") {
      if (io.readError) throw new Error(io.readError);
      return io.disk;
    }
    if (cmd === "bs_save") {
      io.saves.push(args?.json ?? "");
      return;
    }
    throw new Error(`unexpected ${cmd}`);
  },
}));

vi.mock("./bundledCatalog", () => ({
  bundledCatalogText: () => io.catalog,
}));

vi.mock("./legacyFeaturedUrls", () => ({
  legacyFeaturedUrls: () => io.legacy,
}));

const legacyOnly = "https://old.example/builtin";

function kept(patch: Partial<BookSource> = {}): BookSource {
  return {
    bookSourceUrl: "https://kept.example/a",
    bookSourceName: "我的名字",
    bookSourceGroup: "自用",
    enabled: false,
    searchUrl: "https://kept.example/old",
    ...patch,
  };
}

function legacySource(): BookSource {
  return kept({
    bookSourceUrl: legacyOnly,
    bookSourceName: "旧内置",
    bookSourceGroup: "精选",
    enabled: true,
    searchUrl: "https://old.example/s",
  });
}

function userSource(): BookSource {
  return kept({
    bookSourceUrl: "https://user.example/mine",
    bookSourceName: "我加的",
    bookSourceGroup: "自用",
    enabled: true,
    searchUrl: "https://user.example/s",
  });
}

describe("applyDefaultCatalog", () => {
  beforeEach(() => {
    io.legacy = [];
  });

  it("空库会装进夹具里能解析的书源", () => {
    const { list, added } = applyDefaultCatalog([], fixtureText);
    expect(added).toBe(2);
    expect(list.map((s) => s.bookSourceUrl)).toEqual(["https://kept.example/a", "https://new.example/b"]);
    expect(list[0].bookSourceName).toBe("清单甲");
    expect(list[0].enabled).toBe(true);
    expect(list[0].bookSourceGroup).toBe("精选");
  });

  it("已有同一个 bookSourceUrl 时不覆盖启用状态、分组和名字", () => {
    const old = kept();
    const { list, added } = applyDefaultCatalog([old], fixtureText);
    expect(added).toBe(1);
    expect(list[0]).toBe(old);
    expect(list[0].enabled).toBe(false);
    expect(list[0].bookSourceName).toBe("我的名字");
    expect(list[0].bookSourceGroup).toBe("自用");
    expect(list[0].searchUrl).toBe("https://kept.example/old");
    expect(list[1].bookSourceUrl).toBe("https://new.example/b");
  });

  it("缺的会补上，已经在库里的不会再加一条", () => {
    const first = applyDefaultCatalog([], fixtureText);
    const again = applyDefaultCatalog(first.list, fixtureText);
    expect(again.added).toBe(0);
    expect(again.list).toBe(first.list);
    expect(again.list.map((s) => s.bookSourceUrl)).toEqual(["https://kept.example/a", "https://new.example/b"]);
  });

  it("默认清单解析失败时保留已有书源", () => {
    const old = kept();
    const existing = [legacySource(), old];
    const failed = applyDefaultCatalog(existing, "{", [legacyOnly]);
    expect(failed.added).toBe(0);
    expect(failed.removed).toBe(0);
    expect(failed.list).toBe(existing);
    expect(applyDefaultCatalog(existing, "", [legacyOnly]).list).toBe(existing);
  });

  it("旧内置且不在新清单里的会删，用户自加的留下，同一地址不覆盖启用状态", () => {
    const oldBuiltin = legacySource();
    const mine = userSource();
    const overlap = kept();
    const { list, added, removed } = applyDefaultCatalog([oldBuiltin, mine, overlap], fixtureText, [legacyOnly, overlap.bookSourceUrl]);
    expect(removed).toBe(1);
    expect(added).toBe(1);
    expect(list.map((s) => s.bookSourceUrl)).toEqual(["https://user.example/mine", "https://kept.example/a", "https://new.example/b"]);
    expect(list[0]).toBe(mine);
    expect(list[1]).toBe(overlap);
    expect(list[1].enabled).toBe(false);
    expect(list[1].bookSourceName).toBe("我的名字");
    expect(list[1].bookSourceGroup).toBe("自用");
    expect(list[1].searchUrl).toBe("https://kept.example/old");
  });
});

async function boot() {
  vi.resetModules();
  const { useBookSources } = await import("./store");
  const bs = useBookSources();
  await bs.init();
  return bs;
}

describe("启动时合并内置书源", () => {
  beforeEach(() => {
    io.disk = "[]";
    io.readError = "";
    io.saves = [];
    io.catalog = fixtureText;
    io.legacy = [];
  });

  it("空库会写入夹具里的书源", async () => {
    const bs = await boot();
    expect(bs.sources.value.map((s) => s.bookSourceUrl)).toEqual(["https://kept.example/a", "https://new.example/b"]);
    expect(io.saves).toHaveLength(1);
    const saved = JSON.parse(io.saves[0]) as BookSource[];
    expect(saved.map((s) => s.bookSourceUrl)).toEqual(["https://kept.example/a", "https://new.example/b"]);
    expect(saved[0].enabled).toBe(true);
  });

  it("已有同一个地址时不覆盖启用状态，缺的会补上", async () => {
    io.disk = JSON.stringify([kept()]);
    const bs = await boot();
    expect(bs.sources.value).toHaveLength(2);
    expect(bs.sources.value[0].enabled).toBe(false);
    expect(bs.sources.value[0].bookSourceName).toBe("我的名字");
    expect(bs.sources.value[0].bookSourceGroup).toBe("自用");
    expect(bs.sources.value[0].searchUrl).toBe("https://kept.example/old");
    expect(bs.sources.value[1].bookSourceUrl).toBe("https://new.example/b");
    expect(io.saves).toHaveLength(1);
    const saved = JSON.parse(io.saves[0]) as BookSource[];
    expect(saved[0].enabled).toBe(false);
    expect(saved[0].bookSourceName).toBe("我的名字");
    expect(saved[0].bookSourceGroup).toBe("自用");
    expect(saved.map((s) => s.bookSourceUrl)).toEqual(["https://kept.example/a", "https://new.example/b"]);
  });

  it("读盘失败不写盘", async () => {
    io.readError = "读取书源失败：denied";
    io.disk = JSON.stringify([kept()]);
    const bs = await boot();
    expect(bs.sources.value).toEqual([]);
    expect(io.saves).toEqual([]);
    await expect(bs.save()).rejects.toThrow(/取消保存/);
    expect(io.saves).toEqual([]);
  });

  it("默认清单坏掉时不删已有书源，也不写盘", async () => {
    io.legacy = [legacyOnly];
    io.catalog = "{";
    io.disk = JSON.stringify([legacySource(), kept()]);
    const bs = await boot();
    expect(bs.sources.value.map((s) => s.bookSourceUrl)).toEqual([legacyOnly, "https://kept.example/a"]);
    expect(bs.sources.value[1].enabled).toBe(false);
    expect(bs.sources.value[1].bookSourceName).toBe("我的名字");
    expect(io.saves).toEqual([]);
  });

  it("启动时删掉只属于旧内置的书源，保留用户自加的，同一地址不覆盖启用状态", async () => {
    io.legacy = [legacyOnly, "https://kept.example/a"];
    io.disk = JSON.stringify([legacySource(), userSource(), kept()]);
    const bs = await boot();
    expect(bs.sources.value.map((s) => s.bookSourceUrl)).toEqual([
      "https://user.example/mine",
      "https://kept.example/a",
      "https://new.example/b",
    ]);
    expect(bs.sources.value[0].bookSourceName).toBe("我加的");
    expect(bs.sources.value[1].enabled).toBe(false);
    expect(bs.sources.value[1].bookSourceName).toBe("我的名字");
    expect(bs.sources.value[1].bookSourceGroup).toBe("自用");
    expect(bs.sources.value[1].searchUrl).toBe("https://kept.example/old");
    expect(io.saves).toHaveLength(1);
    const saved = JSON.parse(io.saves[0]) as BookSource[];
    expect(saved.map((s) => s.bookSourceUrl)).toEqual([
      "https://user.example/mine",
      "https://kept.example/a",
      "https://new.example/b",
    ]);
    expect(saved[1].enabled).toBe(false);
    expect(saved[1].bookSourceName).toBe("我的名字");
    expect(saved[1].bookSourceGroup).toBe("自用");
  });
});
