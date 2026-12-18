// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp, h, nextTick, type App } from "vue";
import { createPinia } from "pinia";
import DiagramView from "../components/DiagramView.vue";
import { useTabsStore } from "../stores/tabs";
import { useVaultStore } from "../stores/vault";
import { api } from "../lib/api";
import { useDiagramStore } from "../stores/diagram";
import { pngSize } from "./export";

vi.mock("../components/BacklinksPanel.vue", () => ({ default: { render: () => null } }));
vi.mock("@tauri-apps/plugin-store", () => ({ load: vi.fn() }));

let app: App | undefined;
afterEach(() => {
  app?.unmount();
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe.each(["mind", "flow"])("%s 输入与保存", kind => {
  async function mount() {
    const pinia = createPinia();
    const tabs = useTabsStore(pinia);
    useVaultStore(pinia).root = "test";
    const path = "test." + kind + ".mmd";
    const content = kind === "mind" ? "mindmap\n  原名\n" : "flowchart TD\n  A[原名]\n";
    vi.spyOn(api, "readNote").mockResolvedValue({ content, createdMs: null });
    const write = vi.spyOn(api, "writeNote").mockResolvedValue();
    await tabs.open(path);
    app = createApp({ render: () => tabs.active ? h(DiagramView, { tab: tabs.active, key: tabs.active.path }) : null });
    app.use(pinia).mount(document.body.appendChild(document.createElement("div")));
    await nextTick();
    const node = document.querySelector("." + kind + "-node")!;
    node.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    await nextTick();
    const input = document.querySelector<HTMLTextAreaElement>(".diagram-input")!;
    input.value = "新名称";
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
    return { tabs, path, input, write, content, diagram: useDiagramStore(pinia) };
  }

  it("切走后仍可撤销和重做刚才的编辑", async () => {
    const { tabs, path, input, diagram } = await mount();
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await tabs.open("other." + kind + ".mmd");
    await nextTick();
    tabs.activate(path);
    await nextTick();
    diagram.run("undo");
    expect(tabs.active?.body).toContain("原名");
    diagram.run("redo");
    expect(tabs.active?.body).toContain("新名称");
    await tabs.closeAll();
  });

  it("取消新增节点时移除占位文字和自动创建的连线", async () => {
    const { tabs, input, diagram } = await mount();
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    const before = tabs.active?.body;
    diagram.run("addChild");
    await nextTick();
    expect(tabs.active?.body).toContain("新节点");
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(tabs.active?.body).toBe(before);
    await tabs.closeAll();
  });

  it("未按回车关闭时写入最新输入", async () => {
    const { tabs, path, write } = await mount();
    expect(tabs.active?.status).toBe("dirty");
    await tabs.close(path);
    expect(write).toHaveBeenCalledWith("test", path, expect.stringContaining("新名称"));
  });

  it("保存不退出编辑，Esc 可恢复上次确认的内容", async () => {
    const { tabs, path, input, content } = await mount();
    await tabs.save(path);
    expect(tabs.active?.body).toContain("新名称");
    expect(input.classList.contains("is-editing")).toBe(true);
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await nextTick();
    expect(tabs.active?.body).toBe(content);
    await tabs.close(path);
  });
});

it("导出保留普通图的双倍分辨率，限制超长边和总像素", () => {
  expect(pngSize(120, 60)).toEqual({ width: 240, height: 120 });
  expect(pngSize(35728, 643).width).toBeLessThanOrEqual(32767);
  const { width, height } = pngSize(5000, 8000);
  expect(width * height).toBeLessThanOrEqual(32_000_000);
});
