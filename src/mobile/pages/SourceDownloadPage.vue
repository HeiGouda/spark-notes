<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import Icon from "../Icon.vue";
import { back, go, toast } from "../nav";
import { useBookSources } from "../booksource/store";
import { useShelf } from "../shelf";
import { mobileApi } from "../api";
import { downloadBook } from "../booksource/download";

const props = defineProps<{ source: string; bookUrl: string; name: string; author: string }>();

const bs = useBookSources();
const shelf = useShelf();

const busy = ref(false);
const done = ref(0);
const total = ref(0);
const currentTitle = ref("");
const finishedId = ref<string | null>(null);
const failed = ref(0);
const chars = ref(0);
let stopped = false;

const sourceName = computed(() => bs.sources.value.find((s) => s.bookSourceUrl === props.source)?.bookSourceName ?? "书源");
const percent = computed(() => (total.value ? Math.round((done.value / total.value) * 100) : 0));

onMounted(() => {
  void bs.init();
  void shelf.init();
});

async function start() {
  if (busy.value) return;
  const src = bs.sources.value.find((s) => s.bookSourceUrl === props.source);
  if (!src) {
    toast("书源不见了（可能被删掉了）");
    return;
  }
  busy.value = true;
  stopped = false;
  done.value = 0;
  total.value = 0;
  failed.value = 0;
  chars.value = 0;
  finishedId.value = null;
  try {
    const book = await downloadBook(
      src,
      {
        source: src,
        name: props.name,
        author: props.author,
        bookUrl: props.bookUrl,
        coverUrl: "",
        intro: "",
        lastChapter: "",
        kind: "",
        ms: 0,
      },
      (p) => {
        done.value = p.done;
        total.value = p.total;
        currentTitle.value = p.title;
      },
      () => stopped,
    );
    failed.value = book.failed;
    chars.value = book.chars;
    const added = await mobileApi.shelfImport([book.path]);
    shelf.addLocal(added);
    await shelf.refreshLocal();
    finishedId.value = added[0]?.id ?? null;
    toast(stopped ? "已停止，已下载的部分已放进书架" : `下载完成：${book.chapters} 章`);
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e));
  } finally {
    busy.value = false;
  }
}

function stop() {
  stopped = true;
}

function openReader() {
  if (finishedId.value) {
    go({ p: "ebook", id: finishedId.value });
  } else {
    go({ p: "shelf" });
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
      <div class="grp" style="margin-top: 12px">
        <div class="row tall">
          <span class="main">
            <div class="name">{{ busy ? "正在下载" : finishedId ? "已下载到书架" : "下载整本" }}</div>
            <div class="sub">
              <template v-if="busy">{{ done }} / {{ total || "?" }} 章 · {{ currentTitle }}</template>
              <template v-else-if="finishedId">{{ done }} / {{ total }} 章 · {{ Math.round(chars / 1000) }}k 字<template v-if="failed"> · {{ failed }} 章失败</template></template>
              <template v-else>把目录和正文抓成一个 txt 放进书架，之后离线也能看</template>
            </div>
            <div v-if="busy" class="bs-prog"><i :style="{ width: `${percent}%` }" /></div>
          </span>
        </div>
      </div>

      <div v-if="!busy" class="grp" style="margin-top: 12px">
        <button v-if="!finishedId" class="row link" @click="start">
          <span class="ic"><Icon name="down" :size="20" /></span>
          <span class="main"><div class="name">开始下载</div><div class="sub">只抓这一本，失败章节会留标记，可再下一次</div></span>
        </button>
        <button v-else class="row link" @click="openReader">
          <span class="ic"><Icon name="book" :size="20" /></span>
          <span class="main"><div class="name">在书架里打开</div><div class="sub">用现有的阅读页读，支持划线、笔记、朗读</div></span>
          <span class="v"><Icon name="chev" :size="16" /></span>
        </button>
        <button v-if="finishedId" class="row" @click="start">
          <span class="ic"><Icon name="sync" :size="20" /></span>
          <span class="main"><div class="name">重新下载（覆盖）</div><div class="sub">章节更新后再抓一次</div></span>
        </button>
      </div>

      <div v-else class="grp" style="margin-top: 12px">
        <button class="row dgr" @click="stop">停止下载</button>
      </div>

      <p class="ghint" style="padding: 12px 20px 26px">
        下载走的是同一个书源规则，只发请求、不改规则。一次抓完会放在书架里，删了书源也不影响已经下载的内容。
      </p>
    </div>
  </div>
</template>
