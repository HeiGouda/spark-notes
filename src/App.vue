<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { getAllWindows, getCurrentWindow } from "@tauri-apps/api/window";
import { LogicalSize } from "@tauri-apps/api/dpi";
import { listen } from "@tauri-apps/api/event";
import { ask, message } from "@tauri-apps/plugin-dialog";
import { detachedLaunch } from "./lib/detach";
import Icon from "./components/Icon.vue";
import IconSprite from "./components/IconSprite.vue";
import ToolPanel from "./desktop/ToolPanel.vue";
import { panel } from "./desktop/tools";
import { confirmTimerExit } from "./desktop/clock";
import TitleBar from "./components/TitleBar.vue";
import Sidebar from "./components/Sidebar.vue";
import FormatToolbar from "./components/FormatToolbar.vue";
import NoteEditor from "./components/NoteEditor.vue";
import DiagramView from "./components/DiagramView.vue";
import ImageView from "./components/ImageView.vue";
import { isReadOnly } from "./lib/doctype";
import StatusBar from "./components/StatusBar.vue";
import SheetBar from "./components/SheetBar.vue";
import ContextMenu from "./components/ContextMenu.vue";
import { dispatchShortcut, runCommand } from "./lib/commands";
import { imageLightboxOpen } from "./editor/imageLightbox";
import { isMac } from "./lib/platform";
import { useSettingsStore } from "./stores/settings";
import { useEditorStore } from "./stores/editor";
import { useTabsStore } from "./stores/tabs";
import { useVaultStore } from "./stores/vault";
import { useBookStore } from "./stores/book";
import { useNoticeStore } from "./stores/notice";
import { useUiStore } from "./stores/ui";
import CommandPalette from "./components/CommandPalette.vue";
import FindBar from "./components/FindBar.vue";
import LinkPopover from "./components/LinkPopover.vue";
import KeysDialog from "./components/KeysDialog.vue";
import GitDialog from "./components/GitDialog.vue";
import SettingsDialog from "./components/SettingsDialog.vue";
import WebdavPlanDialog from "./components/WebdavPlanDialog.vue";
import ToastHost from "./components/ToastHost.vue";
import HistoryDialog from "./components/HistoryDialog.vue";
import TrashDialog from "./components/TrashDialog.vue";
import VaultDialog from "./components/VaultDialog.vue";
import GuideDialog from "./components/GuideDialog.vue";
import AiNoConfigDialog from "./components/AiNoConfigDialog.vue";
import AiSummaryDialog from "./components/AiSummaryDialog.vue";
import AiStructureDialog from "./components/AiStructureDialog.vue";
import FlowGenDialog from "./components/FlowGenDialog.vue";
import MindGenDialog from "./components/MindGenDialog.vue";
import ChatView from "./components/ChatView.vue";
import ShelfView from "./components/ShelfView.vue";
import BookView from "./components/BookView.vue";
import { useGitStore } from "./stores/git";
import { useReadingStore } from "./stores/reading";

const settings = useSettingsStore();
const tabs = useTabsStore();
const vault = useVaultStore();
const book = useBookStore();
const ui = useUiStore();
const reading = useReadingStore();
/** 与 tauri.conf.json 里的最小窗口一致；一键隐藏时取消这个限制 */
const WINDOW_MIN = new LogicalSize(720, 480);

watch(
  () => ui.chromeHidden,
  (hidden) => {
    const win = getCurrentWindow();
    const frame = hidden
      ? Promise.all([win.setShadow(false), win.setMinSize(null)])
      : Promise.all([win.setShadow(true), win.setMinSize(WINDOW_MIN)]);
    frame.catch((e) => useNoticeStore().report("调整窗口失败", e));
  },
);
watch(
  () => (ui.chromeHidden ? (100 - settings.hideTransparency) / 100 : 1),
  (alpha) => document.documentElement.style.setProperty("--hide-alpha", String(alpha)),
  { immediate: true },
);
const chatShown = computed(() => ui.chatOpen && ui.mainView === "chat");
const diagramShown = computed(() => tabs.active?.kind === "mind" || tabs.active?.kind === "flow");
const HtmlView = defineAsyncComponent(() => import("./components/HtmlView.vue"));

/** 最近看过的笔记继续留着编辑器，切回来不用重新解析长文，滚动位置也还在。恢复会话时会连续激活每一篇，那段时间先不建 */
const WARM_NOTES = 8;
const editors = useEditorStore();
// 大文档的 DOM 远大于原始文本。未编辑的长文只留最近一篇，保留有撤销记录的编辑器。
const LONG_NOTE = 200_000;
const warmNotes = ref<string[]>([]);
watch(
  () => [tabs.activePath, tabs.restoring] as const,
  ([path, restoring]) => {
    if (path && ui.mainView === "chat") ui.showNotes();
    if (restoring || !path) return;
    const tab = tabs.tabs.find((t) => t.path === path);
    if (!tab || tab.kind !== "note") return;
    const next = [path, ...warmNotes.value.filter((p) => p !== path)];
    let keptLong = false;
    warmNotes.value = next.slice(0, WARM_NOTES).filter(p => {
      const note = tabs.tabs.find(t => t.path === p);
      if (!note || note.body.length < LONG_NOTE) return true;
      const keep = !keptLong || note.status !== "saved" || editors.hasHistory(p);
      keptLong = true;
      return keep;
    });
  },
  { immediate: true },
);
watch(
  () => tabs.tabs.map((t) => t.path).join("\0"),
  () => {
    const has = new Set(tabs.tabs.map((t) => t.path));
    const kept = warmNotes.value.filter((p) => has.has(p));
    if (kept.length !== warmNotes.value.length) warmNotes.value = kept;
  },
);
const shownNotes = computed(() => {
  const warm = new Set(warmNotes.value);
  return tabs.tabs.filter((t) => t.kind === "note" && warm.has(t.path));
});

/** 捕获阶段处理应用级快捷键，先于编辑器自身的按键映射 */
function onKeyDown(e: KeyboardEvent) {
  // 灯箱开着时按键只留给灯箱（它自己在捕获阶段关掉 Esc）
  if (panel.value || imageLightboxOpen() || document.querySelector(".folder-dialog[open]")) return;
  // 快捷键弹窗正在录入组合键时，按键交给弹窗
  if (ui.recording) return;
  const inBook = e.target instanceof Element && !!e.target.closest(".book-page, .book-find");
  if (reading.showingBook && inBook && (e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "f") {
    e.preventDefault();
    e.stopPropagation();
    reading.bridge?.openFind();
    return;
  }
  const cmd = dispatchShortcut(e);
  if (!cmd) return;
  e.preventDefault();
  e.stopPropagation();
  runCommand(cmd.id).catch((err) => useNoticeStore().report(`执行“${cmd.title}”失败`, err));
}

let unlistenClose: (() => void) | null = null;
let unlistenQuit: (() => void) | null = null;
const detached = detachedLaunch(window.location.search);

/** 文件拖到编辑器以外的区域时，阻止 WebView 直接打开该文件 */
function blockFileDrop(e: DragEvent) {
  if (e.dataTransfer?.types.includes("Files")) e.preventDefault();
}

onMounted(async () => {
  window.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("dragover", blockFileDrop);
  window.addEventListener("drop", blockFileDrop);
  void reading.init().catch((e) => useNoticeStore().report("打开书架失败", e));
  unlistenClose = await getCurrentWindow().onCloseRequested(async (event) => {
    await settings.flushVaultUi();
    const missed = await reading.pushOpen();
    if (missed.length) await message(missed.join("\n"), { title: "阅读进度没能上传", kind: "warning" });
    const saved = await tabs.flushAll();
    if (!saved) {
      const quit = await ask(detached ? "有笔记保存失败，关闭这个窗口将丢失这些修改。仍要关闭吗？" : "有笔记保存失败，退出将丢失这些修改。仍要退出吗？", {
        title: "Spark",
        kind: "warning",
        okLabel: detached ? "放弃修改并关闭" : "放弃修改并退出",
        cancelLabel: "取消",
      });
      if (!quit) {
        event.preventDefault();
        return;
      }
    }
    const lastWindow = (await getAllWindows()).length <= 1;
    if (detached && !lastWindow) return;
    const gitErr = await useGitStore().commitOnExit();
    if (!gitErr) {
      if (!(await confirmTimerExit())) event.preventDefault();
      return;
    }
    const quit = await ask(`${gitErr}。仍要退出吗？`, {
      title: "Spark",
      kind: "warning",
      okLabel: "仍要退出",
      cancelLabel: "取消",
    });
    if (!quit || !(await confirmTimerExit())) event.preventDefault();
  });
  // macOS 菜单栏的“退出”（Cmd+Q）
  unlistenQuit = await listen("app-quit-requested", () => {
    getCurrentWindow().close().catch((e) => useNoticeStore().report("退出失败", e));
  });
});

onBeforeUnmount(() => {
  window.removeEventListener("keydown", onKeyDown, true);
  window.removeEventListener("dragover", blockFileDrop);
  window.removeEventListener("drop", blockFileDrop);
  unlistenClose?.();
  unlistenQuit?.();
});
</script>

<template>
  <IconSprite />
  <div class="app" :class="{ 'is-chrome-hidden': ui.chromeHidden, 'is-mac': isMac }">
    <div v-if="ui.chromeHidden" class="chrome-drag" data-tauri-drag-region />
    <button v-if="ui.chromeHidden && (tabs.active?.kind === 'note' || tabs.active?.kind === 'html')" class="focus-exit" @click="ui.toggleChrome()"><Icon name="expand" />退出专注</button>
    <TitleBar v-if="!ui.chromeHidden" />
    <div class="body">
      <Sidebar v-if="settings.sidebarVisible && !ui.chromeHidden && !ui.shelfOpen && !reading.showingBook" />
      <main class="main">
        <ShelfView v-if="ui.shelfOpen" />
        <BookView v-else-if="reading.showingBook && reading.activeBook" :key="reading.activeBook.id" />
        <template v-else>
        <FormatToolbar v-if="settings.toolbarVisible && tabs.active?.kind === 'note' && !chatShown && !ui.chromeHidden" />
        <DiagramView v-if="tabs.active && diagramShown" v-show="!chatShown" :key="tabs.active.path" :tab="tabs.active" />
        <component
          v-if="tabs.active && isReadOnly(tabs.active.kind) && !tabs.restoring && !chatShown"
          :is="tabs.active.kind === 'html' ? HtmlView : ImageView"
          :key="tabs.active.path + ':' + (tabs.active.revision ?? 0)"
          :path="tabs.active.path"
        />
        <!-- 切到 AI 对话或别的笔记时，编辑器只隐藏不销毁，留下光标和阅读位置 -->
        <NoteEditor v-for="tab in shownNotes" v-show="tab.path === tabs.activePath && !chatShown" :key="tab.path" :tab="tab" />
        <div v-if="!tabs.active && !chatShown && !ui.chromeHidden" class="main-empty">
          <div class="start-note">
            <img src="/spark.png" alt="" width="57" height="57" />
            <h1>{{ vault.root ? vault.name : '欢迎使用 Spark' }}</h1>
            <p>{{ vault.root ? '选择一篇笔记继续阅读，或新建一篇。' : '选择一个文件夹作为笔记库，笔记将以 Markdown 文件保存。' }}</p>
            <div class="start-actions">
              <template v-if="vault.root">
                <button class="btn-primary" @click="vault.newNote()">新建笔记</button>
                <button class="plain-btn" @click="runCommand('search.focus')">搜索笔记</button>
              </template>
              <template v-else>
                <button class="btn-primary" @click="vault.pickAndOpen()"><Icon name="folder" />打开文件夹</button>
                <button class="plain-btn" @click="ui.vaultOpen = true">管理笔记库</button>
              </template>
            </div>
          </div>
        </div>
        <FindBar v-if="tabs.active && !isReadOnly(tabs.active.kind) && !chatShown" />
        <SheetBar v-if="book.activeBook && !chatShown" />
        <ChatView v-if="ui.chatOpen" v-show="chatShown" />
        </template>
        <StatusBar v-if="settings.statusbarVisible && !ui.chromeHidden && !ui.shelfOpen && (vault.root || reading.showingBook)" />
      </main>
    </div>
  </div>
  <ToolPanel v-if="panel" />
  <ContextMenu />
  <CommandPalette />
  <LinkPopover />
  <KeysDialog v-if="ui.keysOpen" />
  <GitDialog />
  <SettingsDialog />
  <WebdavPlanDialog />
  <ToastHost />
  <HistoryDialog />
  <TrashDialog />
  <VaultDialog />
  <GuideDialog />
  <AiNoConfigDialog />
  <AiSummaryDialog />
  <AiStructureDialog />
  <FlowGenDialog />
  <MindGenDialog />
</template>
