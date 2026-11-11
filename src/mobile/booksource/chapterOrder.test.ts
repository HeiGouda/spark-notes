import { describe, expect, it } from "vitest";
import { chapterNumber, continueNear, rankSourceHits, remapDownloaded, sortSourceChapters, titlesMatch } from "./chapterOrder";

describe("章节号", () => {
  it("认第12章、第12节、纯数字和中文数字", () => {
    expect(chapterNumber("第12章 开始")).toBe(12);
    expect(chapterNumber("第12节")).toBe(12);
    expect(chapterNumber("第十二章")).toBe(12);
    expect(chapterNumber("第012章")).toBe(12);
    expect(chapterNumber("12")).toBe(12);
    expect(chapterNumber("１２、出发")).toBe(12);
    expect(chapterNumber("一百二十三")).toBe(123);
    expect(chapterNumber("第两百零三章")).toBe(203);
    expect(chapterNumber("两千零一")).toBe(2001);
    expect(chapterNumber("第1卷第12章")).toBe(12);
  });

  it("序章、年份和卷名不算章节号", () => {
    expect(chapterNumber("序章")).toBeNull();
    expect(chapterNumber("楔子")).toBeNull();
    expect(chapterNumber("尾声")).toBeNull();
    expect(chapterNumber("2020年记事")).toBeNull();
    expect(chapterNumber("卷一")).toBeNull();
    expect(chapterNumber("")).toBeNull();
  });
});

describe("目录排序", () => {
  it("按章节号从小到大，认不出的保持原顺序并放在后面", () => {
    const sorted = sortSourceChapters([
      { title: "第12节" },
      { title: "序章" },
      { title: "12" },
      { title: "一百二十三" },
      { title: "第2章" },
      { title: "尾声" },
    ]);
    expect(sorted.map((item) => item.title)).toEqual(["第2章", "第12节", "12", "一百二十三", "序章", "尾声"]);
  });

  it("同样的章节号保持原来的先后", () => {
    const sorted = sortSourceChapters([{ title: "第1章 上" }, { title: "第2章" }, { title: "第1章 下" }]);
    expect(sorted.map((item) => item.title)).toEqual(["第1章 上", "第1章 下", "第2章"]);
  });

  it("都认不出时顺序不变", () => {
    const sorted = sortSourceChapters([{ title: "序" }, { title: "楔子" }, { title: "尾声" }]);
    expect(sorted.map((item) => item.title)).toEqual(["序", "楔子", "尾声"]);
  });
});

describe("换源后的正文和位置", () => {
  it("标题一样的留下，章节号一样但标题不同也能对上", () => {
    const oldChapters = [{ title: "第1章" }, { title: "第12章 出发" }, { title: "尾声" }];
    const texts = new Map<number, string>([
      [0, "一"],
      [1, "十二"],
      [2, "尾"],
    ]);
    const next = [{ title: "第十二章出发" }, { title: "番外" }, { title: "第1章" }];
    const mapped = remapDownloaded(oldChapters, texts, next);
    expect(mapped.texts.get(0)).toBe("十二");
    expect(mapped.texts.get(2)).toBe("一");
    expect(mapped.texts.has(1)).toBe(false);
    expect(mapped.kept).toBe(2);
    expect(mapped.moved.get(1)).toBe(0);
  });

  it("对不上时不搬正文，阅读位置停在原来的下标附近", () => {
    const oldChapters = [{ title: "序" }, { title: "正文" }];
    const texts = new Map<number, string>([[1, "旧"]]);
    const next = [{ title: "楔子" }, { title: "后记" }];
    const mapped = remapDownloaded(oldChapters, texts, next);
    expect(mapped.kept).toBe(0);
    expect(continueNear(1, oldChapters, next, mapped.moved)).toEqual({ index: 1, aligned: false });
  });

  it("当前章能按章节号对上就接着看那一章", () => {
    const oldChapters = [{ title: "序" }, { title: "第8章" }];
    const next = [{ title: "第2章" }, { title: "第八章 夜" }];
    const place = continueNear(1, oldChapters, next, new Map());
    expect(place).toEqual({ index: 1, aligned: true });
  });
});

describe("书名是否同一本", () => {
  it("相同、书名号和精校尾巴算同一本", () => {
    expect(titlesMatch("三体", "三体")).toBe(true);
    expect(titlesMatch("三体", "《三体》")).toBe(true);
    expect(titlesMatch("三体", "三体（精校版）")).toBe(true);
    expect(titlesMatch("三体精校", "三体全文")).toBe(true);
    expect(titlesMatch("三体", "三体全文版")).toBe(true);
    expect(titlesMatch("夜的命名术", "夜的命名术精校")).toBe(true);
  });

  it("续集和带序号的不算", () => {
    expect(titlesMatch("三体", "三体2")).toBe(false);
    expect(titlesMatch("三体", "三体2黑暗森林")).toBe(false);
    expect(titlesMatch("斗罗大陆", "斗罗大陆II绝世唐门")).toBe(false);
    expect(titlesMatch("完美世界", "完美")).toBe(false);
  });
});

describe("换源列表", () => {
  it("去掉空白后同名的排在精校前面，对不上的不留", () => {
    const rows = rankSourceHits("三体", [
      { name: "斗破苍穹", lastChapter: "第100章" },
      { name: "三体（精校版）", lastChapter: "第8章" },
      { name: "三 体", lastChapter: "第9章" },
    ]);
    expect(rows.map((row) => row.name)).toEqual(["三 体", "三体（精校版）"]);
    expect(rows[0]?.lastChapter).toBe("第9章");
  });

  it("同一个 bookSourceUrl 的多条大主宰只留最贴近、章节最新的一条", () => {
    const rows = rankSourceHits("大主宰", [
      { name: "大主宰", lastChapter: "第10章", source: { bookSourceUrl: "https://a", bookSourceName: "笔趣阁" } },
      { name: "大主宰", lastChapter: "第80章", source: { bookSourceUrl: "https://a", bookSourceName: "笔趣阁" } },
      { name: "大主宰精校", lastChapter: "第200章", source: { bookSourceUrl: "https://a", bookSourceName: "笔趣阁" } },
      { name: "大主宰", lastChapter: "第3章", source: { bookSourceUrl: "https://b", bookSourceName: "笔趣阁" } },
    ]);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ lastChapter: "第80章", source: { bookSourceUrl: "https://a" } });
    expect(rows[1]).toMatchObject({ lastChapter: "第3章", source: { bookSourceUrl: "https://b" } });
  });

  it("当前正在读的书源不出现", () => {
    const rows = rankSourceHits(
      "大主宰",
      [
        { name: "大主宰", lastChapter: "第9章", source: { bookSourceUrl: "https://now" } },
        { name: "大主宰", lastChapter: "第8章", source: { bookSourceUrl: "https://other" } },
      ],
      "https://now",
    );
    expect(rows.map((row) => row.source?.bookSourceUrl)).toEqual(["https://other"]);
  });

  it("续作和对不上的书不会和大主宰并列", () => {
    const rows = rankSourceHits("大主宰", [
      { name: "大主宰之某某", lastChapter: "第1章", source: { bookSourceUrl: "https://c" } },
      { name: "大主宰之无上神帝", lastChapter: "第2章", source: { bookSourceUrl: "https://d" } },
      { name: "斗破苍穹", lastChapter: "第100章", source: { bookSourceUrl: "https://e" } },
      { name: "大主宰", lastChapter: "第3章", source: { bookSourceUrl: "https://a" } },
      { name: "大主宰全文", lastChapter: "第4章", source: { bookSourceUrl: "https://b" } },
    ]);
    expect(rows.map((row) => row.name)).toEqual(["大主宰", "大主宰全文"]);
    expect(
      rankSourceHits("大主宰", [
        { name: "大主宰之某某", source: { bookSourceUrl: "https://c" } },
        { name: "大主宰之无上神帝", source: { bookSourceUrl: "https://d" } },
        { name: "斗破苍穹", source: { bookSourceUrl: "https://e" } },
      ]),
    ).toEqual([]);
  });
});
