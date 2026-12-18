import { ref } from "vue";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { useNoticeStore } from "../stores/notice";
export const panel = ref<"paste" | "timer" | null>(null);
export const labels = {
  paste: "粘贴助手",
  board: "白板",
  sticky: "桌面便签",
  timer: "番茄钟",
};
export async function openTool(tool: keyof typeof labels) {
  if (tool === "paste" || tool === "timer") {
    panel.value = tool;
    return;
  }
  const label = "page-" + tool;
  const existing = await WebviewWindow.getByLabel(label);
  if (existing) {
    await existing.show();
    await existing.unminimize();
    await existing.setFocus();
    return;
  }
  const sticky = tool === "sticky";
  const win = new WebviewWindow(label, {
    title: labels[tool],
    url: new URL("?tool=" + tool, location.href).href,
    width: sticky ? 328 : 1080,
    height: sticky ? 344 : 720,
    minWidth: sticky ? 270 : 640,
    minHeight: sticky ? 48 : 420,
    transparent: sticky,
    decorations: !sticky,
    alwaysOnTop: sticky,
    dragDropEnabled: false,
    preventOverflow: true,
  });
  void win.once("tauri://error", (e) =>
    useNoticeStore().report("打开" + labels[tool] + "失败", e.payload),
  );
}
