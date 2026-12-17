<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import Icon from "./Icon.vue";
import { useUiStore } from "../stores/ui";
import { FORMAT_ACTIONS, commandIdOf } from "../editor/formatActions";
import { runCommand, shortcutOf, tipFor } from "../lib/commands";
import { displayShortcut } from "../lib/shortcut";
import { useEditorStore, type ActiveMarks } from "../stores/editor";
import { useSettingsStore } from "../stores/settings";
import { useNoticeStore } from "../stores/notice";

const editorStore = useEditorStore();
const settings = useSettingsStore();
const headingOpen = ref(false);
const headingHost = ref<HTMLElement | null>(null);
const headingMenuEl = ref<HTMLElement | null>(null);
const headingMenuStyle = ref<Record<string, string>>({});
const LEVELS = ["正文", "H1", "H2", "H3", "H4", "H5", "H6"];
/** 下拉框在 v-for 内，用函数形式的 ref 取单个元素 */
function setHeadingHost(el: unknown) {
  headingHost.value = el instanceof HTMLElement ? el : null;
}

interface ButtonDef {
  id: string;
  icon?: string;
  glyph?: { cls: string; text: string };
  wide?: boolean;
  mark?: keyof ActiveMarks;
}

/** 按钮分组与顺序对应需求文档 4.3；"heading" 为段落级别下拉框 */
const GROUPS: ButtonDef[][] = [
  [{ id: "undo", icon: "undo" }, { id: "redo", icon: "redo" }],
  [{ id: "heading" }],
  [
    { id: "strong", icon: "bold", mark: "strong" },
    { id: "emphasis", icon: "italic", mark: "emphasis" },
    { id: "strike", icon: "strike", mark: "strike" },
    { id: "highlight", icon: "high", mark: "highlight" },
    { id: "inlineCode", icon: "code", mark: "code" },
    { id: "clear", icon: "clear" },
  ],
  [{ id: "bulletList", icon: "ul" }, { id: "orderedList", icon: "ol" }, { id: "taskList", icon: "checklist" }, { id: "indent", icon: "indent" }, { id: "outdent", icon: "outdent" }, { id: "quote", icon: "quote" }],
  [{ id: "codeBlock", icon: "codeblock" }, { id: "hr", icon: "hr" }],
  [
    { id: "link", icon: "link", mark: "link" },
    { id: "wikilink", glyph: { cls: "g-sm", text: "[[ ]]" }, wide: true },
    { id: "image", icon: "image" },
    { id: "table", icon: "table" },
    { id: "footnote", glyph: { cls: "g-sm", text: "x¹" } },
  ],
];
const RIGHT_GROUPS: ButtonDef[][] = [
  [{ id: "tidy", icon: "tidy" }, { id: "aiMenu" }],
  [{ id: "find", icon: "search" }, { id: "replace", icon: "replace" }],
];

const hidden = computed(() => new Set(settings.toolbarHidden));
const ui = useUiStore();
const bar = ref<HTMLElement | null>(null);
const barWidth = ref(0);
const moreOpen = ref(false);
const moreHost = ref<HTMLElement | null>(null);
const moreLeft = ref(0);

function toggleMore(e: MouseEvent) {
  const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
  moreLeft.value = Math.max(4, rect.right * 100 / settings.zoom - 216);
  moreOpen.value = !moreOpen.value;
}
let observer: ResizeObserver | undefined;

// 以编辑区的实际宽度为准。常用操作优先展示，其余进入可滚动的更多菜单。
const priority = ["strong", "emphasis", "undo", "redo", "bulletList", "link", "taskList", "strike", "quote", "orderedList", "image", "highlight", "table", "inlineCode"];
const direct = computed(() => {
  const buttons = priority.filter((id) => !hidden.value.has(id));
  // 段落选择器、AI、更多、大纲以及组间隔；按钮连同间距预留 37px。
  const reserve = (hidden.value.has("heading") ? 0 : 80) + (hidden.value.has("aiMenu") ? 0 : 108) + 175;
  const count = Math.max(0, Math.floor((barWidth.value - reserve) / 37));
  return new Set(buttons.slice(0, count));
});
const visibleGroups = computed(() =>
  GROUPS.map((g) => g.filter((b) => b.id === "heading" ? !hidden.value.has(b.id) : direct.value.has(b.id))).filter((g) => g.length),
);
const overflow = computed(() => [...GROUPS, ...RIGHT_GROUPS].flat().filter(
  (b) => b.id !== "heading" && b.id !== "aiMenu" && !hidden.value.has(b.id) && !direct.value.has(b.id),
));

function toggleOutline() {
  ui.view = ui.view === "outline" && settings.sidebarVisible ? "files" : "outline";
  if (!settings.sidebarVisible) settings.toggleSidebar();
}

function titleOf(id: string): string {
  if (id === "heading") return "段落级别";
  if (id === "aiMenu") return "AI";
  return FORMAT_ACTIONS[id].title;
}

/* ---------- AI 下拉：总结当前笔记、AI 整理结构（需求文档 5.16） ---------- */
const aiOpen = ref(false);
const aiHost = ref<HTMLElement | null>(null);
function setAiHost(el: unknown) {
  aiHost.value = el instanceof HTMLElement ? el : null;
}
const AI_ITEMS = [
  { id: "ai.summary", icon: "summary", label: "总结当前笔记" },
  { id: "ai.structure", icon: "structure", label: "AI 整理结构" },
];
/** 跟随应用缩放，菜单按按钮位置固定定位。 */
const aiMenuStyle = ref<Record<string, string>>({});
function toggleAi(e: MouseEvent) {
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
  const scale = 100 / settings.zoom;
  aiMenuStyle.value = { position: "fixed", top: `${r.bottom * scale + 6}px`, right: `${Math.max((window.innerWidth - r.right) * scale, 4)}px` };
  aiOpen.value = !aiOpen.value;
}
function runAi(id: string) {
  aiOpen.value = false;
  runCommand(id).catch((err) => useNoticeStore().report("执行 AI 功能失败", err));
}

function tip(id: string) {
  return tipFor(titleOf(id), commandIdOf(id));
}

function exec(id: string) {
  runCommand(commandIdOf(id)).catch((err) => useNoticeStore().report(`执行“${titleOf(id)}”失败`, err));
}

function pickLevel(level: number) {
  headingOpen.value = false;
  runCommand(`format.h${level}`).catch((err) => useNoticeStore().report("设置段落级别失败", err));
}

function levelHint(level: number) {
  return displayShortcut(shortcutOf(`format.h${level}`));
}

/* ---------- 右键：选择显示哪些按钮 ---------- */
const menuAt = ref<{ x: number; y: number } | null>(null);
const menuEl = ref<HTMLElement | null>(null);
const ALL = [...GROUPS.flat(), ...RIGHT_GROUPS.flat()].map((b) => b.id);

function onMenu(e: MouseEvent) {
  e.preventDefault();
  const scale = 100 / settings.zoom;
  menuAt.value = { x: Math.min(e.clientX * scale, window.innerWidth * scale - 310), y: e.clientY * scale + 4 };
}

function toggleHeading(e: MouseEvent) {
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
  const scale = 100 / settings.zoom;
  headingMenuStyle.value = {
    position: "fixed",
    top: `${r.bottom * scale + 4}px`,
    left: `${Math.min(r.left * scale, window.innerWidth * scale - 200)}px`,
    zIndex: "80",
    minWidth: "168px",
  };
  headingOpen.value = !headingOpen.value;
}

function onDocDown(e: MouseEvent) {
  const t = e.target as Node;
  if (!moreHost.value?.contains(t)) moreOpen.value = false;
  const inHeading = !!headingHost.value?.contains(t) || !!headingMenuEl.value?.contains(t);
  if (headingOpen.value && !inHeading) headingOpen.value = false;
  if (aiOpen.value && aiHost.value && !aiHost.value.contains(t)) aiOpen.value = false;
  if (menuAt.value && menuEl.value && !menuEl.value.contains(t)) menuAt.value = null;
}
function onKey(e: KeyboardEvent) {
  if (e.key !== "Escape") return;
  moreOpen.value = false;
  menuAt.value = null;
  aiOpen.value = false;
  headingOpen.value = false;
}
onMounted(() => {
  if (bar.value) {
    observer = new ResizeObserver(([entry]) => {
      barWidth.value = entry.contentRect.width;
      moreOpen.value = false;
    });
    observer.observe(bar.value);
  }
  document.addEventListener("mousedown", onDocDown, true);
  document.addEventListener("keydown", onKey, true);
});
onBeforeUnmount(() => {
  observer?.disconnect();
  document.removeEventListener("mousedown", onDocDown, true);
  document.removeEventListener("keydown", onKey, true);
});
</script>

<template>
  <!-- mousedown.prevent：点击工具按钮时不让编辑器失去焦点和选区 -->
  <div ref="bar" class="toolbar note-toolbar" role="toolbar" aria-label="格式" @mousedown.prevent @contextmenu="onMenu">
    <template v-for="(group, gi) in visibleGroups" :key="gi">
      <span v-if="gi > 0" class="sep" />
      <template v-for="b in group" :key="b.id">
        <div v-if="b.id === 'heading'" :ref="setHeadingHost" class="hsel-wrap">
          <button class="hsel" :class="{ 'is-active': headingOpen }" :title="`段落级别 (${levelHint(0)} ~ ${levelHint(6)})`" :disabled="!editorStore.editor" @click="toggleHeading">
            {{ editorStore.block }}<Icon name="down" sm />
          </button>
        </div>
        <button
          v-else
          class="btn"
          :class="{ 'btn-wide': b.wide, 'is-active': b.mark && editorStore.marks[b.mark] }"
          :title="tip(b.id)"
          :disabled="!editorStore.editor"
          @click="exec(b.id)"
        >
          <Icon v-if="b.icon" :name="b.icon" />
          <span v-else-if="b.glyph" :class="b.glyph.cls">{{ b.glyph.text }}</span>
        </button>
      </template>
    </template>
    <div v-if="overflow.length" ref="moreHost" class="more-tools">
      <button class="btn" title="更多格式" :aria-expanded="moreOpen" :disabled="!editorStore.editor" @click="toggleMore"><Icon name="dotmenu" /></button>
      <div v-if="moreOpen" class="menu overflow-menu" role="menu" :style="{ left: `${moreLeft}px` }">
        <button v-for="b in overflow" :key="b.id" class="menu-item" role="menuitem" @click="moreOpen = false; exec(b.id)">
          <span class="mark"><Icon v-if="b.icon" :name="b.icon" sm /><span v-else>{{ b.glyph?.text }}</span></span>
          <span class="label">{{ titleOf(b.id) }}</span>
          <span class="hint">{{ displayShortcut(shortcutOf(commandIdOf(b.id))) }}</span>
        </button>
      </div>
    </div>
    <span class="tb-spacer" />
    <div v-if="!hidden.has('aiMenu')" :ref="setAiHost" class="ai-menu-wrap">
      <button class="btn btn-ai" :class="{ 'is-active': aiOpen }" title="AI 助手" :disabled="!editorStore.editor" @click="toggleAi">
        <Icon name="sparkle" /><span class="ai-t">AI 助手</span><Icon name="down" sm />
      </button>
      <div v-if="aiOpen" class="menu ai-menu" :style="aiMenuStyle" role="menu">
        <button v-for="item in AI_ITEMS" :key="item.id" class="menu-item" role="menuitem" @click="runAi(item.id)">
          <span class="mark"><Icon :name="item.icon" sm /></span>
          <span class="label">{{ item.label }}</span>
          <span class="hint">{{ displayShortcut(shortcutOf(item.id)) }}</span>
        </button>
      </div>
    </div>
    <span class="sep" />
    <button class="btn" :class="{ 'is-active': settings.sidebarVisible && ui.view === 'outline' }" title="笔记大纲" :disabled="!editorStore.editor" @click="toggleOutline"><Icon name="outline2" /></button>
  </div>
  <!-- 段落菜单使用窗口坐标 -->
  <Teleport to="body">
    <div v-if="headingOpen" ref="headingMenuEl" class="menu hsel-menu" :style="headingMenuStyle" role="menu" @mousedown.prevent>
      <button v-for="(label, level) in LEVELS" :key="label" class="menu-item" role="menuitem" @click="pickLevel(level)">
        <span class="mark"><Icon v-if="editorStore.block === label" name="check" sm /></span>
        <span class="label">{{ label }}</span>
        <span class="hint">{{ levelHint(level) }}</span>
      </button>
    </div>
  </Teleport>
  <div v-if="menuAt" ref="menuEl" class="menu tbmenu" :style="{ left: `${menuAt.x}px`, top: `${menuAt.y}px` }" role="menu" @contextmenu.prevent>
    <div class="menu-title">显示的工具栏按钮（点击切换）</div>
    <div class="tb-grid">
      <button v-for="id in ALL" :key="id" class="menu-item" role="menuitemcheckbox" :aria-checked="!hidden.has(id)" @mousedown.prevent @click="settings.toggleToolbarButton(id)">
        <span class="mark"><Icon v-if="!hidden.has(id)" name="check" sm /></span>
        <span class="label">{{ titleOf(id) }}</span>
      </button>
    </div>
    <div class="menu-sep" />
    <button class="menu-item" @mousedown.prevent @click="settings.resetToolbarButtons()"><span class="mark" /><span class="label">恢复默认</span></button>
  </div>
</template>
