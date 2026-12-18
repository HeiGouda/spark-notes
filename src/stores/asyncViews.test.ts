// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { createApp, nextTick, type App, type Component } from "vue";
import { api, type SyncPreview } from "../lib/api";
import { deskApi } from "../lib/deskApi";
import { useVaultStore } from "./vault";
import { useSearchStore } from "./search";
import { useWebdavStore } from "./webdav";
import { useReadingStore } from "./reading";
import { useTabsStore } from "./tabs";
import { useUiStore } from "./ui";
import SearchView from "../components/SearchView.vue";
import TagsView from "../components/TagsView.vue";
import HistoryDialog from "../components/HistoryDialog.vue";

vi.mock("@tauri-apps/plugin-dialog", () => ({ ask: async () => true }));
vi.mock("@tauri-apps/plugin-store", () => ({
  load: async () => ({ get: async () => null, set: async () => {}, save: async () => {} }),
}));
vi.mock("../mobile/reader/cover", () => ({ extractCover: async () => null }));
vi.mock("@tauri-apps/api/core", async importOriginal => ({
  ...await importOriginal<typeof import("@tauri-apps/api/core")>(), convertFileSrc: (p: string) => p,
}));

let app: App | undefined;
function mount(component: Component) {
  app = createApp(component);
  app.use(pinia).mount(document.body.appendChild(document.createElement("div")));
}
let pinia: ReturnType<typeof createPinia>;
beforeEach(() => {
  pinia = createPinia();
  setActivePinia(pinia);
  useVaultStore().root = "test";
  vi.spyOn(api, "readNote").mockResolvedValue({ content: "原文", createdMs: null });
  vi.spyOn(api, "readConfig").mockResolvedValue(null);
  vi.spyOn(api, "webdavHasPassword").mockResolvedValue(false);
  vi.useFakeTimers();
});
afterEach(() => {
  app?.unmount();
  app = undefined;
  document.body.replaceChildren();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("搜索框立即回车打开新查询，中文选字时忽略回车", async () => {
  const ui = useUiStore();
  const open = vi.spyOn(useTabsStore(), "openAt").mockResolvedValue();
  vi.spyOn(api, "search").mockImplementation(async (_, q) => [{ title: q, path: q + ".md", snippet: [] }]);
  ui.query = "旧";
  mount(SearchView);
  await vi.advanceTimersByTimeAsync(0);
  ui.query = "新";
  const input = document.querySelector("input")!;
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true }));
  await vi.advanceTimersByTimeAsync(0);
  expect(open).not.toHaveBeenCalled();
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
  await vi.advanceTimersByTimeAsync(200);
  expect(open).toHaveBeenCalledExactlyOnceWith("新.md", { text: "新" }, true);
});

it("先展开的标签更晚返回时仍保留两个标签的笔记", async () => {
  useSearchStore().ready = true;
  vi.spyOn(api, "tags").mockResolvedValue([{ tag: "甲", count: 1 }, { tag: "乙", count: 1 }]);
  vi.spyOn(api, "tagNotes").mockImplementation(async (_, tag) => {
    await new Promise(resolve => setTimeout(resolve, tag === "甲" ? 50 : 10));
    return [{ path: tag + ".md", title: tag + "内容" }];
  });
  mount(TagsView);
  await vi.advanceTimersByTimeAsync(0);
  document.querySelectorAll("li").forEach(li => li.click());
  await vi.advanceTimersByTimeAsync(60);
  expect(document.body.textContent).toContain("甲内容");
  expect(document.body.textContent).toContain("乙内容");
});

it("历史版本预览只显示最后选择，保存失败时不执行恢复", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const tabs = useTabsStore();
  await tabs.open("笔记.md");
  tabs.update("笔记.md", "未保存");
  vi.spyOn(api, "writeNote").mockRejectedValue(new Error("磁盘满"));
  vi.spyOn(api, "historyList").mockResolvedValue([{ id: "旧", timeMs: 1 }, { id: "新", timeMs: 2 }]);
  vi.spyOn(api, "historyRead").mockImplementation(async (_, __, id) => {
    await new Promise(resolve => setTimeout(resolve, id === "旧" ? 100 : 20));
    return id;
  });
  const restore = vi.spyOn(api, "historyRestore").mockResolvedValue();
  useUiStore().historyOpen = true;
  mount(HistoryDialog);
  await vi.advanceTimersByTimeAsync(0);
  document.querySelectorAll<HTMLButtonElement>(".hist-item")[1].click();
  await vi.advanceTimersByTimeAsync(120);
  expect(document.querySelector(".hist-text")?.textContent).toBe("新");
  document.querySelector<HTMLButtonElement>(".hist-foot .btn-primary")!.click();
  await vi.advanceTimersByTimeAsync(0);
  expect(api.writeNote).toHaveBeenCalled();
  expect(restore).not.toHaveBeenCalled();
  expect(tabs.active?.body).toBe("未保存");
});

it("切换同步目标后，旧检查结果和旧确认清单失效", async () => {
  const dav = useWebdavStore();
  const cfg = { mode: "webdav" as const, url: "one", remoteDir: "r", username: "user", autoUpload: false, checkOnOpen: false };
  dav.applyConfig(cfg);
  const old: SyncPreview = { upload: [], download: [], localFiles: 0, remoteFiles: 0, guard: "待确认", lastSyncMs: 0 };
  vi.spyOn(api, "webdavPreview").mockResolvedValue(old);
  const run = vi.spyOn(api, "webdavRun");
  await dav.start("download");
  expect(dav.planOpen).toBe(true);
  const check = dav.check();
  dav.applyConfig({ ...cfg, url: "two" });
  await check;
  await dav.confirmPlan([], true);
  expect(dav.preview).toBeNull();
  expect(run).not.toHaveBeenCalled();
});

it("没有配置云端也会在退出前保存最后的阅读进度", async () => {
  vi.spyOn(deskApi, "list").mockResolvedValue([]);
  vi.spyOn(deskApi, "progress").mockResolvedValue({});
  const save = vi.spyOn(deskApi, "savePoint").mockResolvedValue();
  const reading = useReadingStore();
  await reading.init();
  reading.bookTabs = [{ id: "a", name: "A", fileName: "A.txt", fixed: false }];
  const point = { cfi: "p", fraction: 0.8, updatedMs: 42 };
  reading.notePoint("a", point);
  expect(await reading.pushOpen()).toEqual([]);
  expect(save).toHaveBeenCalledWith("a", point);
});

it("批量生成 25 张封面无须逐本重读书架", async () => {
  const reading = useReadingStore();
  reading.books = Array.from({ length: 25 }, (_, i) => ({ id: String(i), name: i + ".txt", size: 0, addedMs: 1, origin: "" }));
  const covers = vi.spyOn(deskApi, "covers").mockResolvedValue({});
  vi.spyOn(deskApi, "bookFile").mockResolvedValue({ path: "a", name: "A.txt" });
  const save = vi.spyOn(deskApi, "coverSave").mockResolvedValue();
  await reading.ensureCovers();
  expect(save).toHaveBeenCalledTimes(25);
  expect(covers).toHaveBeenCalledTimes(5);
});

it("从旧库晚到的索引通知不会把当前库标为就绪", async () => {
  const search = useSearchStore();
  vi.spyOn(api, "indexSync").mockResolvedValue({ indexed: 0, removed: 0, total: 0 });
  const old = search.syncNow();
  search.reset();
  useVaultStore().root = "next";
  await nextTick();
  await old;
  expect(search.ready).toBe(false);
});

it("切换到无法读取的笔记库时保留原标签页和跳转历史", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const vault = useVaultStore();
  const tabs = useTabsStore();
  await tabs.open("A.md");
  await tabs.open("B.md");
  vi.spyOn(api, "scanVault").mockRejectedValue(new Error("目录不存在"));
  expect(await vault.openVault("missing")).toBe(false);
  expect(vault.root).toBe("test");
  expect(tabs.activePath).toBe("B.md");
  expect(tabs.history).toEqual(["A.md", "B.md"]);
});

it("检查云端时保存的新修改不能被较早的预览标为已同步", async () => {
  vi.mocked(api.readConfig).mockResolvedValue(JSON.stringify({
    mode: "webdav", url: "mock", username: "test", checkOnOpen: false,
  }));
  const dav = useWebdavStore();
  await dav.attach("test");
  vi.spyOn(api, "webdavPreview").mockResolvedValue({
    upload: [], download: [], guard: null, lastSyncMs: 1, localFiles: 1, remoteFiles: 1,
  });
  const check = dav.check();
  dav.scheduleAfterSave();
  await check;
  expect(dav.badge).toBe("local");
});

it("切换书架目录后丢弃旧目录晚到的结果", async () => {
  vi.spyOn(deskApi, "list").mockResolvedValue([]);
  vi.spyOn(deskApi, "progress").mockResolvedValue({});
  vi.mocked(api.readConfig).mockResolvedValue(JSON.stringify({ mode: "webdav", url: "mock", username: "t" }));
  vi.mocked(api.webdavHasPassword).mockResolvedValue(true);
  vi.spyOn(deskApi, "cloud").mockImplementation(async auth => {
    const name = auth.remoteDir;
    await new Promise(resolve => setTimeout(resolve, name === "next" ? 10 : 100));
    return [{ rel: name, name, ext: "txt", size: 1, modified: "", localId: null, readable: true }];
  });
  const reading = useReadingStore();
  await reading.init();
  const old = reading.refreshCloud();
  await vi.advanceTimersByTimeAsync(1);
  const current = reading.setRemoteDir("next");
  await vi.advanceTimersByTimeAsync(120);
  await Promise.all([old, current]);
  expect(reading.cloud.map(b => b.name)).toEqual(["next"]);
  expect(reading.cloudLoading).toBe(false);
});
