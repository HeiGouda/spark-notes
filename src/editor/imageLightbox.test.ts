// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { clampPan, closeImageLightbox, fittedView, LIGHTBOX_MAX_K, openImageLightbox, openSvgLightbox, wheelZoomFactor, zoomAt, type ZoomLimits } from "./imageLightbox";

const limits: ZoomLimits = { min: 1, max: LIGHTBOX_MAX_K, homeX: 12, homeY: 18 };

afterEach(() => {
  closeImageLightbox();
  document.body.innerHTML = "";
});

describe("滚轮缩放", () => {
  it("以指针为锚，放大后指针下的图上位置不变", () => {
    const view = { x: 10, y: 20, k: 2 };
    const px = 110;
    const py = 80;
    const next = zoomAt(view, px, py, 4, limits);
    expect((px - next.x) / next.k).toBeCloseTo((px - view.x) / view.k);
    expect((py - next.y) / next.k).toBeCloseTo((py - view.y) / view.k);
    expect(next.k).toBe(4);
  });

  it("贴着上限再放大时位置不动，缩到最小时回到适应窗口", () => {
    const stuck = zoomAt({ x: 4, y: 6, k: LIGHTBOX_MAX_K }, 30, 40, 99, limits);
    expect(stuck).toEqual({ x: 4, y: 6, k: LIGHTBOX_MAX_K });
    expect(zoomAt({ x: 40, y: 50, k: 1.4 }, 10, 10, 0.2, limits)).toEqual({ k: 1, x: 12, y: 18 });
  });

  it("单次滚轮有上限，方向决定放大或缩小", () => {
    expect(wheelZoomFactor(-40, 0)).toBeGreaterThan(1);
    expect(wheelZoomFactor(40, 0)).toBeLessThan(1);
    expect(wheelZoomFactor(400, 0)).toBeCloseTo(wheelZoomFactor(80, 0));
    expect(wheelZoomFactor(0, 0)).toBe(1);
  });

  it("平移不会把整张图拖出画面", () => {
    expect(clampPan(-5000, 9000, 800, 600, 400, 300)).toEqual({ x: 48 - 400, y: 600 - 48 });
  });

  it("大图按原始像素排版，初始缩放刚好放进窗口", () => {
    const view = fittedView(1000, 800, 1600, 900);
    const fit = Math.min((1000 - 48) / 1600, (800 - 48) / 900);
    expect(view.width).toBe(1600);
    expect(view.height).toBe(900);
    expect(view.k).toBeCloseTo(fit);
    expect(view.max).toBeCloseTo(fit * LIGHTBOX_MAX_K);
    expect(view.x).toBeCloseTo((1000 - 1600 * fit) / 2);
    expect(view.y).toBeCloseTo((800 - 900 * fit) / 2);
  });
});

describe("灯箱", () => {
  async function frame() {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  }

  it("滚轮改 transform，轻点或 Esc 关闭", async () => {
    openImageLightbox("asset://graph.png", "马克思主义哲学");
    const box = document.querySelector(".img-lightbox") as HTMLElement;
    expect(box).not.toBeNull();
    expect(box.querySelector("img")?.getAttribute("alt")).toBe("马克思主义哲学");
    expect(box.textContent).not.toContain("缩小");
    expect(box.textContent).not.toContain("放大");
    box.dispatchEvent(new WheelEvent("wheel", { deltaY: -80, clientX: 200, clientY: 120, bubbles: true, cancelable: true }));
    await frame();
    const img = box.querySelector("img") as HTMLImageElement;
    const scale = Number(/scale\(([^)]+)\)/.exec(img.style.transform)?.[1]);
    expect(scale).toBeGreaterThan(1);
    expect(scale).toBeLessThanOrEqual(LIGHTBOX_MAX_K);
    box.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 20, clientY: 20 }));
    box.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, button: 0, clientX: 80, clientY: 50 }));
    await frame();
    expect(img.style.transform).not.toBe(`translate(0px, 0px) scale(${scale})`);
    box.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, clientX: 80, clientY: 50 }));
    expect(document.querySelector(".img-lightbox")).not.toBeNull();
    const del = new KeyboardEvent("keydown", { key: "Delete", bubbles: true, cancelable: true });
    window.dispatchEvent(del);
    expect(del.defaultPrevented).toBe(true);
    expect(document.querySelector(".img-lightbox")).not.toBeNull();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(document.querySelector(".img-lightbox")).toBeNull();
  });

  it("矢量图滚轮只改缩放，样式选择器跟着新 id，轻点关闭", async () => {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.id = "diagram";
    svg.setAttribute("viewBox", "0 0 200 100");
    const style = document.createElementNS("http://www.w3.org/2000/svg", "style");
    style.textContent = "#diagram .node rect { fill: #fff; stroke: #333; }";
    const marker = document.createElementNS("http://www.w3.org/2000/svg", "marker");
    marker.id = "arrow";
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("marker-end", "url(#arrow)");
    svg.append(style, marker, path);
    openSvgLightbox(svg);
    const box = document.querySelector(".img-lightbox") as HTMLElement;
    const drawn = box.querySelector("svg") as SVGElement;
    expect(drawn).not.toBe(svg);
    expect(drawn.id).toMatch(/^pv\d+_diagram$/);
    expect(drawn.querySelector("style")?.textContent).toContain(`#${drawn.id} .node rect { fill: #fff; stroke: #333; }`);
    expect(drawn.outerHTML).toContain("url(#pv");
    expect(drawn.outerHTML).not.toContain("url(#arrow)");
    expect(svg.querySelector("marker")?.id).toBe("arrow");
    const before = parseFloat(drawn.style.width);
    expect(before).toBeGreaterThan(0);
    box.dispatchEvent(new WheelEvent("wheel", { deltaY: -80, clientX: 200, clientY: 120, bubbles: true, cancelable: true }));
    await frame();
    expect(parseFloat(drawn.style.width)).toBe(before);
    const scale = Number(/scale\(([^)]+)\)/.exec(drawn.style.transform)?.[1]);
    expect(scale).toBeGreaterThan(1);
    box.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 20, clientY: 20 }));
    box.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, clientX: 20, clientY: 20 }));
    expect(document.querySelector(".img-lightbox")).toBeNull();
  });
});
