<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import Icon from "../Icon.vue";
import { back, go, toast } from "../nav";
import { useBookSources } from "../booksource/store";
import { sortSearchHits, uniqueByBookName, type Hit, type SearchFailure, searchSources } from "../booksource/search";
import { absoluteCover, coverColor } from "../reader/cover";
import { sourceLibrary } from "../booksource/shelfBook";
import { plainText } from "../booksource/rule";
import { useShelf } from "../shelf";

const bs = useBookSources();
const shelf = useShelf();
const key = ref("");
/** 这一轮真正提交的关键词。输入框继续打字时，不拿未提交的字重排旧结果 */
const searchedKey = ref("");
const addingKey = ref("");
const searching = ref(false);
const done = ref(0);
const total = ref(0);
const hits = ref<Hit[]>([]);
const failures = ref<SearchFailure[]>([]);
const showFails = ref(false);
let stopped = false;

onMounted(() => {
  void bs.init();
  void sourceLibrary.init().catch(() => {});
  void shelf.init();
});

const enabledCount = computed(() => bs.sources.value.filter((s) => s.enabled).length);

/** 和书架同一套匹配度。先排序，再把去掉空白后同名的合成一条 */
const rows = computed(() => uniqueByBookName(sortSearchHits(hits.value, searchedKey.value)));
const coverBad = ref<Record<string, true>>({});

function hitCover(hit: Hit): string {
  const src = absoluteCover(hit.coverUrl, hit.bookUrl);
  return src && !coverBad.value[src] ? src : "";
}

function coverStyle(name: string) {
  const c = coverColor(name || "书");
  return { backgroundColor: c.bg, backgroundImage: `linear-gradient(160deg, ${c.bg}, color-mix(in srgb, ${c.bg} 72%, #000))`, color: c.fg };
}

async function run() {
  const kw = key.value.trim();
  if (!kw) {
    toast("先输入书名或作者");
    return;
  }
  // 上一轮还在跑时再按回车，会把停止标志清掉，两轮结果最后互相覆盖
  if (searching.value) return;
  if (!enabledCount.value) {
    toast("还没有启用的书源，先去导入");
    return;
  }
  searching.value = true;
  stopped = false;
  searchedKey.value = kw;
  hits.value = [];
  failures.value = [];
  done.value = 0;
  total.value = enabledCount.value;
  try {
    const run1 = await searchSources(
      bs.sources.value,
      kw,
      (d, t, _count, _label, found) => {
        done.value = d;
        total.value = t;
        if (found) hits.value = found;
      },
      () => stopped,
    );
    hits.value = run1.hits;
    failures.value = run1.failures;
    const shown = uniqueByBookName(sortSearchHits(run1.hits, kw));
    if (!shown.length) toast(run1.failures.length ? "都没有搜到，看看下面的失败原因" : "没有搜到");
    else toast(`找到 ${shown.length} 条结果`);
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e));
  } finally {
    searching.value = false;
  }
}

function stop() {
  stopped = true;
  toast("已停止，保留已搜到的结果");
}

function open(hit: Hit) {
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

function hitKey(hit: Hit) {
  return `${hit.source.bookSourceUrl}\n${hit.bookUrl}`;
}

async function addHit(hit: Hit) {
  const found = sourceLibrary.find(hit.source.bookSourceUrl, hit.bookUrl);
  if (found) {
    go({ p: "ebook", id: found.shelfId });
    return;
  }
  const mark = hitKey(hit);
  if (addingKey.value === mark) return;
  addingKey.value = mark;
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
    if (addingKey.value === mark) addingKey.value = "";
  }
}
</script>

<template>
  <div class="page bare">
    <div class="top">
      <button class="ib" @click="back()"><Icon name="back" /></button>
      <h1>搜索书源<small>{{ bs.sources.value.length }} 个书源 · 启用 {{ enabledCount }}</small></h1>
    </div>

    <div class="scroll">
      <div class="search-box">
        <Icon name="search" :size="18" />
        <input v-model="key" placeholder="书名或作者" enterkeyhint="search" @keyup.enter="run" />
        <button v-if="key" class="ib" style="width: 28px; height: 28px" @click="key = ''"><Icon name="x" :size="15" /></button>
      </div>

      <div style="display: flex; gap: 10px; padding: 10px 14px 0">
        <button v-if="!searching" class="btn pri" style="flex: 1" :disabled="!key.trim()" @click="run">搜索</button>
        <button v-else class="btn" style="flex: 1" @click="stop">停止（{{ done }}/{{ total }}）</button>
      </div>

      <div v-if="searching" class="grp" style="margin-top: 12px">
        <div class="row tall">
          <span class="main">
            <div class="name">正在搜 {{ done }} / {{ total }} 个源</div>
            <div class="bs-prog"><i :style="{ width: `${total ? Math.round((done / total) * 100) : 0}%` }" /></div>
            <div class="sub">已找到 {{ rows.length }} 条 · 并发 4 个源</div>
          </span>
        </div>
      </div>

      <div v-if="!searching && !rows.length" class="empty">
        <div>{{ key.trim() ? "没有结果" : "输入书名，搜所有启用的书源" }}</div>
        <div class="sub">点一条看详情，或直接加入书架</div>
      </div>

      <div v-if="rows.length" class="grp" style="margin-top: 12px">
        <div v-for="hit in rows" :key="hit.source.bookSourceUrl + hit.bookUrl" class="row">
          <button type="button" class="hit-open" @click="open(hit)">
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

      <div v-if="failures.length && !searching" class="grp" style="margin: 14px 14px 0">
        <button class="row" @click="showFails = !showFails">
          <span class="ic"><Icon name="warn" :size="20" /></span>
          <span class="main"><div class="name">{{ failures.length }} 个源没搜到</div><div class="sub">点开看失败原因</div></span>
          <span class="v">{{ showFails ? "收起" : "展开" }}</span>
        </button>
        <div v-if="showFails" class="bs-log">
          <div v-for="f in failures" :key="f.source.bookSourceUrl">{{ plainText(f.source.bookSourceName) || f.source.bookSourceName }}：{{ f.reason }}</div>
        </div>
      </div>

      <p class="ghint" style="padding: 12px 20px 26px">
        只搜「启用」的书源；失败的源会显示原因，可以直接去详情页点「检测这个书源」。
      </p>
    </div>
  </div>
</template>
