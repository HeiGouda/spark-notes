<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { convertFileSrc } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api, type Backlink, type TreeNode } from "../../lib/api";
import { scrollItemToCenter } from "../../lib/deskShelf";
import { scrolledHeadingIndex } from "../../editor/navigate";
import Icon from "../Icon.vue";
import ReaderSettings from "../ReaderSettings.vue";
import SheetStrip from "../SheetStrip.vue";
import { bookName, bookOf } from "../../lib/book";
import ImageViewer from "../reader/ImageViewer.vue";
import AiSheet from "../chat/AiSheet.vue";
import { mountMermaid } from "../../lib/mermaid";
import { svgDataUrl } from "../../lib/svgPreview";
import { renderNote, type Rendered } from "../reader/render";
import { folderLabel, timeLabel } from "../browse";
import { useMobile } from "../store";
import { back, close, currentOverlay, open, openDoc, toast } from "../nav";

const props = defineProps<{ path: string; heading?: string }>();
const store = useMobile();
const doc = ref<Rendered | null>(null);
const scrollEl = ref<HTMLElement | null>(null);
const bodyEl = ref<HTMLElement | null>(null);
const outlineSheetEl = ref<HTMLElement | null>(null);
const activeHeading = ref(-1);
const error = ref("");
const backlinks = ref<Backlink[]>([]);
// 表格簿里的表，顶部标题是簿名
const bookPath = bookOf(props.path);
const title = bookPath ? bookName(bookPath) : props.path.slice(props.path.lastIndexOf("/") + 1).replace(/\.md$/i, "");

/** 链接能指向的所有文件：笔记、图，以及表格簿本身 */
function allNotes(nodes: TreeNode[], out: TreeNode[] = []): TreeNode[] {
  for (const n of nodes) {
    if (n.isDir) {
      if (n.book) out.push(n);
      allNotes(n.children, out);
    } else out.push(n);
  }
  return out;
}

const notes = computed(() => allNotes(store.tree));
const modified = computed(() => notes.value.find((n) => n.path === props.path)?.modifiedMs ?? null);

function scrollToHeading(name: string) {
  const want = name.trim().toLowerCase();
  const h = doc.value?.headings.find((x) => x.text.toLowerCase() === want);
  if (h) document.getElementById(h.id)?.scrollIntoView({ block: "start" });
  else toast(`找不到标题“${name}”`);
}

let disposed = false;
onBeforeUnmount(() => { disposed = true; });

onMounted(async () => {
  void store.rememberOpen(bookPath ?? props.path);
  const root = store.root;
  if (!root) return;
  try {
    const { content } = await api.readNote(root, props.path);
    if (disposed || store.root !== root) return;
    let firstImage = "";
    doc.value = renderNote(content, {
      path: props.path,
      notes: notes.value.map((n) => n.path),
      resolveAsset: (rel) => {
        const src = convertFileSrc(`${root}/${rel}`);
        firstImage ||= src;
        return src;
      },
    });
    if (store.root === root && store.currentId && store.recent[store.currentId]?.[0]?.path === props.path) {
      store.recentImage = firstImage ? { path: props.path, src: firstImage } : null;
    }
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
    return;
  }
  await nextTick();
  if (bodyEl.value) await mountMermaid(bodyEl.value);
  if (disposed || store.root !== root) return;
  if (props.heading) scrollToHeading(props.heading);
  backlinks.value = await api.backlinks(root, props.path).catch(() => []);
});

function onClick(e: MouseEvent) {
  const target = e.target as HTMLElement;
  const img = target.closest("img");
  if (img) {
    open({ t: "image", src: img.src, alt: img.alt });
    return;
  }
  const diagram = target.closest(".mermaid-block svg");
  if (diagram instanceof SVGSVGElement) {
    open({ t: "image", src: svgDataUrl(diagram), alt: "图表" });
    return;
  }
  const a = target.closest("a");
  if (!a) return;
  e.preventDefault();
  const note = a.dataset.note;
  if (note) {
    if (note === props.path) {
      if (a.dataset.heading) scrollToHeading(a.dataset.heading);
    } else {
      openDoc(note, a.dataset.heading);
    }
  } else if (a.dataset.missing !== undefined) {
    toast(`笔记“${a.dataset.missing}”不存在`);
  } else if (a.dataset.external) {
    openUrl(a.dataset.external).catch((err) => toast(`打不开链接：${err}`));
  } else {
    toast("找不到链接指向的文件");
  }
}

function jump(id: string) {
  close();
  document.getElementById(id)?.scrollIntoView({ block: "start", behavior: "smooth" });
}

function updateActiveHeading() {
  const headings = doc.value?.headings;
  const scroller = scrollEl.value;
  if (!headings?.length || !scroller) {
    activeHeading.value = -1;
    return;
  }
  const viewportTop = scroller.getBoundingClientRect().top;
  const firstAtStart = bodyEl.value?.firstElementChild?.id === headings[0].id;
  activeHeading.value = scrolledHeadingIndex(
    headings.length,
    (i) => document.getElementById(headings[i].id)?.getBoundingClientRect().top ?? null,
    viewportTop,
    firstAtStart,
  );
}

watch(
  () => currentOverlay.value?.t === "outline",
  async (openNow) => {
    if (!openNow) return;
    updateActiveHeading();
    await nextTick();
    scrollItemToCenter(outlineSheetEl.value, outlineSheetEl.value?.querySelector<HTMLElement>(".ol button.on"));
  },
);
</script>

<template>
  <div class="page bare">
    <div class="top read-top">
      <button class="ib" aria-label="返回" @click="back()"><Icon name="back" /></button>
      <span class="read-location">{{ folderLabel(path) }}</span>
      <button class="ib ask" title="问 AI" @click="open({ t: 'ai' })"><Icon name="spark" /></button>
      <button class="ib" title="大纲" :disabled="!doc?.headings.length" @click="open({ t: 'outline' })"><Icon name="outline" /></button>
      <button class="ib" title="阅读设置" @click="open({ t: 'readset' })"><Icon name="aa" /></button>
    </div>
    <div ref="scrollEl" class="scroll note-scroll">
      <div v-if="error" class="m-empty">{{ error }}</div>
      <article v-else-if="doc" class="read">
        <h1 class="note-name">{{ title }}</h1>
        <div class="read-meta">
          <span v-if="modified" class="read-stamp"><Icon name="calendar" :size="15" />{{ timeLabel(modified) }}</span>
          <span v-for="t in doc.tags" :key="t" class="tag"># {{ t }}</span>
          <span class="read-stamp readonly"><Icon name="lock" :size="14" />只读</span>
        </div>
        <div ref="bodyEl" class="read-body" @click="onClick" v-html="doc.html"></div>
        <section class="backlinks">
          <h3>反向链接（{{ backlinks.length }}）</h3>
          <button v-for="b in backlinks" :key="b.path" @click="openDoc(b.path)">
            <b>{{ b.title }}</b><span>{{ b.line }}</span>
          </button>
          <p v-if="!backlinks.length" class="none">没有笔记链接到这里</p>
        </section>
      </article>
    </div>
    <SheetStrip :path="path" />
    <template v-if="currentOverlay?.t === 'outline' && doc">
      <div class="m-ovl">
        <div class="mask" @click="close()"></div>
        <div ref="outlineSheetEl" class="sheet">
          <div class="grab"></div>
          <h2>大纲</h2>
          <div class="ol">
            <button v-for="(h, i) in doc.headings" :key="h.id" :class="[`l${Math.min(h.level, 4)}`, { on: i === activeHeading }]" @click="jump(h.id)">{{ h.text }}</button>
          </div>
        </div>
      </div>
    </template>
    <template v-else-if="currentOverlay?.t === 'readset'">
      <div class="m-ovl">
        <div class="mask" @click="close()"></div>
        <div class="sheet">
          <div class="grab"></div>
          <div class="sheet-head">
            <h2>阅读设置</h2>
            <button class="ib" aria-label="关闭阅读设置" @click="close()"><Icon name="x" :size="19" /></button>
          </div>
          <ReaderSettings />
          <div class="sheet-done"><button class="btn pri block" @click="close()">完成</button></div>
        </div>
      </div>
    </template>
    <ImageViewer v-else-if="currentOverlay?.t === 'image'" :src="currentOverlay.src" :alt="currentOverlay.alt" />
    <div v-else-if="currentOverlay?.t === 'ai'" class="m-ovl"><AiSheet :quote="currentOverlay.quote" /></div>
  </div>
</template>
