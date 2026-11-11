<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import Icon from "../Icon.vue";
import { back, go, toast } from "../nav";
import { useBookSources } from "../booksource/store";
import { loadBookInfo, loadChapters, sourceScope, catalogTruncated, type Chapter, type SearchHit } from "../booksource/engine";
import { absoluteCover } from "../reader/cover";
import { sourceLibrary } from "../booksource/shelfBook";
import { plainText } from "../booksource/rule";
import type { BookSource } from "../booksource/types";
import { coverColor } from "../reader/cover";
import { useShelf } from "../shelf";

const props = defineProps<{ source: string; bookUrl: string; name: string; author: string; cover: string; intro: string }>();

const bs = useBookSources();
const shelf = useShelf();
const sourceUrl = ref(props.source);
const bookUrl = ref(props.bookUrl);
const name = ref(plainText(props.name) || props.name);
const author = ref(plainText(props.author));
const intro = ref(plainText(props.intro));
const coverSrc = ref(absoluteCover(props.cover, props.bookUrl));
const coverOk = ref(Boolean(coverSrc.value));
const infoLoading = ref(true);
const chapters = ref<Chapter[]>([]);
const tocUrl = ref(props.bookUrl);
const tocState = ref<"loading" | "ready" | "error">("loading");
const tocError = ref("");
const tocCapped = ref(false);
const missing = ref(false);
const adding = ref(false);
const addedId = ref<string | null>(null);
let alive = true;
let tocFlight: Promise<Chapter[]> | null = null;

const sourceName = computed(() => plainText(bs.sources.value.find((s) => s.bookSourceUrl === sourceUrl.value)?.bookSourceName) || "书源");
const introText = computed(() => {
  const text = intro.value.trim();
  if (text) return text;
  return infoLoading.value ? "正在读取简介…" : "暂无简介";
});

function paint(title: string) {
  const c = coverColor(title || "书");
  return {
    backgroundColor: c.bg,
    backgroundImage: `linear-gradient(160deg, ${c.bg}, color-mix(in srgb, ${c.bg} 72%, #000))`,
    color: c.fg,
  };
}

onBeforeUnmount(() => {
  alive = false;
});

onMounted(() => {
  void prepare();
});

async function prepare() {
  await sourceLibrary.init().catch(() => {});
  const found = sourceLibrary.find(sourceUrl.value, bookUrl.value);
  if (found) addedId.value = found.shelfId;
  await loadDetail();
}

/** 详情先用搜索结果画出来，简介和目录回来再补，不挡页面打开 */
async function loadDetail() {
  let src: BookSource | undefined;
  try {
    await bs.init();
    if (!alive) return;
    src = bs.sources.value.find((item) => item.bookSourceUrl === sourceUrl.value);
  } catch (e) {
    if (!alive) return;
    infoLoading.value = false;
    tocState.value = "error";
    tocError.value = e instanceof Error ? e.message : String(e);
    return;
  }
  if (!src) {
    infoLoading.value = false;
    missing.value = true;
    tocState.value = "error";
    tocError.value = "书源不见了（可能被删掉了）";
    return;
  }
  const seed: SearchHit = {
    name: name.value,
    author: author.value,
    bookUrl: bookUrl.value,
    coverUrl: absoluteCover(coverSrc.value || props.cover, bookUrl.value),
    intro: intro.value,
    lastChapter: "",
    kind: "",
  };
  const scope = sourceScope(src, { ...seed, tocUrl: bookUrl.value });
  try {
    const info = await loadBookInfo(src, seed, undefined, scope);
    if (!alive) return;
    if (info.name) name.value = info.name;
    if (info.author) author.value = info.author;
    if (info.intro) intro.value = info.intro;
    if (info.tocUrl) tocUrl.value = info.tocUrl;
    if (info.coverUrl) {
      coverSrc.value = absoluteCover(info.coverUrl, info.tocUrl || bookUrl.value);
      coverOk.value = Boolean(coverSrc.value);
    }
    if (scope.book) scope.book.tocUrl = tocUrl.value;
  } catch {
    // 简介保留搜索结果里的，目录再按书籍地址试一次
  }
  if (!alive) return;
  infoLoading.value = false;
  tocCapped.value = false;
  let listError = "";
  const flight = loadChapters(
    src,
    tocUrl.value,
    undefined,
    {
      onPage: (list, info) => {
        if (!alive) return;
        chapters.value = list;
        if (info.truncated) tocCapped.value = true;
      },
    },
    scope,
    { shouldStop: () => !alive },
  );
  tocFlight = flight;
  let list: Chapter[] = [];
  try {
    list = await flight;
  } catch (e) {
    listError = e instanceof Error ? e.message : String(e);
    list = chapters.value;
  } finally {
    if (tocFlight === flight) tocFlight = null;
  }
  if (!alive) return;
  if (catalogTruncated(list)) tocCapped.value = true;
  if (!list.length) {
    tocState.value = "error";
    tocError.value = listError || "目录是空的";
    return;
  }
  chapters.value = list;
  tocState.value = "ready";
}

async function addShelf() {
  if (addedId.value) {
    go({ p: "ebook", id: addedId.value });
    return;
  }
  if (adding.value || missing.value) return;
  const src = bs.sources.value.find((item) => item.bookSourceUrl === sourceUrl.value);
  if (!src) {
    toast("书源不见了（可能被删掉了）");
    return;
  }
  adding.value = true;
  const known = chapters.value.map((chapter) => ({ title: chapter.title, url: chapter.url }));
  const pending = tocFlight ?? undefined;
  try {
    const result = await sourceLibrary.add({
      source: src,
      bookUrl: bookUrl.value,
      name: name.value,
      author: author.value,
      intro: intro.value,
      coverUrl: coverSrc.value,
      tocUrl: tocUrl.value,
      chapters: known.length ? known : undefined,
      pendingChapters: pending,
    });
    addedId.value = result.shelfId;
    if (result.book) shelf.addLocal([result.book]);
    const switched = plainText(result.sourceName || "");
    toast(result.switched ? `已换到${switched || "能读的源"}，已加入书架` : result.already ? "已在书架" : "已加入书架");
    go({ p: "ebook", id: result.shelfId });
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e));
  } finally {
    adding.value = false;
  }
}
</script>

<template>
  <div class="page bare">
    <div class="top">
      <button class="ib" @click="back()"><Icon name="back" /></button>
      <h1>{{ name }}<small>{{ author || "未知作者" }} · {{ sourceName }}</small></h1>
    </div>
    <div class="scroll">
      <div class="book-card">
        <div class="head">
          <span class="cover" :class="{ img: coverSrc && coverOk }" :style="coverSrc && coverOk ? {} : paint(name)">
            <img v-if="coverSrc && coverOk" :src="coverSrc" alt="" @error="coverOk = false" />
            <span v-else class="ct">{{ name }}</span>
          </span>
          <div class="meta">
            <div class="name">{{ name }}</div>
            <div class="sub">{{ author || "未知作者" }}</div>
            <div class="sub">{{ sourceName }}</div>
          </div>
        </div>
        <p class="intro">{{ introText }}</p>
      </div>

      <div class="grp" style="margin-top: 12px">
        <button class="row link" :disabled="missing || adding" @click="addShelf">
          <span class="ic"><Icon name="book" :size="20" /></span>
          <span class="main">
            <div class="name">{{ addedId ? "打开阅读" : adding && sourceLibrary.switching.keys[sourceUrl + "\n" + bookUrl] ? "正在换一个能读的源…" : adding ? "正在加入书架…" : "加入书架" }}</div>
            <div class="sub">{{ addedId ? "不用等整本下完，已下载的章节可以先看" : "先放上书架就能按章阅读，下载放在阅读页里后台进行" }}</div>
          </span>
          <span class="v"><Icon name="chev" :size="16" /></span>
        </button>
      </div>

      <div class="sec">目录<template v-if="chapters.length"> · {{ chapters.length }}</template></div>
      <p v-if="tocState === 'loading'" class="ghint" style="padding-bottom: 18px">正在加载目录…</p>
      <p v-else-if="tocState === 'error'" class="ghint" style="padding-bottom: 18px">{{ tocError }}</p>
      <p v-if="tocCapped" class="ghint" style="padding-bottom: 18px">目录可能不完整</p>
      <div v-if="chapters.length" class="grp" style="margin-bottom: 18px">
        <div v-for="(chapter, i) in chapters" :key="chapter.url + i" class="toc-row">
          <span class="t">{{ chapter.title }}</span>
        </div>
      </div>
    </div>
  </div>
</template>
