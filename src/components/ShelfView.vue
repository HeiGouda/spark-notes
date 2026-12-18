<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import Icon from "./Icon.vue";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open } from "@tauri-apps/plugin-dialog";
import { bookExt, cloudCoverFace, shelfCoverStyle, unsupportedMessage } from "../lib/deskShelf";
import { bookStem } from "../mobile/shelf";
import { sizeLabel } from "../mobile/browse";
import { useContextMenuStore } from "../stores/contextMenu";
import { useNoticeStore } from "../stores/notice";
import { useReadingStore } from "../stores/reading";
import { useUiStore } from "../stores/ui";

const reading = useReadingStore();
const ui = useUiStore();
const notice = useNoticeStore();
const ctx = useContextMenuStore();
const query = ref("");
const matches = (name: string) => name.toLocaleLowerCase().includes(query.value.trim().toLocaleLowerCase());
const filteredBooks = computed(() => reading.shown.filter((book) => matches(book.name)));
const filteredCloud = computed(() => reading.cloud.filter((book) => matches(book.name)));
const resume = computed(() => !query.value.trim() && reading.resume);
const root = ref<HTMLElement | null>(null);
let dropAt = 0;
let unlisten: (() => void) | null = null;

function showLocal(id: string): boolean {
  if (reading.blockReason) return true;
  return reading.cloudLoaded && !reading.onCloud.has(id);
}

const brokenCoverSrc = ref<Record<string, string>>({});

function coverStyle(name: string) {
  return shelfCoverStyle(name);
}

/** 云端封面：本机已有封面图就用图，否则和本机书同一套颜色。加载失败的地址不再反复请求。 */
const cloudFaces = computed(() => {
  const broken = brokenCoverSrc.value;
  const covers = reading.covers;
  const faces: Record<string, ReturnType<typeof cloudCoverFace>> = {};
  for (const book of reading.cloud) {
    const url = book.localId ? (covers[book.localId] ?? "") : "";
    const failed = url.trim() !== "" && broken[book.rel] === url.trim();
    faces[book.rel] = cloudCoverFace(book.name, url, failed);
  }
  return faces;
});

function onCloudCoverError(rel: string, src: string) {
  if (!src || brokenCoverSrc.value[rel] === src) return;
  brokenCoverSrc.value = { ...brokenCoverSrc.value, [rel]: src };
}

function fractionOf(id: string): number {
  return reading.progress[id] ?? 0;
}

function onCardMenu(e: MouseEvent, id: string) {
  const book = reading.books.find((b) => b.id === id);
  if (!book) return;
  const uploaded = reading.onCloud.has(id);
  const cloudRel = reading.cloud.find((b) => b.localId === id)?.rel;
  const items = uploaded
    ? [
        { kind: "item" as const, label: "移除下载", action: () => void reading.removeDownload(id) },
        { kind: "item" as const, label: "从云端删除", action: () => { if (cloudRel) void reading.deleteCloud(cloudRel); else notice.inform("云端列表里没有这本书"); } },
      ]
    : [
        { kind: "item" as const, label: "上传", disabled: !!reading.blockReason, title: reading.blockReason ?? undefined, action: () => void reading.upload(id) },
        { kind: "item" as const, label: "删除", action: () => void reading.removeLocal(id) },
      ];
  ctx.show(e, items);
}

function onCloudMenu(e: MouseEvent, rel: string) {
  ctx.show(e, [{ kind: "item", label: "从云端删除", action: () => void reading.deleteCloud(rel) }]);
}

async function pickFiles() {
  const picked = await open({
    multiple: true,
    title: "导入书籍",
    filters: [{ name: "电子书", extensions: ["epub", "mobi", "azw3", "pdf", "txt"] }],
  });
  const paths = Array.isArray(picked) ? picked : picked ? [picked] : [];
  if (!paths.length) return;
  try {
    await reading.importPaths(paths);
  } catch (e) {
    notice.report("导入失败", e);
  }
}

async function importDropped(paths: string[]) {
  if (!paths.length || Date.now() - dropAt < 800) return;
  dropAt = Date.now();
  const bad = paths.filter((p) => !bookExt(p.split(/[\\/]/).pop() || p));
  if (bad.length && bad.length === paths.length) {
    notice.inform(unsupportedMessage(bad.map((p) => p.split(/[\\/]/).pop() || p)));
    return;
  }
  try {
    await reading.importPaths(paths);
  } catch (e) {
    notice.report("导入失败", e);
  }
}

function inShelf(x: number, y: number): boolean {
  const el = root.value;
  if (!el) return false;
  const r = el.getBoundingClientRect();
  return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
}

async function showCloud() {
  reading.pane = "cloud";
  try {
    await reading.refreshCloud();
  } catch (e) {
    reading.cloudError = e instanceof Error ? e.message : String(e);
  }
}

function onKey(e: KeyboardEvent) {
  if (!ui.shelfOpen || e.key !== "Escape") return;
  if (reading.confirmAsk) {
    reading.answerConfirm(false);
    e.preventDefault();
    e.stopPropagation();
    return;
  }
  if (reading.conflictAsk) {
    reading.answerConflict("skip");
    e.preventDefault();
    e.stopPropagation();
  }
}

let disposed = false;
onMounted(async () => {
  window.addEventListener("keydown", onKey, true);
  try {
    await reading.init();
    await reading.refreshAccess();
    void reading.ensureCovers();
    if (!reading.blockReason) void reading.refreshCloud().catch((e) => { reading.cloudError = e instanceof Error ? e.message : String(e); });
  } catch (e) {
    notice.report("打开书架失败", e);
  }
  try {
    if (disposed) return;
    unlisten = await getCurrentWebview().onDragDropEvent((event) => {
      if (!ui.shelfOpen || event.payload.type !== "drop") return;
      const pos = event.payload.position;
      if (!inShelf(pos.x, pos.y)) return;
      void importDropped(event.payload.paths);
    });
    if (disposed) unlisten();
  } catch (e) {
    notice.report("不能接收拖入的文件", e);
  }
});

onBeforeUnmount(() => {
  disposed = true;
  window.removeEventListener("keydown", onKey, true);
  unlisten?.();
});
</script>

<template>
  <div ref="root" class="shelf">
    <div class="shelf-bar" data-tauri-drag-region>
      <button class="btn" :title="reading.pane === 'shelf' ? '退出书架' : '返回书架'" @click="reading.pane === 'shelf' ? reading.toggleShelf() : reading.pane = 'shelf'"><Icon name="left" /></button>
      <img src="/spark.png" width="32" alt="" /><strong>{{ reading.pane === "shelf" ? "书架" : "云端书架" }}</strong>
      <span class="tb-spacer" data-tauri-drag-region />
      <label class="shelf-search"><Icon name="search" /><input v-model="query" type="search" placeholder="搜索书架" aria-label="搜索书架" /></label>
      <button v-if="reading.pane === 'shelf'" class="plain-btn" :disabled="!!reading.blockReason" :title="reading.blockReason ?? '查看云端'" @click="showCloud"><Icon name="cloud" />云端书架</button>
      <button class="btn-primary" type="button" @click="pickFiles"><Icon name="plus" />导入书籍</button>
    </div>

    <div v-if="reading.pane === 'shelf'" class="shelf-content">
      <button v-if="resume" class="shelf-resume" @click="reading.openBook(resume.id)">
        <span class="shelf-cover" :style="reading.covers[resume.id] ? undefined : coverStyle(resume.name)">
          <img v-if="reading.covers[resume.id]" :src="reading.covers[resume.id]" alt="" />
          <span v-else class="shelf-title">{{ bookStem(resume.name) }}</span>
        </span>
        <span class="resume-text">
          <b>{{ bookStem(resume.name) }}</b>
          <span><progress :value="fractionOf(resume.id)" max="1" />{{ Math.round(fractionOf(resume.id) * 100) }}%</span>
          <span class="btn-primary"><Icon name="open" />继续阅读</span>
        </span>
      </button>
      <div class="shelf-heading">
        <strong>{{ query.trim() ? '搜索结果' : '全部书籍' }}</strong>{{ filteredBooks.length }} 本
        <select aria-label="书架排序" :value="reading.sort" @change="reading.setSort(($event.target as HTMLSelectElement).value === 'name' ? 'name' : 'recent')">
          <option value="recent">最近阅读</option><option value="name">书名排序</option>
        </select>
      </div>
      <div class="shelf-grid">
        <button v-for="book in filteredBooks" :key="book.id" class="shelf-card" type="button" @click="reading.openBook(book.id)" @contextmenu="onCardMenu($event, book.id)">
          <span class="shelf-cover" :style="reading.covers[book.id] ? undefined : coverStyle(book.name)">
            <img v-if="reading.covers[book.id]" :src="reading.covers[book.id]" alt="" />
            <span v-else class="shelf-title">{{ bookStem(book.name) }}</span>
            <span v-if="bookExt(book.name) === 'txt'" class="shelf-badge">TXT</span>
            <span v-if="showLocal(book.id)" class="shelf-badge shelf-badge-local">本地</span>
            <span class="shelf-meter"><span :style="{ width: `${Math.round(fractionOf(book.id) * 100)}%` }" /></span>
          </span>
          <span class="shelf-name">{{ bookStem(book.name) }}</span>
          <span class="shelf-meta">{{ reading.progressText(book.id) }}<template v-if="reading.uploads[book.id]"> · 上传中</template></span>
        </button>
        <p v-if="!reading.books.length" class="shelf-empty">还没有书。导入 EPUB、MOBI、AZW3、PDF 或 TXT，也可以从云端下载。</p>
      </div>

      <p v-if="reading.books.length && !filteredBooks.length" class="shelf-empty">没有找到匹配的书籍</p>
      <p v-if="reading.blockReason" class="shelf-reason">{{ reading.blockReason }}</p>
    </div>
    <div v-else class="shelf-cloud">
      <button class="fb-txt shelf-back" type="button" @click="reading.pane = 'shelf'">返回书架</button>
      <p v-if="reading.cloudError" class="shelf-reason">{{ reading.cloudError }}</p>
      <div class="shelf-grid">
        <button v-for="book in filteredCloud" :key="book.rel" class="shelf-card" type="button" @click="book.localId ? reading.openBook(book.localId) : reading.download(book)" @contextmenu="onCloudMenu($event, book.rel)">
          <span class="shelf-cover" :style="cloudFaces[book.rel]?.style ?? undefined">
            <img v-if="cloudFaces[book.rel]?.src" :src="cloudFaces[book.rel].src" alt="" @error="onCloudCoverError(book.rel, cloudFaces[book.rel]?.src ?? '')" />
            <span class="shelf-badge">{{ book.ext.toUpperCase() }}</span>
            <span v-if="reading.downloads[book.rel]" class="shelf-meter"><span :style="{ width: `${reading.downloads[book.rel].percent}%` }" /></span>
            <span v-else-if="book.localId" class="shelf-meter"><span :style="{ width: `${Math.round(fractionOf(book.localId) * 100)}%` }" /></span>
          </span>
          <span class="shelf-name">{{ bookStem(book.name) }}</span>
          <span class="shelf-meta">{{ sizeLabel(book.size) }} · {{ reading.downloads[book.rel] ? `下载中 ${reading.downloads[book.rel].percent}%` : (book.localId ? reading.progressText(book.localId) : "未下载") }}</span>
        </button>
        <p v-if="reading.cloudLoading && !reading.cloudLoaded" class="shelf-empty">正在读取云端书架…</p>
        <p v-else-if="!filteredCloud.length && !reading.cloudError" class="shelf-empty">{{ reading.cloud.length ? "没有找到匹配的书籍" : "云端目录里没有书。" }}</p>
      </div>
    </div>

    <div v-if="reading.confirmAsk" class="mask" @mousedown.self="reading.answerConfirm(false)">
      <div class="pop shelf-ask" role="dialog" :aria-label="reading.confirmAsk.title">
        <h3>{{ reading.confirmAsk.title }}</h3>
        <p>{{ reading.confirmAsk.body }}</p>
        <div class="shelf-ask-actions">
          <button class="fb-txt" type="button" @click="reading.answerConfirm(false)">取消</button>
          <button class="btn-primary btn-danger" type="button" @click="reading.answerConfirm(true)">{{ reading.confirmAsk.ok }}</button>
        </div>
      </div>
    </div>
    <div v-if="reading.conflictAsk" class="mask" @mousedown.self="reading.answerConflict('skip')">
      <div class="pop shelf-ask" role="dialog" aria-label="云端已有同名文件">
        <h3>云端已有《{{ bookStem(reading.conflictAsk.name) }}》</h3>
        <p>{{ reading.conflictAsk.detail }}</p>
        <div class="shelf-ask-actions">
          <button class="fb-txt" type="button" @click="reading.answerConflict('skip')">跳过</button>
          <button class="fb-txt" type="button" @click="reading.answerConflict('rename')">另存为「{{ reading.conflictAsk.suggest }}」</button>
          <button class="btn-primary" type="button" @click="reading.answerConflict('overwrite')">覆盖</button>
        </div>
      </div>
    </div>
  </div>
</template>
