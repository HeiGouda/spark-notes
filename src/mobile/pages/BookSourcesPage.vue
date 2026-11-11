<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import Icon from "../Icon.vue";
import { back, go, toast } from "../nav";
import { ask } from "../dialog";
import { useBookSources } from "../booksource/store";
import { healthOf, isBroken, splitGroups } from "../booksource/types";
import { verifyMany } from "../booksource/verify";


const bs = useBookSources();
const q = ref("");
const group = ref("全部");
const busy = ref(false);
const done = ref(0);
const total = ref(0);
const failedRun = ref<string[]>([]);

onMounted(() => {
  void bs.init();
});

const chips = computed(() => ["全部", ...bs.groups()]);
const previewLimit = 10;
const showAll = ref(false);

const rows = computed(() => {
  const key = q.value.trim().toLowerCase();
  return bs.sources.value.filter((src) => {
    if (group.value !== "全部" && !splitGroups(src.bookSourceGroup).includes(group.value)) return false;
    if (!key) return true;
    return `${src.bookSourceName} ${src.bookSourceUrl} ${src.bookSourceGroup ?? ""}`.toLowerCase().includes(key);
  });
});

const visibleRows = computed(() => (showAll.value ? rows.value : rows.value.slice(0, previewLimit)));
const showExpand = computed(() => !showAll.value && rows.value.length > previewLimit);

const brokenUrls = computed(() => bs.sources.value.filter(isBroken).map((s) => s.bookSourceUrl));
const disabledCount = computed(() => bs.sources.value.filter((s) => !s.enabled).length);

/** 分组 chip 后面的数字：按全部书源算，不受当前筛选影响 */
function countOf(g: string): number {
  if (g === "全部") return bs.sources.value.length;
  return bs.sources.value.filter((s) => splitGroups(s.bookSourceGroup).includes(g)).length;
}

function badgeOf(url: string): string {
  return failedRun.value.includes(url) ? "本轮失败" : "";
}

async function checkAll() {
  if (busy.value) {
    toast("正在检测，稍等");
    return;
  }
  await bs.init();
  const list = [...bs.sources.value];
  if (!list.length) {
    toast("还没有书源，先导入一个");
    return;
  }
  busy.value = true;
  done.value = 0;
  total.value = list.length;
  failedRun.value = [];
  try {
    await verifyMany(list, (p) => {
      done.value = p.done;
      void bs.applyVerify(p.url, { ok: p.ok, stage: "", reason: p.reason, ms: 0, hits: 0, chapters: 0, chars: 0 });
      if (!p.ok) failedRun.value = [...failedRun.value, p.url];
    });
    await bs.save();
    const bad = failedRun.value.length;
    toast(bad ? `检测完成：${bad} 个有问题` : "检测完成：全部正常");
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e));
  } finally {
    busy.value = false;
  }
}

async function cleanBroken() {
  if (!brokenUrls.value.length) {
    toast("没有失效书源");
    return;
  }
  const n = brokenUrls.value.length;
  const ok = await ask({
    title: `删除 ${n} 个失效书源？`,
    message: "只删书源规则，书架上的书不受影响。删掉之后要重新导入才能用。",
    ok: "删除",
    danger: true,
  });
  if (!ok) return;
  const removed = await bs.remove([...brokenUrls.value]);
  failedRun.value = [];
  toast(`已删除 ${removed} 个失效书源`);
}


async function toggle(srcUrl: string) {
  const src = bs.sources.value.find((s) => s.bookSourceUrl === srcUrl);
  if (!src) return;
  await bs.setEnabled(srcUrl, !src.enabled);
}

</script>

<template>
  <div class="page bare">
    <div class="top">
      <button class="ib" @click="back()"><Icon name="back" /></button>
      <h1>
        书源
        <small>{{ bs.stats.value.total }} 个 · 已启用 {{ bs.stats.value.enabled }} 个{{ disabledCount ? ` · 停用 ${disabledCount}` : "" }}</small>
      </h1>
      <button class="ib" :disabled="busy" @click="checkAll"><Icon name="sync" :size="20" /></button>
      <button class="ib" @click="go({ p: 'source-add' })"><Icon name="plus" :size="22" /></button>
    </div>

    <div class="scroll">
      <div v-if="busy" class="grp" style="margin-top: 12px">
        <div class="row tall">
          <span class="main">
            <div class="name">正在检测 {{ done }} / {{ total }}</div>
            <div class="bs-prog"><i :style="{ width: `${total ? Math.round((done / total) * 100) : 0}%` }" /></div>
            <div class="sub">搜索 → 目录 → 正文，单个源最多 3 个请求</div>
          </span>
        </div>
      </div>

      <div class="search-box">
        <Icon name="search" :size="18" />
        <input v-model="q" placeholder="搜索名称 / 地址 / 分组" />
      </div>

      <div class="chips one-line">
        <button
          v-for="g in chips"
          :key="g"
          class="chip"
          :class="{ on: group === g }"
          @click="group = g"
        >{{ g }} {{ countOf(g) }}</button>
      </div>

      <div class="grp" style="margin-top: 10px">
        <div v-for="src in visibleRows" :key="src.bookSourceUrl" class="row" @click="go({ p: 'source-detail', url: src.bookSourceUrl })">
          <span class="main">
            <div class="name">
              {{ src.bookSourceName }}
              <span v-if="src.bookSourceType === 1" class="badge">音频</span>
              <span v-if="healthOf(src).state === 'quarantined'" class="badge danger">失效</span>
              <span v-else-if="badgeOf(src.bookSourceUrl)" class="badge danger">检测失败</span>
            </div>
            <div class="sub">{{ src.bookSourceUrl.replace(/^https?:\/\//, "") }}<template v-if="src.bookSourceGroup"> · {{ src.bookSourceGroup }}</template></div>
          </span>
          <span class="sw" :class="{ on: src.enabled }" @click.stop="toggle(src.bookSourceUrl)" />
          <span class="v"><Icon name="chev" :size="16" /></span>
        </div>
        <button v-if="showExpand" class="row link" @click="showAll = true">
          <span class="main"><div class="name">全部</div></span>
        </button>
        <div v-if="!rows.length" class="empty">
          <div>{{ bs.sources.value.length ? "没有匹配的书源" : "还没有书源" }}</div>
          <div class="sub">{{ bs.sources.value.length ? "换个关键词，或点右上角「+」导入" : "点右上角「+」粘贴或从链接导入" }}</div>
        </div>
      </div>

      <div class="grp" style="margin-top: 14px">
        <button class="row link" @click="go({ p: 'source-search' })">
          <span class="ic"><Icon name="search" :size="20" /></span>
          <span class="main"><div class="name">搜索书源</div><div class="sub">用所有启用的源搜一本书，点结果直接读</div></span>
          <span class="v"><Icon name="chev" :size="16" /></span>
        </button>
        <button class="row link" @click="go({ p: 'source-add' })">
          <span class="ic"><Icon name="plus" :size="20" /></span>
          <span class="main"><div class="name">导入书源</div><div class="sub">JSON 文本 · 从链接 · 剪贴板</div></span>
          <span class="v"><Icon name="chev" :size="16" /></span>
        </button>
        <button class="row" :disabled="busy" @click="checkAll">
          <span class="ic"><Icon name="sync" :size="20" /></span>
          <span class="main"><div class="name">检测全部书源</div><div class="sub">搜一次 + 拉一章正文，连续 2 次失败就停用</div></span>
          <span class="v"><Icon name="chev" :size="16" /></span>
        </button>
        <button class="row" @click="cleanBroken">
          <span class="ic"><Icon name="warn" :size="20" /></span>
          <span class="main"><div class="name">清理失效书源</div><div class="sub">把已停用的失效源一次删掉</div></span>
          <span class="v">{{ brokenUrls.length }} 个<Icon name="chev" :size="16" /></span>
        </button>
      </div>

      <p class="ghint" style="padding: 12px 20px 26px">
        支持 Legado / 阅读 3.x 书源 JSON，可直接导入社区书源。检测只发请求、不改规则；删掉的源要重新导入。
      </p>
    </div>
  </div>
</template>
