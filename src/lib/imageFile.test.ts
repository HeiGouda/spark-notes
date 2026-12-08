// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { clampImageZoom, fitImageScale, imageCanvas, imageGrabKey, imageLivePaint, imagePlaceDir, imageSpaceReserved, IMAGE_ZOOM_MAX, IMAGE_ZOOM_MIN, pannedImageLayout, zoomedImageLayout } from "./imageFile";

const folder = (path: string) => ({ path, isDir: true, book: false });
const file = (path: string) => ({ path, isDir: false, book: false });
const book = (path: string) => ({ path, isDir: true, book: true });

describe("图片放进哪个文件夹", () => {
  it("与新建笔记相同：文件夹、文件所在文件夹、当前文件、根目录", () => {
    expect(imagePlaceDir(folder("工作"), null)).toBe("工作");
    expect(imagePlaceDir(file("工作/周报.md"), null)).toBe("工作");
    expect(imagePlaceDir(file("工作/评分.png"), "别处/a.md")).toBe("工作");
    expect(imagePlaceDir(book("工作/周报.book"), null)).toBe("工作");
    expect(imagePlaceDir(null, "个人/日记.md")).toBe("个人");
    expect(imagePlaceDir(null, null)).toBe("");
    expect(imagePlaceDir(null, "周报.md")).toBe("");
  });

  it("拖到文件夹或文件上；表格簿不接收", () => {
    expect(imagePlaceDir(folder("别的"), "周报.md", folder("工作"))).toBe("工作");
    expect(imagePlaceDir(null, null, file("工作/评分.png"))).toBe("工作");
    expect(imagePlaceDir(null, null, file("周报.md"))).toBe("");
    expect(imagePlaceDir(folder("工作"), null, book("工作/周报.book"))).toBeNull();
  });
});

describe("图片缩放范围", () => {
  it("夹在原始大小的 10% 到 800%", () => {
    expect(IMAGE_ZOOM_MIN).toBe(0.1);
    expect(IMAGE_ZOOM_MAX).toBe(8);
    expect(clampImageZoom(0.02)).toBe(0.1);
    expect(clampImageZoom(1)).toBe(1);
    expect(clampImageZoom(9)).toBe(8);
    expect(clampImageZoom(Number.NaN)).toBe(1);
  });

  it("先看全，小图不超过原始像素", () => {
    expect(fitImageScale(1000, 800, 100, 50)).toBe(1);
    const fit = fitImageScale(1000, 800, 2000, 1000);
    expect(fit).toBeCloseTo(952 / 2000);
    expect(fit).toBeLessThan(1);
  });

  it("放大后仍在范围内；图还放得下时回到正中", () => {
    const next = zoomedImageLayout(400, 300, 100, 100, 1, 0, 0, 200, 150, 2);
    expect(next.scale).toBe(2);
    expect(next.scrollLeft).toBe(0);
    expect(next.scrollTop).toBe(0);
    const zoomed = zoomedImageLayout(200, 200, 100, 100, 2, 0, 0, 74, 100, 4);
    expect(zoomed.scale).toBe(4);
    expect(zoomed.scale).toBeGreaterThanOrEqual(IMAGE_ZOOM_MIN);
    expect(zoomed.scale).toBeLessThanOrEqual(IMAGE_ZOOM_MAX);
    expect(zoomed.scrollLeft).toBeGreaterThan(0);
  });

  it("特别大的图为了看全可以小于 10%，滚轮再放大仍从 10% 起", () => {
    const fit = fitImageScale(400, 300, 8000, 8000);
    expect(fit).toBeLessThan(IMAGE_ZOOM_MIN);
    expect(fit).toBeGreaterThanOrEqual(0.01);
    const next = zoomedImageLayout(400, 300, 8000, 8000, fit, 0, 0, 200, 150, fit * 1.1);
    expect(next.scale).toBe(IMAGE_ZOOM_MIN);
  });
});

describe("图片空格拖动", () => {
  it("放得下时拖动中跟着指针，松开回到正中", () => {
    const drag = pannedImageLayout(400, 300, 100, 100, 1, 0, 0, 40, -25, false);
    expect(drag).toEqual({ scrollLeft: 0, scrollTop: 0, shiftX: 40, shiftY: -25 });
    const released = pannedImageLayout(400, 300, 100, 100, 1, 0, 0, 40, -25, true);
    expect(released).toEqual({ scrollLeft: 0, scrollTop: 0, shiftX: 0, shiftY: 0 });
  });

  it("放不下时滚动跟着指针走，松开后位置留着，并不超出画布", () => {
    const drag = pannedImageLayout(200, 200, 100, 100, 4, 80, 40, 30, 10, false);
    expect(drag).toEqual({ scrollLeft: 50, scrollTop: 30, shiftX: 0, shiftY: 0 });
    const released = pannedImageLayout(200, 200, 100, 100, 4, 80, 40, 30, 10, true);
    expect(released).toEqual(drag);
    expect(pannedImageLayout(200, 200, 100, 100, 4, 80, 40, 1000, -1000, true)).toEqual({
      scrollLeft: 0,
      scrollTop: 248,
      shiftX: 0,
      shiftY: 0,
    });
  });

  it("只有一边放不下时，放得下的那边松开后仍居中", () => {
    const drag = pannedImageLayout(300, 500, 100, 40, 4, 40, 0, 15, 22, false);
    expect(drag).toEqual({ scrollLeft: 25, scrollTop: 0, shiftX: 0, shiftY: 22 });
    expect(pannedImageLayout(300, 500, 100, 40, 4, 40, 0, 15, 22, true)).toEqual({
      scrollLeft: 25,
      scrollTop: 0,
      shiftX: 0,
      shiftY: 0,
    });
  });

  it("单独按下空格才进入手型，松开结束，不是开关", () => {
    expect(imageGrabKey({ key: " ", phase: "down", pass: false, armed: false })).toBe("arm");
    expect(imageGrabKey({ key: " ", phase: "repeat", pass: false, armed: true })).toBe("keep");
    expect(imageGrabKey({ key: " ", phase: "repeat", pass: false, armed: false })).toBe("ignore");
    expect(imageGrabKey({ key: " ", phase: "up", pass: false, armed: true })).toBe("disarm");
    expect(imageGrabKey({ key: " ", phase: "up", pass: true, armed: true })).toBe("disarm");
    expect(imageGrabKey({ key: " ", phase: "up", pass: false, armed: false })).toBe("ignore");
    expect(imageGrabKey({ key: " ", phase: "down", pass: true, armed: false })).toBe("ignore");
    expect(imageGrabKey({ key: "Spacebar", phase: "down", pass: false, armed: false })).toBe("arm");
    expect(imageGrabKey({ key: "Enter", phase: "down", pass: false, armed: false })).toBe("ignore");
  });

  it("看得见的输入框、文本域、按钮和可编辑文字不抢空格；藏起来的不算", () => {
    document.body.innerHTML = `
      <input id="rename" class="row-rename">
      <textarea id="ta"></textarea>
      <select id="sel"></select>
      <button id="btn"><svg id="ico"></svg></button>
      <div id="edit" contenteditable="plaintext-only"><span id="inner">字</span></div>
      <div id="plain"></div>
      <div id="hide" style="display:none"><div id="hidden-edit" contenteditable="true">藏</div></div>
    `;
    expect(imageSpaceReserved(document.getElementById("rename"))).toBe(true);
    expect(imageSpaceReserved(document.getElementById("ta"))).toBe(true);
    expect(imageSpaceReserved(document.getElementById("sel"))).toBe(true);
    expect(imageSpaceReserved(document.getElementById("btn"))).toBe(true);
    expect(imageSpaceReserved(document.getElementById("ico"))).toBe(true);
    expect(imageSpaceReserved(document.getElementById("edit"))).toBe(true);
    expect(imageSpaceReserved(document.getElementById("inner"))).toBe(true);
    expect(imageSpaceReserved(document.getElementById("plain"))).toBe(false);
    expect(imageSpaceReserved(document.getElementById("hidden-edit"))).toBe(false);
    expect(imageSpaceReserved(null)).toBe(false);
  });
});

describe("图片跟手时只改 transform", () => {
  it("静止时元素仍是原始像素，平移落在画布正中", () => {
    const box = imageCanvas(400, 300, 100, 100, 1);
    expect(imageLivePaint(400, 300, 100, 100, 1, 0, 0, 0, 0, 0, 0)).toEqual({
      width: 100,
      height: 100,
      x: box.left,
      y: box.top,
      k: 1,
    });
  });

  it("放得下时拖动只平移，松开回到正中，尺寸不变", () => {
    const drag = pannedImageLayout(400, 300, 100, 100, 1, 0, 0, 40, -25, false);
    const moving = imageLivePaint(400, 300, 100, 100, 1, drag.scrollLeft, drag.scrollTop, drag.shiftX, drag.shiftY, 0, 0);
    expect(moving).toMatchObject({ width: 100, height: 100, k: 1 });
    expect(moving.x).toBeCloseTo(190);
    expect(moving.y).toBeCloseTo(75);
    const released = pannedImageLayout(400, 300, 100, 100, 1, 0, 0, 40, -25, true);
    const back = imageLivePaint(400, 300, 100, 100, 1, released.scrollLeft, released.scrollTop, released.shiftX, released.shiftY, 0, 0);
    expect(back.x).toBeCloseTo(150);
    expect(back.y).toBeCloseTo(100);
    expect(back.width).toBe(moving.width);
  });

  it("放不下时拖动不改滚动容器，平移仍跟指针，元素保持原始像素", () => {
    const drag = pannedImageLayout(200, 200, 100, 100, 4, 80, 40, 30, 10, false);
    const paint = imageLivePaint(200, 200, 100, 100, 4, drag.scrollLeft, drag.scrollTop, drag.shiftX, drag.shiftY, 80, 40);
    expect(paint).toMatchObject({ width: 100, height: 100, k: 4 });
    expect(paint.x).toBeCloseTo(54);
    expect(paint.y).toBeCloseTo(34);
  });

  it("缩放以指针为中心，画布滚动还停着时用平移补上", () => {
    const next = zoomedImageLayout(200, 200, 100, 100, 2, 0, 0, 74, 100, 4);
    expect(next.scale).toBe(4);
    expect(next.scrollLeft).toBeCloseTo(50);
    expect(next.scrollTop).toBeCloseTo(76);
    const paint = imageLivePaint(200, 200, 100, 100, next.scale, next.scrollLeft, next.scrollTop, 0, 0, 0, 0);
    expect(paint).toMatchObject({ width: 100, height: 100, k: 4 });
    expect(paint.x).toBeCloseTo(-26);
    expect(paint.y).toBeCloseTo(-52);
  });

  it("特别大的图缩进窗口时布局尺寸仍是原始像素", () => {
    const fit = fitImageScale(400, 300, 8000, 8000);
    const paint = imageLivePaint(400, 300, 8000, 8000, fit, 0, 0, 0, 0, 0, 0);
    expect(paint.width).toBe(8000);
    expect(paint.height).toBe(8000);
    expect(paint.k).toBeCloseTo(fit);
    expect(paint.k).toBeLessThan(IMAGE_ZOOM_MIN);
  });
});
