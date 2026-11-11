<script setup lang="ts">
import { computed, ref } from "vue";
import Icon from "../Icon.vue";
import { back, go, toast } from "../nav";
import { useBookSources } from "../booksource/store";
import { diffWith, expandPayload, readPayload } from "../booksource/importer";
import { pendingItems } from "../booksource/pending";
import { DEMO_PAYLOAD } from "../booksource/demo";
import { firstPath, readSourceFile } from "../booksource/file";
import { open } from "@tauri-apps/plugin-dialog";

const bs = useBookSources();
type Mode = "" | "paste" | "url";
const mode = ref<Mode>("");
const text = ref("");
const url = ref("");
const busy = ref(false);
const preview = ref("");

/** 边输入边校验：合法就给个数，不合法就说原因，别等点按钮才报错 */
const jsonState = computed<{ ok: boolean; msg: string }>(() => {
  const raw = text.value.trim();
  if (!raw) return { ok: false, msg: "" };
  if (/^https?:\/\//i.test(raw)) return { ok: true, msg: "是一个链接，会下载后再解析" };
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch (e) {
    const detail = e instanceof Error ? e.message.replace(/^JSON\.parse: /, "") : "格式不对";
    return { ok: false, msg: `JSON 格式不对：${detail}` };
  }
  if (Array.isArray(data)) {
    if (!data.length) return { ok: false, msg: "数组是空的" };
    return { ok: true, msg: `合法 JSON · ${data.length} 个书源` };
  }
  if (data && typeof data === "object") {
    const rec = data as Record<string, unknown>;
    if (Array.isArray(rec.sourceUrls)) return { ok: true, msg: `合法 JSON · 清单里有 ${rec.sourceUrls.length} 个地址` };
    if (typeof rec.bookSourceUrl === "string" && rec.bookSourceUrl) return { ok: true, msg: "合法 JSON · 1 个书源" };
    return { ok: false, msg: "JSON 里没有 bookSourceUrl" };
  }
  return { ok: false, msg: "顶层必须是书源数组或对象" };
});

function pick(next: Mode) {
  mode.value = mode.value === next ? "" : next;
}

async function arrive(sources: Awaited<ReturnType<typeof expandPayload>>) {
  await bs.init();
  pendingItems.value = diffWith(bs.sources.value, sources);
  if (!pendingItems.value.length) {
    toast("没有解析到书源");
    return;
  }
  go({ p: "source-import" });
}

/** 走系统文件选择器；安卓拿到的是 content://，Rust 那边会先拷到缓存再读 */
async function importFile() {
  if (busy.value) return;
  try {
    // 安卓的 SAF 只认 MIME，不认识扩展名：带 filters 会把 adb 推的、网盘下的 .json 变灰选不了，
    // 所以安卓不传 filters，让用户自己挑文件；桌面仍然按扩展名过滤。
    const android = navigator.userAgent.includes("Android");
    const picked = await open({
      multiple: false,
      title: "选择书源 JSON",
      ...(android ? {} : { filters: [{ name: "书源 JSON", extensions: ["json", "txt"] }] }),
    });
    const path = firstPath(picked);
    if (!path) return;
    busy.value = true;
    preview.value = "正在读取文件…";
    const raw = await readSourceFile(path);
    text.value = raw;
    mode.value = "paste";
    const payload = await readPayload(raw);
    preview.value = "";
    await arrive(await expandPayload(payload));
  } catch (e) {
    preview.value = "";
    toast(e instanceof Error ? e.message : String(e));
  } finally {
    busy.value = false;
  }
}

async function parseText() {
  if (busy.value) return;
  busy.value = true;
  preview.value = "";
  try {
    const payload = await readPayload(text.value);
    const sources = await expandPayload(payload);
    await arrive(sources);
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e));
  } finally {
    busy.value = false;
  }
}

async function download() {
  if (busy.value) return;
  const target = url.value.trim();
  if (!/^https?:\/\//i.test(target)) {
    toast("请填 http(s) 开头的地址");
    return;
  }
  busy.value = true;
  preview.value = "正在下载…";
  try {
    const payload = await readPayload(target);
    preview.value = `下载完成：${payload.sources.length || payload.sourceUrls.length} 个来源`;
    const sources = await expandPayload(payload);
    await arrive(sources);
  } catch (e) {
    preview.value = "";
    toast(e instanceof Error ? e.message : String(e));
  } finally {
    busy.value = false;
  }
}

function fillDemo() {
  text.value = DEMO_PAYLOAD;
  mode.value = "paste";
  void parseText();
}

async function fromClipboard() {
  try {
    const raw = await navigator.clipboard.readText();
    if (!raw.trim()) {
      toast("剪贴板里没有文字");
      return;
    }
    text.value = raw;
    mode.value = "paste";
    await parseText();
  } catch {
    toast("系统没让读剪贴板，点「粘贴文本」长按输入框粘贴");
  }
}
</script>

<template>
  <div class="page bare">
    <div class="top">
      <button class="ib" @click="back()"><Icon name="back" /></button>
      <h1>添加书源</h1>
    </div>

    <div class="scroll">
      <div class="grp" style="margin-top: 12px">
        <button class="row link" :disabled="busy" @click="importFile">
          <span class="ic accent"><Icon name="folder" :size="20" /></span>
          <span class="main">
            <div class="name">导入 JSON 文件</div>
            <div class="sub">选手机里的 .json 文件（阅读 / Legado 导出）</div>
          </span>
          <span class="v">{{ busy ? "读取中…" : "" }}<Icon name="chev" :size="16" /></span>
        </button>

        <button class="row" :class="{ open: mode === 'paste' }" @click="pick('paste')">
          <span class="ic accent"><Icon name="note" :size="20" /></span>
          <span class="main">
            <div class="name">JSON 文本</div>
            <div class="sub">粘贴书源 JSON，边输入边校验格式</div>
          </span>
          <span class="v">{{ mode === "paste" ? "收起" : "" }}<Icon name="chev" :size="16" /></span>
        </button>

        <div v-if="mode === 'paste'" class="fld">
          <div class="box">
            <textarea
              v-model="text"
              class="bs-textarea"
              rows="8"
              placeholder='把书源 JSON 粘到这里，例如 [{ "bookSourceUrl": "https://…", "bookSourceName": "…" }]'
            />
          </div>
          <div class="bs-json-state" :class="jsonState.ok ? 'ok' : 'bad'">{{ jsonState.msg }}</div>
          <div style="display: flex; gap: 8px; margin-top: 10px">
            <button class="btn" style="flex: 1" @click="fillDemo">填入示例</button>
            <button class="btn" style="flex: 1" @click="fromClipboard">读剪贴板</button>
            <button class="btn pri" style="flex: 1" :disabled="busy || !text.trim()" @click="parseText">
              {{ busy ? "解析中…" : "解析并预览" }}
            </button>
          </div>
          <div class="sub" style="margin-top: 8px">支持数组、单个书源，以及 <span class="mono">{"sourceUrls":[…]}</span> 清单；也可以直接粘 http(s) 链接。</div>
        </div>

        <button class="row" @click="pick('url')">
          <span class="ic"><Icon name="link" :size="20" /></span>
          <span class="main">
            <div class="name">从链接导入</div>
            <div class="sub">填一个返回书源 JSON 的地址，下载后解析</div>
          </span>
          <span class="v"><Icon name="chev" :size="16" /></span>
        </button>

        <div v-if="mode === 'url'" class="fld">
          <div class="box">
            <input v-model="url" inputmode="url" autocapitalize="off" placeholder="https://…/bookSource.json" />
          </div>
          <div v-if="preview" class="sub" style="margin-top: 6px">{{ preview }}</div>
          <button class="btn pri" style="width: 100%; margin-top: 10px" :disabled="busy || !url.trim()" @click="download">
            {{ busy ? "下载中…" : "下载并解析" }}
          </button>
        </div>

        <button class="row" @click="fromClipboard">
          <span class="ic"><Icon name="note" :size="20" /></span>
          <span class="main">
            <div class="name">从剪贴板导入</div>
            <div class="sub">复制了书源之后点这里，一步到预览</div>
          </span>
          <span class="v"><Icon name="chev" :size="16" /></span>
        </button>
      </div>

      <p class="ghint" style="padding: 12px 20px 26px">
        导入前会先和本地书源比对：新增的直接勾上，能更新的按源文件时间判断，已存在的默认不勾。
      </p>
    </div>
  </div>
</template>

<style scoped>
.row .ic.accent {
  background: var(--accent-soft);
  color: var(--accent);
}
.bs-json-state {
  margin-top: 6px;
  font-size: 12px;
  color: var(--muted);
  min-height: 17px;
}
.bs-json-state.ok {
  color: var(--ok);
}
.bs-json-state.bad {
  color: var(--danger);
}
.bs-textarea {
  display: block;
  width: 100%;
  min-height: 150px;
  border: 0;
  outline: 0;
  padding: 10px 12px;
  background: none;
  color: inherit;
  font: 12px/1.6 var(--f-code);
  resize: vertical;
}
</style>
