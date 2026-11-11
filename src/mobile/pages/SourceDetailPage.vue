<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import Icon from "../Icon.vue";
import { back, toast } from "../nav";
import { ask } from "../dialog";
import { useBookSources } from "../booksource/store";
import { healthOf, typeLabel } from "../booksource/types";
import { stageLabel, verifySource, type VerifyResult } from "../booksource/verify";

const props = defineProps<{ url: string }>();
const bs = useBookSources();

onMounted(() => {
  void bs.init();
});

const src = computed(() => bs.sources.value.find((s) => s.bookSourceUrl === props.url) ?? null);
const health = computed(() => (src.value ? healthOf(src.value) : null));
const openKey = ref<"" | "search" | "info" | "toc" | "content">("search");
const busy = ref(false);
const result = ref<VerifyResult | null>(null);

function day(ms: number): string {
  if (!ms) return "还没检测过";
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

interface Line {
  key: string;
  value: string;
}

function lines(kind: "search" | "info" | "toc" | "content"): Line[] {
  const s = src.value;
  if (!s) return [];
  if (kind === "search") {
    const rule = s.ruleSearch ?? {};
    const rows: Line[] = [{ key: "searchUrl", value: s.searchUrl ?? "（未配置）" }];
    for (const [k, v] of Object.entries(rule)) {
      if (typeof v === "string" && v) rows.push({ key: `ruleSearch.${k}`, value: v });
    }
    return rows;
  }
  const map = { info: s.ruleBookInfo, toc: s.ruleToc, content: s.ruleContent } as const;
  const prefix = { info: "ruleBookInfo", toc: "ruleToc", content: "ruleContent" } as const;
  const rule = map[kind] ?? {};
  const rows: Line[] = [];
  for (const [k, v] of Object.entries(rule)) {
    if (typeof v === "string" && v) rows.push({ key: `${prefix[kind]}.${k}`, value: v });
  }
  if (!rows.length) rows.push({ key: prefix[kind], value: "（未配置）" });
  return rows;
}

async function toggle() {
  if (!src.value) return;
  await bs.setEnabled(src.value.bookSourceUrl, !src.value.enabled);
  toast(src.value.enabled ? "已启用" : "已停用");
}

async function check() {
  if (!src.value || busy.value) return;
  busy.value = true;
  result.value = null;
  try {
    const res = await verifySource(src.value);
    result.value = res;
    bs.applyVerify(src.value.bookSourceUrl, res);
    await bs.save();
    toast(res.ok ? `检测通过（${res.ms} ms）` : `检测失败：${stageLabel(res.stage)} ${res.reason}`);
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e));
  } finally {
    busy.value = false;
  }
}

async function remove() {
  const s = src.value;
  if (!s) return;
  const ok = await ask({
    title: `删除「${s.bookSourceName}」？`,
    message: "删除后这个源就不能再用来搜索和换源了，要重新导入才能恢复。",
    ok: "删除",
    danger: true,
  });
  if (!ok) return;
  await bs.remove([s.bookSourceUrl]);
  toast("已删除");
  back();
}
</script>

<template>
  <div class="page bare">
    <div class="top">
      <button class="ib" @click="back()"><Icon name="back" /></button>
      <h1>{{ src?.bookSourceName ?? "书源" }}<small>{{ url.replace(/^https?:\/\//, "") }}</small></h1>
      <button class="ib" :disabled="busy" @click="check"><Icon name="sync" :size="20" /></button>
    </div>

    <div v-if="!src" class="empty"><div>这个书源不见了</div><div class="sub">可能是刚才被删掉了</div></div>

    <div v-else class="scroll">
      <div class="grp" style="margin-top: 12px">
        <div class="row">
          <span class="main">
            <div class="name">启用这个书源</div>
            <div class="sub">停用后不参与检测与换源</div>
          </span>
          <span class="sw" :class="{ on: src.enabled }" @click="toggle" />
        </div>
        <div class="row"><span class="main"><div class="name">类型</div></span><span class="v">{{ typeLabel(src.bookSourceType) }}</span></div>
        <div class="row"><span class="main"><div class="name">分组</div></span><span class="v">{{ src.bookSourceGroup || "未分组" }}</span></div>
        <div class="row">
          <span class="main"><div class="name">源文件时间</div></span>
          <span class="v">{{ src.lastUpdateTime ? day(src.lastUpdateTime) : "未标注" }}</span>
        </div>
        <div class="row">
          <span class="main"><div class="name">最近检测</div><div class="sub">{{ health?.lastFailReason || "没有失败记录" }}</div></span>
          <span class="v">
            <span v-if="health?.state === 'quarantined'" class="badge danger">失效</span>
            <span v-else-if="health?.lastOkMs" class="badge ok">正常</span>
            <template v-else>未检测</template>
          </span>
        </div>
        <div class="row">
          <span class="main"><div class="name">连续失败</div><div class="sub">连续 2 次失败会自动停用</div></span>
          <span class="v">{{ health?.failStreak ?? 0 }} 次</span>
        </div>
      </div>

      <div v-if="result" class="grp" style="margin-top: 12px">
        <div class="row tall">
          <span class="main">
            <div class="name">{{ result.ok ? "检测通过" : "检测失败" }}</div>
            <div class="sub">
              <template v-if="result.ok">命中 {{ result.hits }} 条 · 目录 {{ result.chapters }} 章 · 正文 {{ result.chars }} 字 · {{ result.ms }} ms</template>
              <template v-else>{{ stageLabel(result.stage) }}：{{ result.reason }}</template>
            </div>
          </span>
        </div>
      </div>

      <div class="grp-t">规则</div>
      <div class="grp">
        <template v-for="kind in (['search', 'info', 'toc', 'content'] as const)" :key="kind">
          <button class="row" @click="openKey = openKey === kind ? '' : kind">
            <span class="ic"><Icon name="outline" :size="20" /></span>
            <span class="main">
              <div class="name">{{ { search: "搜索", info: "详情", toc: "目录", content: "正文" }[kind] }}</div>
              <div class="sub">{{ lines(kind).length }} 条规则</div>
            </span>
            <span class="v">{{ openKey === kind ? "收起" : "展开" }}</span>
          </button>
          <div v-if="openKey === kind" class="bs-log">
            <div v-for="line in lines(kind)" :key="line.key"><span class="dim">{{ line.key }}</span>  {{ line.value }}</div>
          </div>
        </template>
      </div>

      <div class="grp-t">操作</div>
      <div class="grp" style="margin-bottom: 24px">
        <button class="row" :disabled="busy" @click="check">
          <span class="ic"><Icon name="sync" :size="20" /></span>
          <span class="main">
            <div class="name">{{ busy ? "正在检测…" : "检测这个书源" }}</div>
            <div class="sub">搜索「夜的命名术」→ 取一章正文，能拿到字就算通过</div>
          </span>
          <span class="v"><Icon name="chev" :size="16" /></span>
        </button>
        <button class="row dgr" @click="remove">删除书源</button>
      </div>
    </div>
  </div>
</template>
