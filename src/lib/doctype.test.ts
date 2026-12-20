import { describe, expect, it } from "vitest";
import { docKind, docName, fileIcon, fileNameClass, isHtmlPath, previewParts, openIcon, imageDisplayName, imageParts, incomingImageName, isDiagram, isImagePath, splitDoc } from "./doctype";

describe("doctype", () => {
  it("按扩展名识别三种文件，不区分大小写", () => {
    expect(splitDoc("工作/周报.md")).toEqual({ stem: "工作/周报", kind: "note" });
    expect(docKind("a.MD")).toBe("note");
    expect(docKind("工作/上线流程.flow.mmd")).toBe("flow");
    expect(docKind("路线.Mind.MMD")).toBe("mind");
    expect(docKind("x.mind.md")).toBe("note");
    expect(docKind("x.mmd")).toBeNull();
    expect(docKind("d/.flow.mmd")).toBeNull();
    expect(isDiagram("a.flow.mmd")).toBe(true);
    expect(isDiagram("a.md")).toBe(false);
  });

  it("显示名称去掉整个扩展名", () => {
    expect(docName("工作/上线流程.flow.mmd")).toBe("上线流程");
    expect(docName("读书 导图.mind.mmd")).toBe("读书 导图");
    expect(docName("周报.md")).toBe("周报");
    expect(docName("d/img.png")).toBe("img.png");
  });

  it("HTML 保留扩展名并使用独立预览，不进入图片或文档识别", () => {
    expect(isHtmlPath("工作/页面.HtML")).toBe(true);
    expect(isHtmlPath("a.htm")).toBe(true);
    expect(isHtmlPath("a.html.md")).toBe(false);
    expect(isHtmlPath("工作/.html")).toBe(false);
    expect(docKind("a.html")).toBeNull();
    expect(isImagePath("a.html")).toBe(false);
    expect(docName("工作/页面.html")).toBe("页面.html");
    expect(previewParts("工作/页面.HtML")).toEqual({ stem: "页面", ext: ".HtML" });
    expect(fileIcon("工作/页面.htm")).toBe(openIcon("html"));
    expect(fileIcon("工作/图.SVG")).toBe(openIcon("image"));
  });

  it("图片保留扩展名，不是笔记或图", () => {
    expect(isImagePath("工作/评分.PNG")).toBe(true);
    expect(isImagePath("a.jpeg")).toBe(true);
    expect(isImagePath("a.jpg")).toBe(true);
    expect(isImagePath("图.webp")).toBe(true);
    expect(isImagePath("c.svg")).toBe(true);
    expect(isImagePath("图.bmp")).toBe(false);
    expect(isImagePath("评分.png.md")).toBe(false);
    expect(isImagePath(".png")).toBe(false);
    expect(imageDisplayName("工作/评分.png")).toBe("评分.png");
    expect(imageDisplayName("Photo.JPEG")).toBe("Photo.JPEG");
    expect(imageParts("评分.PNG")).toEqual({ stem: "评分", ext: ".PNG" });
    expect(incomingImageName({ name: "评分.jpg", type: "" })).toBe("评分.jpg");
    expect(incomingImageName({ name: "image.png", type: "image/png" })).toBe("image.png");
    expect(incomingImageName({ name: "", type: "image/png" })).toBe("image.png");
    expect(incomingImageName({ name: "", type: "" })).toBe("image.png");
    expect(incomingImageName({ name: "image.JPEG", type: "" })).toBe("image.JPEG");
    expect(incomingImageName({ name: "说明.txt", type: "text/plain" })).toBeNull();
    expect(incomingImageName({ name: "图.bmp", type: "image/bmp" })).toBeNull();
    expect(fileIcon("评分.png")).toBe("image");
    expect(fileIcon("周报.md")).toBe("file");
  });

  it("文件名按类型上色，笔记保持正文色", () => {
    expect(fileNameClass("周报.md")).toBe("name-note");
    expect(fileNameClass("readme.txt")).toBeUndefined();
    expect(fileNameClass("路线.Mind.MMD")).toBe("name-mind");
    expect(fileNameClass("上线.flow.mmd")).toBe("name-flow");
    expect(fileNameClass("评分.PNG")).toBe("name-image");
    expect(fileNameClass("a.jpeg")).toBe("name-image");
    expect(fileNameClass("a.jpg")).toBe("name-image");
    expect(fileNameClass("a.gif")).toBe("name-image");
    expect(fileNameClass("a.webp")).toBe("name-image");
    expect(fileNameClass("a.svg")).toBe("name-svg");
    expect(fileNameClass("图/封面.SvG")).toBe("name-svg");
    expect(fileNameClass("学习/示例.HTML")).toBe("name-html");
    expect(fileNameClass("示例.htm")).toBe("name-html");
    expect(fileNameClass("示例.html.md")).toBe("name-note");
    expect(fileNameClass("封面.svg.png")).toBe("name-image");
    expect(fileNameClass("工作/周报.book")).toBeUndefined();
    expect(fileNameClass("工作/周报.book", true)).toBe("name-book");
    expect(fileNameClass("工作/周报.book/表 1.md")).toBe("name-note");
    expect(fileNameClass("工作/周报.book/图.mind.mmd")).toBe("name-mind");
  });
});
