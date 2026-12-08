// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { useVaultStore } from "../stores/vault";

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (path: string) => `asset://${path}`,
}));
import { createApp, nextTick, type App } from "vue";
import { createPinia, setActivePinia } from "pinia";
import MindEditor from "../components/MindEditor.vue";
import { clipToHost, contentToViewport, hitsEditorInput, imeLift, liftCaretForIme, refreshImeAnchor, type HostOrigin } from "./editInput";
import { parseMind, type MindDoc } from "./mindmap";

describe("导图输入框的视口坐标", () => {
  const host = (scrollLeft: number, scrollTop: number): HostOrigin => ({
    left: 100, top: 40, clientLeft: 0, clientTop: 0, scrollLeft, scrollTop,
  });

  it("没滚动时，视口坐标等于画布在屏幕上的位置加上内容坐标", () => {
    expect(contentToViewport(900, 500, host(0, 0))).toEqual({ left: 1000, top: 540 });
  });

  it("平移画布后用视口坐标，而不是滚动前的内容坐标", () => {
    expect(contentToViewport(900, 500, host(700, 320))).toEqual({ left: 300, top: 220 });
  });

  it("画布放大后，先按倍率放大内容坐标，再减去滚动", () => {
    const zoom = 2;
    const node = { x: 120, y: 80 };
    expect(contentToViewport(node.x * zoom, node.y * zoom, host(200, 100))).toEqual({ left: 140, top: 100 });
  });

  it("输入框完全在画布里时不裁切", () => {
    expect(clipToHost({ left: 120, top: 80, width: 100, height: 40 }, { left: 100, top: 40, right: 800, bottom: 600 })).toBeUndefined();
  });

  it("伸出画布的部分按视口裁掉", () => {
    expect(clipToHost({ left: 80, top: 20, width: 100, height: 40 }, { left: 100, top: 40, right: 800, bottom: 600 })).toBe("inset(20px 0px 0px 20px)");
  });

  it("不在桌面壳里时，刷新输入法锚点什么都不做", () => {
    expect(() => refreshImeAnchor()).not.toThrow();
  });

  it("输入框底边贴近窗口底边时，要往上让出候选窗的位置", () => {
    expect(imeLift(780, 800, 200)).toBeCloseTo(180);
    expect(imeLift(900, 800, 200)).toBeCloseTo(300);
    expect(imeLift(600, 800, 200)).toBe(0);
    expect(imeLift(600.4, 800, 200)).toBe(0);
    expect(imeLift(Number.NaN, 800, 200)).toBe(0);
  });

  it("贴底时增加画布滚动，并立刻把输入框的 top 减掉同样的距离", () => {
    const host = document.createElement("div");
    Object.defineProperty(host, "scrollHeight", { value: 2000 });
    Object.defineProperty(host, "clientHeight", { value: 400 });
    host.scrollTop = 100;
    const input = document.createElement("textarea");
    input.style.top = "700px";
    input.getBoundingClientRect = () => ({ bottom: 780, top: 740, left: 0, right: 80, width: 80, height: 40, x: 0, y: 740, toJSON() { return {}; } }) as DOMRect;
    expect(liftCaretForIme(host, input, 800)).toBeCloseTo(180);
    expect(host.scrollTop).toBeCloseTo(280);
    expect(parseFloat(input.style.top)).toBeCloseTo(520);
    input.getBoundingClientRect = () => ({ bottom: 500, top: 460, left: 0, right: 80, width: 80, height: 40, x: 0, y: 460, toJSON() { return {}; } }) as DOMRect;
    expect(liftCaretForIme(host, input, 800)).toBe(0);
    expect(host.scrollTop).toBeCloseTo(280);
  });
});

describe("点在输入框上不要结束编辑", () => {
  it("目标是输入框或它里面的节点", () => {
    const input = document.createElement("textarea");
    const inner = document.createElement("span");
    input.append(inner);
    expect(hitsEditorInput(input, input)).toBe(true);
    expect(hitsEditorInput(inner, input)).toBe(true);
    expect(hitsEditorInput(document.createElement("div"), input)).toBe(false);
    expect(hitsEditorInput(null, input)).toBe(false);
    expect(hitsEditorInput(input, null)).toBe(false);
  });
});

function mindDoc(): MindDoc {
  const parsed = parseMind("mindmap\n  产品思维导图\n    破壁思维\n", "图");
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
  return parsed.doc;
}

describe("思维导图编辑交互", () => {
  let app: App<Element> | null = null;
  const roots: HTMLElement[] = [];

  afterEach(() => {
    app?.unmount();
    app = null;
    for (const el of roots) el.remove();
    roots.length = 0;
    document.querySelectorAll("textarea.diagram-input").forEach((n) => n.remove());
  });

  async function mount(doc = mindDoc()) {
    const pinia = createPinia();
    setActivePinia(pinia);
    const el = document.createElement("div");
    document.body.append(el);
    roots.push(el);
    app = createApp(MindEditor, { doc, zoom: 1, collapsedPaths: [] });
    app.use(pinia);
    app.mount(el);
    await nextTick();
    await nextTick();
    return el;
  }

  function inputOf(_el: HTMLElement): HTMLTextAreaElement {
    const input = document.querySelector<HTMLTextAreaElement>("textarea.diagram-input");
    if (!input) throw new Error("没有文字输入框");
    return input;
  }

  it("有子节点的主题在外侧显示收起按钮，点一下变成展开", async () => {
    const el = await mount();
    const open = el.querySelector(".mind-badge.is-open");
    expect(open?.querySelector("title")?.textContent).toBe("收起");
    expect(el.querySelectorAll(".mind-badge")).toHaveLength(1);
    open?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await nextTick();
    const folded = el.querySelector(".mind-badge");
    expect(folded?.classList.contains("is-open")).toBe(false);
    expect(folded?.querySelector("title")?.textContent).toBe("展开");
    expect(folded?.querySelector("text")?.textContent).toBe("+1");
    folded?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await nextTick();
    expect(el.querySelector(".mind-badge")?.classList.contains("is-open")).toBe(true);
  });

  it("双击进入编辑后，再点输入框不会退出，点框外会退出", async () => {
    const el = await mount();
    const node = el.querySelector<SVGGElement>('.mind-node[data-id]');
    if (!node) throw new Error("没有节点");
    node.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    await nextTick();
    const input = inputOf(el);
    expect(input.classList.contains("is-editing")).toBe(true);

    const inside = new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: 8, clientY: 8 });
    input.dispatchEvent(inside);
    await nextTick();
    expect(input.classList.contains("is-editing")).toBe(true);
    expect(inside.defaultPrevented).toBe(false);

    input.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    await nextTick();
    expect(input.classList.contains("is-editing")).toBe(true);

    const canvas = el.querySelector(".diagram-canvas");
    if (!canvas) throw new Error("没有画布");
    canvas.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: 2, clientY: 2 }));
    await nextTick();
    expect(input.classList.contains("is-editing")).toBe(false);
  });

  it("字号菜单用像素，点一个数字就按这个字号画", async () => {
    const doc = mindDoc();
    doc.root.children[0].style = { size: "l" };
    const el = await mount(doc);
    const sizeBtn = el.querySelector<HTMLButtonElement>(".dbtn.dsize");
    if (!sizeBtn) throw new Error("没有字号按钮");
    expect(sizeBtn.textContent?.trim()).toBe("16");
    sizeBtn.click();
    await nextTick();
    const menu = el.querySelector(".dp-sizes");
    const labels = [...(menu?.querySelectorAll("button") ?? [])].map((b) => b.textContent?.trim());
    expect(labels).toEqual(["10", "12", "13", "14", "16", "18", "20", "24", "28", "32", "36", "48"]);
    expect(menu?.textContent).not.toContain("小");
    menu?.querySelectorAll("button")[7].dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await nextTick();
    expect(sizeBtn.textContent?.trim()).toBe("24");
    expect(el.querySelector(".mind-node.depth-0 text")?.getAttribute("font-size")).toBe("24");

    const child = [...el.querySelectorAll<SVGGElement>(".mind-node")].find((n) => n.textContent?.includes("破壁思维"));
    child?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
    await nextTick();
    expect(sizeBtn.textContent?.trim()).toBe("17");
    sizeBtn.click();
    await nextTick();
    const again = [...el.querySelectorAll(".dp-sizes button")].map((b) => b.textContent?.trim());
    expect(again).toContain("17");
    expect(el.querySelector(".dp-sizes button.on")?.textContent?.trim()).toBe("17");
  });

  it("未编辑时单击节点仍然可以选中", async () => {
    const el = await mount();
    const nodes = [...el.querySelectorAll<SVGGElement>(".mind-node")];
    const child = nodes.find((n) => n.textContent?.includes("破壁思维"));
    if (!child) throw new Error("没有子节点");
    child.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
    await nextTick();
    expect(child.classList.contains("is-selected")).toBe(true);
    expect(inputOf(el).classList.contains("is-editing")).toBe(false);
  });

  it("输入框挂在 body 上，不留在可滚动的画布里", async () => {
    const el = await mount();
    const input = inputOf(el);
    const canvas = el.querySelector(".diagram-canvas");
    expect(input.parentElement).toBe(document.body);
    expect(canvas?.contains(input)).toBe(false);
    expect(input.style.position).toBe("fixed");
  });

  it("滚动后输入框的 fixed 坐标跟着可见位置走", async () => {
    const el = await mount();
    const host = el.querySelector<HTMLElement>(".diagram-canvas");
    const input = inputOf(el);
    if (!host) throw new Error("没有画布");
    host.scrollLeft = 400;
    host.dispatchEvent(new Event("scroll"));
    await nextTick();
    const at400 = parseFloat(input.style.left);
    expect(host.scrollLeft).toBe(400);
    host.scrollLeft = 580;
    host.dispatchEvent(new Event("scroll"));
    await nextTick();
    expect(host.scrollLeft).toBe(580);
    expect(parseFloat(input.style.left)).toBeCloseTo(at400 - 180, 3);
    expect(input.style.position).toBe("fixed");
  });

  it("有图片但文件不在时显示找不到图片，空说明不留占位行", async () => {
    const doc = mindDoc();
    doc.root.image = "读书.mind.assets/a.png";
    doc.root.iw = 400;
    doc.root.ih = 200;
    doc.root.text = "";
    const el = await mount(doc);
    expect(el.textContent).toContain("找不到图片");
    expect(el.querySelector("foreignObject img")).toBeNull();
    const root = el.querySelector(".mind-node.depth-0");
    expect(root?.querySelector(".mind-text")).toBeNull();
    expect(root?.querySelector(".mind-box.is-plain")).toBeNull();
  });

  it("能解析到文件时把图片画进节点，说明在图片下面", async () => {
    const doc = mindDoc();
    doc.root.children[0].image = "图.mind.assets/a.png";
    doc.root.children[0].iw = 400;
    doc.root.ih = 200;
    doc.root.children[0].ih = 200;
    doc.root.children[0].text = "说明";
    const pinia = createPinia();
    setActivePinia(pinia);
    useVaultStore().root = "D:/vault";
    const el = document.createElement("div");
    document.body.append(el);
    roots.push(el);
    app = createApp(MindEditor, { doc, zoom: 1, collapsedPaths: [], path: "图.mind.mmd" });
    app.use(pinia);
    app.mount(el);
    await nextTick();
    const img = el.querySelector("foreignObject.mind-photo img");
    expect(img?.getAttribute("src")).toContain("图.mind.assets/a.png");
    expect(img?.closest("[data-photo]")).not.toBeNull();
    const text = el.querySelectorAll(".mind-text tspan");
    const caption = [...text].find((n) => n.textContent === "说明");
    const photo = el.querySelector("foreignObject.mind-photo");
    expect(caption).toBeTruthy();
    expect(Number(caption?.getAttribute("y"))).toBeGreaterThan(Number(photo?.getAttribute("y")) + Number(photo?.getAttribute("height")));
  });
});
