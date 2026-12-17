<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from "vue";
import { open as pickFiles } from "@tauri-apps/plugin-dialog";
import Icon from "../Icon.vue";
import { sizeLabel } from "../browse";
import { mobileApi, type ShelfBook, type UploadOutcome } from "../api";
import { bookStem, progressLabel, useShelf, type ShelfSort } from "../shelf";
import { absoluteCover, coverColor } from "../reader/cover";
import { addBackInterceptor, go, toast } from "../nav";
import { useBookSources } from "../booksource/store";
import type { Hit } from "../booksource/search";
import { closeShelfSearch, shelfSearch, startShelfSearch, stopShelfSearch } from "../booksource/shelfSearch";
import { sourceLibrary } from "../booksource/shelfBook";
import { plainText } from "../booksource/rule";

const shelf = useShelf();
const bs = useBookSources();
const menu = ref<ShelfBook | null>(null);
const conflict = ref<UploadOutcome | null>(null);
const confirmDelete = ref<ShelfBook | null>(null);
const sorting = ref(false);
const busy = ref(false);
const box = ref<HTMLInputElement | null>(null);
const searchPercent = computed(() => (shelfSearch.total ? Math.round((shelfSearch.done / shelfSearch.total) * 100) : 0));
/** 还在搜当前词（或输入框被清空）时，按钮是停止；改了书名就变成重新搜索 */
const showStop = computed(() => {
  if (shelfSearch.phase !== "running") return false;
  const kw = shelfSearch.query.trim();
  return kw === "" || kw === shelfSearch.keyword;
});

const SORTS: [ShelfSort, string][] = [
  ["recent", "最近阅读"],
  ["added", "导入时间"],
  ["name", "书名"],
];

onMounted(() => {
  void sourceLibrary.init().catch(() => {});
  shelf
    .refreshLocal()
    .then(async () => {
      await shelf.ensureCovers().catch(() => undefined);
      await paintSourceCovers();
    })
    .catch((e) => toast(e instanceof Error ? e.message : String(e)));
  if (shelf.vaultId) shelf.refreshCloud().catch(() => {});
  void bs.init().catch(() => {});
  document.addEventListener("visibilitychange", onVisible);
});

const removeBack = addBackInterceptor(() => {
  if (sorting.value || menu.value || confirmDelete.value || conflict.value) return false;
  if (!shelfSearch.searchOpen) return false;
  closeShelfSearch();
  return true;
});

onBeforeUnmount(() => {
  document.removeEventListener("visibilitychange", onVisible);
  removeBack();
});

/** 从系统文件选择器等别的界面回来时重新读一遍书架 */
function onVisible() {
  if (document.visibilityState !== "visible") return;
  shelf.refreshLocal().catch((e) => toast(e instanceof Error ? e.message : String(e)));
}

const coverBad = ref<Record<string, true>>({});

/** 搜索结果里的封面。相对地址按这本书的链接补全，加载失败就回到按书名上色 */
function hitCover(hit: Hit): string {
  const src = absoluteCover(hit.coverUrl, hit.bookUrl);
  return src && !coverBad.value[src] ? src : "";
}

/** 书源书加入时带的封面，写进书架封面缓存后再显示。已经有图的不再下 */
async function paintSourceCovers() {
  await sourceLibrary.init().catch(() => undefined);
  let changed = false;
  for (const rec of Object.values(sourceLibrary.records)) {
    if (!rec.coverUrl || shelf.covers[rec.shelfId]) continue;
    try {
      await sourceLibrary.cacheCover(rec.shelfId);
      changed = true;
    } catch {
      /* 这一本的封面下不来，继续用颜色 */
    }
  }
  if (changed) await shelf.reloadCovers().catch(() => undefined);
}

/** 没有封面图时用按书名算出的颜色 */
function coverStyle(name: string, id?: string) {
  if (id && shelf.covers[id]) return {};
  const c = coverColor(bookStem(name));
  // 旧版 WebView 不认 color-mix 时渐变整条失效，底色还在，书名不会落到看不清的背景上
  return { backgroundColor: c.bg, backgroundImage: `linear-gradient(160deg, ${c.bg}, color-mix(in srgb, ${c.bg} 72%, #000))`, color: c.fg };
}

function cloudNames(): Set<string> {
  return new Set(shelf.cloud.map((b) => b.name));
}

function uploaded(book: ShelfBook): boolean {
  return cloudNames().has(book.name);
}

async function importBooks() {
  const picked = await pickFiles({ multiple: true, filters: [{ name: "电子书", extensions: ["epub", "txt", "mobi", "azw3", "pdf"] }] });
  const paths = picked == null ? [] : Array.isArray(picked) ? picked : [picked];
  if (!paths.length) return;
  busy.value = true;
  try {
    const added = await mobileApi.shelfImport(paths);
    shelf.addLocal(added);
    await shelf.refreshLocal();
    void shelf.ensureCovers().catch(() => {});
    toast(added.length === 1 ? `已导入《${bookStem(added[0].name)}》` : `已导入 ${added.length} 本`);
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e));
  } finally {
    busy.value = false;
  }
}

function openCloud() {
  if (!shelf.vaultId) {
    toast("先选择读书笔记库");
    return;
  }
  go({ p: "cloud" });
}

function openBook(book: ShelfBook) {
  go({ p: "ebook", id: book.id });
}

async function upload(book: ShelfBook, mode: "check" | "overwrite" | "rename") {
  if (!shelf.vaultId) {
    toast("先选择读书笔记库");
    return;
  }
  busy.value = true;
  try {
    const outcome = await mobileApi.shelfUpload(shelf.vaultId, shelf.remoteDir, book.id, mode);
    if (!outcome.done) {
      conflict.value = outcome;
      menu.value = book;
      return;
    }
    conflict.value = null;
    menu.value = null;
    toast("已上传到云端");
    await shelf.refreshCloud().catch(() => {});
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e));
  } finally {
    busy.value = false;
  }
}

async function removeLocal(book: ShelfBook) {
  try {
    await mobileApi.shelfRemove(book.id);
    sourceLibrary.forget(book.id);
    confirmDelete.value = null;
    menu.value = null;
    await shelf.refreshLocal();
    toast("已从书架移除");
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e));
  }
}

async function deleteCloud(book: ShelfBook) {
  const remote = shelf.cloud.find((b) => b.name === book.name);
  if (!shelf.vaultId || !remote) return;
  try {
    await mobileApi.shelfDeleteCloud(shelf.vaultId, shelf.remoteDir, remote.rel);
    sourceLibrary.forget(book.id);
    menu.value = null;
    await shelf.refreshLocal();
    toast("已从云端删除");
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e));
  }
}

let hold = 0;
let held = false;
function holdStart(book: ShelfBook) {
  held = false;
  hold = window.setTimeout(() => {
    held = true;
    menu.value = book;
  }, 500);
}
function holdEnd() {
  clearTimeout(hold);
}
function tap(book: ShelfBook) {
  if (held) {
    held = false;
    return;
  }
  openBook(book);
}

async function toggleSearch() {
  if (shelfSearch.searchOpen) {
    closeShelfSearch();
    return;
  }
  shelfSearch.searchOpen = true;
  await nextTick();
  box.value?.focus();
}

async function run() {
  const kw = shelfSearch.query.trim();
  if (!kw) {
    toast("先输入书名");
    return;
  }
  if (shelfSearch.phase === "running" && kw === shelfSearch.keyword) return;
  try {
    await bs.init();
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e));
    return;
  }
  if (!bs.sources.value.some((s) => s.enabled !== false)) {
    toast("还没有启用的书源，先去导入");
    return;
  }
  startShelfSearch(bs.sources.value, kw, {
    onDone(result) {
      if (result.hits) return;
      toast(result.failures ? "都没有搜到，看看下面的失败原因" : "没有搜到");
    },
  });
}

function onStop() {
  stopShelfSearch();
  toast("已停止，保留已搜到的结果");
}

/** 书架列表里没点在书上（滚动区空白、网格空隙）就收起搜索，并停掉还在跑的源 */
function onShelfBlank(event: MouseEvent) {
  if (!shelfSearch.searchOpen && shelfSearch.phase === "idle") return;
  const target = event.target;
  if (target instanceof Element && target.closest(".shelf-book")) return;
  closeShelfSearch();
}

function openHit(hit: Hit) {
  go({
    p: "source-book",
    source: hit.source.bookSourceUrl,
    bookUrl: hit.bookUrl,
    name: hit.name,
    author: hit.author,
    cover: hit.coverUrl,
    intro: hit.intro,
  });
}

const addingKey = ref("");

function hitKey(hit: Hit) {
  return `${hit.source.bookSourceUrl}\n${hit.bookUrl}`;
}

function sourcePercent(id: string) {
  const job = sourceLibrary.jobs[id];
  if (!job?.total) return 0;
  return Math.min(100, Math.round((job.done / job.total) * 100));
}

async function addHit(hit: Hit) {
  const found = sourceLibrary.find(hit.source.bookSourceUrl, hit.bookUrl);
  if (found) {
    go({ p: "ebook", id: found.shelfId });
    return;
  }
  const key = hitKey(hit);
  if (addingKey.value === key) return;
  addingKey.value = key;
  try {
    const result = await sourceLibrary.add({
      source: hit.source,
      bookUrl: hit.bookUrl,
      name: hit.name,
      author: hit.author,
      intro: hit.intro,
      coverUrl: hit.coverUrl,
      kind: hit.kind,
    });
    if (result.book) shelf.addLocal([result.book]);
    const title = plainText(result.switched ? result.sourceName || hit.source.bookSourceName : hit.name) || hit.name;
    toast(result.switched ? `已换到${title}，已加入书架` : result.already ? `《${title}》已在书架` : `《${title}》已加入书架`);
    if (result.switched) go({ p: "ebook", id: result.shelfId });
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e));
  } finally {
    if (addingKey.value === key) addingKey.value = "";
  }
}
</script>

<template>
  <div class="page shelf-page">
    <div class="top main-top">
      <h1>书架</h1>
      <button class="btn sm" :style="shelf.vaultId ? '' : 'opacity:.4'" @click="openCloud"><Icon name="cloud" :size="16" />云端</button>
      <button class="ib" :class="{ on: shelfSearch.searchOpen }" title="搜索" @click="toggleSearch"><Icon name="search" /></button>
      <button class="ib" title="导入" :disabled="busy" @click="importBooks"><Icon name="plus" /></button>
    </div>
    <div v-if="shelfSearch.searchOpen" class="search-box">
      <Icon name="search" :size="18" />
      <input ref="box" v-model="shelfSearch.query" type="search" placeholder="搜索书名" enterkeyhint="search" @keydown.enter.prevent="run" />
      <button v-if="shelfSearch.query" class="ib" type="button" style="width: 28px; height: 28px" @click="shelfSearch.query = ''"><Icon name="x" :size="15" /></button>
      <button class="btn sm" type="button" :disabled="!showStop && !shelfSearch.query.trim()" @click="showStop ? onStop() : run()">{{ showStop ? "停止" : "搜索" }}</button>
    </div>
    <div class="scroll" @click="onShelfBlank">
      <div v-if="!shelf.shown.length && !Object.keys(shelf.downloads).length" class="m-empty">
        <Icon name="book" :size="44" />
        <p>书架是空的</p>
        <p class="sub">点右上角“＋”导入电子书，或从云端下载</p>
      </div>
      <template v-else>
      <button v-if="shelf.resume && !shelfSearch.searchOpen" class="resume-book" @click.stop="openBook(shelf.resume.book)">
        <span class="cover" :class="{ img: shelf.covers[shelf.resume.book.id] }" :style="coverStyle(shelf.resume.book.name, shelf.resume.book.id)">
          <img v-if="shelf.covers[shelf.resume.book.id]" :src="shelf.covers[shelf.resume.book.id]" alt="" @error="shelf.resume && (shelf.covers[shelf.resume.book.id] = '')" />
          <span v-else class="ct">{{ bookStem(shelf.resume.book.name) }}</span>
        </span>
        <span class="resume-info">
          <b>{{ bookStem(shelf.resume.book.name) }}</b>
          <span v-if="shelf.resume.chapter" class="chapter">{{ shelf.resume.chapter }}</span>
          <span class="resume-progress"><i><i :style="{ width: shelf.resume.percent + '%' }"></i></i>{{ shelf.resume.percent }}%</span>
          <span class="resume-action">继续阅读 <Icon name="arrow" :size="17" /></span>
        </span>
      </button>
      <div class="section-head">
        <h2>全部书籍</h2>
        <button title="排序" @click.stop="sorting = true">{{ SORTS.find(([key]) => key === shelf.sort)?.[1] }} <Icon name="sort" :size="18" /></button>
      </div>
      <div class="shelf-grid">
        <div v-for="(d, rel) in shelf.downloads" :key="'dl-' + rel" class="shelf-book downloading">
          <span class="cover" :style="coverStyle(d.name)"><span class="ct">{{ bookStem(d.name) }}</span><span class="pb dl"><i :style="{ width: d.percent + '%' }"></i></span></span>
          <span class="t">{{ bookStem(d.name) }}</span>
          <span class="p">下载中 {{ d.percent }}%</span>
        </div>
        <button
          v-for="b in shelf.shown"
          :key="b.id"
          class="shelf-book"
          @click="tap(b)"
          @pointerdown="holdStart(b)"
          @pointerup="holdEnd"
          @pointerleave="holdEnd"
          @contextmenu.prevent="menu = b"
        >
          <span class="cover" :class="{ img: shelf.covers[b.id] }" :style="coverStyle(b.name, b.id)"><img v-if="shelf.covers[b.id]" :src="shelf.covers[b.id]" alt="" @error="shelf.covers[b.id] = ''" /><span v-else class="ct">{{ bookStem(b.name) }}</span><i v-if="b.origin === 'import' && !uploaded(b)" class="tag">本地</i><span v-if="(shelf.progress[b.id] ?? 0) > 0" class="pb"><i :style="{ width: Math.round((shelf.progress[b.id] ?? 0) * 100) + '%' }"></i></span></span>
          <span class="t">{{ bookStem(b.name) }}</span>
          <span class="p"><template v-if="sourceLibrary.jobs[b.id]?.running">下载中 {{ sourcePercent(b.id) }}%</template><template v-else>{{ progressLabel(shelf.progress[b.id]) }}<template v-if="b.name.toLowerCase().endsWith('.txt')"> · TXT</template></template></span>
        </button>
      </div>
      </template>
    </div>

    <div v-if="shelfSearch.phase !== 'idle'" class="shelf-results">
      <div class="hd">
        <div class="line">
          <b>{{ shelfSearch.phase === "running" ? "正在搜索" : shelfSearch.phase === "stopped" ? "已停止" : "搜索完成" }}</b>
          <span>{{ shelfSearch.keyword }} · {{ shelfSearch.done }}/{{ shelfSearch.total }} 个源 · {{ shelfSearch.hits.length }} 条</span>
        </div>
        <div v-if="shelfSearch.phase === 'running'" class="bs-prog"><i :style="{ width: searchPercent + '%' }" /></div>
      </div>
      <div class="body">
        <div v-if="!shelfSearch.hits.length && shelfSearch.phase === 'running'" class="ghint">一个书源返回就会出现在这里</div>
        <div v-else-if="!shelfSearch.hits.length" class="ghint">没有搜到</div>
        <div v-if="shelfSearch.hits.length" class="grp">
          <div v-for="hit in shelfSearch.hits" :key="hit.source.bookSourceUrl + hit.bookUrl" class="row">
            <button type="button" class="hit-open" @click="openHit(hit)">
              <span class="hit-cover" :class="{ img: hitCover(hit) }" :style="hitCover(hit) ? undefined : coverStyle(hit.name)">
                <img v-if="hitCover(hit)" :src="hitCover(hit)" alt="" @error="coverBad[hitCover(hit)] = true" />
                <span v-else class="ct">{{ (plainText(hit.name) || hit.name).slice(0, 1) }}</span>
              </span>
              <span class="main">
                <div class="name">{{ plainText(hit.name) || hit.name }}</div>
                <div class="sub">{{ plainText(hit.author) || "未知作者" }} · {{ plainText(hit.source.bookSourceName) || hit.source.bookSourceName }}</div>
                <div v-if="plainText(hit.lastChapter)" class="sub">最新 {{ plainText(hit.lastChapter) }}</div>
              </span>
            </button>
            <button type="button" class="btn sm" :disabled="addingKey === hitKey(hit)" @click="addHit(hit)">{{ addingKey === hitKey(hit) ? (sourceLibrary.switching.keys[hitKey(hit)] ? "换源中" : "加入中") : sourceLibrary.find(hit.source.bookSourceUrl, hit.bookUrl) ? "阅读" : "加入" }}</button>
          </div>
        </div>
        <div v-if="shelfSearch.failures.length && shelfSearch.phase !== 'running'" class="grp" style="margin-top: 10px">
          <button class="row" @click="shelfSearch.showFails = !shelfSearch.showFails">
            <span class="ic"><Icon name="warn" :size="20" /></span>
            <span class="main"><div class="name">{{ shelfSearch.failures.length }} 个源没搜到</div><div class="sub">点开看失败原因</div></span>
            <span class="v">{{ shelfSearch.showFails ? "收起" : "展开" }}</span>
          </button>
          <div v-if="shelfSearch.showFails" class="bs-log">
            <div v-for="f in shelfSearch.failures" :key="f.source.bookSourceUrl">{{ plainText(f.source.bookSourceName) || f.source.bookSourceName }}：{{ f.reason }}</div>
          </div>
        </div>
      </div>
    </div>

    <div v-if="sorting" class="m-ovl">
      <div class="mask" @click="sorting = false"></div>
      <div class="sheet">
        <div class="grab"></div>
        <h2>排序</h2>
        <button v-for="[key, label] in SORTS" :key="key" class="row" @click="shelf.sort = key; sorting = false">
          <span class="main"><div class="name">{{ label }}</div></span>
          <Icon v-if="shelf.sort === key" name="check" :size="18" />
        </button>
      </div>
    </div>

    <div v-if="menu && !conflict && !confirmDelete" class="m-ovl">
      <div class="mask" @click="menu = null"></div>
      <div class="sheet">
        <div class="grab"></div>
        <div class="row" style="border: 0">
          <span class="main">
            <div class="name">{{ bookStem(menu.name) }}</div>
            <div class="sub">{{ menu.name.split('.').pop()?.toUpperCase() }} · {{ sizeLabel(menu.size) }}{{ uploaded(menu) ? " · 已上传" : " · 仅本地" }}</div>
          </span>
        </div>
        <button v-if="!uploaded(menu)" class="row" :disabled="busy" @click="upload(menu, 'check')"><span class="main"><div class="name">上传到云端</div></span></button>
        <button v-else class="row" @click="removeLocal(menu)"><span class="main"><div class="name">移除下载</div><div class="sub">从书架拿掉，云端还在</div></span></button>
        <button v-if="uploaded(menu)" class="row" style="color: var(--danger)" @click="deleteCloud(menu)"><span class="main"><div class="name">从云端删除</div></span></button>
        <button v-else class="row" style="color: var(--danger)" @click="confirmDelete = menu"><span class="main"><div class="name">删除</div></span></button>
        <button class="row" style="justify-content: center; color: var(--muted)" @click="menu = null">取消</button>
      </div>
    </div>

    <div v-if="confirmDelete" class="m-ovl">
      <div class="mask" @click="confirmDelete = null"></div>
      <div class="dialog">
        <h2>删除《{{ bookStem(confirmDelete.name) }}》？</h2>
        <p>这本书还没有上传，删除后手机里就没有了。</p>
        <div class="acts">
          <button class="btn text" @click="confirmDelete = null">取消</button>
          <button class="btn danger" @click="removeLocal(confirmDelete)">删除</button>
        </div>
      </div>
    </div>

    <div v-if="conflict && menu" class="m-ovl">
      <div class="mask" @click="conflict = null"></div>
      <div class="dialog">
        <h2>云端已有《{{ conflict.name }}》</h2>
        <p>云端书架里已经有同名文件（{{ sizeLabel(conflict.size) }}{{ conflict.modified ? `，${conflict.modified}` : "" }}）。</p>
        <div class="acts">
          <button class="btn text" @click="conflict = null">取消</button>
          <button class="btn" @click="upload(menu, 'rename')">另存</button>
          <button class="btn pri" @click="upload(menu, 'overwrite')">覆盖</button>
        </div>
      </div>
    </div>
  </div>
</template>
