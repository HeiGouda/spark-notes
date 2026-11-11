// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { UnsupportedRuleError, htmlToText, parseHtml, read, select } from "./rule";

const HTML = `
<div class="list">
  <li class="item"><a href="/book/1"><b>书名一</b><span class="author">作者一</span></a></li>
  <li class="item"><a href="/book/2"><b>书名二</b><span class="author">作者二</span></a></li>
</div>
<div id="content"><p>第一段</p><p>第二段</p></div>
`;

describe("CSS 规则", () => {
  it("列表规则取到所有条目", () => {
    const doc = parseHtml(HTML);
    const items = select("class.list@li", { doc, text: HTML, baseUrl: "https://a.example/book/" });
    expect(items).toHaveLength(2);
  });

  it("字段规则相对条目求值，@href 会补全绝对地址", () => {
    const doc = parseHtml(HTML);
    const items = select("class.item", { doc, text: HTML, baseUrl: "https://a.example/book/" });
    const first = items[0];
    expect(read("tag.b@text", first, "https://a.example/book/")).toBe("书名一");
    expect(read("tag.a@href", first, "https://a.example/book/")).toBe("https://a.example/book/1");
  });

  it("索引 @0 / @-1 取首尾，不会把 0 当成选择器", () => {
    const doc = parseHtml(HTML);
    const ctx = { doc, text: HTML, baseUrl: "https://a.example/book/" };
    const first = select("class.list@li@0", ctx);
    const last = select("class.list@li@-1", ctx);
    expect(first).toHaveLength(1);
    expect(last).toHaveLength(1);
    expect(read("tag.b@text", first[0], "https://a.example/book/")).toBe("书名一");
    expect(read("tag.b@text", last[0], "https://a.example/book/")).toBe("书名二");
    expect(select("class.list@li!0", ctx)).toHaveLength(1);
  });

  it("text. 按自身文本匹配，span 包着的链接还能拿到 href", () => {
    const doc = parseHtml(`<div><a href="/keep"><span>下一页</span></a><a href="/other">目录</a></div>`);
    const href = read("text.下一页@href", { kind: "el", el: doc.documentElement }, "https://a.example/book/");
    expect(href).toBe("https://a.example/keep");
  });

  it("data-original 是属性，不是标签名", () => {
    const doc = parseHtml(`<div class="item"><img data-original="/c.jpg"></div>`);
    const item = select("class.item", { doc, text: "", baseUrl: "https://a.example/" })[0];
    expect(read("tag.img@data-original", item, "https://a.example/")).toBe("/c.jpg");
  });

  it("|| 用第一个有结果的，&& 把结果接起来", () => {
    const doc = parseHtml(HTML);
    const items = select("class.missing@li||class.item", { doc, text: HTML, baseUrl: "https://a.example/book/" });
    expect(items).toHaveLength(2);
    const first = items[0];
    expect(read("tag.missing@text||tag.b@text", first, "https://a.example/book/")).toBe("书名一");
    expect(read("tag.b@text&&class.author@text", first, "https://a.example/book/")).toBe("书名一\n作者一");
    expect(read("@js:nope||tag.b@text", first, "https://a.example/book/")).toBe("书名一");
  });

  it("children 取直接子元素", () => {
    const doc = parseHtml(`<ul id="cs"><li>甲</li><li>乙</li></ul>`);
    expect(select("id.cs@children", { doc, text: "", baseUrl: "https://a.example/" })).toHaveLength(2);
  });

  it("!0:1:2 按列举排除，不会把选择器弄失效", () => {
    const doc = parseHtml(
      `<div class="listmain"><dd><a href="/0">零</a></dd><dd><a href="/1">一</a></dd><dd><a href="/2">二</a></dd><dd><a href="/3">三</a></dd></div>`,
    );
    const items = select("class.listmain@tag.dd!0:1:2", { doc, text: "", baseUrl: "https://a.example/" });
    expect(items).toHaveLength(1);
    expect(read("tag.a@text", items[0], "https://a.example/")).toBe("三");
    expect(read("tag.a@href", items[0], "https://a.example/")).toBe("https://a.example/3");
  });

  it("content 和 value 读属性，不是标签名", () => {
    const doc = parseHtml(
      `<head><meta property="og:novel:read_url" content="https://a.example/toc"></head><select><option value="/p1">1</option><option value="/p2">2</option></select>`,
    );
    const root = { kind: "el" as const, el: doc.documentElement };
    expect(read('[property="og:novel:read_url"]@content', root, "https://a.example/")).toBe("https://a.example/toc");
    expect(read("option!0@value", root, "https://a.example/")).toBe("/p2");
  });

  it("@html 拿内部标记，默认拿文本", () => {
    const doc = parseHtml(HTML);
    const content = select("#content", { doc, text: HTML, baseUrl: "https://a.example/" })[0];
    expect(read("p@text", content, "https://a.example/")).toBe("第一段");
    expect(read("p@html", content, "https://a.example/")).toBe("第一段");
  });
});

describe("JSON 规则", () => {
  const json = JSON.stringify({ data: { list: [{ name: "书一", url: "/1" }, { name: "书二", url: "/2" }] } });

  it("$.data.list 取数组", () => {
    const items = select("$.data.list", { text: json, baseUrl: "https://a.example/api" });
    expect(items).toHaveLength(2);
  });

  it("相对 JSON 字段取值", () => {
    const items = select("$.data.list", { text: json, baseUrl: "https://a.example/api" });
    expect(read("$.name", items[0], "https://a.example/api")).toBe("书一");
    expect(read("$.url", items[1], "https://a.example/api")).toBe("/2");
  });

  it("不带 $. 的字段和列表也能读", () => {
    const items = select("data.list", { text: json, baseUrl: "https://a.example/api" });
    expect(items).toHaveLength(2);
    expect(read("name", items[0], "https://a.example/api")).toBe("书一");
    expect(read("url", items[1], "https://a.example/api")).toBe("/2");
  });

  it("[*] 能摊平数组", () => {
    const items = select("$.data.list[*]", { text: json, baseUrl: "https://a.example/api" });
    expect(items).toHaveLength(2);
  });
});

describe("正则与替换", () => {
  it(":正则 取第一组", () => {
    const items = select(":书名(.)", { text: "书名一 书名二", baseUrl: "" });
    expect(items.map((s) => s.text)).toEqual(["一", "二"]);
  });

  it("##正则##替换 会作用在结果上", () => {
    const doc = parseHtml(`<div id="c">第一章 开始</div>`);
    const value = read("#c@text##^第.章\\s*##", { kind: "el", el: doc.querySelector("#c") ?? undefined }, "");
    expect(value).toBe("开始");
  });
});

describe("变量和有限的 JS", () => {
  it("{{book.bookUrl}} 拼上章节相对地址", () => {
    const doc = parseHtml(`<a href="1.html">第一章</a>`);
    const link = doc.querySelector("a");
    expect(link).toBeTruthy();
    const value = read("{{book.bookUrl}}{{@@href}}", { kind: "el", el: link ?? undefined }, "https://a.example/book/", {
      book: { bookUrl: "https://a.example/book/" },
      baseUrl: "https://a.example/book/",
    });
    expect(value).toBe("https://a.example/book/1.html");
  });

  it("replace 和 match 能加工结果", () => {
    const doc = parseHtml(`<a href="12.html">第一章</a>`);
    const link = doc.querySelector("a");
    expect(read("href@js:result.replace(/\\.html$/, '')", { kind: "el", el: link ?? undefined }, "https://a.example/book/")).toBe("https://a.example/book/12");
    expect(read("href<js>'https://a.example/c/'+result.match(/\\d+/)[0]</js>", { kind: "el", el: link ?? undefined }, "https://a.example/book/")).toBe(
      "https://a.example/c/12",
    );
  });

  it("@js 能把文本切开，访问网络的 java.ajax 仍然拒绝", () => {
    expect(select("@js:result.split(',')", { text: "甲,乙", baseUrl: "" }).map((item) => item.text)).toEqual(["甲", "乙"]);
    expect(() => select("@js:java.ajax('http://127.0.0.1/x')", { text: "甲", baseUrl: "" })).toThrow(UnsupportedRuleError);
    expect(() => read("@js:java.ajax('http://127.0.0.1/x')", { kind: "text", text: "甲" }, "")).toThrow(/java\.ajax/);
  });

  it("含 || 的 JS 支失败时，后面的普通规则还能用", () => {
    const doc = parseHtml(HTML);
    const items = select("class.item", { doc, text: HTML, baseUrl: "https://a.example/book/" });
    expect(read("@js:java.ajax('http://127.0.0.1/x')||tag.b@text", items[0], "https://a.example/book/")).toBe("书名一");
    expect(read("@js:nope||tag.b@text", items[0], "https://a.example/book/")).toBe("书名一");
  });

  it("|| 前面的整页节点不会盖住后面的列表", () => {
    const html = `<div class="list"><a href="/1">第一章</a><a href="/2">第二章</a></div>`;
    const doc = parseHtml(html);
    const items = select("tag.html||class.list@a", { doc, text: html, baseUrl: "https://a.example/" });
    expect(items).toHaveLength(2);
    expect(read("tag.a@text", items[0], "https://a.example/")).toBe("第一章");
  });

  it("JS 返回 HTML 字符串时不收成 1 条", () => {
    const items = select(`@js:'<a href="/1">第一章</a><a href="/2">第二章</a>'`, { text: "", baseUrl: "https://a.example/" });
    expect(items).toHaveLength(2);
    expect(items.map((item) => read("tag.a@text", item, "https://a.example/"))).toEqual(["第一章", "第二章"]);
  });
});

describe("不支持与容错", () => {
  it("任意脚本和 @get 仍然拒绝", () => {
    expect(() => select("@js:window.location", { text: "", baseUrl: "" })).toThrow(UnsupportedRuleError);
    expect(() => select("@get:{bid}", { text: "", baseUrl: "" })).toThrow(UnsupportedRuleError);
  });

  it("空规则返回空数组", () => {
    expect(select("", { text: "", baseUrl: "" })).toEqual([]);
  });

  it("坏 JSON 不崩", () => {
    expect(select("$.a", { text: "{不是 json", baseUrl: "" })).toEqual([]);
  });
});

describe("htmlToText", () => {
  it("保留段落换行、去掉 script", () => {
    const text = htmlToText(`<div><script>alert(1)</script><p>甲</p><p>乙</p></div>`);
    expect(text).toContain("甲");
    expect(text).not.toContain("alert");
    expect(text.split("\n").filter(Boolean).length).toBeGreaterThanOrEqual(2);
  });

  it("转义过的标签再解一次，不把 <p> 留在正文里", () => {
    const text = htmlToText("&lt;p&gt;第一段&lt;/p&gt;<p>第二段</p>");
    expect(text).toContain("第一段");
    expect(text).toContain("第二段");
    expect(text).not.toMatch(/<p|&lt;/i);
    expect(text).toMatch(/第一段\n+第二段/);
  });
});

describe("书名里的标签", () => {
  it("两段 ## 删掉匹配，JSON 书名上的标签去掉", () => {
    expect(read("$.name##<.*?>", { kind: "json", value: { name: '<font color="red">斗破</font>' } }, "")).toBe("斗破");
  });

  it("以 ## 开头时在当前节点 HTML 上做替换", () => {
    const doc = parseHtml(`<a href="https://m.example/chapter-12">第一章</a>`);
    const link = doc.querySelector("a");
    expect(link).toBeTruthy();
    expect(read('##href="([^"]+)"##$1', { kind: "el", el: link ?? undefined }, "https://m.example/")).toContain("https://m.example/chapter-12");
  });
});

