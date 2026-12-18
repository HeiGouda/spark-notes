import { createApp, nextTick, watch } from "vue";
import { createPinia } from "pinia";
import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import "katex/dist/katex.min.css";
import "@milkdown/kit/prose/view/style/prosemirror.css";
import "@milkdown/kit/prose/tables/style/tables.css";
import "./styles/tokens.css";
import "./styles/app.css";
import "./styles/editor.css";
import "./styles/diagram.css";
import "./styles/sheetbar.css";
import "./styles/pine.css";
import "./desktop/tools.css";
import { observeClock } from "./desktop/clock";
import App from "./App.vue";
import { applyTheme, loadSettings, useSettingsStore } from "./stores/settings";
import { useVaultStore } from "./stores/vault";
import { useNoticeStore } from "./stores/notice";
import { registerAppCommands } from "./appCommands";
import { installBossKey } from "./lib/bossKey";
import { detachedLaunch } from "./lib/detach";
import {
  installGit,
  installSessionPersistence,
  installVaultEvents,
} from "./session";
import { useTabsStore } from "./stores/tabs";
import { useGitStore } from "./stores/git";
import { useWebdavStore } from "./stores/webdav";

async function bootstrap() {
  observeClock();
  const tool = new URLSearchParams(location.search).get("tool");
  if (tool === "board" || tool === "sticky") {
    const component =
      tool === "board"
        ? await import("./desktop/Board.vue")
        : await import("./desktop/Sticky.vue");
    createApp(component.default).mount("#app");
    const win = getCurrentWindow();
    await listen("app-quit-requested", () => win.close());
    return;
  }
  const pinia = createPinia();
  const app = createApp(App).use(pinia);
  const settings = useSettingsStore();
  let loadError: unknown = null;
  try {
    const s = await loadSettings();
    settings.hydrate(s);
  } catch (e) {
    loadError = e;
  }
  // 窗口默认隐藏（tauri.conf.json visible:false），主题应用后再显示，避免启动闪白
  applyTheme(settings.theme);
  registerAppCommands();
  const detach = detachedLaunch(window.location.search);
  if (detach) settings.pauseVaultUi();
  else {
    installBossKey();
    installSessionPersistence();
    installGit();
    await listen("spark-note-saved", () => {
      useWebdavStore().scheduleAfterSave();
      useGitStore().onExternalChange();
    });
  }
  await installVaultEvents();
  app.mount("#app");
  if (loadError)
    useNoticeStore().report("读取设置失败，已使用默认设置", loadError);
  await nextTick();
  await getCurrentWindow().show();
  if (detach) {
    watch(
      () => useTabsStore().savedTick,
      () => {
        void emit("spark-note-saved");
      },
    );
    const opened = await useVaultStore().openVault(detach.vault, {
      restore: false,
    });
    if (opened) await useTabsStore().open(detach.doc);
  } else if (settings.openLastVault && settings.lastVault) {
    await useVaultStore().openVault(settings.lastVault);
  }
}

bootstrap().catch(async (e) => {
  console.error("启动失败", e);
  document.body.textContent = `Spark 启动失败：${e instanceof Error ? e.message : String(e)}`;
  await getCurrentWindow().show();
});
