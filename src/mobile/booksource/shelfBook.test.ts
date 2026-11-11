// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import type { ShelfBook } from "../api";
import type { BookSource } from "./types";
import { loadChapters, loadContent, sourceScope } from "./engine";
import type { Page } from "./fetch";
import { parseSourceTxt, planDownload, renderSourceTxt, SourceLibrary, type SourceDeps, type StoredSourceBook } from "./shelfBook";
import { UnsupportedRuleError } from "./rule";

const source = {
  bookSourceUrl: "https://a.test",
  bookSourceName: "测试源",
} as BookSource;

const chapters = [
  { title: "第一章", url: "c0" },
  { title: "第二章", url: "c1" },
  { title: "第三章", url: "c2" },
];

function bookOf(id: string): ShelfBook {
  return { id, name: "三体-测试源.txt", size: 1, addedMs: 1, origin: "import" };
}

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function until(ready: () => boolean) {
  for (let i = 0; i < 40; i++) {
    if (ready()) return;
    await new Promise((done) => setTimeout(done, 0));
  }
  throw new Error("超时");
}

function library(over: Partial<SourceDeps> & Pick<SourceDeps, "loadContent">) {
  const files = new Map<string, string>();
  const notes: string[] = [];
  let saved: StoredSourceBook[] = [];
  let imports = 0;
  const deps: SourceDeps = {
    findSource: () => source,
    readText: async (path) => {
      const id = path.split("/").pop()?.replace(/\.txt$/, "") ?? "";
      const text = files.get(id);
      if (text == null) throw new Error("没有文件");
      return text;
    },
    writeText: async (id, content) => {
      files.set(id, content);
    },
    loadRecords: async () => saved,
    saveRecords: async (records) => {
      saved = records;
    },
    importText: async (_name, content) => {
      imports += 1;
      const id = `b${imports}`;
      files.set(id, content);
      return bookOf(id);
    },
    bookPath: async (id) => {
      if (!files.has(id)) throw new Error("书架上没有这本书");
      return `/books/${id}.txt`;
    },
    loadToc: () => {
      throw new Error("目录不该再请求");
    },
    notify: (message) => notes.push(message),
    ...over,
  };
  return { lib: new SourceLibrary(deps), files, notes, saved: () => saved, imports: () => imports };
}

describe("书源书架的章节文件", () => {
  it("按范围跳过已经下过的章", () => {
    const have = new Set([0, 2]);
    expect(planDownload(4, "rest", 1, have)).toEqual([1, 3]);
    expect(planDownload(4, "all", 1, have)).toEqual([1, 3]);
    expect(planDownload(4, "rest", 0, have)).toEqual([1, 3]);
    expect(planDownload(3, "rest", 3, new Set())).toEqual([]);
  });

  it("标题不是「第X章」也能按写下的顺序还原", () => {
    const book = {
      name: "三体",
      author: "刘",
      sourceName: "测试源",
      chapters: [
        { title: "序章", url: "c0" },
        { title: "第二节", url: "c1" },
        { title: "尾声", url: "c2" },
      ],
    };
    const texts = new Map<number, string>([
      [2, "结尾。\n\n还有一段。"],
      [0, "开头。"],
    ]);
    const raw = renderSourceTxt(book, texts);
    const back = parseSourceTxt(raw);
    expect(back.get(0)).toBe("开头。");
    expect(back.get(2)).toBe("结尾。\n\n还有一段。");
    expect([...back.keys()]).toEqual([0, 2]);
  });
});

describe("加入书架和后台下载", () => {
  it("加入时不抓正文，再加入不会另存一本", async () => {
    const { lib, imports, files } = library({
      loadContent: async () => {
        throw new Error("不该下载");
      },
    });
    const first = await lib.add({ source, bookUrl: "https://a.test/b", name: "三体", author: "刘", chapters, tocUrl: "https://a.test/toc" });
    expect(first.already).toBe(false);
    expect(first.book?.id).toBe("b1");
    expect(imports()).toBe(1);
    expect(parseSourceTxt(files.get("b1") ?? "").size).toBe(0);
    const second = await lib.add({ source, bookUrl: "https://a.test/b", name: "三体", author: "刘", chapters });
    expect(second).toEqual({ shelfId: "b1", already: true });
    expect(imports()).toBe(1);
  });

  it("下载在后台把后续章节写进同一本，读过的章不用再等", async () => {
    const gates = new Map<string, ReturnType<typeof deferred<string>>>();
    const started: string[] = [];
    const { lib, files, notes } = library({
      loadContent: ( _source, url ) => {
        started.push(url);
        const gate = deferred<string>();
        gates.set(url, gate);
        return gate.promise;
      },
    });
    const added = await lib.add({ source, bookUrl: "https://a.test/b", name: "三体", author: "刘", chapters });
    const id = added.shelfId;
    void lib.download(id, "all", 0);
    await until(() => started.includes("c0"));
    const reading = lib.readChapter(id, 2);
    gates.get("c0")?.resolve("开头");
    await until(() => started.includes("c2"));
    expect(started).toEqual(["c0", "c2"]);
    gates.get("c2")?.resolve("可以直接看");
    await expect(reading).resolves.toBe("可以直接看");
    expect(lib.chapterText(id, 1)).toBeUndefined();
    await until(() => started.includes("c1"));
    gates.get("c1")?.resolve("中间");
    await until(() => lib.jobs[id]?.running === false);
    await lib.flush(id);
    expect(lib.chapterText(id, 1)).toBe("中间");
    expect(parseSourceTxt(files.get(id) ?? "").get(2)).toBe("可以直接看");
    expect(notes).toEqual(["下载完成"]);
    expect(lib.jobs[id]?.running).toBe(false);
  });

  it("停下之后不再抓后面的章，已经打开的章节还能继续", async () => {
    const gates = new Map<string, ReturnType<typeof deferred<string>>>();
    const started: string[] = [];
    const { lib } = library({
      loadContent: (_source, url) => {
        started.push(url);
        const gate = deferred<string>();
        gates.set(url, gate);
        return gate.promise;
      },
    });
    const id = (await lib.add({ source, bookUrl: "https://a.test/b", name: "三体", author: "刘", chapters })).shelfId;
    void lib.download(id, "rest", 0);
    await until(() => started.includes("c0"));
    lib.stop(id);
    gates.get("c0")?.resolve("开头");
    await until(() => lib.chapterText(id, 0) === "开头");
    await new Promise((done) => setTimeout(done, 10));
    expect(started).toEqual(["c0"]);
    expect(lib.jobs[id]?.running).toBe(false);
    const reading = lib.readChapter(id, 1);
    await until(() => started.includes("c1"));
    gates.get("c1")?.resolve("接着看");
    await expect(reading).resolves.toBe("接着看");
    expect(started).toEqual(["c0", "c1"]);
  });

  it("某一章失败不会挡住后面的章", async () => {
    let missed = false;
    const { lib, notes } = library({
      loadContent: async (_source, url) => {
        if (url === "c1" && !missed) {
          missed = true;
          throw new Error("403");
        }
        return `正文 ${url}`;
      },
    });
    const id = (await lib.add({ source, bookUrl: "https://a.test/b", name: "三体", author: "刘", chapters })).shelfId;
    await lib.download(id, "all", 0);
    await until(() => lib.jobs[id]?.running === false);
    expect(lib.chapterText(id, 0)).toBe("正文 c0");
    expect(lib.chapterText(id, 1)).toBeUndefined();
    expect(lib.chapterText(id, 2)).toBe("正文 c2");
    expect(lib.jobs[id]?.failed).toBe(1);
    expect(notes[notes.length - 1]).toBe("下载结束，1 章失败");
    await expect(lib.readChapter(id, 1)).resolves.toBe("正文 c1");
  });

  it("离开后再打开，已写入的章节直接可读", async () => {
    let fetches = 0;
    const disk = new Map<string, string>();
    let saved: StoredSourceBook[] = [];
    const deps = (countFetch: boolean): SourceDeps => ({
      findSource: () => source,
      readText: async (path) => {
        const id = path.split("/").pop()?.replace(/\.txt$/, "") ?? "";
        const text = disk.get(id);
        if (text == null) throw new Error("没有文件");
        return text;
      },
      writeText: async (id, content) => {
        disk.set(id, content);
      },
      loadRecords: async () => saved,
      saveRecords: async (records) => {
        saved = records.map((item) => ({ ...item, chapters: item.chapters.map((chapter) => ({ ...chapter })) }));
      },
      importText: async () => {
        disk.set("b1", "");
        return bookOf("b1");
      },
      bookPath: async (id) => `/books/${id}.txt`,
      loadToc: () => {
        throw new Error("目录不该再请求");
      },
      notify: () => {},
      loadContent: async (_source, url) => {
        if (countFetch) fetches += 1;
        return `正文 ${url}`;
      },
    });
    const first = new SourceLibrary(deps(true));
    const id = (await first.add({ source, bookUrl: "https://a.test/b", name: "三体", author: "刘", chapters })).shelfId;
    await first.download(id, "rest", 1);
    await until(() => first.jobs[id]?.running === false);
    await first.flush(id);
    fetches = 0;
    const second = new SourceLibrary(deps(true));
    await second.hydrate(id);
    expect(second.chapterText(id, 0)).toBeUndefined();
    expect(second.chapterText(id, 1)).toBe("正文 c1");
    await expect(second.readChapter(id, 1)).resolves.toBe("正文 c1");
    expect(fetches).toBe(0);
    const doc = await second.readerBook(id).sections[2].createDocument();
    expect(doc.querySelector("h2")?.textContent).toBe("第三章");
    expect(doc.body.textContent).toContain("正文 c2");
  });

  it("加入时按章节号从小到大，认不出的留在后面", async () => {
    const { lib } = library({
      loadContent: async () => {
        throw new Error("不该下载");
      },
    });
    const added = await lib.add({
      source,
      bookUrl: "https://a.test/b",
      name: "三体",
      author: "刘",
      chapters: [
        { title: "第3章", url: "c3" },
        { title: "序", url: "pre" },
        { title: "第1章", url: "c1" },
        { title: "尾声", url: "end" },
        { title: "第2章", url: "c2" },
      ],
    });
    expect(lib.record(added.shelfId)?.chapters.map((chapter) => chapter.title)).toEqual(["第1章", "第2章", "第3章", "序", "尾声"]);
  });

  it("换书源后对得上的正文留在新目录，对不上的空着", async () => {
    const other = { ...source, bookSourceUrl: "https://b.test", bookSourceName: "另一个源" } as BookSource;
    const { lib, files } = library({
      loadContent: async (_src, url) => `正文 ${url}`,
      findSource: (url) => (url === other.bookSourceUrl ? other : source),
      loadToc: async () => ({
        name: "三体",
        author: "刘",
        tocUrl: "https://b.test/toc",
        chapters: [
          { title: "第3章 新", url: "n3" },
          { title: "第1章", url: "n1" },
          { title: "新番外", url: "nx" },
          { title: "第2章", url: "n2" },
        ],
      }),
    });
    const id = (
      await lib.add({
        source,
        bookUrl: "https://a.test/b",
        name: "三体",
        author: "刘",
        chapters: [
          { title: "第2章", url: "o2" },
          { title: "第1章", url: "o1" },
          { title: "第3章 旧", url: "o3" },
        ],
      })
    ).shelfId;
    await lib.download(id, "all", 0);
    await until(() => lib.jobs[id]?.running === false);
    const result = await lib.switchSource(id, { source: other, bookUrl: "https://b.test/b", name: "三体", author: "刘" }, 0);
    expect(lib.record(id)?.sourceUrl).toBe("https://b.test");
    expect(lib.record(id)?.chapters.map((chapter) => chapter.title)).toEqual(["第1章", "第2章", "第3章 新", "新番外"]);
    expect(lib.chapterText(id, 0)).toBe("正文 o1");
    expect(lib.chapterText(id, 1)).toBe("正文 o2");
    expect(lib.chapterText(id, 2)).toBe("正文 o3");
    expect(lib.chapterText(id, 3)).toBeUndefined();
    expect(lib.have[id]?.[0]).toBe(true);
    expect(lib.have[id]?.[3]).toBeUndefined();
    expect(result.kept).toBe(3);
    expect(result.aligned).toBe(true);
    expect(result.index).toBe(0);
    const saved = parseSourceTxt(files.get(id) ?? "");
    expect(saved.get(0)).toBe("正文 o1");
    expect(saved.get(2)).toBe("正文 o3");
    expect(saved.has(3)).toBe(false);
  });

  it("章节对不上时不沿用旧正文，从当前章附近继续", async () => {
    const other = { ...source, bookSourceUrl: "https://b.test", bookSourceName: "另一个源" } as BookSource;
    const { lib, files } = library({
      loadContent: async (_src, url) => `正文 ${url}`,
      loadToc: async () => ({
        name: "三体",
        author: "刘",
        tocUrl: "https://b.test/toc",
        chapters: [
          { title: "楔子", url: "a" },
          { title: "后记", url: "b" },
          { title: "番外", url: "c" },
        ],
      }),
    });
    const id = (
      await lib.add({
        source,
        bookUrl: "https://a.test/b",
        name: "三体",
        author: "刘",
        chapters: [
          { title: "序", url: "o0" },
          { title: "正文", url: "o1" },
        ],
      })
    ).shelfId;
    await lib.download(id, "all", 0);
    await until(() => lib.jobs[id]?.running === false);
    const result = await lib.switchSource(id, { source: other, bookUrl: "https://b.test/b", name: "三体", author: "刘" }, 1);
    expect(result.aligned).toBe(false);
    expect(result.kept).toBe(0);
    expect(result.had).toBe(true);
    expect(result.index).toBe(1);
    expect(lib.chapterText(id, 0)).toBeUndefined();
    expect(lib.chapterText(id, 1)).toBeUndefined();
    expect(parseSourceTxt(files.get(id) ?? "").size).toBe(0);
    const doc = await lib.readerBook(id).sections[1].createDocument();
    expect(doc.querySelector("h2")?.textContent).toBe("后记");
  });

  it("换源时还在路上的旧章节不会写进新目录", async () => {
    const gates = new Map<string, ReturnType<typeof deferred<string>>>();
    let tocStarted = false;
    let releaseToc: (value: { name: string; author: string; tocUrl: string; chapters: { title: string; url: string }[] }) => void = () => {};
    const other = { ...source, bookSourceUrl: "https://b.test", bookSourceName: "另一个源" } as BookSource;
    const { lib } = library({
      loadContent: (_src, url) => {
        const gate = deferred<string>();
        gates.set(url, gate);
        return gate.promise;
      },
      loadToc: () => {
        tocStarted = true;
        return new Promise((resolve) => {
          releaseToc = resolve;
        });
      },
    });
    const id = (await lib.add({ source, bookUrl: "https://a.test/b", name: "三体", author: "刘", chapters })).shelfId;
    const reading = lib.readChapter(id, 0);
    await until(() => gates.has("c0"));
    const switched = lib.switchSource(id, { source: other, bookUrl: "https://b.test/b", name: "三体", author: "刘" }, 0);
    await until(() => tocStarted);
    releaseToc({
      name: "三体",
      author: "刘",
      tocUrl: "https://b.test/toc",
      chapters: [
        { title: "第一章", url: "n0" },
        { title: "第二章", url: "n1" },
        { title: "第三章", url: "n2" },
      ],
    });
    await until(() => lib.record(id)?.sourceUrl === "https://b.test");
    gates.get("c0")?.resolve("旧正文");
    const result = await switched;
    await reading;
    await new Promise((done) => setTimeout(done, 0));
    expect(result.kept).toBe(0);
    expect(lib.chapterText(id, 0)).toBeUndefined();
  });

  it("同一本书连续多章写入会合并，而不是每章各写一整本", async () => {
    const many = Array.from({ length: 8 }, (_, i) => ({ title: `第${i + 1}章`, url: `c${i}` }));
    const sink: { files?: Map<string, string> } = {};
    let writes = 0;
    const { lib, files } = library({
      loadContent: async (_src, url) => `正文 ${url}`,
      writeText: async (id, content) => {
        writes += 1;
        await new Promise((done) => setTimeout(done, 30));
        sink.files?.set(id, content);
      },
    });
    sink.files = files;
    const id = (await lib.add({ source, bookUrl: "https://a.test/b", name: "三体", author: "刘", chapters: many })).shelfId;
    await lib.download(id, "all", 0);
    await until(() => lib.jobs[id]?.running === false);
    await lib.flush(id);
    expect(writes).toBeGreaterThan(0);
    expect(writes).toBeLessThan(many.length);
    const saved = parseSourceTxt(files.get(id) ?? "");
    for (let i = 0; i < many.length; i++) expect(saved.get(i)).toBe(`正文 c${i}`);
  });
});

function htmlPage(url: string, text: string): Page {
  return { status: 200, url, contentType: "text/html", text };
}

describe("当前源没有目录时自动换源", () => {
  const empty = { ...source, bookSourceUrl: "https://empty.test", bookSourceName: "空目录源" } as BookSource;
  const other = { ...source, bookSourceUrl: "https://b.test", bookSourceName: "能读的源" } as BookSource;

  it("另一个同名源有目录时用它加入，不把空目录当成失败", async () => {
    const notes: string[] = [];
    const { lib } = library({
      loadContent: async () => "正文",
      notify: (message) => notes.push(message),
      loadToc: async (src) => {
        if (src.bookSourceUrl === empty.bookSourceUrl) return { name: "三体", author: "刘", tocUrl: "https://empty.test/b", chapters: [] };
        return { name: "三体", author: "刘", tocUrl: "https://b.test/toc", chapters: [{ title: "第一章", url: "https://b.test/1" }] };
      },
      searchSame: async () => [{ source: other, name: "三体", author: "刘", bookUrl: "https://b.test/b" }],
    });
    const result = await lib.add({ source: empty, bookUrl: "https://empty.test/b", name: "三体", author: "刘" });
    expect(result.switched).toBe(true);
    expect(result.shelfId).toBe("b1");
    expect(lib.record("b1")?.sourceUrl).toBe("https://b.test");
    expect(lib.record("b1")?.chapters).toEqual([{ title: "第一章", url: "https://b.test/1" }]);
    expect(notes.join("\n")).toContain("正在换一个能读的源");
    expect(notes.join("\n")).not.toContain("目录是空的");
  });

  it("当前源抛出空目录错误时，仍改用能读的源", async () => {
    const { lib } = library({
      loadContent: async () => "正文",
      loadToc: async (src) => {
        if (src.bookSourceUrl === empty.bookSourceUrl) throw new Error("目录是空的，这个源可能已经失效");
        return { name: "三体", author: "刘", tocUrl: "https://b.test/toc", chapters: [{ title: "第一章", url: "https://b.test/1" }] };
      },
      searchSame: async () => [{ source: other, name: "<b>三体</b>", author: "<i>刘</i>", bookUrl: "https://b.test/b" }],
    });
    const result = await lib.add({ source: empty, bookUrl: "https://empty.test/b", name: "<b>三体</b>", author: "刘" });
    expect(result.switched).toBe(true);
    expect(lib.record(result.shelfId)?.name).toBe("三体");
    expect(lib.record(result.shelfId)?.sourceUrl).toBe("https://b.test");
  });

  it("同名源都没有目录时才加入失败", async () => {
    const { lib } = library({
      loadContent: async () => "正文",
      loadToc: async () => {
        throw new Error("目录是空的，这个源可能已经失效");
      },
      searchSame: async () => [{ source: other, name: "三体", author: "刘", bookUrl: "https://b.test/b" }],
    });
    await expect(lib.add({ source: empty, bookUrl: "https://empty.test/b", name: "三体", author: "刘" })).rejects.toThrow("没有找到能读的目录，加入失败");
    expect(lib.switching.on).toBe(false);
    expect(lib.switching.keys).toEqual({});
  });

  it("所有源都抽不出目录、规则本身不支持时，仍把这条错误抛出来", async () => {
    const { lib } = library({
      loadContent: async () => "正文",
      loadToc: async () => {
        throw new UnsupportedRuleError("@js:for(;;)", "这条规则里的 if/for/函数当前版本还不支持");
      },
      searchSame: async () => [],
    });
    await expect(lib.add({ source: empty, bookUrl: "https://empty.test/b", name: "三体", author: "刘" })).rejects.toThrow(/if\/for/);
  });

  it("整页被收成 1 个节点时不会当成完整目录停住", async () => {
    const modes: string[] = [];
    const { lib } = library({
      loadContent: async () => "正文",
      loadToc: async (src, _hit, limit) => {
        if (src.bookSourceUrl === other.bookSourceUrl) modes.push(limit?.enough ? "probe" : "full");
        if (src.bookSourceUrl === empty.bookSourceUrl) {
          expect(limit?.enough).toBeUndefined();
          return {
            name: "三体",
            author: "刘",
            tocUrl: "https://empty.test/b",
            chapters: [{ title: "开始阅读", url: "https://empty.test/start" }],
            wholePage: true,
          };
        }
        return {
          name: "三体",
          author: "刘",
          tocUrl: "https://b.test/toc",
          chapters: [
            { title: "第一章", url: "https://b.test/1" },
            { title: "第二章", url: "https://b.test/2" },
            { title: "第三章", url: "https://b.test/3" },
          ],
        };
      },
      searchSame: async () => [{ source: other, name: "三体", author: "刘", bookUrl: "https://b.test/b" }],
    });
    const result = await lib.add({ source: empty, bookUrl: "https://empty.test/b", name: "三体", author: "刘" });
    expect(result.switched).toBe(true);
    expect(lib.record(result.shelfId)?.chapters.map((chapter) => chapter.title)).toEqual(["第一章", "第二章", "第三章"]);
    expect(modes).toEqual(["probe", "full"]);
    expect(lib.switching.on).toBe(false);
  });

  it("对上书名就探测，不等其余源搜完", async () => {
    let releaseLate: () => void = () => {};
    const late = new Promise<void>((resolve) => {
      releaseLate = resolve;
    });
    let probed = 0;
    try {
      const { lib } = library({
        loadContent: async () => "正文",
        loadToc: async (src) => {
          if (src.bookSourceUrl === other.bookSourceUrl) probed += 1;
          if (src.bookSourceUrl === empty.bookSourceUrl) {
            return { name: "三体", author: "刘", tocUrl: "https://empty.test/b", chapters: [], wholePage: true };
          }
          return {
            name: "三体",
            author: "刘",
            tocUrl: "https://b.test/toc",
            chapters: [
              { title: "第一章", url: "https://b.test/1" },
              { title: "第二章", url: "https://b.test/2" },
            ],
          };
        },
        searchSame: async (_keyword, _except, onHit) => {
          const hit = { source: other, name: "三体", author: "刘", bookUrl: "https://b.test/b" };
          if (onHit && (await onHit(hit))) return [hit];
          await late;
          return [hit];
        },
      });
      const result = await Promise.race([
        lib.add({ source: empty, bookUrl: "https://empty.test/b", name: "三体", author: "刘" }),
        new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error("还在等其他源")), 300)),
      ]);
      expect(result.switched).toBe(true);
      expect(probed).toBeGreaterThan(0);
      expect(lib.record(result.shelfId)?.chapters).toHaveLength(2);
    } finally {
      releaseLate();
    }
  });
});

describe("加入时沿用页面上的目录", () => {
  it("当前源已有多章目录不会去扫其他源", async () => {
    let searched = false;
    const { lib } = library({
      loadContent: async () => "正文",
      searchSame: async () => {
        searched = true;
        return [];
      },
    });
    const added = await lib.add({ source, bookUrl: "https://a.test/b", name: "三体", author: "刘", chapters, tocUrl: "https://a.test/toc" });
    expect(searched).toBe(false);
    expect(lib.record(added.shelfId)?.chapters).toEqual(chapters);
  });

  it("详情页看到的 1 章照存，不去扫其他源", async () => {
    let searched = false;
    const one = [{ title: "全文", url: "https://a.test/only" }];
    const { lib } = library({
      loadContent: async () => "正文",
      searchSame: async () => {
        searched = true;
        return [];
      },
    });
    const added = await lib.add({ source, bookUrl: "https://a.test/b", name: "短篇", author: "刘", chapters: one });
    expect(searched).toBe(false);
    expect(lib.record(added.shelfId)?.chapters).toEqual(one);
  });

  it("目录还在翻时加入会等同一次请求，不再爬第二份", async () => {
    let tocCalls = 0;
    const { lib } = library({
      loadContent: async () => "正文",
      loadToc: async () => {
        tocCalls += 1;
        return { name: "三体", author: "刘", tocUrl: "https://a.test/toc", chapters };
      },
    });
    let release: (list: { title: string; url: string }[]) => void = () => {};
    const pending = new Promise<{ title: string; url: string }[]>((resolve) => {
      release = resolve;
    });
    const adding = lib.add({
      source,
      bookUrl: "https://a.test/b",
      name: "三体",
      author: "刘",
      chapters: [{ title: "第一章", url: "c0" }],
      pendingChapters: pending,
    });
    await new Promise((done) => setTimeout(done, 20));
    expect(tocCalls).toBe(0);
    release(chapters);
    const added = await adding;
    expect(tocCalls).toBe(0);
    expect(lib.record(added.shelfId)?.chapters).toEqual(chapters);
  });
});

describe("书源书加入后能读，并预取前后章节", () => {
  it("目录用 {{book.bookUrl}} 拼章节地址后能加入并读到正文", async () => {
    const bookSource = {
      ...source,
      ruleToc: { chapterList: "class.list@a", chapterName: "tag.a@text", chapterUrl: "{{book.bookUrl}}{{@@href}}" },
      ruleContent: { content: "id.content@html" },
    } as BookSource;
    const { lib } = library({
      loadContent: (_src, url, scope) =>
        loadContent(bookSource, url, async () => htmlPage(url, `<div id="content"><p>正文来了</p></div>`), scope),
      loadToc: async (src, hit) => {
        const scope = sourceScope(src, { ...hit, coverUrl: "", lastChapter: "", kind: "", tocUrl: hit.bookUrl });
        const chapters = await loadChapters(
          src,
          hit.bookUrl,
          async () => htmlPage(hit.bookUrl, `<div class="list"><a href="1.html">第一章</a></div>`),
          undefined,
          scope,
        );
        return { name: hit.name, author: hit.author, tocUrl: hit.bookUrl, chapters };
      },
    });
    const added = await lib.add({ source: bookSource, bookUrl: "https://a.example/book/", name: "斗破苍穹", author: "天蚕土豆" });
    expect(lib.record(added.shelfId)?.chapters[0]?.url).toBe("https://a.example/book/1.html");
    await expect(lib.readChapter(added.shelfId, 0)).resolves.toContain("正文来了");
  });

  it("预取不挡住当前章，失败不记成下载失败，离开后停，整本下载还继续", async () => {
    const many = Array.from({ length: 6 }, (_, i) => ({ title: `第${i + 1}章`, url: `c${i}` }));
    const gates = new Map<string, ReturnType<typeof deferred<string>>>();
    const started: string[] = [];
    const { lib } = library({
      loadContent: async (_src, url) => {
        started.push(url);
        if (url === "c2") throw new Error("预取失败");
        const gate = deferred<string>();
        gates.set(url, gate);
        return gate.promise;
      },
    });
    const id = (await lib.add({ source, bookUrl: "https://a.test/b", name: "三体", author: "刘", chapters: many })).shelfId;
    const reading = lib.readChapter(id, 1);
    await until(() => started.includes("c1"));
    expect(started[0]).toBe("c1");
    lib.warmAround(id, 1, 20);
    gates.get("c1")?.resolve("正在看");
    await expect(reading).resolves.toBe("正在看");
    await until(() => started.includes("c2") && started.includes("c0"));
    expect(lib.jobs[id]?.failed ?? 0).toBe(0);
    lib.stopWarm(id);
    gates.get("c0")?.resolve("前面");
    await until(() => lib.chapterText(id, 0) === "前面");
    await new Promise((done) => setTimeout(done, 10));
    expect(started.filter((url) => url === "c3" || url === "c4" || url === "c5")).toEqual([]);
    void lib.download(id, "all", 0);
    for (const url of ["c3", "c4", "c5"]) {
      await until(() => gates.has(url));
      gates.get(url)?.resolve(`正文 ${url}`);
    }
    await until(() => started.includes("c2") && lib.jobs[id]?.running === false);
    expect(lib.chapterText(id, 5)).toBe("正文 c5");
    expect(lib.chapterText(id, 2)).toBeUndefined();
  });

  it("预取进行中打开另一章时，阅读请求不会等预取结束才发出", async () => {
    const many = Array.from({ length: 8 }, (_, i) => ({ title: `第${i + 1}章`, url: `c${i}` }));
    const started: string[] = [];
    let releasePrefetch: (text: string) => void = () => {};
    const { lib } = library({
      loadContent: async (_src, url) => {
        started.push(url);
        if (url === "c1") {
          return await new Promise<string>((resolve) => {
            releasePrefetch = resolve;
          });
        }
        return `正文 ${url}`;
      },
    });
    const id = (await lib.add({ source, bookUrl: "https://a.test/b", name: "三体", author: "刘", chapters: many })).shelfId;
    lib.warmAround(id, 0, 3);
    await until(() => started.includes("c1"));
    const reading = lib.readChapter(id, 6);
    await until(() => started.includes("c6"));
    expect(started).toEqual(["c1", "c6"]);
    releasePrefetch("预取正文");
    await expect(reading).resolves.toBe("正文 c6");
  });

  it("离开阅读页后，预取的网络失败不再重试", async () => {
    const ruled = { ...source, ruleContent: { content: "id.content@html" } } as BookSource;
    let calls = 0;
    let lib!: SourceLibrary;
    let bookId = "";
    const built = library({
      loadContent: (_src, url, scope, retry) =>
        loadContent(
          ruled,
          url,
          async () => {
            calls += 1;
            throw new Error("请求失败：connection timed out");
          },
          scope,
          {
            shouldStop: retry?.shouldStop,
            yieldPage: retry?.yieldPage,
            sleep: async () => {
              lib.stopWarm(bookId);
            },
          },
        ),
    });
    lib = built.lib;
    bookId = (await lib.add({ source, bookUrl: "https://a.test/b", name: "三体", author: "刘", chapters })).shelfId;
    lib.warmAround(bookId, 0, 1);
    await until(() => calls >= 1);
    await new Promise((done) => setTimeout(done, 20));
    expect(calls).toBe(1);
  });

  it("停止下载后，这一章的网络失败不再重试", async () => {
    const ruled = { ...source, ruleContent: { content: "id.content@html" } } as BookSource;
    let calls = 0;
    let lib!: SourceLibrary;
    let bookId = "";
    const built = library({
      loadContent: (_src, url, scope, retry) =>
        loadContent(
          ruled,
          url,
          async () => {
            calls += 1;
            throw new Error("请求失败：connection timed out");
          },
          scope,
          {
            shouldStop: retry?.shouldStop,
            yieldPage: retry?.yieldPage,
            sleep: async () => {
              lib.stop(bookId);
            },
          },
        ),
    });
    lib = built.lib;
    bookId = (await lib.add({ source, bookUrl: "https://a.test/b", name: "三体", author: "刘", chapters })).shelfId;
    void lib.download(bookId, "all", 0);
    await until(() => calls >= 1);
    await new Promise((done) => setTimeout(done, 20));
    expect(calls).toBe(1);
    expect(lib.jobs[bookId]?.running).toBe(false);
  });
});
