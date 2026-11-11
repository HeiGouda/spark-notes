/**
 * 演示用书源：点「填入示例」时塞进输入框，用来验证导入/校验链路，也方便第一次用的人先看见结构。
 * 规则写在 example.com 上，检测时会失败——这是预期的（站点没有这些页面），正好用来看「失效」怎么处理。
 */
export const DEMO_PAYLOAD = JSON.stringify(
  [
    {
      bookSourceUrl: "https://example.com",
      bookSourceName: "示例·规则演示",
      bookSourceGroup: "示例",
      bookSourceType: 0,
      enabled: true,
      lastUpdateTime: 1767225600000,
      searchUrl: "https://example.com/search?q={{key}}",
      ruleSearch: {
        bookList: "class.result-list@li",
        name: "class.title@text",
        author: "class.author@text",
        bookUrl: "tag.a@href",
        coverUrl: "tag.img@src",
      },
      ruleBookInfo: { name: "class.book-name@text", intro: "class.intro@text", tocUrl: "" },
      ruleToc: {
        chapterList: "id.chapter-list@dd",
        chapterName: "tag.a@text",
        chapterUrl: "tag.a@href",
      },
      ruleContent: { content: "id.content@html" },
    },
    {
      bookSourceUrl: "https://www.example.org",
      bookSourceName: "示例·JSON 接口",
      bookSourceGroup: "示例",
      bookSourceType: 0,
      enabled: true,
      lastUpdateTime: 1767225600000,
      searchUrl: "https://www.example.org/api/search?kw={{key}}",
      ruleSearch: {
        bookList: "$.data.list",
        name: "$.name",
        author: "$.author",
        bookUrl: "$.url",
      },
      ruleToc: { chapterList: "$.chapters", chapterName: "$.title", chapterUrl: "$.link" },
      ruleContent: { content: "$.content" },
    },
  ],
  null,
  2,
);
