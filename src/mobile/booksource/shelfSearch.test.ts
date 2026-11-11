import { beforeEach, describe, expect, it } from "vitest";
import { closeShelfSearch, shelfSearch, startShelfSearch, stopShelfSearch } from "./shelfSearch";
import { sortSearchHits, uniqueByBookName } from "./search";
import type { SearchHit } from "./engine";
import type { BookSource } from "./types";

function src(url: string, enabled = true): BookSource {
  return { bookSourceUrl: url, bookSourceName: url.replace(/^https?:\/\//, ""), enabled };
}

function hit(name: string, bookUrl: string, extra: Partial<SearchHit> = {}): SearchHit {
  return { name, author: "作者", bookUrl, coverUrl: "", intro: "简介", lastChapter: "", kind: "", ...extra };
}

function gate<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function tick() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

beforeEach(() => {
  closeShelfSearch();
});

describe("书架书源搜索", () => {
  it("哪个源先返回就先追加，不等其他源", async () => {
    const slow = gate<SearchHit[]>();
    const fast = gate<SearchHit[]>();
    startShelfSearch([src("https://slow.example"), src("https://fast.example")], "斗破", {
      search: (source) => (source.bookSourceUrl.includes("slow") ? slow.promise : fast.promise),
    });
    fast.resolve([hit("斗破苍穹", "https://fast.example/b")]);
    await tick();
    expect(shelfSearch.hits.map((item) => item.name)).toEqual(["斗破苍穹"]);
    expect(shelfSearch.phase).toBe("running");
    expect(shelfSearch.done).toBe(1);
    slow.resolve([hit("斗破苍穹", "https://slow.example/b")]);
    await tick();
    await tick();
    expect(shelfSearch.hits.map((item) => item.bookUrl)).toEqual(["https://fast.example/b"]);
    expect(shelfSearch.phase).toBe("done");
    expect(shelfSearch.done).toBe(2);
  });

  it("完全书名排在「书名之…」前面，后返回的完全匹配也会插到前面", async () => {
    const exact = gate<SearchHit[]>();
    startShelfSearch([src("https://long.example"), src("https://exact.example")], "斗破苍穹", {
      search: (source) => {
        if (source.bookSourceUrl.includes("long")) {
          return Promise.resolve([
            hit("斗破苍穹之无上之境", "https://long.example/1"),
            hit("斗破苍穹之续", "https://long.example/2"),
          ]);
        }
        return exact.promise;
      },
    });
    await tick();
    expect(shelfSearch.phase).toBe("running");
    expect(shelfSearch.hits.map((item) => item.name)).toEqual(["斗破苍穹之无上之境", "斗破苍穹之续"]);
    exact.resolve([hit("斗破苍穹", "https://exact.example/1", { author: "天蚕土豆" })]);
    await tick();
    await tick();
    expect(shelfSearch.hits.map((item) => item.name)).toEqual(["斗破苍穹", "斗破苍穹之无上之境", "斗破苍穹之续"]);
    expect(shelfSearch.phase).toBe("done");
  });

  it("作者完全相等，以及书名加作者等于关键词，都排在书名只是包含关键词之前；同档不打乱", () => {
    expect(
      sortSearchHits(
        [
          { name: "斗破苍穹之无上之境", author: "甲" },
          { name: "我看斗破苍穹", author: "乙" },
          { name: "天蚕手记", author: "斗破 苍穹" },
          { name: "斗破苍穹", author: "天蚕土豆" },
          { name: "斗破苍穹", author: "另一人" },
          { name: "无关", author: "丙" },
        ],
        "斗破苍穹",
      ).map((item) => `${item.name}/${item.author}`),
    ).toEqual(["斗破苍穹/天蚕土豆", "斗破苍穹/另一人", "天蚕手记/斗破 苍穹", "斗破苍穹之无上之境/甲", "我看斗破苍穹/乙", "无关/丙"]);

    const first = sortSearchHits(
      [
        { name: "斗破苍穹之无上之境", author: "甲" },
        { name: "斗破苍穹之续", author: "乙" },
      ],
      "斗破苍穹",
    );
    expect(
      sortSearchHits([...first, { name: "斗破苍穹之终章", author: "丙" }, { name: "斗破苍穹", author: "天蚕土豆" }], "斗破苍穹").map((item) => item.name),
    ).toEqual(["斗破苍穹", "斗破苍穹之无上之境", "斗破苍穹之续", "斗破苍穹之终章"]);

    expect(
      sortSearchHits(
        [
          { name: "斗破苍穹天蚕土豆之续", author: "路人" },
          { name: "某某斗破苍穹天蚕土豆", author: "路人" },
          { name: "斗破苍穹", author: "天蚕土豆" },
          { name: "斗破苍穹天蚕土豆", author: "正版" },
        ],
        "斗破苍穹 天蚕土豆",
      ).map((item) => item.name),
    ).toEqual(["斗破苍穹天蚕土豆", "斗破苍穹", "斗破苍穹天蚕土豆之续", "某某斗破苍穹天蚕土豆"]);
  });

  it("换关键词后，上一轮晚到的结果不会混进来", async () => {
    const oldReq = gate<SearchHit[]>();
    const nextReq = gate<SearchHit[]>();
    const search = (_source: BookSource, key: string) => (key === "旧" ? oldReq.promise : nextReq.promise);
    startShelfSearch([src("https://a.example")], "旧", { search });
    startShelfSearch([src("https://a.example")], "新", { search });
    expect(shelfSearch.keyword).toBe("新");
    expect(shelfSearch.hits).toEqual([]);
    oldReq.resolve([hit("旧书", "https://a.example/old")]);
    await tick();
    expect(shelfSearch.hits).toEqual([]);
    expect(shelfSearch.phase).toBe("running");
    nextReq.resolve([hit("新书", "https://a.example/new")]);
    await tick();
    await tick();
    expect(shelfSearch.hits.map((item) => item.name)).toEqual(["新书"]);
    expect(shelfSearch.phase).toBe("done");
  });

  it("收起搜索后丢掉已显示的结果，晚到的和还没派发的源都不再写入", async () => {
    const gates = Array.from({ length: 6 }, () => gate<SearchHit[]>());
    let calls = 0;
    shelfSearch.searchOpen = true;
    shelfSearch.query = "斗破苍穹";
    startShelfSearch(
      gates.map((_, i) => src(`https://s${i}.example`)),
      "斗破苍穹",
      {
        search: () => {
          const index = calls;
          calls += 1;
          if (index === 0) return Promise.resolve([hit("斗破苍穹之续", "https://s0.example/1")]);
          return gates[index].promise;
        },
      },
    );
    await tick();
    expect(shelfSearch.hits.map((item) => item.name)).toEqual(["斗破苍穹之续"]);
    const dispatched = calls;
    closeShelfSearch();
    expect(shelfSearch.searchOpen).toBe(false);
    expect(shelfSearch.query).toBe("");
    expect(shelfSearch.phase).toBe("idle");
    expect(shelfSearch.hits).toEqual([]);
    for (const item of gates) item.resolve([hit("斗破苍穹", `https://late.example/${calls}`)]);
    await tick();
    await tick();
    expect(calls).toBe(dispatched);
    expect(dispatched).toBeLessThan(6);
    expect(shelfSearch.hits).toEqual([]);
    expect(shelfSearch.phase).toBe("idle");
  });

  it("停止后保留已出现的结果，在途的源不再追加", async () => {
    const pending = gate<SearchHit[]>();
    let calls = 0;
    startShelfSearch([src("https://a.example"), src("https://b.example")], "书", {
      search: () => {
        calls += 1;
        if (calls === 1) return Promise.resolve([hit("先到", "https://a.example/1")]);
        return pending.promise;
      },
    });
    await tick();
    expect(shelfSearch.hits.map((item) => item.name)).toEqual(["先到"]);
    stopShelfSearch();
    expect(shelfSearch.phase).toBe("stopped");
    pending.resolve([hit("晚到", "https://b.example/2")]);
    await tick();
    await tick();
    expect(shelfSearch.hits.map((item) => item.name)).toEqual(["先到"]);
    expect(shelfSearch.phase).toBe("stopped");
    expect(shelfSearch.done).toBe(1);
  });

  it("同一个源里相同链接只留一条，不同源的同名书只留先到的那条", async () => {
    startShelfSearch([src("https://a.example"), src("https://b.example")], "书", {
      search: async (source) => {
        if (source.bookSourceUrl.includes("a.example")) {
          return [hit("甲", "https://books.example/1"), hit("甲重复", "https://books.example/1"), hit("乙", "https://books.example/2")];
        }
        return [hit("甲", "https://books.example/1")];
      },
    });
    await tick();
    await tick();
    expect(shelfSearch.hits.map((item) => `${item.source.bookSourceName}:${item.name}`)).toEqual(["a.example:甲", "a.example:乙"]);
  });

  it("去掉空白后同名只留匹配度最高的一条，书名差一个字不合并", () => {
    expect(
      uniqueByBookName(
        sortSearchHits(
          [
            { name: "斗破苍穹", author: "路人" },
            { name: "斗破 苍穹", author: "天蚕土豆" },
            { name: "斗破苍穹之续", author: "路人" },
            { name: "三体", author: "刘" },
          ],
          "天蚕土豆",
        ),
      ).map((item) => `${item.name}/${item.author}`),
    ).toEqual(["斗破 苍穹/天蚕土豆", "斗破苍穹之续/路人", "三体/刘"]);
  });

  it("一个源失败不影响其他源，停用的源不参与", async () => {
    const seen: string[] = [];
    startShelfSearch([src("https://off.example", false), src("https://bad.example"), src("https://ok.example")], "书", {
      search: async (source) => {
        seen.push(source.bookSourceUrl);
        if (source.bookSourceUrl.includes("bad")) throw new Error("超时");
        return [hit("好书", `${source.bookSourceUrl}/1`, { name: "" }), hit("好书", `${source.bookSourceUrl}/1`)];
      },
    });
    await tick();
    await tick();
    expect(seen).toEqual(["https://bad.example", "https://ok.example"]);
    expect(shelfSearch.failures.map((item) => item.reason)).toEqual(["超时"]);
    expect(shelfSearch.hits).toHaveLength(1);
    expect(shelfSearch.hits[0]?.name).toBe("好书");
    expect(shelfSearch.phase).toBe("done");
    expect(shelfSearch.done).toBe(2);
  });

  it("同时最多搜 4 个源，停止后不再派发剩下的", async () => {
    const gates = Array.from({ length: 6 }, () => gate<SearchHit[]>());
    let calls = 0;
    startShelfSearch(
      gates.map((_, i) => src(`https://s${i}.example`)),
      "书",
      {
        search: () => {
          const mine = gates[calls];
          calls += 1;
          return mine.promise;
        },
      },
    );
    expect(calls).toBe(4);
    stopShelfSearch();
    for (const item of gates) item.resolve([hit("书", "https://books.example/x")]);
    await tick();
    await tick();
    expect(calls).toBe(4);
    expect(shelfSearch.hits).toEqual([]);
  });
});
