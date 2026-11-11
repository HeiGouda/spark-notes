// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { applyReplaceRegex, buildUrl, catalogCollapsed, catalogTruncated, ContentPaused, loadBookInfo, loadChapters, loadContent, searchSource, sourceScope } from "./engine";
import type { BookSource } from "./types";
import type { Page } from "./fetch";

function page(url: string, text: string, status = 200): Page {
  return { status, url, contentType: "text/html", text };
}

function src(patch: Partial<BookSource> = {}): BookSource {
  return {
    bookSourceUrl: "https://a.example",
    bookSourceName: "测试源",
    searchUrl: "https://a.example/s?q={{key}}",
    ruleSearch: { bookList: "class.item", name: "tag.a@text", bookUrl: "tag.a@href" },
    ...patch,
  };
}

describe("buildUrl", () => {
  it("关键字按 URL 编码，避免 & 和空格把地址截断", () => {
    const spec = buildUrl("https://a.example/s?q={{key}}&page={{page}}", { key: "a&b c", page: "2" });
    expect(spec.url).toBe("https://a.example/s?q=a%26b+c&page=2");
  });

  it("表单 body 编码关键字，JSON body 保持原文", () => {
    const form = buildUrl('https://a.example/s,{"method":"POST","body":"q={{key}}"}', { key: "甲&乙", page: "1" });
    expect(form.method).toBe("POST");
    expect(form.body).toBe("q=%E7%94%B2%26%E4%B9%99");
    expect(form.headers["Content-Type"]).toContain("application/x-www-form-urlencoded");

    const json = buildUrl('https://a.example/s,{"method":"POST","body":"{\\"q\\":\\"{{key}}\\"}"}', { key: "甲", page: "1" });
    expect(json.body).toBe('{"q":"甲"}');
    expect(json.headers["Content-Type"]).toContain("application/json");
  });

  it("多行 searchUrl 只用当前页那一行", () => {
    const template = "https://a.example/one?q={{key}}\nhttps://a.example/two?q={{key}}&p={{page}}";
    expect(buildUrl(template, { key: "书", page: "1" }).url).toBe("https://a.example/one?q=%E4%B9%A6");
    expect(buildUrl(template, { key: "书", page: "2" }).url).toBe("https://a.example/two?q=%E4%B9%A6&p=2");
  });

  it("多行里每一行自己的 POST 选项还在，不会把两行粘成一个地址", () => {
    const template = [
      'https://a.example/s,{"method":"POST","body":"q={{key}}"}',
      'https://a.example/s2,{"method":"POST","body":"q={{key}}&page={{page}}"}',
    ].join("\n");
    const first = buildUrl(template, { key: "甲", page: "1" });
    const second = buildUrl(template, { key: "甲", page: "2" });
    expect(first.url).toBe("https://a.example/s");
    expect(first.method).toBe("POST");
    expect(first.body).toBe("q=%E7%94%B2");
    expect(second.url).toBe("https://a.example/s2");
    expect(second.method).toBe("POST");
    expect(second.body).toBe("q=%E7%94%B2&page=2");
  });
});

describe("搜索 / 详情 / 目录 / 正文", () => {
  it("checkKeyWord 里的 {{key}} 按原始关键字校验，搜索地址仍是编码后的", async () => {
    let seen = "";
    const hits = await searchSource(
      src({ ruleSearch: { bookList: "class.item", name: "tag.a@text", bookUrl: "tag.a@href", coverUrl: "tag.img@data-original", checkKeyWord: "{{key}}" } }),
      "斗破",
      1,
      async (url) => {
        seen = url;
        return page(
          "https://a.example/s?q=%E6%96%97%E7%A0%B4",
          `<base href="https://cdn.example/"><li class="item"><a href="b.html">斗破苍穹</a><img data-original="/c.jpg"></li>`,
        );
      },
    );
    expect(seen).toContain("q=%E6%96%97%E7%A0%B4");
    expect(hits).toHaveLength(1);
    expect(hits[0].name).toBe("斗破苍穹");
    expect(hits[0].bookUrl).toBe("https://cdn.example/b.html");
    expect(hits[0].coverUrl).toBe("https://cdn.example/c.jpg");
  });

  it("JSON 详情不带 $. 也能读到目录地址", async () => {
    const info = await loadBookInfo(
      src({ ruleBookInfo: { init: "$.data", name: "name", tocUrl: "toc" } }),
      { name: "旧", author: "", bookUrl: "https://a.example/b", coverUrl: "", intro: "", lastChapter: "", kind: "" },
      async () => page("https://a.example/b", JSON.stringify({ data: { name: "新书", toc: "/toc" } })),
    );
    expect(info.name).toBe("新书");
    expect(info.tocUrl).toBe("https://a.example/toc");
  });

  it("目录认 base 和下一页，重复章节只留一条", async () => {
    const fetched: string[] = [];
    const chapters = await loadChapters(
      src({
        ruleToc: { chapterList: "class.list@a", chapterName: "tag.a@text", chapterUrl: "tag.a@href", nextTocUrl: "class.next@href" },
      }),
      "https://origin.example/toc",
      async (url) => {
        fetched.push(url);
        if (url.endsWith("/p2.html")) {
          return page(
            url,
            `<base href="https://cdn.example/book/"><div class="list"><a href="2.html">第二章</a><a href="3.html">第三章</a></div>`,
          );
        }
        return page(
          url,
          `<base href="https://cdn.example/book/"><div class="list"><a href="1.html">第一章</a><a href="2.html">第二章</a></div><a class="next" href="p2.html">下一页</a>`,
        );
      },
    );
    expect(fetched).toEqual(["https://origin.example/toc", "https://cdn.example/book/p2.html"]);
    expect(chapters.map((c) => c.title)).toEqual(["第一章", "第二章", "第三章"]);
    expect(chapters.map((c) => c.url)).toEqual([
      "https://cdn.example/book/1.html",
      "https://cdn.example/book/2.html",
      "https://cdn.example/book/3.html",
    ]);
  });

  it("正文接上下一页，并套用 replaceRegex", async () => {
    const text = await loadContent(
      src({ ruleContent: { content: "id.content@html", nextContentUrl: "class.next@href", replaceRegex: "广告词" } }),
      "https://a.example/c/1.html",
      async (url) => {
        if (url.endsWith("/2.html")) return page(url, `<div id="content"><p>第二段</p></div>`);
        return page(url, `<div id="content"><p>第一段</p>广告词</div><a class="next" href="2.html">下一页</a>`);
      },
    );
    expect(text).toContain("第一段");
    expect(text).toContain("第二段");
    expect(text).not.toContain("广告词");
  });

  it("替换规则是空模式时跳过，不把正文每个字之间都插一遍", () => {
    expect(applyReplaceRegex("第一段", "##广告\n广告词")).toBe("第一段");
  });

  it("目录规则用 {{book.bookUrl}} 拼出章节地址", async () => {
    const book = sourceScope(src(), {
      name: "斗破苍穹",
      author: "天蚕土豆",
      bookUrl: "https://a.example/book/",
      tocUrl: "https://a.example/book/",
      coverUrl: "",
      intro: "",
      lastChapter: "",
      kind: "",
    });
    const chapters = await loadChapters(
      src({
        ruleToc: {
          chapterList: "class.list@a",
          chapterName: "tag.a@text",
          chapterUrl: "{{book.bookUrl}}{{@@href}}",
        },
      }),
      "https://a.example/book/",
      async () => page("https://a.example/book/", `<div class="list"><a href="1.html">第一章</a></div>`),
      undefined,
      book,
    );
    expect(chapters).toEqual([{ title: "第一章", url: "https://a.example/book/1.html" }]);
  });

  it("章节地址的 JS 支失败时，|| 后面的普通链接还能用", async () => {
    const chapters = await loadChapters(
      src({
        ruleToc: {
          chapterList: "class.list@a",
          chapterName: "tag.a@text",
          chapterUrl: "@js:java.ajax('http://127.0.0.1/no')||tag.a@href",
        },
      }),
      "https://a.example/book/",
      async () => page("https://a.example/book/", `<base href="https://a.example/book/"><div class="list"><a href="1.html">第一章</a></div>`),
    );
    expect(chapters.map((chapter) => chapter.url)).toEqual(["https://a.example/book/1.html"]);
  });

  it("正文规则里的字符串替换能读出这一章", async () => {
    const text = await loadContent(
      src({ ruleContent: { content: "id.content@html@js:result.replace(/广告/g,'')" } }),
      "https://a.example/c/1.html",
      async (url) => page(url, `<div id="content"><p>第一段广告</p></div>`),
    );
    expect(text).toContain("第一段");
    expect(text).not.toContain("广告");
  });

  it("笔趣阁式排除索引还能抽出后面的章", async () => {
    const latest = Array.from({ length: 12 }, (_, i) => `<dd><a href="/n${i}.html">最新${i}</a></dd>`).join("");
    const chapters = await loadChapters(
      src({
        ruleToc: {
          chapterList: "class.listmain@tag.dd!0:1:2:3:4:5:6:7:8:9:10:11",
          chapterName: "tag.a@text",
          chapterUrl: "tag.a@href",
        },
      }),
      "https://a.example/book/",
      async () => page("https://a.example/book/", `<div class="listmain">${latest}<dd><a href="/1.html">第一章</a></dd><dd><a href="/2.html">第二章</a></dd></div>`),
    );
    expect(chapters.map((c) => c.title)).toEqual(["第一章", "第二章"]);
    expect(chapters.map((c) => c.url)).toEqual(["https://a.example/1.html", "https://a.example/2.html"]);
  });

  it("章节地址规则替换后仍带标签时，改用节点上的 href", async () => {
    const chapters = await loadChapters(
      src({ ruleToc: { chapterList: "class.list@a", chapterName: "tag.a@text", chapterUrl: '##href="([^"]+)"##$1' } }),
      "https://a.example/book/",
      async () => page("https://a.example/book/", `<base href="https://a.example/book/"><div class="list"><a href="1.html">第一章</a></div>`),
    );
    expect(chapters).toEqual([{ title: "第一章", url: "https://a.example/book/1.html" }]);
  });

  it("列表选到 li、链接规则只写 href 时，用里面 a 的地址", async () => {
    const chapters = await loadChapters(
      src({ ruleToc: { chapterList: "class.list@li", chapterName: "tag.a@text", chapterUrl: "href" } }),
      "https://a.example/book/",
      async () => page("https://a.example/book/", `<ul class="list"><li><a href="1.html">第一章</a></li><li><a href="2.html">第二章</a></li></ul>`),
    );
    expect(chapters.map((c) => c.title)).toEqual(["第一章", "第二章"]);
    expect(chapters.map((c) => c.url)).toEqual(["https://a.example/book/1.html", "https://a.example/book/2.html"]);
  });

  it("目录列表的 JS 失败时，后面的普通规则还能抽出章节", async () => {
    const chapters = await loadChapters(
      src({
        ruleToc: {
          chapterList: "@js:java.ajax('http://127.0.0.1/no')||class.list@a",
          chapterName: "tag.a@text",
          chapterUrl: "tag.a@href",
        },
      }),
      "https://a.example/book/",
      async () => page("https://a.example/book/", `<base href="https://a.example/book/"><div class="list"><a href="1.html">第一章</a></div>`),
    );
    expect(chapters).toEqual([{ title: "第一章", url: "https://a.example/book/1.html" }]);
  });

  it("整页节点不会盖住后面的章节列表，也不会被收成唯一的一章", async () => {
    const html = `<div class="nav"><a href="/start">开始阅读</a></div><div class="list"><a href="/1.html">第一章</a><a href="/2.html">第二章</a></div>`;
    const listed = await loadChapters(
      src({
        ruleToc: { chapterList: "tag.html||class.list@a", chapterName: "tag.a@text", chapterUrl: "tag.a@href" },
      }),
      "https://a.example/book/",
      async () => page("https://a.example/book/", html),
    );
    expect(listed.map((chapter) => chapter.title)).toEqual(["第一章", "第二章"]);
    expect(listed.map((chapter) => chapter.url)).toEqual(["https://a.example/1.html", "https://a.example/2.html"]);

    const collapsed = await loadChapters(
      src({ ruleToc: { chapterList: "tag.html", chapterName: "tag.a@text", chapterUrl: "tag.a@href" } }),
      "https://a.example/book/",
      async () => page("https://a.example/book/", html),
    );
    expect(collapsed).toEqual([]);
    expect(catalogCollapsed(collapsed)).toBe(true);
  });

  it("目录 JS 返回的 HTML 字符串按每个链接拆开", async () => {
    const chapters = await loadChapters(
      src({
        ruleToc: {
          chapterList: `@js:'<a href="/1.html">第一章</a><a href="/2.html">第二章</a>'`,
          chapterName: "tag.a@text",
          chapterUrl: "tag.a@href",
        },
      }),
      "https://a.example/book/",
      async () => page("https://a.example/book/", "<p>目录页</p>"),
    );
    expect(chapters).toEqual([
      { title: "第一章", url: "https://a.example/1.html" },
      { title: "第二章", url: "https://a.example/2.html" },
    ]);
  });

  it("详情 init 收窄后，目录地址仍从整页的 meta 读", async () => {
    const info = await loadBookInfo(
      src({ ruleBookInfo: { init: "class.book", name: "h1@text", tocUrl: '[property="og:novel:read_url"]@content' } }),
      { name: "旧", author: "", bookUrl: "https://a.example/b", coverUrl: "", intro: "", lastChapter: "", kind: "" },
      async () => page("https://a.example/b", `<head><meta property="og:novel:read_url" content="/toc"></head><div class="book"><h1>新书</h1></div>`),
    );
    expect(info.name).toBe("新书");
    expect(info.tocUrl).toBe("https://a.example/toc");
  });

  it("下一页目录 option@value 读的是 value，不是空标签", async () => {
    const chapters = await loadChapters(
      src({
        ruleToc: { chapterList: "class.list@a", chapterName: "tag.a@text", chapterUrl: "tag.a@href", nextTocUrl: "option!0@value" },
      }),
      "https://a.example/toc",
      async (url) => {
        if (url.endsWith("/p2.html")) return page(url, `<div class="list"><a href="/2.html">第二章</a></div>`);
        return page(url, `<div class="list"><a href="/1.html">第一章</a></div><select><option value="/p1.html">1</option><option value="/p2.html">2</option></select>`);
      },
    );
    expect(chapters.map((c) => c.title)).toEqual(["第一章", "第二章"]);
  });

  it("正文里的标签和转义标签都变成纯文本", async () => {
    const text = await loadContent(
      src({ ruleContent: { content: "id.content@html" } }),
      "https://a.example/c/1.html",
      async (url) => page(url, `<div id="content">&lt;p&gt;第一段&lt;/p&gt;<p>第二段</p><br>第三段</div>`),
    );
    expect(text).toContain("第一段");
    expect(text).toContain("第二段");
    expect(text).toContain("第三段");
    expect(text).not.toMatch(/<p|<\/p>|<br|&lt;/i);
  });

  it("搜索结果的书名和作者去掉标签", async () => {
    const hits = await searchSource(
      src({ ruleSearch: { bookList: "$.books", name: "name", author: "author", bookUrl: "url" } }),
      "斗破",
      1,
      async () => page("https://a.example/s", JSON.stringify({ books: [{ name: "<b>斗破苍穹</b>", author: "<i>天蚕土豆</i>", url: "/b" }] })),
    );
    expect(hits).toHaveLength(1);
    expect(hits[0].name).toBe("斗破苍穹");
    expect(hits[0].author).toBe("天蚕土豆");
    expect(hits[0].bookUrl).toBe("https://a.example/b");
  });

  it("正文规则没匹配到就抛错，不当成空章节成功", async () => {
    let calls = 0;
    await expect(
      loadContent(src({ ruleContent: { content: "id.content@html" } }), "https://a.example/c/1.html", async (url) => {
        calls += 1;
        return page(url, "<html></html>");
      }),
    ).rejects.toThrow("正文规则没有匹配到内容");
    expect(calls).toBe(1);
  });

  it("正文第一次网络失败，第二次成功", async () => {
    const delays: number[] = [];
    let calls = 0;
    const text = await loadContent(
      src({ ruleContent: { content: "id.content@html" } }),
      "https://a.example/c/1.html",
      async (url) => {
        calls += 1;
        if (calls === 1) throw new Error("请求失败：connection timed out");
        return page(url, `<div id="content"><p>正文来了</p></div>`);
      },
      undefined,
      { sleep: async (ms) => void delays.push(ms) },
    );
    expect(text).toContain("正文来了");
    expect(calls).toBe(2);
    expect(delays).toEqual([400]);
  });

  it("503 和 429 会再试，404 不会", async () => {
    const delays: number[] = [];
    let server = 0;
    const again = await loadContent(
      src({ ruleContent: { content: "id.content@html" } }),
      "https://a.example/c/1.html",
      async (url) => {
        server += 1;
        if (server === 1) return page(url, "busy", 503);
        return page(url, `<div id="content"><p>正文来了</p></div>`);
      },
      undefined,
      { sleep: async (ms) => void delays.push(ms) },
    );
    expect(again).toContain("正文来了");
    expect(server).toBe(2);
    expect(delays).toEqual([400]);

    let limited = 0;
    const afterLimit = await loadContent(
      src({ ruleContent: { content: "id.content@html" } }),
      "https://a.example/c/1.html",
      async (url) => {
        limited += 1;
        if (limited === 1) return page(url, "slow", 429);
        return page(url, `<div id="content"><p>正文来了</p></div>`);
      },
      undefined,
      { sleep: async () => {} },
    );
    expect(afterLimit).toContain("正文来了");
    expect(limited).toBe(2);

    let missing = 0;
    await expect(
      loadContent(
        src({ ruleContent: { content: "id.content@html" } }),
        "https://a.example/c/1.html",
        async (url) => {
          missing += 1;
          return page(url, "missing", 404);
        },
        undefined,
        { sleep: async () => { throw new Error("不该等待"); } },
      ),
    ).rejects.toThrow("正文页返回 404");
    expect(missing).toBe(1);
  });

  it("网络失败最多试 3 次，取消后不再请求", async () => {
    const delays: number[] = [];
    let calls = 0;
    await expect(
      loadContent(
        src({ ruleContent: { content: "id.content@html" } }),
        "https://a.example/c/1.html",
        async () => {
          calls += 1;
          throw new Error("请求失败：connection timed out");
        },
        undefined,
        { sleep: async (ms) => void delays.push(ms) },
      ),
    ).rejects.toThrow("请求失败：connection timed out");
    expect(calls).toBe(3);
    expect(delays).toEqual([400, 1000]);

    let stopped = 0;
    await expect(
      loadContent(
        src({ ruleContent: { content: "id.content@html" } }),
        "https://a.example/c/1.html",
        async () => {
          stopped += 1;
          throw new Error("请求失败：connection reset");
        },
        undefined,
        {
          shouldStop: () => stopped > 0,
          sleep: async () => {
            throw new Error("不该等待");
          },
        },
      ),
    ).rejects.toThrow("请求失败：connection reset");
    expect(stopped).toBe(1);
  });

  it("目录第一次连不上，第二次得到章节；404 和空目录不重试", async () => {
    let calls = 0;
    const chapters = await loadChapters(
      src({ ruleToc: { chapterList: "class.list@a", chapterName: "tag.a@text", chapterUrl: "tag.a@href" } }),
      "https://a.example/toc",
      async (url) => {
        calls += 1;
        if (calls === 1) throw new Error("请求失败：connection refused");
        return page(url, `<div class="list"><a href="/1.html">第一章</a></div>`);
      },
      undefined,
      undefined,
      { sleep: async () => {} },
    );
    expect(chapters.map((chapter) => chapter.title)).toEqual(["第一章"]);
    expect(calls).toBe(2);

    let missing = 0;
    await expect(
      loadChapters(
        src({ ruleToc: { chapterList: "class.list@a", chapterName: "tag.a@text", chapterUrl: "tag.a@href" } }),
        "https://a.example/toc",
        async (url) => {
          missing += 1;
          return page(url, "no", 404);
        },
        undefined,
        undefined,
        { sleep: async () => { throw new Error("不该等待"); } },
      ),
    ).rejects.toThrow("目录页返回 404");
    expect(missing).toBe(1);

    let empty = 0;
    const none = await loadChapters(
      src({ ruleToc: { chapterList: "class.list@a", chapterName: "tag.a@text", chapterUrl: "tag.a@href" } }),
      "https://a.example/toc",
      async (url) => {
        empty += 1;
        return page(url, "<html><body>没有列表</body></html>");
      },
      undefined,
      undefined,
      { sleep: async () => { throw new Error("不该等待"); } },
    );
    expect(none).toEqual([]);
    expect(empty).toBe(1);
  });

  it("搜索失败不重试", async () => {
    let calls = 0;
    await expect(
      searchSource(src(), "书", 1, async () => {
        calls += 1;
        throw new Error("请求失败：connection timed out");
      }),
    ).rejects.toThrow("请求失败：connection timed out");
    expect(calls).toBe(1);
  });
});

describe("目录可以边翻边停", () => {
  it("翻页时先交出已有章节，离开后不再请求下一页", async () => {
    const seen: string[] = [];
    let stop = false;
    const shown: number[] = [];
    const chapters = await loadChapters(
      src({ ruleToc: { chapterList: "class.list@a", chapterName: "tag.a@text", chapterUrl: "tag.a@href", nextTocUrl: "class.next@href" } }),
      "https://a.example/toc",
      async (url) => {
        seen.push(url);
        const n = seen.length;
        return page(url, `<div class="list"><a href="/${n}.html">第${n}章</a></div><a class="next" href="p${n + 1}.html">下一页</a>`);
      },
      {
        onPage: (list) => {
          shown.push(list.length);
          if (list.length >= 1) stop = true;
        },
      },
      undefined,
      { shouldStop: () => stop },
    );
    expect(seen).toEqual(["https://a.example/toc"]);
    expect(shown).toEqual([1]);
    expect(chapters.map((chapter) => chapter.title)).toEqual(["第1章"]);
    expect(catalogTruncated(chapters)).toBe(false);
  });

  it("翻到页数上限就停，并标明目录可能不完整", async () => {
    const seen: string[] = [];
    let capped = false;
    const chapters = await loadChapters(
      src({ ruleToc: { chapterList: "class.list@a", chapterName: "tag.a@text", chapterUrl: "tag.a@href", nextTocUrl: "class.next@href" } }),
      "https://a.example/toc",
      async (url) => {
        seen.push(url);
        const n = seen.length;
        return page(url, `<div class="list"><a href="/${n}.html">第${n}章</a></div><a class="next" href="p${n + 1}.html">下一页</a>`);
      },
      {
        maxPages: 2,
        onPage: (_list, info) => {
          if (info.truncated) capped = true;
        },
      },
    );
    expect(seen).toHaveLength(2);
    expect(chapters).toHaveLength(2);
    expect(capped).toBe(true);
    expect(catalogTruncated(chapters)).toBe(true);
  });

  it("正文预取被打断后不再请求下一页", async () => {
    const seen: string[] = [];
    let stop = false;
    await expect(
      loadContent(
        src({ ruleContent: { content: "id.content@html", nextContentUrl: "class.next@href" } }),
        "https://a.example/c/1.html",
        async (url) => {
          seen.push(url);
          stop = true;
          return page(url, `<div id="content"><p>一段</p></div><a class="next" href="2.html">下一页</a>`);
        },
        undefined,
        { yieldPage: () => stop },
      ),
    ).rejects.toBeInstanceOf(ContentPaused);
    expect(seen).toEqual(["https://a.example/c/1.html"]);
  });
});
