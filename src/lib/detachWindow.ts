import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { cursorPosition, getCurrentWindow } from "@tauri-apps/api/window";
import { useNoticeStore } from "../stores/notice";
import { useTabsStore } from "../stores/tabs";
import { useVaultStore } from "../stores/vault";
import { detachedOrigin, detachedUrl, pointOutside } from "./detach";

/** 把这篇拖出当前窗口。新窗口打开它，原来的窗口留着，这篇从当前窗口移走。 */
export async function detachTab(path: string, title: string): Promise<void> {
  const vault = useVaultStore().root;
  if (!vault) return;
  const tabs = useTabsStore();
  if (!(await tabs.flushUnder(path))) return;
  const placed = await placeNewWindow();
  if (!placed) return;
  const label = `page-${Date.now().toString(36)}`;
  const created = await createPage(label, title, detachedUrl(window.location.href, vault, path), placed);
  if (!created) return;
  const closed = await tabs.closeGroup(path);
  if (!closed) useNoticeStore().inform("新窗口已经打开，原来的标签页还留着");
}

async function placeNewWindow(): Promise<{ x: number; y: number; width: number; height: number } | null> {
  try {
    const win = getCurrentWindow();
    const scale = await win.scaleFactor();
    const origin = (await win.outerPosition()).toLogical(scale);
    const size = (await win.outerSize()).toLogical(scale);
    const cursor = (await cursorPosition()).toLogical(scale);
    if (!pointOutside(cursor.x, cursor.y, origin.x, origin.y, size.width, size.height)) return null;
    const at = detachedOrigin(cursor.x, cursor.y);
    return {
      x: at.x,
      y: at.y,
      width: Math.max(720, Math.round(size.width)),
      height: Math.max(480, Math.round(size.height)),
    };
  } catch (e) {
    useNoticeStore().report("没能判断拖动位置", e);
    return null;
  }
}

function createPage(label: string, title: string, url: string, box: { x: number; y: number; width: number; height: number }): Promise<boolean> {
  const page = new WebviewWindow(label, {
    url,
    title: title || "Spark",
    x: box.x,
    y: box.y,
    width: box.width,
    height: box.height,
    minWidth: 720,
    minHeight: 480,
    decorations: false,
    transparent: true,
    visible: false,
    dragDropEnabled: false,
    focus: true,
    preventOverflow: true,
  });
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => {
      useNoticeStore().inform("新窗口没有打开");
      resolve(false);
    }, 8000);
    const finish = (ok: boolean) => {
      window.clearTimeout(timer);
      resolve(ok);
    };
    void page.once("tauri://created", () => finish(true));
    void page.once("tauri://error", (e) => {
      useNoticeStore().report("没能打开新窗口", e);
      finish(false);
    });
  });
}
