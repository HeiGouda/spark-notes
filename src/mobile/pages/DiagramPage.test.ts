// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ note: "" }));

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (path: string) => `asset://${path}`,
  invoke: async (cmd: string) => (cmd === "note_read" ? { content: h.note } : null),
  Channel: class Channel {},
}));

vi.mock("@tauri-apps/plugin-store", () => ({
  load: async () => ({ get: async () => null, set: async () => {}, save: async () => {} }),
}));

import { createApp, type App } from "vue";
import { createPinia, setActivePinia } from "pinia";
import DiagramPage from "./DiagramPage.vue";
import { close } from "../nav";
import { useMobile } from "../store";
import { eachMind, parseMind } from "../../diagram/mindmap";
import { layoutMind } from "../../diagram/mindLayout";
import type { NodeStyle } from "../../diagram/spark";

/** 与阅读页四周留白一致，折叠按钮才不会被视图裁掉 */
const MIND_EDGE = 20;

let app: App<Element> | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  close();
  app?.unmount();
  host?.remove();
  app = null;
  host = null;
});

function stubSvg(svg: SVGSVGElement) {
  svg.getScreenCTM = () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0, inverse() { return this; } }) as DOMMatrix;
  svg.createSVGPoint = () => {
    const p = {
      x: 0,
      y: 0,
      matrixTransform(m: { a: number; d: number; e: number; f: number }) {
        return { x: this.x * m.a + m.e, y: this.y * m.d + m.f };
      },
    };
    return p as unknown as SVGPoint;
  };
}

async function open(path: string, note: string): Promise<HTMLElement> {
  h.note = note;
  host = document.createElement("div");
  document.body.appendChild(host);
  const pinia = createPinia();
  setActivePinia(pinia);
  useMobile().root = "C:/vault";
  app = createApp(DiagramPage, { path });
  app.use(pinia);
  app.mount(host);
  await vi.waitFor(() => {
    expect(host?.querySelector(".mind-svg")).toBeTruthy();
  });
  return host;
}

function px(value: string): number {
  return Number(value.replace("px", ""));
}

describe("手机思维导图阅读", () => {
  it("按今天的字号、连线色、图片和手动宽度来画，图片盖在节点上", async () => {
    const note = [
      "mindmap",
      "  %% spark: linecolor=#112233",
      "  中心",
      "    %% spark: size=24 bold=1 w=180 image=读书.mind.assets/a.png iw=100 ih=50 linecolor=blue",
      "    分支",
      "      叶子",
      "    %% spark: summary=1",
      "    概要",
      "",
    ].join("\n");
    const el = await open("图.mind.mmd", note);
    const parsed = parseMind(note, "图");
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const styles = new Map<string, NodeStyle>();
    eachMind(parsed.doc.root, (n) => n.style && styles.set(n.id, n.style));
    const c = parsed.doc.canvas;
    const layout = layoutMind(parsed.doc.root, new Set(), {
      structure: c.structure, look: c.look, line: c.line, spacing: c.spacing, styles,
    });
    const branch = [...layout.boxes.values()].find((b) => b.lines.includes("分支"));
    expect(branch?.photo).toBeTruthy();
    expect(branch!.w).toBeGreaterThanOrEqual(180);

    const node = [...el.querySelectorAll(".mind-node")].find((g) => g.textContent?.includes("分支"));
    const text = node?.querySelector(".mind-text");
    const tspan = node?.querySelector("tspan");
    const rect = node?.querySelector("rect");
    expect(text?.getAttribute("font-size")).toBe("24");
    expect(text?.getAttribute("font-weight")).toBe("700");
    expect(tspan?.getAttribute("text-anchor")).toBe("middle");
    expect(Number(rect?.getAttribute("width"))).toBe(branch!.w);
    expect(Number(tspan?.getAttribute("y"))).toBeGreaterThan(Number(rect?.getAttribute("y")) + (branch!.photo?.h ?? 0));

    const svg = el.querySelector(".mind-svg");
    const k = Number(svg?.getAttribute("width")) / (layout.width + MIND_EDGE * 2);
    const img = el.querySelector(".mind-photo-img");
    expect(img).toBeInstanceOf(HTMLElement);
    if (!(img instanceof HTMLElement)) throw new Error("mind photo");
    expect(img.getAttribute("src")).toBe("asset://C:/vault/读书.mind.assets/a.png");
    expect(px(img.style.width)).toBeCloseTo(branch!.photo!.w * k, 1);
    expect(px(img.style.height)).toBeCloseTo(branch!.photo!.h * k, 1);
    expect(px(img.style.left)).toBeCloseTo((branch!.x + branch!.photo!.x + MIND_EDGE) * k, 1);
    expect(px(img.style.top)).toBeCloseTo((branch!.y + branch!.photo!.y + MIND_EDGE) * k, 1);

    const strokes = [...el.querySelectorAll(".mind-link")].map((p) => p.getAttribute("style"));
    expect(strokes).toContain("stroke: #2F6FD0;");
    expect(strokes).toContain("stroke: #112233;");
    expect(el.querySelector(".mind-bracket")?.getAttribute("style")).toMatch(/stroke:/);
    const svgEl = el.querySelector(".mind-svg");
    if (svgEl instanceof SVGSVGElement && branch?.photo) {
      stubSvg(svgEl);
      el.querySelector(".diagram-canvas")?.dispatchEvent(new MouseEvent("click", {
        clientX: branch.x + branch.photo.x + branch.photo.w / 2,
        clientY: branch.y + branch.photo.y + branch.photo.h / 2,
        bubbles: true,
      }));
      await vi.waitFor(() => expect(el.querySelector(".imgfull")).toBeTruthy());
    }

    expect(el.querySelectorAll(".mind-badge.is-open")).toHaveLength(2);
    expect(el.querySelectorAll(".mind-fold-mark")).toHaveLength(2);
    expect(el.querySelector(".mind-underline")).toBeNull();
    expect(el.textContent).toContain("叶子");
    expect(el.textContent).toContain("概要");

    img?.dispatchEvent(new Event("error"));
    await vi.waitFor(() => {
      expect(el.textContent).toContain("找不到图片");
      expect(el.querySelector(".mind-photo-img")).toBeNull();
    });
    expect(el.textContent).toContain("分支");
  });

  it("点折叠按钮只在这次阅读里收起子节点", async () => {
    const note = ["mindmap", "  中心", "    分支", "      叶子", ""].join("\n");
    const el = await open("图.mind.mmd", note);
    const node = [...el.querySelectorAll(".mind-node")].find((g) => g.textContent?.includes("分支"));
    const circle = node?.querySelector(".mind-badge circle:not(.mind-badge-hit)");
    const svg = el.querySelector(".mind-svg");
    expect(circle).toBeTruthy();
    expect(svg).toBeInstanceOf(SVGSVGElement);
    if (!(svg instanceof SVGSVGElement) || !circle) return;
    stubSvg(svg);
    const cx = Number(circle.getAttribute("cx"));
    const cy = Number(circle.getAttribute("cy"));
    el.querySelector(".diagram-canvas")?.dispatchEvent(new MouseEvent("click", { clientX: cx, clientY: cy, bubbles: true }));
    await vi.waitFor(() => {
      expect(el.textContent).not.toContain("叶子");
    });
    expect(el.textContent).toContain("分支");
    const folded = [...el.querySelectorAll(".mind-node")].find((g) => g.textContent?.includes("分支"));
    expect(folded?.querySelector(".mind-badge text")?.textContent).toBe("+1");
  });

  it("旧文件没有新字段时仍按原来的层级字号和黑色连线打开", async () => {
    const note = ["mindmap", "  %% spark: size=s h=80", "  根", "    子", ""].join("\n");
    const el = await open("旧.mind.mmd", note);
    const root = [...el.querySelectorAll(".mind-node")].find((g) => g.textContent?.includes("根"));
    expect(root?.querySelector(".mind-text")?.getAttribute("font-size")).toBe("14");
    expect(Number(root?.querySelector("rect")?.getAttribute("height"))).toBeGreaterThanOrEqual(80);
    expect(el.querySelector(".mind-link")?.getAttribute("style")).toBe("stroke: #000000;");
    expect(el.querySelector(".mind-photo-img")).toBeNull();
    expect(el.querySelector(".mind-badge")).toBeTruthy();
    expect(el.textContent).toContain("子");
  });
});
