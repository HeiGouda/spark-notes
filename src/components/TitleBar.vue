<script setup lang="ts">
import { labels } from "../desktop/tools";
import { timer, timeText, phases } from "../desktop/clock";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { getCurrentWindow } from "@tauri-apps/api/window";
import Icon from "./Icon.vue";
import MenuList, { type MenuEntry } from "./MenuList.vue";
import { runCommand, shortcutOf, tipFor } from "../lib/commands";
import { displayShortcut } from "../lib/shortcut";
import { isMac } from "../lib/platform";
import { useSettingsStore } from "../stores/settings";
import { useTabsStore, type Tab } from "../stores/tabs";
import { useBookStore } from "../stores/book";
import { bookName } from "../lib/book";
import { fileNameClass, openIcon } from "../lib/doctype";
import { useNoticeStore } from "../stores/notice";
import { NEED_VAULT_FOR_SYNC, useVaultStore } from "../stores/vault";
import { useGitStore } from "../stores/git";
import { useWebdavStore } from "../stores/webdav";
import { useUiStore } from "../stores/ui";
import { useReadingStore } from "../stores/reading";
import { useContextMenuStore } from "../stores/contextMenu";
import { THEMES, isDarkTheme, themeCommandId, themeName } from "../lib/themes";
import { detachTab } from "../lib/detachWindow";

const settings = useSettingsStore();
const tabs = useTabsStore();
const book = useBookStore();
const vault = useVaultStore();
const git = useGitStore();
const webdav = useWebdavStore();
const ui = useUiStore();
const reading = useReadingStore();
const ctxMenu = useContextMenuStore();
const win = getCurrentWindow();
const menuOpen = ref(false);
const menuHost = ref<HTMLElement | null>(null);

const toolsOpen = ref(false);
const toolsHost = ref<HTMLElement | null>(null);
const toolItems: MenuEntry[] = Object.entries(labels).map(([key, label]) => ({ kind: "item", label, command: "tool." + key }));

const MENU: MenuEntry[] = [
  { kind: "sub", label: "工具", items: toolItems },
  {
    kind: "sub", label: "文件", items: [
      { kind: "item", label: "新建笔记", command: "file.newNote" },
      { kind: "item", label: "新建思维导图", command: "file.newMind" },
      { kind: "item", label: "新建流程图", command: "file.newFlow" },
      { kind: "item", label: "新建表格簿", command: "file.newBook" },
      { kind: "item", label: "新建文件夹", command: "file.newFolder" },
      { kind: "sep" },
      { kind: "item", label: "打开笔记库…", command: "file.openVault" },
      { kind: "item", label: "切换笔记库", command: "file.switchVault" },
      { kind: "sep" },
      { kind: "item", label: "导入笔记库", command: "file.importVault" },
      { kind: "item", label: "导出笔记库", command: "file.exportVault" },
      { kind: "sep" },
      { kind: "item", label: "历史版本", command: "file.history" },
      { kind: "item", label: "回收站", command: "file.trash" },
      { kind: "sep" },
      { kind: "item", label: "立即保存", command: "file.save" },
      { kind: "item", label: "关闭标签页", command: "tab.close" },
      { kind: "item", label: "退出", command: "file.quit" },
    ],
  },
  {
    kind: "sub", label: "编辑", items: [
      { kind: "item", label: "撤销", command: "edit.undo" },
      { kind: "item", label: "重做", command: "edit.redo" },
      { kind: "sep" },
      { kind: "item", label: "剪切", command: "edit.cut" },
      { kind: "item", label: "复制", command: "edit.copy" },
      { kind: "item", label: "粘贴", command: "edit.paste" },
      { kind: "sep" },
      { kind: "item", label: "查找", command: "edit.find" },
      { kind: "item", label: "替换", command: "edit.replace" },
    ],
  },
  {
    kind: "sub", label: "视图", items: [
      { kind: "item", label: "显示侧栏", command: "view.toggleSidebar", checked: () => settings.sidebarVisible },
      { kind: "item", label: "打开书架", command: "shelf.toggle", checked: () => ui.shelfOpen },
      { kind: "item", label: "显示格式工具栏", command: "view.toggleToolbar", checked: () => settings.toolbarVisible },
      { kind: "item", label: "显示状态栏", command: "view.toggleStatusbar", checked: () => settings.statusbarVisible },
      { kind: "item", label: "一键隐藏", command: "view.hideChrome" },
      { kind: "item", label: "老板键", command: "app.boss" },
      { kind: "item", label: "正文自适应宽度", command: "view.toggleDocWidth", checked: () => settings.editorWidthMode === "fill" },
      { kind: "sep" },
      {
        kind: "sub", label: "主题", items: THEMES.flatMap((t, i): MenuEntry[] => [
          ...(t.dark && !THEMES[i - 1].dark ? [{ kind: "sep" } as const] : []),
          { kind: "item", label: t.name, command: themeCommandId(t.id), checked: () => settings.theme === t.id },
        ]),
      },
      { kind: "sep" },
      { kind: "item", label: "放大", command: "view.zoomIn" },
      { kind: "item", label: "缩小", command: "view.zoomOut" },
      { kind: "item", label: "重置缩放", command: "view.zoomReset" },
    ],
  },
  {
    kind: "sub", label: "帮助", items: [
      { kind: "item", label: "操作指南", command: "help.guide" },
      { kind: "sep" },
      { kind: "item", label: "命令面板", command: "palette.commands" },
      { kind: "item", label: "快捷键设置", command: "help.shortcuts" },
      { kind: "item", label: "关于", command: "help.about" },
      { kind: "item", label: "打开日志目录" },
    ],
  },
];

const tabListOpen = ref(false);
const tabListHost = ref<HTMLElement | null>(null);
const syncHost = ref<HTMLElement | null>(null);
const syncMenu = ref<{ x: number; y: number } | null>(null);

function onDocDown(e: MouseEvent) {
  if (!toolsHost.value?.contains(e.target as Node)) toolsOpen.value = false;
  if (tabListOpen.value && !tabListHost.value?.contains(e.target as Node)) tabListOpen.value = false;
  if (menuOpen.value && menuHost.value && !menuHost.value.contains(e.target as Node)) menuOpen.value = false;
  if (syncMenu.value && syncHost.value && !syncHost.value.contains(e.target as Node)) syncMenu.value = null;
}

function openSyncMenu(e: MouseEvent) {
  if (syncMenu.value) {
    syncMenu.value = null;
    return;
  }
  const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
  const scale = 100 / settings.zoom;
  syncMenu.value = { x: Math.max(4, rect.right * scale - 260), y: rect.bottom * scale + 4 };
}

function syncAction(fn: () => unknown) {
  syncMenu.value = null;
  void fn();
}

function openSyncSettings() {
  ui.settingsSection = "sync";
  ui.settingsOpen = true;
}
onMounted(() => {
  document.addEventListener("mousedown", onDocDown, true);
  document.addEventListener("keydown", onEsc, true);
});
onBeforeUnmount(() => {
  document.removeEventListener("mousedown", onDocDown, true);
  document.removeEventListener("keydown", onEsc, true);
});

function gitSyncActive() {
  return webdav.mode === "git" || (!webdav.configured && git.isRepo);
}

function onSync(e: MouseEvent) {
  if (!vault.requireForSync()) return;
  if (webdav.mode === "webdav") {
    openSyncMenu(e);
    return;
  }
  if (gitSyncActive()) {
    void git.syncFromTitle();
    return;
  }
  openSyncSettings();
}

async function run(id: string) {
  try {
    await runCommand(id);
  } catch (e) {
    useNoticeStore().report("执行命令失败", e);
  }
}

async function winAction(fn: () => Promise<void>) {
  try {
    await fn();
  } catch (e) {
    useNoticeStore().report("窗口操作失败", e);
  }
}

/** 顶部标签页只排笔记。阅读是单独一页，不进这条。 */
const items = computed(() => {
  const seen = new Set<string>();
  const docs: { key: string; group: string; tab: Tab; idx: number; book: boolean; name: string }[] = [];
  tabs.tabs.forEach((tab, idx) => {
    const group = tabs.groupKey(tab.path);
    if (seen.has(group)) return;
    seen.add(group);
    const book = group !== tab.path;
    docs.push({ key: `d:${group}`, group, tab, idx, book, name: book ? bookName(group) : tab.name });
  });
  return docs;
});

const bare = computed(() => ui.shelfOpen || reading.showingBook);
const hasSidebar = computed(() => settings.sidebarVisible && !bare.value);
const synced = computed(() => webdav.mode === "webdav" && webdav.badge === "ok");
const strip = ref<HTMLElement | null>(null);

function revealTab() {
  strip.value?.querySelector(".tab.is-active")?.scrollIntoView({ inline: "nearest", block: "nearest" });
}
watch([() => tabs.activePath, () => ui.mainView, bare, hasSidebar, () => items.value.length], revealTab, { flush: "post" });
onMounted(() => {
  revealTab();
  window.addEventListener("resize", revealTab);
});
onBeforeUnmount(() => window.removeEventListener("resize", revealTab));

function scrollTabs(e: WheelEvent) {
  if (e.ctrlKey || e.shiftKey || e.deltaX || !strip.value || !e.deltaY) return;
  strip.value.scrollLeft += e.deltaY;
}

function isActiveItem(item: (typeof items.value)[number]) {
  if (bare.value || ui.mainView !== "note") return false;
  return !!tabs.activePath && tabs.groupKey(tabs.activePath) === item.group;
}

function activateItem(item: (typeof items.value)[number]) {
  ui.showNotes();
  reading.showNotes();
  if (item.book) void book.openBook(item.group);
  else tabs.activate(item.tab.path);
}

function closeStrip(list: (typeof items.value)[number][]) {
  const groups = new Set(list.map((i) => i.group));
  const paths = tabs.tabs.filter((t) => groups.has(tabs.groupKey(t.path))).map((t) => t.path);
  if (paths.length) void tabs.closeMany(paths);
}

function onTabMouseUp(e: MouseEvent, item: (typeof items.value)[number]) {
  if (e.button !== 1) return;
  void tabs.closeGroup(item.tab.path);
}

function onTabMenu(e: MouseEvent, item: (typeof items.value)[number]) {
  const at = items.value.findIndex((i) => i.key === item.key);
  const others = items.value.filter((i) => i.key !== item.key);
  const right = items.value.slice(at + 1);
  ctxMenu.show(e, [
    { kind: "item", label: "关闭", hint: displayShortcut(shortcutOf("tab.close")), action: () => onTabMouseUp(new MouseEvent("mouseup", { button: 1 }), item) },
    { kind: "item", label: "关闭其他", action: () => closeStrip(others), disabled: items.value.length < 2 },
    { kind: "item", label: "关闭右侧", action: () => closeStrip(right), disabled: at === items.value.length - 1 },
    { kind: "sep" },
    {
      kind: "item",
      label: "固定标签页",
      action: () => tabs.pin(item.tab.path),
      disabled: item.book || !item.tab.preview,
    },
    {
      kind: "item",
      label: "在文件树中定位",
      action: () => { vault.reveal(item.group); vault.selected = item.group; },
    },
  ]);
}

const dragFrom = ref<number | null>(null);
const dropAt = ref<number | null>(null);
let droppedOnTab = false;

function onTabDragStart(e: DragEvent, idx: number) {
  dragFrom.value = idx;
  droppedOnTab = false;
  e.dataTransfer?.setData("application/x-ttnote-tab", String(idx));
  if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
}

function onTabDragOver(e: DragEvent, idx: number) {
  if (dragFrom.value === null) return;
  e.preventDefault();
  dropAt.value = idx;
}

function onTabDrop(idx: number) {
  droppedOnTab = true;
  const from = dragFrom.value;
  dragFrom.value = dropAt.value = null;
  if (from === null || from === idx) return;
  const a = items.value[from];
  const b = items.value[idx];
  if (a && b) tabs.reorder(a.idx, b.idx);
}

function onTabDragEnd(item: (typeof items.value)[number]) {
  const started = dragFrom.value !== null;
  const reorder = droppedOnTab;
  droppedOnTab = false;
  dragFrom.value = dropAt.value = null;
  if (!started || reorder) return;
  if (item.tab.draft) {
    useNoticeStore().inform("这篇还没保存到文件，不能拖出去");
    return;
  }
  const path = item.book ? item.group : item.tab.path;
  void detachTab(path, item.name);
}

function onEsc(e: KeyboardEvent) {
  if (e.key !== "Escape") return;
  if (!menuOpen.value && !syncMenu.value && !tabListOpen.value) return;
  tabListOpen.value = false;
  menuOpen.value = false;
  syncMenu.value = null;
  e.preventDefault();
}
</script>

<template>
  <header class="titlebar" :class="{ 'with-sidebar': hasSidebar, 'is-mac': isMac }" data-tauri-drag-region>
    <div ref="menuHost" class="tb-left" data-tauri-drag-region>
      <img class="tb-logo" src="/spark.png" alt="Spark" width="31" height="31" draggable="false" />
      <strong v-if="hasSidebar" class="wordmark" data-tauri-drag-region>Spark</strong>
      <button class="btn" :class="{ 'is-active': menuOpen }" title="菜单" @click="menuOpen = !menuOpen"><Icon name="menu" /></button>
      <MenuList v-if="menuOpen" :items="MENU" @done="menuOpen = false" />
      <button v-if="!hasSidebar" class="btn" :class="{ 'is-active': ui.shelfOpen }" :title="tipFor('打开书架', 'shelf.toggle')" @click="run('shelf.toggle')"><Icon name="book" /></button>
      <button v-if="!bare" class="btn" :title="tipFor('显示/隐藏侧栏', 'view.toggleSidebar')" @click="run('view.toggleSidebar')"><Icon name="sidebar" /></button>
    </div>
    <div v-if="!bare && vault.root" class="history-buttons" data-tauri-drag-region>
      <button class="btn" :title="tipFor('后退', 'nav.back')" :disabled="!tabs.canBack" @click="run('nav.back')"><Icon name="left" /></button>
      <button class="btn" :title="tipFor('前进', 'nav.forward')" :disabled="!tabs.canForward" @click="run('nav.forward')"><Icon name="right" /></button>
    </div>
    <div v-if="!bare" ref="strip" class="tabs" role="tablist" @wheel.passive="scrollTabs">
      <button
        v-if="ui.chatOpen"
        class="tab"
        :class="{ 'is-active': ui.mainView === 'chat' }"
        role="tab"
        :aria-selected="ui.mainView === 'chat'"
        title="AI 对话"
        @click="run('ai.chat')"
        @mouseup="$event.button === 1 && ui.closeChat()"
      >
        <Icon name="sparkle" class="tab-kind" /><span class="name">AI 对话</span>
        <span class="x" :title="tipFor('关闭', 'tab.close')" @click.stop="ui.closeChat()"><Icon name="close" sm /></span>
      </button>
      <button
        v-for="(item, index) in items"
        :key="item.key"
        class="tab"
        :class="{ 'is-active': isActiveItem(item), 'is-preview': !item.book && item.tab.preview, 'is-drop': dropAt === index && dragFrom !== index }"
        role="tab"
        :aria-selected="isActiveItem(item)"
        :title="item.name"
        draggable="true"
        @click="activateItem(item)"
        @dblclick="!item.book && tabs.pin(item.tab.path)"
        @mouseup="onTabMouseUp($event, item)"
        @contextmenu="onTabMenu($event, item)"
        @dragstart="onTabDragStart($event, index)"
        @dragover="onTabDragOver($event, index)"
        @drop.prevent="onTabDrop(index)"
        @dragend="onTabDragEnd(item)"
      >
        <Icon v-if="item.book" class="tab-kind" name="book" sm />
        <Icon v-else class="tab-kind" :name="openIcon(item.tab.kind)" sm />
        <span class="name" :class="fileNameClass(item.group, item.book)">{{ item.name }}</span>
        <span class="x" :title="tipFor('关闭', 'tab.close')" @click.stop="tabs.closeGroup(item.tab.path)"><Icon name="close" sm /></span>
      </button>
    </div>
    <div v-if="!bare && items.length + Number(ui.chatOpen) > 1" ref="tabListHost" class="tab-picker">
      <button class="btn" title="切换标签页" :aria-expanded="tabListOpen" @click="tabListOpen = !tabListOpen"><Icon name="down" sm /></button>
      <div v-if="tabListOpen" class="menu tab-picker-list" role="menu" @click="tabListOpen = false">
        <button v-if="ui.chatOpen" class="menu-item" role="menuitem" @click="run('ai.chat')">AI 对话</button>
        <button v-for="entry in items" :key="entry.key" class="menu-item" role="menuitem" :title="entry.name" @click="activateItem(entry)">
          <span class="mark"><Icon v-if="isActiveItem(entry)" name="check" sm /></span><span class="label" :class="fileNameClass(entry.group, entry.book)">{{ entry.name }}</span>
        </button>
      </div>
    </div>
    <button v-if="!bare && vault.root" class="btn tab-add" :title="tipFor('新建笔记', 'file.newNote')" :disabled="!vault.root" @click="run('file.newNote')"><Icon name="plus" /></button>
    <div class="tb-drag" data-tauri-drag-region />
    <div class="tb-right" data-tauri-drag-region>
      <button v-if="timer.duration||timer.done" class="tool-clock" @click="run('tool.timer')">{{timer.done || (timer.left?'已暂停':phases[timer.phase])+' '+timeText}}</button>
      <div ref="toolsHost" style="position:relative" @keydown.esc="toolsOpen = false">
        <button class="btn" title="工具" :aria-expanded="toolsOpen" @click="toolsOpen = !toolsOpen"><svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor"><rect v-for="i in 4" :key="i" :x="3+((i-1)%2)*10" :y="i>2?13:3" width="7" height="7" rx="2"/></svg></button>
        <MenuList v-if="toolsOpen" style="right:0;left:auto;top:36px" :items="toolItems" @mousedown.prevent @done="toolsOpen=false"/>
      </div>
      <div v-if="!bare" ref="syncHost" class="sync-host">
        <button class="btn sync" :class="{ 'is-active': syncMenu }" :title="syncMenu ? undefined : !vault.root ? NEED_VAULT_FOR_SYNC : (webdav.mode === 'webdav' ? webdav.title : (gitSyncActive() ? git.syncTitle : '尚未配置同步\n点击打开同步设置'))" @click="onSync($event)">
          <template v-if="synced"><Icon name="cloud-ok" /><span class="sync-label">已同步</span></template>
          <Icon v-else name="sync" />
          <span v-if="!synced && webdav.mode === 'webdav' && webdav.badge !== 'unknown'" class="dot" :class="webdav.badge === 'failed' ? 'is-bad' : `is-${webdav.badge}`" />
          <span v-else-if="gitSyncActive() && git.dirty" class="dot git-dirty" />
        </button>
        <div v-if="syncMenu" class="menu sync-menu" role="menu" :style="{ left: `${syncMenu.x}px`, top: `${syncMenu.y}px` }">
          <div class="sync-status" :class="{ 'is-bad': webdav.failed || webdav.preview?.guard }">
            <template v-if="webdav.busy === 'upload'">正在上传…</template>
            <template v-else-if="webdav.busy === 'download'">正在从云端同步…</template>
            <template v-else-if="webdav.busy === 'check'">正在检查云端…</template>
            <template v-else-if="webdav.preview?.guard">{{ webdav.preview.guard }}</template>
            <template v-else-if="webdav.failed">上次操作失败：{{ webdav.failed }}</template>
            <template v-else>{{ webdav.lastSyncText }}</template>
          </div>
          <div class="menu-sep" />
          <button class="menu-item" role="menuitem" :disabled="!!webdav.busy" @click="syncAction(() => webdav.start('upload'))">
            <span class="mark"><Icon name="push" sm /></span>
            <span class="label">上传本地改动</span>
            <span class="hint">{{ webdav.uploadCount ? webdav.uploadCount : webdav.localDirty ? "有改动" : "" }}</span>
          </button>
          <button class="menu-item" role="menuitem" :disabled="!!webdav.busy" @click="syncAction(() => webdav.start('download'))">
            <span class="mark"><Icon name="pull" sm /></span>
            <span class="label">从云端同步</span>
            <span class="hint">{{ webdav.downloadCount || "" }}</span>
          </button>
          <button class="menu-item" role="menuitem" :disabled="!!webdav.busy" @click="syncAction(() => webdav.check(true))">
            <span class="mark" />
            <span class="label">检查云端更新</span>
            <span class="hint" />
          </button>
          <div class="menu-sep" />
          <button class="menu-item" role="menuitem" @click="syncAction(openSyncSettings)">
            <span class="mark"><Icon name="settings" sm /></span>
            <span class="label">同步设置</span>
            <span class="hint" />
          </button>
        </div>
      </div>
      <button v-if="!bare && (!hasSidebar || ui.view === 'search')" class="btn" :title="tipFor('全文搜索', 'search.focus')" :disabled="!vault.root" @click="run('search.focus')"><Icon name="search" /></button>
      <button class="btn" :title="tipFor(`切换到${themeName(settings.toggleThemeTarget)}`, 'view.toggleNight')" @click="run('view.toggleNight')">
        <Icon :name="isDarkTheme(settings.theme) ? 'sun' : 'moon'" />
      </button>
      <button v-if="!hasSidebar" class="btn" :title="tipFor('设置', 'app.settings')" @click="run('app.settings')"><Icon name="settings" /></button>
    </div>
    <div v-if="!isMac" class="win">
      <button title="最小化" @click="winAction(() => win.minimize())"><Icon name="min" /></button>
      <button title="最大化" @click="winAction(() => win.toggleMaximize())"><Icon name="max" /></button>
      <button class="close" title="关闭" @click="winAction(() => win.close())"><Icon name="close" /></button>
    </div>
  </header>
</template>
