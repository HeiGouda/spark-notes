// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { READER_THEMES, applyDeskLineHeight, isReaderFont, readerCss, tocDepth, useHorizontalBookClass } from "./style";

describe("电子书排版样式", () => {
  const base = { palette: READER_THEMES["夜读"], size: 20, leading: "宽松" as const, font: "宋体" as const };

  it("行距、字体压过书自带的样式，底色写在 html 和 body 上", () => {
    const css = readerCss(base);
    expect(css).toContain("html, body { background: #1e3028 !important; color: #e2ede7 !important; }");
    expect(css).toContain("font-size: 20px !important");
    expect(css).toContain("h1 { font-size: 1.5em !important; }");
    expect(css).toMatch(/p, div[^{]*\{ line-height: 2\.2 !important/);
    expect(css).toContain("\"Spark Serif\"");
  });

  it("正文两端对齐，左右留白一样宽；不压过书里用 class 写的对齐", () => {
    expect(readerCss(base)).toContain("p, li, blockquote, dd { text-align: justify; }");
  });

  it("书页只许单指拖动，不许双指缩放", () => {
    expect(readerCss(base)).toContain("html { touch-action: pan-x pan-y !important; }");
  });

  it("电脑端可重排的书强制横排，手机端不改书写方向", () => {
    const desk = readerCss({ ...base, horizontal: true });
    expect(desk).toContain("writing-mode: horizontal-tb !important");
    expect(desk).toContain(".spark-horizontal, .spark-horizontal body { direction: ltr !important; }");
    expect(desk).toContain(".vrtl [class*='indent'] { text-indent: 0 !important; padding-top: 0 !important; }");
    expect(readerCss(base)).not.toContain("writing-mode");
  });

  it("电脑端行距按数字排，加减能停在原先会回弹的三个数上", () => {
    expect(readerCss({ ...base, leading: 1.6, desk: true })).toContain("line-height: 1.6 !important");
    expect(readerCss({ ...base, leading: 1.9, desk: true })).toContain("line-height: 1.9 !important");
    expect(readerCss({ ...base, leading: 1.35, desk: true })).toContain("line-height: 1.35 !important");
    expect(readerCss({ ...base, leading: 2.7, desk: true })).toContain("line-height: 2.7 !important");
    expect(readerCss({ ...base, leading: 9, desk: true })).toContain("line-height: 2.8 !important");
  });

  it("竖排书根上的 vrtl 换成横排类，横排书不动", () => {
    document.body.innerHTML = "<div></div>";
    const doc = document.implementation.createHTMLDocument("书");
    doc.documentElement.className = "vrtl";
    doc.documentElement.setAttribute("dir", "rtl");
    doc.body.className = "p-text";
    useHorizontalBookClass(doc);
    expect(doc.documentElement.classList.contains("vrtl")).toBe(false);
    expect(doc.documentElement.classList.contains("hltr")).toBe(true);
    expect(doc.documentElement.classList.contains("spark-horizontal")).toBe(true);
    expect(doc.documentElement.getAttribute("dir")).toBe("ltr");

    const horizontal = document.implementation.createHTMLDocument("横");
    horizontal.documentElement.setAttribute("dir", "rtl");
    useHorizontalBookClass(horizontal);
    expect(horizontal.documentElement.classList.contains("spark-horizontal")).toBe(false);
    expect(horizontal.documentElement.getAttribute("dir")).toBe("rtl");
  });

  it("电脑端行距用自己的三档，手机端仍是 1.5 / 1.8 / 2.2", () => {
    expect(readerCss({ ...base, leading: "紧凑", desk: true })).toContain("line-height: 1.45 !important");
    expect(readerCss({ ...base, leading: "标准", desk: true })).toContain("line-height: 1.8 !important");
    expect(readerCss({ ...base, leading: "宽松", desk: true })).toContain("line-height: 2.4 !important");
    expect(readerCss({ ...base, leading: "紧凑" })).toContain("line-height: 1.5 !important");
    expect(readerCss({ ...base, leading: "宽松" })).toMatch(/line-height: 2\.2 !important/);
    expect(readerCss({ ...base, leading: "宽松" })).not.toContain("line-height: 2.4");
  });

  it("行内 important 压过书里带类名的行距，纯图片容器不动", () => {
    const doc = document.implementation.createHTMLDocument("书");
    doc.head.append(Object.assign(doc.createElement("style"), { textContent: ".a.b { line-height: 1.1 !important; }" }));
    doc.body.innerHTML = `<p class="a b" style="line-height: 1.1">正文</p><div class="fig"><img alt=""></div>`;
    applyDeskLineHeight(doc, "宽松");
    const p = doc.querySelector("p");
    expect(p?.style.getPropertyPriority("line-height")).toBe("important");
    expect(p?.style.lineHeight).toBe("2.4");
    expect(doc.body.style.getPropertyPriority("line-height")).toBe("important");
    expect(doc.querySelector(".fig")?.getAttribute("style")).toBeNull();
    applyDeskLineHeight(doc, "1.35");
    expect(p?.style.lineHeight).toBe("1.35");
    applyDeskLineHeight(doc, "1.6");
    expect(p?.style.lineHeight).toBe("1.6");
  });

  it("选了宋体、楷体时带上打包字体的 @font-face", () => {
    const files = { serif: "http://x/serif.woff2", kai: "http://x/kai.woff2" };
    const kai = readerCss({ ...base, font: "楷体", files });
    expect(kai).toContain('@font-face { font-family: "Spark Kai"; src: url("http://x/kai.woff2")');
    expect(kai).toContain('font-family: "Spark Kai"');
    expect(readerCss({ ...base, font: "书籍自带", files })).not.toContain("@font-face");
  });

  it("书籍自带字体时不改字体", () => {
    expect(readerCss({ ...base, font: "书籍自带" })).not.toContain("font-family");
  });

  it("夜读和纯黑是深色主题", () => {
    expect(READER_THEMES["夜读"].dark).toBe(true);
    expect(READER_THEMES["纯黑"].dark).toBe(true);
    expect(READER_THEMES["纸张"].dark).toBe(false);
  });

  it("只认书籍自带、宋体、楷体三种字体（旧设置里的黑体不再用）", () => {
    expect(["书籍自带", "宋体", "楷体", "黑体", 1].map(isReaderFont)).toEqual([true, true, true, false, false]);
  });

  it("目录最多缩进两级", () => {
    expect([0, 1, 2, 5, -1].map(tocDepth)).toEqual([0, 1, 2, 2, 0]);
  });
});
