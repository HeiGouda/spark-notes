<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { convertFileSrc } from "@tauri-apps/api/core";
import type { TreeNode } from "../../lib/api";
import type { SortConfig } from "../../lib/treeSort";
import Icon from "../Icon.vue";
import FolderStamp from "../../components/FolderStamp.vue";
import { styleOf } from "../../lib/folderStyle";
import StatusLine from "../StatusLine.vue";
import { DOC_TAG, docKind, fileNameClass, isImagePath, type DocKind } from "../../lib/doctype";
import type { IconName } from "../icons";
import { favoriteNotes, folderItems, folderLabel, recentOpened, timeLabel } from "../browse";
import { useMobile } from "../store";
import { addBackInterceptor, back, go, open, openDoc, toast } from "../nav";
import { askWithCheck } from "../dialog";
import { mobileApi } from "../api";

const props = defineProps<{ path: string }>();
const store = useMobile();

const synced = computed(() => (store.currentId ? (store.meta[store.currentId]?.lastSyncMs ?? 0) > 0 : false));
const filter = ref<"all" | "star">("all");
const sorting = ref(false);
// 本次浏览可临时排序，不改动从电脑同步的排序配置。
const sorts: { label: string; config?: SortConfig }[] = [
  { label: "跟随电脑" },
  { label: "按名称", config: { key: "name", desc: false } },
  { label: "最近修改", config: { key: "modified", desc: true } },
  { label: "最近创建", config: { key: "created", desc: true } },
];
const sortIndex = ref(0);
const items = computed(() => folderItems(store.tree, props.path, store.order, sorts[sortIndex.value].config ?? store.sort));
const favs = computed(() => (props.path ? [] : favoriteNotes(store.tree, store.favorites)));
const favSet = computed(() => new Set(store.favorites));
const showingFavorites = computed(() => !props.path && filter.value === "star");
const visible = computed(() => showingFavorites.value ? favs.value : items.value);
const latest = computed(() => {
  if (props.path || !store.currentId) return;
  const recent = store.recent[store.currentId];
  return recent?.length ? recentOpened(store.tree, recent)[0] : undefined;
});
const recentCover = computed(() => {
  const path = latest.value?.node.path;
  if (!path || !store.root) return "";
  if (isImagePath(path)) return convertFileSrc(`${store.root}/${path}`);
  return store.recentImage?.path === path ? store.recentImage.src : "";
});
const coverFailed = ref(false);
watch(recentCover, () => { coverFailed.value = false; });
watch(() => store.currentId, () => {
  filter.value = "all";
  sortIndex.value = 0;
});
const title = computed(() => props.path.slice(props.path.lastIndexOf("/") + 1));
const crumbs = computed(() => [store.current?.name ?? "", ...props.path.split("/").slice(0, -1)].join(" / "));

function kindOf(n: TreeNode): DocKind {
  return docKind(n.path) ?? "note";
}

/** 表格簿在磁盘上是文件夹，但这里像文件一样直接打开 */
const isFolder = (n: TreeNode) => n.isDir && !n.book;

function nameClass(n: TreeNode) {
  return isFolder(n) ? undefined : fileNameClass(n.path, !!n.book);
}

function iconOf(n: TreeNode): IconName {
  if (n.book) return "book";
  if (isImagePath(n.path)) return "image";
  const k = kindOf(n);
  return k === "note" ? "note" : k;
}

/** 图片只能看，长按不出现删除 */
function canDelete(n: TreeNode): boolean {
  return !isImagePath(n.path);
}

function openNode(n: TreeNode) {
  if (held) {
    held = false;
    return;
  }
  if (isFolder(n)) go({ p: "files", path: n.path });
  else openDoc(n.path);
}

/* 长按一项：底部弹出菜单，可以删除 */
const menu = ref<TreeNode | null>(null);
let holdTimer = 0;
let held = false;
function holdStart(n: TreeNode) {
  held = false;
  clearTimeout(holdTimer);
  if (!canDelete(n)) return;
  holdTimer = window.setTimeout(() => {
    held = true;
    menu.value = n;
    navigator.vibrate?.(12);
  }, 500);
}
function holdEnd() {
  clearTimeout(holdTimer);
}
const removeBack = addBackInterceptor(() => {
  if (sorting.value) {
    sorting.value = false;
    return true;
  }
  if (!menu.value) return false;
  menu.value = null;
  return true;
});
onBeforeUnmount(() => {
  holdEnd();
  removeBack();
});

function kindLabel(n: TreeNode): string {
  if (n.book) return "表格簿";
  if (isFolder(n)) return "文件夹";
  return DOC_TAG[kindOf(n)] || "笔记";
}

async function removeNode(n: TreeNode) {
  menu.value = null;
  const id = store.currentId;
  if (!id) return;
  const what = kindLabel(n);
  const inner = isFolder(n) || n.book ? "，里面的内容会一起删除" : "";
  const { ok, checked } = await askWithCheck({
    title: `删除${what}“${n.name}”？`,
    message: `不勾选时只删这台手机上的${inner}，以后同步也不再下载，云端和电脑上的还在。`,
    check: "同时删除云端文件（移进云端回收站，电脑下次同步时也会删除）",
    ok: "删除",
    danger: true,
  });
  if (!ok) return;
  try {
    await mobileApi.deleteNote(id, n.path, checked);
    await store.loadTree();
    toast(checked ? "已删除，云端的已移进回收站" : "已从这台手机删除");
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e));
  }
}

/* 下拉刷新：列表在顶部时往下拖超过 100px 松手 */
const scroller = ref<HTMLElement | null>(null);
// 常规目录保留原布局，长列表只挂载视口两侧的少量缓冲行。
const head = ref<HTMLElement | null>(null);
const step = ref(57);
const first = ref(0);
const count = ref(36);
const windowed = computed(() => visible.value.length > 200);
const rows = computed(() => windowed.value ? visible.value.slice(first.value, first.value + count.value) : visible.value);

function updateWindow() {
  const el = scroller.value;
  if (!el || !head.value) return;
  const top = Math.max(0, el.scrollTop - head.value.offsetTop);
  first.value = Math.min(Math.max(0, visible.value.length - count.value), Math.max(0, Math.floor(top / step.value) - 8));
}

watch(head, (marker, _, cleanup) => {
  const el = scroller.value;
  if (!el || !marker) return;
  const measure = () => {
    step.value = el.querySelector<HTMLElement>(".file-row")?.getBoundingClientRect().height || 57;
    count.value = Math.ceil(el.clientHeight / step.value) + 16;
    updateWindow();
  };
  const observer = new ResizeObserver(measure);
  observer.observe(el);
  measure();
  cleanup(() => observer.disconnect());
}, { flush: "post" });

watch(visible, () => {
  if (!windowed.value) first.value = 0;
  else updateWindow();
}, { flush: "post" });

const pull = ref(0);
let startY: number | null = null;

function onTouchStart(e: TouchEvent) {
  startY = scroller.value && scroller.value.scrollTop <= 0 ? e.touches[0].clientY : null;
  pull.value = 0;
}

function onTouchMove(e: TouchEvent) {
  if (startY == null) return;
  pull.value = Math.max(0, e.touches[0].clientY - startY);
}

function onTouchEnd() {
  if (startY != null && pull.value > 100 && store.current && store.sync.state !== "running") void store.runSync();
  onTouchCancel();
}

function onTouchCancel() {
  holdEnd();
  startY = null;
  pull.value = 0;
}
</script>

<template>
  <div class="page files-page">
    <div class="top" :class="{ 'main-top': !path }">
      <template v-if="path">
        <button class="ib" aria-label="返回上级文件夹" @click="back()"><Icon name="back" /></button>
        <h1>{{ title }}<small>{{ crumbs }}</small></h1>
      </template>
      <template v-else-if="store.current">
        <button class="libsw" @click="open({ t: 'libs' })">
          <img src="/spark.png" width="32" height="32" alt="" />
          <span>{{ store.current.name }}</span><Icon name="down" :size="18" />
        </button>
        <span class="grow"></span>
        <span v-if="store.sync.state === 'ok'" class="synced"><Icon name="synced" :size="20" />已同步</span>
        <button v-if="!latest" class="ib" title="最近打开" @click="go({ p: 'recent' })"><Icon name="recent" /></button>
      </template>
      <h1 v-else>绑定 WebDAV</h1>
    </div>
    <StatusLine v-if="store.current && (path || store.sync.state !== 'ok')" />
    <div
      ref="scroller"
      class="scroll"
      @scroll.passive="updateWindow"
      @touchstart.passive="onTouchStart"
      @touchmove.passive="onTouchMove"
      @touchend="onTouchEnd"
      @touchcancel="onTouchCancel"
    >
      <div v-if="store.current" class="ptr" :style="{ height: Math.min(pull * 0.5, 56) + 'px', transition: pull ? 'none' : '' }">
        {{ pull > 100 ? "松开刷新" : "下拉刷新" }}
      </div>
      <div v-if="!store.current" class="m-empty">
        <Icon name="cloud" :size="44" />
        <p>绑定 WebDAV</p>
        <p style="margin-top: 14px">
          <button class="btn pri" @click="go({ p: 'form', id: null })">去绑定</button>
        </p>
      </div>
      <template v-else>
      <button v-if="!path" class="search-box" @click="go({ p: 'search' })">
        <Icon name="search" :size="21" />搜索笔记、正文或标签
      </button>
      <div v-if="!synced" class="m-empty">
        <Icon name="cloud" :size="44" />
        <p>还没有下载这个笔记库的笔记</p>
        <p style="margin-top: 14px">
          <button class="btn pri" @click="store.currentId && go({ p: 'firstsync', id: store.currentId })">开始下载</button>
        </p>
      </div>
      <template v-else>
        <template v-if="latest">
          <div class="section-head">
            <h2>最近打开</h2>
            <button title="全部最近打开的文件" @click="go({ p: 'recent' })">全部<Icon name="chev" :size="16" /></button>
          </div>
          <button class="recent-card" @click="openDoc(latest.node.path)">
            <img v-if="recentCover && !coverFailed" :src="recentCover" alt="" decoding="async" @error="coverFailed = true" />
            <img v-else src="../erhai.png" class="scenery" alt="" />
            <b :class="nameClass(latest.node)">{{ latest.node.name }}</b>
            <small><span>{{ folderLabel(latest.node.path) }}</span> · {{ timeLabel(latest.openedAt) }}</small>
          </button>
        </template>
        <div v-if="!path" class="file-filters">
          <button :aria-pressed="!showingFavorites" @click="filter = 'all'">全部文件</button>
          <button :aria-pressed="showingFavorites" @click="filter = 'star'">收藏</button>
          <button v-if="!showingFavorites" class="ib" title="文件排序" @click="sorting = true"><Icon name="sort" /></button>
        </div>
        <div v-if="windowed" ref="head" aria-hidden="true" :style="{ height: first * step + 'px' }" />
        <button v-for="(n, i) in rows" :key="n.path" class="row file-row" :aria-setsize="visible.length" :aria-posinset="first + i + 1" @click="openNode(n)" @pointerdown="holdStart(n)" @pointerup="holdEnd" @pointerleave="holdEnd" @pointercancel="holdEnd" @contextmenu.prevent="canDelete(n) && (menu = n)">
          <FolderStamp v-if="isFolder(n)" :appearance="styleOf(store.folderStyles, n.path)" />
          <span v-else class="ic"><Icon :name="iconOf(n)" :size="20" /></span>
          <span class="main">
            <div class="name" :class="nameClass(n)">{{ n.name }}<span v-if="!n.isDir && DOC_TAG[kindOf(n)]" class="badge">{{ DOC_TAG[kindOf(n)] }}</span></div>
            <div v-if="!isFolder(n)" class="sub"><template v-if="showingFavorites">{{ folderLabel(n.path) }} · </template><template v-if="n.book">{{ n.children.length }} 张表 · </template>{{ timeLabel(n.modifiedMs) }}</div>
          </span>
          <span class="end">
            <template v-if="isFolder(n)">{{ n.children.length }} 项 <Icon name="chev" :size="18" /></template>
            <span v-else-if="favSet.has(n.path)" class="star"><Icon name="star" :size="14" /></span>
          </span>
        </button>
        <div v-if="windowed" aria-hidden="true" :style="{ height: Math.max(0, visible.length - first - rows.length) * step + 'px' }" />
        <div v-if="!visible.length" class="m-empty">{{ showingFavorites ? "在电脑上收藏笔记后，同步到这里查看" : path ? "这个文件夹是空的" : "云端目录里还没有笔记" }}</div>
      </template>
      </template>
    </div>
    <div v-if="sorting" class="m-ovl">
      <div class="mask" @click="sorting = false"></div>
      <div class="sheet">
        <div class="grab"></div>
        <h2>当前目录排序</h2>
        <button v-for="(s, i) in sorts" :key="s.label" class="row" :aria-pressed="i === sortIndex" @click="sortIndex = i; sorting = false">
          <span class="main">{{ s.label }}</span><Icon v-if="i === sortIndex" name="check" :size="18" />
        </button>
      </div>
    </div>
    <div v-if="menu" class="m-ovl">
      <div class="mask" @click="menu = null"></div>
      <div class="sheet">
        <div class="grab"></div>
        <div class="row" style="border: 0">
          <FolderStamp v-if="isFolder(menu)" :appearance="styleOf(store.folderStyles, menu.path)" />
          <span v-else class="ic"><Icon :name="iconOf(menu)" :size="20" /></span>
          <span class="main">
            <div class="name" :class="nameClass(menu)">{{ menu.name }}</div>
            <div class="sub">{{ kindLabel(menu) }} · {{ folderLabel(menu.path) }}</div>
          </span>
        </div>
        <button class="row" style="color: var(--danger)" @click="removeNode(menu)">
          <span class="main"><div class="name">删除</div><div class="sub">可以选择是否同时删除云端文件</div></span>
        </button>
        <button class="row" style="justify-content: center; color: var(--muted)" @click="menu = null">取消</button>
      </div>
    </div>
  </div>
</template>
