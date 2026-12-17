<script setup lang="ts">
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import FolderStamp from "./FolderStamp.vue";
import { styleOf } from "../lib/folderStyle";
import Icon from "./Icon.vue";
import type { MenuEntry } from "./MenuList.vue";
import { dirOf, isWithin, type TreeNode } from "../lib/api";
import { DRAG_MIME, dragging, dropTarget, endDrag, type DropWhere } from "../lib/treeDrag";
import { useVaultStore } from "../stores/vault";
import { useTabsStore } from "../stores/tabs";
import { useNoticeStore } from "../stores/notice";
import { useContextMenuStore } from "../stores/contextMenu";
import { fileManagerName, isMac } from "../lib/platform";
import { DOC_TAG, docKind, fileIcon, fileNameClass, imageParts, isImagePath } from "../lib/doctype";
import { imagePlaceDir } from "../lib/imageFile";
import { clipboardFiles } from "../editor/attachments";
import { newItems } from "../lib/newMenu";
import { bookOf } from "../lib/book";
import { useMindGenStore } from "../stores/mindGen";

defineProps<{ nodes: TreeNode[]; depth: number }>();
const emit = defineEmits<{ appearance: [node: TreeNode] }>();
const vault = useVaultStore();
const tabs = useTabsStore();
const ctxMenu = useContextMenuStore();

/** 表格簿在磁盘上是文件夹，但在文件树里像文件一样不能展开：点击打开它，停在上次看的那张表 */
const isFolder = (node: TreeNode) => node.isDir && !node.book;

function nameClass(node: TreeNode) {
  return isFolder(node) ? undefined : fileNameClass(node.path, !!node.book);
}

function click(node: TreeNode) {
  vault.selected = node.path;
  if (isFolder(node)) vault.toggle(node.path);
  else if (node.book || isImagePath(node.path)) void tabs.open(node.path);
  else void tabs.open(node.path, { preview: true });
}

function dblclick(node: TreeNode) {
  if (!node.isDir) void tabs.open(node.path);
}

function onKey(e: KeyboardEvent, node: TreeNode) {
  if (vault.renaming) return;
  if (e.key === "Enter") {
    e.preventDefault();
    if (isFolder(node)) vault.toggle(node.path);
    else void tabs.open(node.path);
  } else if (e.key === "F2") {
    e.preventDefault();
    vault.renaming = node.path;
  } else if (e.key === "Delete" || (isMac && e.metaKey && e.key === "Backspace")) {
    e.preventDefault();
    void vault.trash(node.path);
  }
}

async function copyPath(node: TreeNode) {
  try {
    await navigator.clipboard.writeText(vault.absolutePath(node.path));
  } catch (e) {
    useNoticeStore().report("复制路径失败", e);
  }
}

async function reveal(node: TreeNode) {
  try {
    await revealItemInDir(vault.absolutePath(node.path));
  } catch (e) {
    useNoticeStore().report(`在${fileManagerName}中显示失败`, e);
  }
}

function onMenu(e: MouseEvent, node: TreeNode) {
  vault.selected = node.path;
  const dir = isFolder(node) ? node.path : dirOf(node.path);
  const items: MenuEntry[] = [
    ...newItems(dir),
    ...(isFolder(node) ? [{ kind: "item", label: "文件夹外观", action: () => emit("appearance", node) } as MenuEntry] : []),
    ...(isFolder(node) ? [{ kind: "item", label: "添加图片", action: () => void vault.pickImages(node.path) } as MenuEntry] : []),
    { kind: "sep" },
    ...(docKind(node.path) === "note"
      ? [{ kind: "item", label: "用 AI 生成思维导图", action: () => useMindGenStore().start(node.path) } as MenuEntry, { kind: "sep" } as MenuEntry]
      : []),
    { kind: "item", label: "重命名", hint: "F2", action: () => (vault.renaming = node.path) },
    { kind: "item", label: "隐藏", action: () => vault.hide(node.path) },
    { kind: "item", label: "删除", hint: isMac ? "Cmd+Backspace" : "Delete", action: () => vault.trash(node.path) },
    { kind: "sep" },
    { kind: "item", label: vault.favorites.has(node.path) ? "取消收藏" : "收藏", action: () => vault.toggleFavorite(node.path) },
    { kind: "item", label: "复制路径", action: () => copyPath(node) },
    { kind: "item", label: isMac ? "在访达中显示" : "在资源管理器中打开", action: () => reveal(node) },
  ];
  ctxMenu.show(e, items);
}

/* ---------- 就地改名 ---------- */
let committing = false;

function renameSeed(node: TreeNode): string {
  return isImagePath(node.path) ? (imageParts(node.name)?.stem ?? node.name) : node.name;
}

async function commitRename(node: TreeNode, input: HTMLInputElement) {
  if (committing || vault.renaming !== node.path) return;
  committing = true;
  const value = input.value;
  vault.renaming = null;
  const rel = await vault.rename(node.path, value);
  committing = false;
  if (rel && !node.isDir && tabs.activePath === rel) vault.selected = rel;
}

function onRenameKey(e: KeyboardEvent, node: TreeNode) {
  e.stopPropagation();
  if (e.key === "Enter") {
    e.preventDefault();
    void commitRename(node, e.target as HTMLInputElement);
  } else if (e.key === "Escape") {
    e.preventDefault();
    vault.renaming = null;
  }
}

/* ---------- 拖拽 ---------- */
function onDragStart(e: DragEvent, node: TreeNode) {
  if (vault.renaming) return e.preventDefault();
  dragging.value = node.path;
  e.dataTransfer?.setData(DRAG_MIME, node.path);
  if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
}

function whereOf(e: DragEvent, node: TreeNode): DropWhere | null {
  const from = dragging.value;
  if (!from || isWithin(node.path, from)) return null;
  const el = e.currentTarget as HTMLElement;
  const ratio = (e.clientY - el.getBoundingClientRect().top) / el.offsetHeight;
  const custom = vault.sortKey === "custom";
  if (isFolder(node)) {
    if (custom && ratio < 0.25) return "before";
    if (custom && ratio > 0.75) return "after";
    return "into";
  }
  if (custom) return ratio < 0.5 ? "before" : "after";
  // 非自定义排序时，拖到笔记上等同于移入它所在的文件夹
  return dirOf(node.path) === dirOf(from) ? null : "into";
}

function externalFiles(e: DragEvent): boolean {
  return !dragging.value && !!e.dataTransfer?.types.includes("Files");
}

async function importExternal(e: DragEvent, node: TreeNode) {
  const files = clipboardFiles(e.dataTransfer);
  endDrag();
  const dir = imagePlaceDir(null, null, { path: node.path, isDir: isFolder(node), book: !!node.book });
  if (dir == null) {
    useNoticeStore().report("无法添加图片", "不能把图片放进表格簿");
    return;
  }
  await vault.addImageFiles(dir, files);
}

function onDragOver(e: DragEvent, node: TreeNode) {
  if (externalFiles(e)) {
    e.stopPropagation();
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = node.book ? "none" : "copy";
    dropTarget.value = node.book ? null : { path: node.path, where: "into" };
    return;
  }
  if (!dragging.value) return;
  // 不让事件冒泡到空白区域，否则会被当作“移到根目录”
  e.stopPropagation();
  const where = whereOf(e, node);
  if (!where) {
    dropTarget.value = null;
    return;
  }
  e.preventDefault();
  dropTarget.value = { path: node.path, where };
}

async function onDrop(e: DragEvent, node: TreeNode) {
  e.preventDefault();
  e.stopPropagation();
  if (externalFiles(e)) {
    await importExternal(e, node);
    return;
  }
  const from = dragging.value;
  const target = dropTarget.value;
  endDrag();
  if (!from || !target || target.path !== node.path) return;
  if (target.where === "into") await vault.move(from, isFolder(node) ? node.path : dirOf(node.path));
  else await vault.place(from, node.path, target.where);
}

function dropClass(node: TreeNode) {
  const t = dropTarget.value;
  if (!t || t.path !== node.path) return "";
  if (t.where === "into") return isFolder(node) ? "drop-into" : "";
  return `drop-${t.where}`;
}
</script>

<template>
  <template v-for="node in nodes" :key="node.path">
    <li
      class="row tree-node"
      :class="[
        {
          'is-active': node.book ? !!tabs.activePath && bookOf(tabs.activePath) === node.path : !node.isDir && node.path === tabs.activePath,
          'is-selected': node.path === vault.selected,
          'is-dragging': node.path === dragging,
          'is-folder': isFolder(node),
        },
        dropClass(node),
      ]"
      :style="{ '--d': depth }"
      role="treeitem"
      :aria-expanded="isFolder(node) ? vault.expanded.has(node.path) : undefined"
      tabindex="0"
      :title="node.path"
      :draggable="vault.renaming !== node.path"
      @click="click(node)"
      @dblclick="dblclick(node)"
      @keydown="onKey($event, node)"
      @contextmenu="onMenu($event, node)"
      @dragstart="onDragStart($event, node)"
      @dragover="onDragOver($event, node)"
      @drop="onDrop($event, node)"
      @dragend="endDrag()"
    >
      <Icon v-if="isFolder(node)" class="chev" :name="vault.expanded.has(node.path) ? 'down' : 'right'" />
      <button v-if="isFolder(node)" class="stamp-action" :title="'文件夹外观 · ' + node.name" @click.stop="emit('appearance', node)" @dblclick.stop @keydown.stop>
        <FolderStamp :appearance="styleOf(vault.folderStyles, node.path)" />
      </button>
      <Icon v-else class="entry-icon" :name="node.book ? 'book' : fileIcon(node.path)" />
      <input
        v-if="vault.renaming === node.path"
        class="row-rename"
        :value="renameSeed(node)"
        spellcheck="false"
        @click.stop
        @dblclick.stop
        @keydown="onRenameKey($event, node)"
        @blur="commitRename(node, $event.target as HTMLInputElement)"
      />
      <span v-if="vault.renaming === node.path && isImagePath(node.path)" class="row-ext">{{ imageParts(node.path)?.ext }}</span>
      <span v-else-if="vault.renaming !== node.path" class="name" :class="nameClass(node)">{{ node.name }}</span>
      <span v-if="!node.isDir && DOC_TAG[docKind(node.path) ?? 'note']" class="kind-tag">{{ DOC_TAG[docKind(node.path) ?? 'note'] }}</span>
      <Icon v-if="vault.favorites.has(node.path)" class="star" name="star" sm />
    </li>
    <ul v-if="isFolder(node) && vault.expanded.has(node.path)" role="group" class="tree-branch">
      <TreeRows :nodes="node.children" :depth="depth + 1" @appearance="emit('appearance', $event)" />
    </ul>
  </template>
</template>
