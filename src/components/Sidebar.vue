<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import Icon from "./Icon.vue";
import FolderDialog from "./FolderDialog.vue";
import type { TreeNode } from "../lib/api";
import TreeRows from "./TreeRows.vue";
import MenuList, { type MenuEntry } from "./MenuList.vue";
import { tipFor, shortcutOf, runCommand } from "../lib/commands";
import { displayShortcut } from "../lib/shortcut";
import { dirOf } from "../lib/api";
import { clipboardFiles } from "../editor/attachments";
import { scrollItemToCenter } from "../lib/deskShelf";
import { newItems } from "../lib/newMenu";
import { dragging, dropTarget, endDrag } from "../lib/treeDrag";
import { useVaultStore } from "../stores/vault";
import { useTabsStore } from "../stores/tabs";
import { useContextMenuStore } from "../stores/contextMenu";
import { useSettingsStore, type SortKey } from "../stores/settings";
import { useUiStore, type SidebarView } from "../stores/ui";
import SearchView from "./SearchView.vue";
import TagsView from "./TagsView.vue";
import FavoritesView from "./FavoritesView.vue";
import OutlineView from "./OutlineView.vue";
import ScmView from "./ScmView.vue";
import ChatList from "./ChatList.vue";
import { useGitStore } from "../stores/git";
import { useWebdavStore } from "../stores/webdav";
import { useNoticeStore } from "../stores/notice";

const vault = useVaultStore();
const styling = ref<TreeNode | null>(null);
watch(() => vault.root, () => { styling.value = null; });
const tabs = useTabsStore();
const ui = useUiStore();
const git = useGitStore();
const settings = useSettingsStore();
const webdav = useWebdavStore();

const titles: Record<SidebarView, string> = {
  files: "文件", search: "全文搜索", favorites: "我的收藏", tags: "标签",
  outline: "大纲", scm: "版本控制", chat: "AI 对话",
};
/** 同步方式选了 WebDAV 时不显示版本控制 */
const scmHidden = computed(() => webdav.mode === "webdav");

watch([scmHidden, () => ui.view], ([hidden, view]) => {
  if (hidden && view === "scm") ui.view = "files";
}, { immediate: true });
/** 点左栏其他视图即回到笔记（需求文档 5.17） */
function pickView(id: SidebarView) {
  ui.showNotes();
  if (id === "search") ui.search();
  else ui.view = id;
}

function run(id: string) {
  runCommand(id).catch((e) => useNoticeStore().report("执行命令失败", e));
}

const ctxMenu = useContextMenuStore();
const treeEl = ref<HTMLElement | null>(null);
const sortAt = ref<{ x: number; y: number } | null>(null);

const SORTS: [SortKey, string][] = [
  ["name", "名称"],
  ["modified", "修改时间"],
  ["created", "创建时间"],
  ["custom", "自定义（拖拽排序）"],
];

function sortItems(): MenuEntry[] {
  return [
    ...SORTS.map(([key, label]): MenuEntry => ({
      kind: "item", label, checked: () => vault.sortKey === key, action: () => vault.setSort(key),
    })),
    { kind: "sep" },
    { kind: "item", label: "升序", checked: () => !vault.sortDesc, disabled: vault.sortKey === "custom", action: () => vault.setSort(vault.sortKey, false) },
    { kind: "item", label: "降序", checked: () => vault.sortDesc, disabled: vault.sortKey === "custom", action: () => vault.setSort(vault.sortKey, true) },
  ];
}

function toggleSortMenu(e: MouseEvent) {
  if (sortAt.value) {
    sortAt.value = null;
    return;
  }
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
  sortAt.value = { x: r.left, y: r.bottom + 4 };
}

function closeOnEscape(e: KeyboardEvent) {
  if (e.key !== "Escape") return;
  sortAt.value = null;
  newAt.value = null;
}

function onSortOutside(e: MouseEvent) {
  const t = e.target as HTMLElement;
  if (sortAt.value && !t.closest(".sort-menu, .sort-btn")) sortAt.value = null;
  if (newAt.value && !t.closest(".new-menu, .new-btn")) newAt.value = null;
}
onMounted(() => {
  document.addEventListener("mousedown", onSortOutside, true);
  document.addEventListener("keydown", closeOnEscape, true);
});
onBeforeUnmount(() => {
  document.removeEventListener("mousedown", onSortOutside, true);
  document.removeEventListener("keydown", closeOnEscape, true);
});

function onBlankMenu(e: MouseEvent) {
  vault.selected = null;
  ctxMenu.show(e, [
    ...newItems(""),
    { kind: "item", label: "添加图片或 HTML", action: () => void vault.pickPreviewFiles() },
  ]);
}

const newAt = ref<{ x: number; y: number } | null>(null);

function toggleNewMenu(e: MouseEvent) {
  if (newAt.value) {
    newAt.value = null;
    return;
  }
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
  newAt.value = { x: (e.currentTarget as HTMLElement).parentElement?.getBoundingClientRect().left ?? r.left, y: r.bottom + 4 };
}

function onBlankClick(e: MouseEvent) {
  if (e.target === treeEl.value) vault.selected = null;
}

/** 拖到空白处：目录内部的项移到根目录；从外部拖来的图片或 HTML 按新建笔记的位置复制进去 */
function onBlankDragOver(e: DragEvent) {
  if (!dragging.value && e.dataTransfer?.types.includes("Files")) {
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    dropTarget.value = null;
    return;
  }
  if (!dragging.value || dirOf(dragging.value) === "") return;
  e.preventDefault();
  dropTarget.value = null;
}

async function onBlankDrop(e: DragEvent) {
  e.preventDefault();
  if (!dragging.value && e.dataTransfer?.files?.length) {
    endDrag();
    await vault.addPreviewFiles(vault.targetDir(), clipboardFiles(e.dataTransfer));
    return;
  }
  const from = dragging.value;
  endDrag();
  if (from) await vault.move(from, "");
}

function onTreePaste(e: ClipboardEvent) {
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
  const files = clipboardFiles(e.clipboardData);
  if (!files.length) return;
  e.preventDefault();
  void vault.addPreviewFiles(vault.targetDir(), files);
}

/** 当前笔记在树中自动定位：打开侧栏或切回文件视图时居中定位，已在文件视图内切换时保持可见 */
async function centerActiveRow() {
  await nextTick();
  const active = treeEl.value?.querySelector<HTMLElement>(".row.is-active");
  scrollItemToCenter(treeEl.value, active);
}

onMounted(() => {
  if (ui.view === "files") void centerActiveRow();
});

watch(
  () => [tabs.activePath, ui.view] as const,
  ([_path, view], prev) => {
    if (view !== "files") return;
    if (!prev || prev[1] !== "files") {
      void centerActiveRow();
      return;
    }
    void nextTick(() => treeEl.value?.querySelector(".row.is-active")?.scrollIntoView({ block: "nearest" }));
  },
);

/** 新建或按 F2 后进入改名状态时聚焦输入框并全选 */
watch(
  () => vault.renaming,
  async (path) => {
    if (!path) return;
    await nextTick();
    const input = treeEl.value?.querySelector<HTMLInputElement>(".row-rename");
    input?.scrollIntoView({ block: "nearest" });
    input?.focus();
    input?.select();
  },
);
</script>

<template>
  <aside class="sidebar">
    <nav v-if="ui.view === 'files'" class="views" aria-label="侧栏视图">
      <div v-if="vault.root" class="side-create">
        <button class="write" :title="tipFor('新建笔记', 'file.newNote')" @click="run('file.newNote')"><Icon name="plus" />新建笔记</button>
        <button class="new-btn" title="更多新建方式" aria-label="更多新建方式" :aria-expanded="!!newAt" @click="toggleNewMenu"><Icon name="down" sm /></button>
      </div>
      <button v-if="vault.root" class="search-entry" :title="tipFor('全文搜索', 'search.focus')" @click="pickView('search')">
        <Icon name="search" /><span>搜索笔记</span><kbd>{{ displayShortcut(shortcutOf("search.focus")) }}</kbd>
      </button>
      <div class="quick-views">
        <button v-if="vault.root" class="row" @click="pickView('favorites')"><Icon name="star" />我的收藏</button>
        <button v-if="vault.root" class="row" @click="pickView('tags')"><Icon name="tag" />标签</button>
        <button v-else class="row" @click="run('file.switchVault')"><Icon name="folder" />笔记库</button>
        <button class="row" :title="tipFor('打开书架', 'shelf.toggle')" @click="run('shelf.toggle')"><Icon name="books" />书架</button>
      </div>
    </nav>
    <div v-else class="view-head">
      <button class="btn" title="返回文件" @click="pickView('files')"><Icon name="left" /></button>
      <strong>{{ titles[ui.view] }}</strong>
      <button v-if="ui.view !== 'search'" class="btn" :title="tipFor('全文搜索', 'search.focus')" :disabled="!vault.root" @click="pickView('search')"><Icon name="search" /></button>
    </div>
    <template v-if="ui.view === 'chat'"><ChatList /></template>
    <template v-else-if="vault.root && ui.view === 'search'"><SearchView /></template>
    <template v-else-if="vault.root && ui.view === 'tags'"><TagsView /></template>
    <template v-else-if="vault.root && ui.view === 'favorites'"><FavoritesView /></template>
    <template v-else-if="vault.root && ui.view === 'outline'"><OutlineView /></template>
    <template v-else-if="vault.root && ui.view === 'scm' && !scmHidden"><ScmView /></template>
    <template v-else-if="vault.root">
      <div class="tree-head">
        <button class="vault" :title="vault.root + ' · 切换笔记库'" @click="run('file.switchVault')"><Icon name="down" sm /><span>{{ vault.name }}</span></button>
        <button class="btn" :title="tipFor('新建文件夹', 'file.newFolder')" @click="vault.newFolder()"><Icon name="folder-plus" sm /></button>
        <button class="btn sort-btn" :class="{ 'is-active': sortAt }" title="排序方式" @click="toggleSortMenu"><Icon name="sort" sm /></button>
        <button class="btn" title="全部折叠" @click="vault.collapseAll()"><Icon name="collapse" sm /></button>
      </div>
      <ul
        ref="treeEl"
        class="tree"
        role="tree"
        @click="onBlankClick"
        @contextmenu.self="onBlankMenu"
        @dragover="onBlankDragOver"
        @drop="onBlankDrop"
        @paste="onTreePaste"
      >
        <TreeRows :nodes="vault.sortedTree" :depth="0" @appearance="styling = $event" />
      </ul>
    </template>
    <div v-if="vault.loadError && ui.view !== 'chat'" class="side-error">{{ vault.loadError }}</div>
    <div class="side-foot">
      <button class="row" :class="{ 'is-active': ui.view === 'chat' }" type="button" :title="tipFor('AI 对话', 'ai.chat')" @click="run('ai.chat')">
        <Icon name="sparkle" /><span class="name">AI 对话</span>
      </button>
      <button v-if="tabs.active && (!settings.toolbarVisible || tabs.active.kind !== 'note' || ui.mainView === 'chat')" class="btn" title="笔记大纲" :class="{ 'is-active': ui.view === 'outline' }" @click="pickView(ui.view === 'outline' ? 'files' : 'outline')"><Icon name="outline2" /></button>
      <button v-if="vault.root && !scmHidden" class="btn" title="版本控制" :class="{ 'is-active': ui.view === 'scm' }" @click="pickView(ui.view === 'scm' ? 'files' : 'scm')">
        <Icon name="git" /><span v-if="git.badge" class="view-badge">{{ git.badge }}</span>
      </button>
      <button class="btn" :title="tipFor('设置', 'app.settings')" @click="run('app.settings')"><Icon name="gear" /></button>
    </div>
    <MenuList v-if="sortAt" class="sort-menu" :items="sortItems()" :at="sortAt" @done="sortAt = null" />
    <MenuList v-if="newAt" class="new-menu" :items="newItems()" :at="newAt" @done="newAt = null" />
  </aside>
  <FolderDialog v-if="styling" :node="styling" @close="styling = null" />
</template>
