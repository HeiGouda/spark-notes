<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import Icon from "../Icon.vue";
import { back, toast } from "../nav";
import { useBookSources } from "../booksource/store";
import { applyImport, type ImportState } from "../booksource/importer";
import { pendingItems } from "../booksource/pending";

const bs = useBookSources();

onMounted(() => {
  void bs.init();
});

const group = ref("");
const mode = ref<"none" | "append" | "replace">("none");
const keepName = ref(false);
const keepGroup = ref(false);
const keepEnable = ref(false);

const items = pendingItems;
const checkedCount = computed(() => items.value.filter((i) => i.checked).length);
const countOf = (state: ImportState) => items.value.filter((i) => i.state === state).length;
const totalCount = computed(() => items.value.length);

function toggle(index: number) {
  const item = items.value[index];
  if (item) item.checked = !item.checked;
}

function selectAll() {
  items.value.forEach((i) => (i.checked = true));
}

function invert() {
  items.value.forEach((i) => (i.checked = !i.checked));
}

function selectDiff() {
  items.value.forEach((i) => (i.checked = i.state !== "same"));
}

function label(state: ImportState): { text: string; cls: string } {
  if (state === "new") return { text: "新增", cls: "accent" };
  if (state === "update") return { text: "可更新", cls: "ok" };
  return { text: "已存在", cls: "" };
}

function timeText(ms: number | undefined): string {
  if (!ms) return "未标注时间";
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

async function runImport() {
  if (!checkedCount.value) {
    toast("先勾选要导入的书源");
    return;
  }
  await bs.init();
  const result = applyImport(bs.sources.value, items.value, {
    group: group.value,
    mode: mode.value,
    keepName: keepName.value,
    keepGroup: keepGroup.value,
    keepEnable: keepEnable.value,
  });
  try {
    await bs.replaceAll(result.list);
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e));
    return;
  }
  const parts = [result.added ? `新增 ${result.added}` : "", result.updated ? `更新 ${result.updated}` : ""].filter(Boolean);
  items.value = [];
  toast(parts.length ? `已导入：${parts.join(" · ")}` : "没有变化");
  back();
}
</script>

<template>
  <div class="page bare">
    <div class="top">
      <button class="ib" @click="back()"><Icon name="back" /></button>
      <h1>导入预览<small>解析到 {{ totalCount }} 个书源</small></h1>
      <button class="ib" @click="back()"><Icon name="x" :size="20" /></button>
    </div>

    <div class="scroll">
      <div class="tags">
        <span class="tag accent">新增 {{ countOf("new") }}</span>
        <span class="tag ok">可更新 {{ countOf("update") }}</span>
        <span class="tag">已存在 {{ countOf("same") }}</span>
      </div>

      <div class="chips">
        <button class="chip" @click="selectAll">全选</button>
        <button class="chip" @click="invert">反选</button>
        <button class="chip" @click="selectDiff">只选新增与更新</button>
      </div>

      <div class="grp" style="margin-top: 8px">
        <div v-for="(item, index) in items" :key="item.source.bookSourceUrl" class="row" @click="toggle(index)">
          <span class="ck" :class="{ on: item.checked }"><Icon name="check" :size="15" /></span>
          <span class="main">
            <div class="name">
              {{ item.source.bookSourceName }}
              <span class="badge" :class="label(item.state).cls">{{ label(item.state).text }}</span>
            </div>
            <div class="sub mono">{{ item.source.bookSourceUrl.replace(/^https?:\/\//, "") }}</div>
            <div class="sub">
              <template v-if="item.state === 'update' && item.existing">
                源文件更新 {{ timeText(item.existing.lastUpdateTime) }} → {{ timeText(item.source.lastUpdateTime) }}
              </template>
              <template v-else>源文件时间 {{ timeText(item.source.lastUpdateTime) }}</template>
            </div>
          </span>
        </div>
        <div v-if="!items.length" class="empty"><div>没有待导入的书源</div></div>
      </div>

      <div class="grp-t">分组</div>
      <div class="grp">
        <div class="fld">
          <div class="box"><input v-model="group" placeholder="留空则不修改分组" /></div>
        </div>
        <div class="seg">
          <button :class="{ on: mode === 'none' }" @click="mode = 'none'">不修改</button>
          <button :class="{ on: mode === 'append' }" @click="mode = 'append'">追加</button>
          <button :class="{ on: mode === 'replace' }" @click="mode = 'replace'">覆盖</button>
        </div>
      </div>
      <p class="ghint">追加：保留原分组再加一个；覆盖：只留新分组。多个分组用英文逗号分隔，和 Legado 一致。</p>

      <div class="grp-t">覆盖已有书源时</div>
      <div class="grp">
        <div class="row">
          <span class="main"><div class="name">保留原名称</div><div class="sub">社区更新常改名字，勾上就不会变</div></span>
          <span class="sw" :class="{ on: keepName }" @click="keepName = !keepName" />
        </div>
        <div class="row">
          <span class="main"><div class="name">保留原分组</div><div class="sub">避免更新后书源跑出「自用」</div></span>
          <span class="sw" :class="{ on: keepGroup }" @click="keepGroup = !keepGroup" />
        </div>
        <div class="row">
          <span class="main"><div class="name">保留启用状态</div><div class="sub">你手动停用的源，更新后不会被重新打开</div></span>
          <span class="sw" :class="{ on: keepEnable }" @click="keepEnable = !keepEnable" />
        </div>
      </div>

      <p class="ghint" style="padding-bottom: 80px">规则字段永远用新文件里的——这就是「更新」的含义；只有名称、分组、启用状态可以保留。</p>
    </div>

    <div class="bs-bar">
      <div class="grow">
        <b>已选 {{ checkedCount }} 个</b>
        新增 {{ countOf("new") }} · 更新 {{ countOf("update") }}
      </div>
      <button class="btn pri" :disabled="!checkedCount" @click="runImport">导入 {{ checkedCount }} 个</button>
    </div>
  </div>
</template>
