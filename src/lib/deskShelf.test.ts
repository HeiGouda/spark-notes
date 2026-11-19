import { describe, expect, it } from "vitest";
import { coverColor } from "../mobile/reader/cover";
import { progressLabel } from "../mobile/shelf";
import { activeTocIndex, altName, bookExt, bookKeyAction, booksDirError, centerScrollTop, cfiSection, chapterPlace, chapterSpan, cloudBlockReason, cloudCoverFace, cloudDeleteNotice, flowOf, isStaleDeleteNotice, hitOccurrence, matchOffset, normalizeDeskLeading, normalizeDeskMargin, migrateDeskLeading, migrateDeskMargin, pdfGrabAction, pdfGrabEligible, nextTocOpen, tocOpenAfterPointer, pdfGrabNudge, pdfSideButtons, PROGRESS_SAVE_MS, statusShowsTurnButtons, progressHandoff, progressWriteMs, quietUploadFailure, readerZoomed, readingColumn, restoreShelf, scrollItemToCenter, shelfCoverStyle, shelfIconAction, sortDeskBooks, splitImportNames, textSelected, tocItemPercent, unsupportedMessage } from "./deskShelf";
import { preOpenFixed } from "../reader/probeBook";

const book = (id: string, addedMs: number) => ({ id, name: `${id}.epub`, addedMs });

describe("电脑书架排序", () => {
  const books = [book("a", 10), book("b", 30), book("c", 20)];

  it("最近阅读把打开过的放前面，没打开过的按导入时间", () => {
    const names = sortDeskBooks(books, { a: 5, c: 9 }, "recent").map((b) => b.id);
    expect(names).toEqual(["c", "a", "b"]);
  });

  it("都没打开过时按导入时间，新的在前", () => {
    expect(sortDeskBooks(books, {}, "recent").map((b) => b.id)).toEqual(["b", "c", "a"]);
  });

  it("按书名排序，不改原来的数组", () => {
    const named = [
      { id: "1", name: "三体.epub", addedMs: 1 },
      { id: "2", name: "原则.mobi", addedMs: 2 },
    ];
    const sorted = sortDeskBooks(named, {}, "name").map((b) => b.name);
    expect(sorted).toEqual([...sorted].sort((a, b) => a.localeCompare(b, "zh")));
    expect(named[0].name).toBe("三体.epub");
  });
});

describe("电脑阅读进度和格式", () => {
  it("沿用手机的进度文字，0.995 起算已读完", () => {
    expect(progressLabel(undefined)).toBe("未读");
    expect(progressLabel(0)).toBe("未读");
    expect(progressLabel(0.234)).toBe("读到 23%");
    expect(progressLabel(0.994)).toBe("读到 99%");
    expect(progressLabel(0.995)).toBe("已读完");
  });

  it("只认五种书", () => {
    expect(bookExt("A.EPUB")).toBe("epub");
    expect(bookExt("笔记.md")).toBeNull();
    expect(splitImportNames(["a.epub", "b.png", "c.PDF"])).toEqual({ ok: ["a.epub", "c.PDF"], bad: ["b.png"] });
    expect(unsupportedMessage(["b.png"])).toContain("不支持");
  });

  it("另存为加在扩展名前面", () => {
    expect(altName("三体.epub")).toBe("三体 (2).epub");
    expect(altName("三体 (2).epub", 3)).toBe("三体 (2) (3).epub");
  });

  it("页边距按左右留白像素排，加号让留白变宽；旧档位仍落到原来的版心", () => {
    expect(readingColumn(64)).toEqual({ maxInline: "704px", vertMargin: "72px" });
    expect(readingColumn(8)).toEqual({ maxInline: "896px", vertMargin: "44px" });
    expect(readingColumn(104)).toEqual({ maxInline: "512px", vertMargin: "108px" });
    expect(readingColumn(8, 21)).toEqual({ maxInline: "1176px", vertMargin: "44px" });
    expect(readingColumn(64, 21, 2000)).toEqual({ maxInline: "924px", vertMargin: "72px" });
    expect(readingColumn(104, 21, 500)).toEqual({ maxInline: "292px", vertMargin: "108px" });
    expect(readingColumn(36)).toEqual({ maxInline: "800px", vertMargin: "58px" });
    expect(Number.parseInt(readingColumn(68).maxInline, 10)).toBeLessThan(Number.parseInt(readingColumn(64).maxInline, 10));
    expect(normalizeDeskMargin("标准")).toBe(64);
    expect(normalizeDeskMargin("窄")).toBe(8);
    expect(normalizeDeskMargin("宽")).toBe(104);
    expect(normalizeDeskMargin(50)).toBe(52);
    expect(normalizeDeskMargin(null)).toBe(64);
    expect(migrateDeskMargin(9)).toBe(64);
    expect(migrateDeskMargin(2)).toBe(8);
    expect(migrateDeskMargin(18)).toBe(104);
    expect(migrateDeskMargin(12)).toBe(64);
    expect(migrateDeskMargin("12")).toBe(64);
    expect(migrateDeskMargin("nope")).toBe(64);
    expect(migrateDeskMargin(44)).toBe(64);
    expect(migrateDeskMargin(56)).toBe(8);
    expect(migrateDeskMargin(32)).toBe(104);
    expect(migrateDeskMargin(50)).toBe(36);
    expect(normalizeDeskLeading("紧凑")).toBe(1.45);
    expect(normalizeDeskLeading("标准")).toBe(1.8);
    expect(normalizeDeskLeading("宽松")).toBe(2.4);
    expect(normalizeDeskLeading(1.35)).toBe(1.35);
    expect(normalizeDeskLeading(1.3 + 0.05)).toBe(1.35);
    expect(normalizeDeskLeading(1.85 + 0.05)).toBe(1.9);
    expect(normalizeDeskLeading(2.65 + 0.05)).toBe(2.7);
    expect(migrateDeskLeading(1.35)).toBe(1.45);
    expect(migrateDeskLeading("1.35")).toBe(1.45);
    expect(migrateDeskLeading(1.9)).toBe(1.8);
    expect(migrateDeskLeading(2.7)).toBe(2.4);
    expect(migrateDeskLeading("2.7")).toBe(2.4);
    expect(normalizeDeskLeading(1.45)).toBe(1.45);
    expect(normalizeDeskLeading(1.8)).toBe(1.8);
    expect(normalizeDeskLeading(2.4)).toBe(2.4);
    expect(normalizeDeskLeading(2)).toBe(2);
    expect(normalizeDeskLeading("abc")).toBe(1.8);
    expect(normalizeDeskLeading(null)).toBe(1.8);
  });

  it("可重排的书默认左右翻页，记过的选择仍有效，固定版式没有翻页方式", () => {
    expect(flowOf(undefined, false)).toBe("page");
    expect(flowOf("page", false)).toBe("page");
    expect(flowOf("scroll", false)).toBe("scroll");
    expect(flowOf("scroll", true)).toBe("page");
  });
});

describe("没有 WebDAV 时的原因", () => {
  const ok = { vault: "D:/notes", mode: "webdav", url: "https://dav", username: "me", hasPassword: true };

  it("配齐了就可以上传下载", () => {
    expect(cloudBlockReason(ok)).toBeNull();
  });

  it("缺笔记库、不是 WebDAV、没填账号或没密码时写明原因", () => {
    expect(cloudBlockReason({ ...ok, vault: null })).toContain("笔记库");
    expect(cloudBlockReason({ ...ok, mode: "git" })).toContain("WebDAV");
    expect(cloudBlockReason({ ...ok, url: "" })).toContain("没填完整");
    expect(cloudBlockReason({ ...ok, hasPassword: false })).toContain("密码");
  });
});

describe("书页按键", () => {
  it("上下滚动时方向键移动一小段，空格和翻页键移动约一屏", () => {
    expect(bookKeyAction({ key: "ArrowDown", mode: "scroll", fixed: false, selecting: false })).toEqual({ kind: "scroll", x: 0, y: 48 });
    expect(bookKeyAction({ key: " ", mode: "scroll", fixed: false, selecting: false })).toEqual({ kind: "scroll", x: 0, y: "screen" });
    expect(bookKeyAction({ key: "PageUp", mode: "scroll", fixed: false, selecting: false })).toEqual({ kind: "scroll", x: 0, y: "-screen" });
  });

  it("左右翻页和固定版式一次翻一页", () => {
    expect(bookKeyAction({ key: "ArrowRight", mode: "page", fixed: false, selecting: false })).toEqual({ kind: "page", dir: 1 });
    expect(bookKeyAction({ key: "PageUp", mode: "scroll", fixed: true, selecting: false })).toEqual({ kind: "page", dir: -1 });
  });

  it("正在选字时不翻页", () => {
    expect(bookKeyAction({ key: " ", mode: "page", fixed: false, selecting: true })).toBeNull();
    expect(bookKeyAction({ key: "ArrowDown", mode: "scroll", fixed: false, selecting: true })).toBeNull();
    expect(bookKeyAction({ key: "Home", mode: "page", fixed: false, selecting: true })).toBeNull();
    expect(bookKeyAction({ key: "PageDown", mode: "page", fixed: false, selecting: true, ctrl: true })).toBeNull();
  });

  it("Ctrl+PageUp / PageDown 换章，Home / End 到书的首尾", () => {
    expect(bookKeyAction({ key: "PageUp", mode: "scroll", fixed: false, selecting: false, ctrl: true })).toEqual({ kind: "section", dir: -1 });
    expect(bookKeyAction({ key: "PageDown", mode: "page", fixed: true, selecting: false, meta: true })).toEqual({ kind: "section", dir: 1 });
    expect(bookKeyAction({ key: "Home", mode: "scroll", fixed: false, selecting: false })).toEqual({ kind: "book", edge: "start" });
    expect(bookKeyAction({ key: "End", mode: "page", fixed: false, selecting: false })).toEqual({ kind: "book", edge: "end" });
    expect(bookKeyAction({ key: "Home", mode: "page", fixed: false, selecting: false, alt: true })).toBeNull();
    expect(bookKeyAction({ key: "f", mode: "page", fixed: false, selecting: false, ctrl: true })).toBeNull();
  });

  it("放大后的 PDF 按住空格才平移，未放大、非 PDF、输入和面板里不抢空格", () => {
    const ready = { pdf: true, zoomed: true, typing: false, findFocused: false, settingsFocused: false, selecting: false };
    expect(readerZoomed(null, 1)).toBe(false);
    expect(readerZoomed("fit-page", 1)).toBe(false);
    expect(readerZoomed("1.02", 1)).toBe(false);
    expect(readerZoomed("1.03", 1)).toBe(true);
    expect(pdfGrabEligible(ready)).toBe(true);
    expect(pdfGrabEligible({ ...ready, zoomed: false })).toBe(false);
    expect(pdfGrabEligible({ ...ready, pdf: false })).toBe(false);
    expect(pdfGrabEligible({ ...ready, typing: true })).toBe(false);
    expect(pdfGrabEligible({ ...ready, findFocused: true })).toBe(false);
    expect(pdfGrabEligible({ ...ready, settingsFocused: true })).toBe(false);
    expect(pdfGrabEligible({ ...ready, selecting: true })).toBe(false);
    expect(pdfGrabAction({ eligible: false, phase: "down", armed: false, dragged: false, pointerDown: false, blocked: false })).toBe("ignore");
    expect(pdfGrabAction({ eligible: true, phase: "down", armed: false, dragged: false, pointerDown: false, blocked: false })).toBe("arm");
    expect(pdfGrabAction({ eligible: true, phase: "repeat", armed: true, dragged: false, pointerDown: false, blocked: false })).toBe("arm");
    expect(pdfGrabAction({ eligible: true, phase: "up", armed: true, dragged: false, pointerDown: false, blocked: false })).toBe("page");
    expect(pdfGrabAction({ eligible: true, phase: "up", armed: true, dragged: true, pointerDown: false, blocked: false })).toBe("disarm");
    expect(pdfGrabAction({ eligible: true, phase: "up", armed: true, dragged: false, pointerDown: true, blocked: false })).toBe("disarm");
    expect(pdfGrabAction({ eligible: true, phase: "up", armed: true, dragged: false, pointerDown: false, blocked: true })).toBe("disarm");
    expect(bookKeyAction({ key: " ", mode: "page", fixed: true, selecting: false })).toEqual({ kind: "page", dir: 1 });
  });

  it("手型拖动把指针位移交给已有的平移，没移动则不动", () => {
    expect(pdfGrabNudge(12, -4)).toEqual([12, -4]);
    expect(pdfGrabNudge(0, 0)).toBeNull();
  });

  it("只有 PDF 在书页两侧放上一页和下一页，首尾页禁用对应方向", () => {
    expect(pdfSideButtons({ pdf: false, atStart: false, atEnd: false })).toEqual({ show: false, prevDisabled: true, nextDisabled: true });
    expect(pdfSideButtons({ pdf: true, atStart: false, atEnd: false })).toEqual({ show: true, prevDisabled: false, nextDisabled: false });
    expect(pdfSideButtons({ pdf: true, atStart: true, atEnd: false })).toEqual({ show: true, prevDisabled: true, nextDisabled: false });
    expect(pdfSideButtons({ pdf: true, atStart: false, atEnd: true })).toEqual({ show: true, prevDisabled: false, nextDisabled: true });
  });

  it("再点目录就关闭；状态栏不放翻页；左右翻页和 PDF 才显示两侧按钮", () => {
    expect(nextTocOpen(false)).toBe(true);
    expect(nextTocOpen(true)).toBe(false);
    expect(tocOpenAfterPointer(true, false)).toBe(false);
    expect(tocOpenAfterPointer(true, true)).toBe(true);
    expect(tocOpenAfterPointer(false, false)).toBe(false);
    expect(statusShowsTurnButtons()).toBe(false);
    expect(pdfSideButtons({ pdf: false, mode: "page", atStart: false, atEnd: true })).toEqual({ show: true, prevDisabled: false, nextDisabled: true });
    expect(pdfSideButtons({ pdf: false, mode: "scroll", atStart: false, atEnd: false }).show).toBe(false);
    expect(pdfSideButtons({ pdf: true, mode: "scroll", atStart: true, atEnd: false })).toEqual({ show: true, prevDisabled: true, nextDisabled: false });
  });

  it("书页 iframe 里的选区也算正在选字", () => {
    expect(textSelected([{ collapsed: true, text: "" }, { collapsed: false, text: "正文" }])).toBe(true);
    expect(textSelected([{ collapsed: true, text: "" }])).toBe(false);
    expect(textSelected([{ collapsed: false, text: "" }])).toBe(false);
  });
});

describe("打开书时的进度时间", () => {
  it("初始 relocate 不写盘，用户翻动后才记时间，连着翻页合成一次短防抖", () => {
    expect(progressWriteMs(false, 9_000)).toBeNull();
    expect(progressWriteMs(true, 9_000)).toBe(9_000);
    expect(PROGRESS_SAVE_MS).toBeGreaterThanOrEqual(200);
    expect(PROGRESS_SAVE_MS).toBeLessThanOrEqual(800);
  });
});

describe("书架开关记住进来时的标签和侧栏", () => {
  it("离开时恢复记下的那一对，即使现在已经换了标签或侧栏", () => {
    const saved = { tabKey: "d:笔记.md", sidebar: true };
    expect(restoreShelf(saved, () => true)).toEqual(saved);
    expect(restoreShelf(saved, () => false)).toEqual({ tabKey: null, sidebar: true });
  });

  it("阅读页的书架图标回到书架，书架页再点一次才回到笔记", () => {
    expect(shelfIconAction("reading")).toBe("reading-to-shelf");
    expect(shelfIconAction("shelf")).toBe("leave-shelf");
    expect(shelfIconAction("notes")).toBe("enter-shelf");
  });
});

describe("云端目录和上传删除提示", () => {
  it("拒绝 .、.. 和空段，空目录用默认", () => {
    expect(booksDirError("")).toBeNull();
    expect(booksDirError("  spark-books  ")).toBeNull();
    expect(booksDirError("../笔记")).toContain(".");
    expect(booksDirError("a//b")).toContain("空段");
    expect(booksDirError("a/..")).toContain(".");
    expect(booksDirError(String.raw`a\..\笔记`)).toContain(".");
  });

  it("书还在时不吞掉已取消和书架上没有这本书", () => {
    expect(quietUploadFailure("上传已取消", true)).toBe(false);
    expect(quietUploadFailure("书架上没有这本书", true)).toBe(false);
    expect(quietUploadFailure("上传已取消", false)).toBe(true);
    expect(quietUploadFailure("书架上没有这本书", false)).toBe(true);
    expect(quietUploadFailure("下载失败：HTTP 401", false)).toBe(false);
  });

  it("打开书架时不把上一次的本机删除提示再算成这一次", () => {
    expect(isStaleDeleteNotice("已删除《社会性动物 (z-library.sk).epub》")).toBe(true);
    expect(isStaleDeleteNotice("已删除《")).toBe(true);
    expect(isStaleDeleteNotice("已从云端删除《社会性动物》")).toBe(false);
    expect(isStaleDeleteNotice("已从这台电脑移除《社会性动物》")).toBe(false);
    expect(isStaleDeleteNotice("删除失败：书架上没有这本书")).toBe(false);
    expect(isStaleDeleteNotice(null)).toBe(false);
    expect(isStaleDeleteNotice("")).toBe(false);
  });

  it("云端已删、本机还在时不说成整次删除都没发生", () => {
    const msg = "云端已删除，这台电脑上的副本还在：删除书籍失败";
    expect(cloudDeleteNotice(msg)).toBe(msg);
    expect(cloudDeleteNotice("网络超时")).toBe("删除失败：网络超时");
  });
});

describe("云端封面", () => {
  const name = "社会性动物（第12版）.mobi";

  it("有封面地址时显示图片，不用底色", () => {
    expect(cloudCoverFace(name, "https://books.example/cover.jpg")).toEqual({
      src: "https://books.example/cover.jpg",
      style: null,
    });
    expect(cloudCoverFace(name, "  asset://local/cover.jpg  ")).toEqual({
      src: "asset://local/cover.jpg",
      style: null,
    });
  });

  it("缺字段、空字符串、空白或加载失败时，和本机书架同一套按书名固定底色", () => {
    const style = shelfCoverStyle(name);
    expect(style).toEqual({ background: coverColor(name).bg, color: coverColor(name).fg });
    for (const url of [undefined, null, "", "   "]) {
      expect(cloudCoverFace(name, url)).toEqual({ src: "", style });
    }
    expect(cloudCoverFace(name, "asset://local/cover.jpg", true)).toEqual({ src: "", style });
  });

  it("同一本书颜色稳定，不同书名沿用本机色板", () => {
    const once = cloudCoverFace("二号首长.epub", null);
    const twice = cloudCoverFace("二号首长.epub", "");
    expect(once).toEqual(twice);
    expect(once.style).toEqual(shelfCoverStyle("二号首长.epub"));
    expect(once.style?.background).not.toBe(shelfCoverStyle("斗破苍穹.txt").background);
  });
});

describe("PDF 查找定位", () => {
  it("按节号数这是第几次命中，并在正文里找到对应偏移", () => {
    expect(cfiSection("epubcfi(/6/2!/2)")).toBe(0);
    expect(cfiSection("epubcfi(/6/4!/4)")).toBe(1);
    const cfis = ["epubcfi(/6/2!/2)", "epubcfi(/6/2!/4)", "epubcfi(/6/4!/2)"];
    expect(hitOccurrence(cfis, 0)).toBe(0);
    expect(hitOccurrence(cfis, 1)).toBe(1);
    expect(hitOccurrence(cfis, 2)).toBe(0);
    expect(matchOffset("甲乙甲乙", "甲乙", 1)).toEqual({ start: 2, end: 4 });
    expect(matchOffset("Hello", "hello", 0)).toEqual({ start: 0, end: 5 });
    expect(matchOffset("甲", "乙", 0)).toBeNull();
  });
});

describe("打开前不整本探测", () => {
  it("PDF 直接当固定版式，TXT 不是，其余等阅读页里那一次解析", () => {
    expect(preOpenFixed("书.PDF")).toBe(true);
    expect(preOpenFixed("笔记.txt")).toBe(false);
    expect(preOpenFixed("小说.epub")).toBeNull();
    expect(preOpenFixed("旧版.mobi")).toBeNull();
    expect(preOpenFixed("旧版.azw3")).toBeNull();
  });
});

describe("目录百分比和章内位置", () => {
  it("用这一章所在节的起始比例，对不上就不显示", () => {
    expect(tocItemPercent(0, [0, 0.5, 1])).toBe(0);
    expect(tocItemPercent(1, [0, 0.234, 1])).toBe(23);
    expect(tocItemPercent(3, [0, 0.5])).toBeNull();
    expect(tocItemPercent(null, [0])).toBeNull();
  });

  it("有页写本章页码，滚动写章内百分比", () => {
    expect(chapterPlace({ paged: true, page: 2, pages: 8 })).toBe("本章 2/8");
    expect(chapterPlace({ paged: true, page: 9, pages: 8 })).toBe("本章 8/8");
    expect(chapterPlace({ paged: false, within: 0.2 })).toBe("本章 20%");
    expect(chapterPlace({ paged: true, page: null, pages: 3 })).toBe("");
    expect(chapterPlace({ paged: false, within: null })).toBe("");
  });

  it("固定版式按目录切出本章的页", () => {
    expect(chapterSpan(4, [0, 3, 8], 10)).toEqual({ page: 2, pages: 5 });
    expect(chapterSpan(9, [0, 3], 10)).toEqual({ page: 7, pages: 7 });
    expect(chapterSpan(1, [3], 10)).toBeNull();
    expect(chapterSpan(0, [], 10)).toBeNull();
  });
});

describe("换书时的进度上传", () => {
  it("没配 WebDAV 就不排队，配了就按书串行", () => {
    expect(progressHandoff(false)).toBe("skip");
    expect(progressHandoff(true)).toBe("queue");
  });
});

describe("目录打开时定位当前章节", () => {
  const toc = [
    { id: 0, href: "v1.xhtml", index: 0 },
    { id: 1, href: "v1.xhtml", index: 0 },
    { id: 2, href: "ch02.xhtml", index: 1 },
    { id: 3, href: "ch19.xhtml", index: 18 },
  ];

  it("卷标题与首章共用同一个 href 时，按 id 落到正在读的那一章", () => {
    expect(activeTocIndex(toc, { id: 1, href: "v1.xhtml", section: 0 })).toBe(1);
    expect(activeTocIndex(toc, { id: 0, href: "v1.xhtml", section: 0 })).toBe(0);
    expect(activeTocIndex(toc, { id: null, href: "ch19.xhtml", section: 18 })).toBe(3);
  });

  it("没有 tocItem 时按当前节号取最近的一章，书前扉页返回 -1", () => {
    const paged = [
      { id: 0, href: "p3", index: 3 },
      { id: 1, href: "p8", index: 8 },
    ];
    expect(activeTocIndex(paged, { section: 1 })).toBe(-1);
    expect(activeTocIndex(paged, { section: 5 })).toBe(0);
    expect(activeTocIndex(paged, { section: 9 })).toBe(1);
  });

  it("打开目录时把当前项滚到面板正中，并夹在可滚动范围内", () => {
    expect(centerScrollTop({
      scrollTop: 0,
      clientHeight: 700,
      scrollHeight: 2800,
      containerTop: 68,
      itemTop: 68 + 1744,
      itemHeight: 28,
    })).toBe(1408);
    expect(centerScrollTop({
      scrollTop: 0,
      clientHeight: 700,
      scrollHeight: 2800,
      containerTop: 68,
      itemTop: 68 + 10,
      itemHeight: 28,
    })).toBe(0);
    expect(centerScrollTop({
      scrollTop: 500,
      clientHeight: 700,
      scrollHeight: 2000,
      containerTop: 50,
      itemTop: 50 + 1480,
      itemHeight: 28,
    })).toBe(1300);
  });

  it("scrollItemToCenter 在真实高度下直接写 scrollTop，无布局高度时退回 scrollIntoView", () => {
    const container = {
      scrollTop: 0,
      clientHeight: 400,
      scrollHeight: 1600,
      getBoundingClientRect: () => ({ top: 40 }) as DOMRect,
    } as unknown as HTMLElement;
    const item = {
      getBoundingClientRect: () => ({ top: 840, height: 28 }) as DOMRect,
    } as unknown as HTMLElement;
    scrollItemToCenter(container, item);
    expect(container.scrollTop).toBe(614);

    let called = false;
    const zeroContainer = { clientHeight: 0 } as unknown as HTMLElement;
    const fallbackItem = {
      scrollIntoView: () => { called = true; },
    } as unknown as HTMLElement;
    scrollItemToCenter(zeroContainer, fallbackItem);
    expect(called).toBe(true);
  });
});
