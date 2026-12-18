<script lang="ts">
import { diagramSessions, restoreCenter, useDiagramEdit, viewportCenter } from "../diagram/session";
const sessions = diagramSessions<MindDoc>();
</script>

<script setup lang="ts">
import type { Tab } from "../stores/tabs";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowReactive, shallowRef, watch } from "vue";
import Icon from "./Icon.vue";
import DiagramFormatBar from "./DiagramFormatBar.vue";
import DiagramCanvasMenu from "./DiagramCanvasMenu.vue";
import DiagramZoom from "./DiagramZoom.vue";
import MenuList, { type MenuEntry } from "./MenuList.vue";
import {
  addChild, addParent, addSibling, addSiblingBefore, addSummary, cleanMindText, clearMindImage, cloneTree, eachMind, findMind, hasKids, pasteMindImage,
  moveMany, ownerOf, parentOf, removeMind, serializeMind, summarySpan, textToTrees, treesToText, type MindDoc, type MindNode,
} from "../diagram/mindmap";
import { recall, remember } from "../diagram/clipboard";
import { useContextMenuStore } from "../stores/contextMenu";
import { foldButtonGeom, layoutMind, mindMinHeight, mindMinWidth, type MindBox } from "../diagram/mindLayout";
import { mindLinkColor, mindNodeColors, schemeColors, summaryBracketColor, type NodeColors } from "../diagram/colors";
import { patchStyle, type CanvasStyle, type NodeStyle } from "../diagram/spark";
import { findInItems, groupMatches, replaceMatches, type DiagramMatch } from "../diagram/find";
import { contentToViewport, hitsEditorInput, hostOrigin, liftCaretForIme, refreshImeAnchor } from "../diagram/editInput";
import { dispatchShortcut, tipFor } from "../lib/commands";
import { isDarkTheme } from "../lib/themes";
import { useSettingsStore } from "../stores/settings";
import { useNoticeStore } from "../stores/notice";
import { useVaultStore } from "../stores/vault";
import { api } from "../lib/api";
import { attachmentName, clipboardFiles } from "../editor/attachments";
import { closeImageLightbox, imageLightboxOpen, openImageLightbox } from "../editor/imageLightbox";
import { convertFileSrc } from "@tauri-apps/api/core";
import {
  NOTICE_MISSING, NOTICE_OPEN, PHOTO_DBL_MS, PHOTO_DRAG_PX, classifyMindPaste, imageBitmapSize, imageFilesFromClipboard, imageHeaderSize, joinMindImage,
  mindPhotoRelease, mindPhotoSecondClick, sameMindFile,
} from "../diagram/mindImage";
import type { DiagramAction } from "../stores/diagram";

const props = defineProps<{
  tab?: Tab;
  doc: MindDoc;
  /** 生成中、历史版本预览等只读场景 */
  readonly?: boolean;
  /** 不显示工具栏和缩放控件（历史版本预览） */
  bare?: boolean;
  zoom: number;
  collapsedPaths: string[];
  /** 这张图在笔记库里的路径，用来保存和解析 `名称.mind.assets/` */
  path?: string;
}>();
const emit = defineEmits<{
  typing: [pending: boolean];
  change: [text: string];
  zoom: [value: number];
  collapse: [paths: string[]];
  stats: [nodes: number, edges: number, selected: number];
}>();

const NEW_TEXT = "新节点";
const SUMMARY_TEXT = "概要";
const MARGIN = 80;
const HISTORY = 100;

const settings = useSettingsStore();
const vault = useVaultStore();
const dark = computed(() => isDarkTheme(settings.theme));
const broken = ref(new Set<string>());
/** 刚保存的图片先用内存地址显示，避免再从磁盘读一遍 */
const previews = new Map<string, string>();
/** 这次粘贴的像素还没写进文件；图片解码后补上，不另记一步撤销 */
const freshPaste = new Set<string>();
let photoFollow: { id: string; at: number; x: number; y: number; elapsed: number; apart: number; armed: boolean } | null = null;
let photoFollowTimer: number | null = null;
let alive = true;
/** 这张图自己打开的灯箱；关掉别的编辑器时不要把正在看的图关掉 */
let openedHere = false;

/* ---------- 文档与撤销 ---------- */
const restored = sessions.take(props.tab);
const doc = shallowRef<MindDoc>(restored?.doc ?? structuredClone(props.doc));
const version = ref(0);
const past = shallowReactive<MindDoc[]>(restored?.past ?? []);
const future = shallowReactive<MindDoc[]>(restored?.future ?? []);

function recordSnapshot(before: MindDoc) {
  past.push(before);
  if (past.length > HISTORY) past.shift();
  future.length = 0;
}

function commit() {
  version.value++;
  emit("change", serializeMind(doc.value));
}

/** 修改前存一份快照；record 为 false 时并入上一步（例如新节点紧接着的改字） */
function mutate(fn: (d: MindDoc) => void, record = true) {
  if (props.readonly) return;
  if (editing.value) finishEdit(true);
  if (record) recordSnapshot(structuredClone(doc.value));
  fn(doc.value);
  commit();
}

function undo() {
  const prev = past.pop();
  if (!prev || props.readonly) return;
  future.push(doc.value);
  doc.value = prev;
  fixSelection();
  commit();
}

function redo() {
  const next = future.pop();
  if (!next || props.readonly) return;
  past.push(doc.value);
  doc.value = next;
  fixSelection();
  commit();
}

/** 外部载入了新内容（外部修改、AI 生成中），替换文档并清空撤销 */
watch(
  () => props.doc,
  (d) => {
    editing.value = null;
    draft.value = "";
    doc.value = structuredClone(d);
    past.length = 0;
    future.length = 0;
    collapsed.value = idsFromPaths(props.collapsedPaths);
    fixSelection();
    version.value++;
  },
);

/* ---------- 折叠：按文字路径持久化 ---------- */
// 同名兄弟用出现序号区分，兼容原有文字路径。
function walkPaths(fn: (n: MindNode, path: string, legacy: string) => void) {
  const walk = (n: MindNode, path: string, legacy: string) => {
    fn(n, path, legacy);
    const seen = new Map<string, number>();
    for (const child of [...n.children, ...(n.summaries ?? []).map(s => s.node)]) {
      const index = seen.get(child.text) ?? 0;
      seen.set(child.text, index + 1);
      walk(child, path + "/" + JSON.stringify([child.text, index]), legacy + "/" + child.text);
    }
  };
  walk(doc.value.root, "v2:", doc.value.root.text);
}

function pathsOf(ids: Set<string>): string[] {
  const out: string[] = [];
  walkPaths((n, p) => ids.has(n.id) && out.push(p));
  return out;
}

function idsFromPaths(paths: string[]): Set<string> {
  if (!paths.length) return new Set();
  const want = new Set(paths);
  const out = new Set<string>();
  walkPaths((n, p, legacy) => (want.has(p) || want.has(legacy)) && hasKids(n) && out.add(n.id));
  return out;
}

const collapsed = ref(idsFromPaths(props.collapsedPaths));

function toggleFold(id = selected.value) {
  const node = index.value.nodes.get(id);
  if (!node || !hasKids(node)) return;
  const next = new Set(collapsed.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  collapsed.value = next;
  emit("collapse", pathsOf(next));
}

/** 展开到第 level 层（根节点为第 0 层）；level 为 Infinity 时全部展开 */
function expandTo(level: number) {
  const next = new Set<string>();
  const walk = (n: MindNode, depth: number) => {
    if (depth >= level && hasKids(n)) next.add(n.id);
    n.children.forEach((c) => walk(c, depth + 1));
    n.summaries?.forEach((s) => walk(s.node, depth + 1));
  };
  walk(doc.value.root, 0);
  collapsed.value = next;
  emit("collapse", pathsOf(next));
  if (!layout.value.boxes.has(selected.value)) fixSelection();
}

/** 选中被折叠隐藏的节点时展开它的祖先 */
function revealNode(id: string) {
  let changed = false;
  const next = new Set(collapsed.value);
  for (let p = parentOf(doc.value, id); p; p = parentOf(doc.value, p.id)) {
    if (next.delete(p.id)) changed = true;
  }
  if (changed) {
    collapsed.value = next;
    emit("collapse", pathsOf(next));
  }
}

/* ---------- 排版与配色 ---------- */
// 布局、图片、选区和拖放共用一次树遍历，包括折叠分支和概要。
const index = computed(() => {
  void version.value;
  const nodes = new Map<string, MindNode>();
  const parents = new Map<string, string>();
  const styles = new Map<string, NodeStyle>();
  eachMind(doc.value.root, n => {
    nodes.set(n.id, n);
    if (n.style) styles.set(n.id, n.style);
    for (const child of n.children) parents.set(child.id, n.id);
    for (const summary of n.summaries ?? []) parents.set(summary.node.id, n.id);
  });
  return { nodes, parents, styles };
});
const styles = computed(() => index.value.styles);

const layout = computed(() => {
  void version.value;
  const c = doc.value.canvas;
  return layoutMind(doc.value.root, collapsed.value, { structure: c.structure, look: c.look, line: c.line, spacing: c.spacing, styles: styles.value });
});

const scheme = computed(() => {
  void version.value;
  return schemeColors(doc.value.canvas.scheme, dark.value);
});
const colors = computed(() => {
  const out = new Map<string, NodeColors>();
  for (const b of layout.value.boxes.values()) out.set(b.id, mindNodeColors(scheme.value, b.depth, b.branch, b.summary, styles.value.get(b.id), dark.value, b.boxed));
  return out;
});

function linkStroke(id?: string) {
  return mindLinkColor(id ? styles.value.get(id) : undefined, doc.value.canvas.linecolor, dark.value);
}

function nodeVars(id: string) {
  const c = colors.value.get(id);
  return c ? { "--n-fill": c.fill, "--n-stroke": c.stroke, "--n-text": c.text, "--n-line": c.line } : {};
}

const host = ref<HTMLElement | null>(null);
const viewW = ref(800);
const viewH = ref(600);
let resize: ResizeObserver | null = null;
/** 画布一滚动就重算输入框的视口坐标。输入框在 body 上，候选窗才跟着节点走 */
const scrollTick = ref(0);
function onCanvasScroll() {
  scrollTick.value++;
}

/** 四周各留出一个窗口大小的空白，图比窗口小时也能拖动画布 */
const padX = computed(() => Math.max(MARGIN, viewW.value / props.zoom));
const padY = computed(() => Math.max(MARGIN, viewH.value / props.zoom));
const canvasW = computed(() => layout.value.width + padX.value * 2);
const canvasH = computed(() => layout.value.height + padY.value * 2);
const offsetX = padX;
const offsetY = padY;

function boxAt(id: string): MindBox | undefined {
  return layout.value.boxes.get(id);
}

/** 收起 / 展开按钮：小圆贴在子节点长出来的那条边外侧。个数多时略加宽，避免数字挤出圆 */
function foldMark(id: string) {
  const b = boxAt(id);
  if (!b?.foldable) return [];
  const hidden = b.hidden;
  const g = foldButtonGeom(hidden);
  let x = b.x + b.w + g.out;
  let y = b.y + b.h / 2;
  if (b.dir === "down") {
    x = b.x + b.w / 2;
    y = b.y + b.h + g.out;
  } else if (b.dir === "left" || b.dir === "fish") {
    x = b.x - g.out;
  }
  return [{
    x, y, r: g.r, hidden,
    hit: 9,
    arm: g.arm,
    label: hidden > 99 ? "99+" : `+${hidden}`,
  }];
}

/* ---------- 选中：单选、Ctrl 逐个加选、Shift 选一段同级 ---------- */
const selected = ref(restored?.focus ?? doc.value.root.id);
const selection = ref<string[]>(restored?.selection ?? [doc.value.root.id]);
const selSet = computed(() => new Set(selection.value));
/** Shift 选区的起点 */
let anchor = selected.value;
const { editing, editIsNew, draft, draftBody, onDraftInput, finishEdit } = useDiagramEdit({
  doc, past, applyText, serialize: serializeMind, recordSnapshot, fixSelection, commit,
  typing: pending => emit("typing", pending),
});
const composing = ref(false);
const sink = ref<HTMLTextAreaElement | null>(null);

watch([version, selection], () => emit("stats", index.value.nodes.size, 0, selection.value.length), { immediate: true });

/** 同级的普通节点（概要节点没有可成段选择的同级） */
function siblingsOf(id: string): MindNode[] | null {
  const own = ownerOf(doc.value, id);
  return own && !own.summary ? own.parent.children : null;
}

function rangeBetween(a: string, b: string): string[] | null {
  const list = siblingsOf(a);
  if (!list || !list.some((c) => c.id === b)) return null;
  const i = list.findIndex((c) => c.id === a);
  const j = list.findIndex((c) => c.id === b);
  return list.slice(Math.min(i, j), Math.max(i, j) + 1).map((c) => c.id);
}

function select(id: string, mode: "only" | "toggle" | "range" = "only", focus = true) {
  if (mode === "toggle") {
    if (selSet.value.has(id) && selection.value.length > 1) {
      selection.value = selection.value.filter((x) => x !== id);
      selected.value = selection.value[selection.value.length - 1];
    } else {
      selection.value = [...selection.value.filter((x) => x !== id), id];
      selected.value = id;
    }
    anchor = id;
  } else if (mode === "range") {
    const range = rangeBetween(anchor, id);
    selection.value = range ?? [id];
    if (!range) anchor = id;
    selected.value = id;
  } else {
    selection.value = [id];
    selected.value = id;
    anchor = id;
  }
  revealNode(id);
  void nextTick(() => {
    if (focus) focusSink();
    scrollIntoView(id);
  });
}

/** 撤销、外部修改、切换结构后，去掉已不存在的节点；选中的节点看不见时选它最近的可见祖先 */
function fixSelection() {
  const d = doc.value;
  const alive = selection.value.filter((id) => index.value.nodes.has(id));
  if (!alive.length && !selected.value) return;
  let focus = alive.includes(selected.value) ? selected.value : alive[alive.length - 1] ?? d.root.id;
  selection.value = alive.length ? alive : [focus];
  void nextTick(() => {
    const boxes = layout.value.boxes;
    if (boxes.has(focus)) return;
    for (let p = parentOf(doc.value, focus); p; p = parentOf(doc.value, p.id)) {
      if (boxes.has(p.id)) {
        focus = p.id;
        break;
      }
    }
    selected.value = focus;
    selection.value = [focus];
    anchor = focus;
  });
  selected.value = focus;
}

/** 点空白处：一个都不选 */
function clearSelection() {
  selection.value = [];
  selected.value = "";
  anchor = "";
}

function focusSink() {
  sink.value?.focus({ preventScroll: true });
}

/** 输入框贴着窗口底边时先把画布往上滚，否则候选窗会画到左上角 */
function liftIme() {
  const input = sink.value;
  const el = host.value;
  if (input && el) liftCaretForIme(el, input);
}

function startEdit(id: string, replace: string | null, isNew = false) {
  if (props.readonly || !id) return;
  const node = index.value.nodes.get(id);
  if (!node) return;
  selected.value = id;
  selection.value = [id];
  anchor = id;
  editing.value = id;
  editIsNew.value = isNew;
  draft.value = replace ?? node.text;
  void nextTick(() => {
    liftIme();
    focusSink();
    if (replace === null || isNew) sink.value?.select();
  });
}

/** 有图片时允许说明为空；没有图片时仍收成“未命名” */
function commitCaption(node: MindNode, text: string): string {
  const cleaned = text.split("\n").map((l) => l.trim()).filter(Boolean).join("\n");
  return cleaned || (node.image ? "" : "未命名");
}

function applyText(d: MindDoc, id: string, raw: string): boolean {
  const node = findMind(d, id);
  if (!node) return false;
  if (!raw.trim() && !node.image) return false;
  const text = raw.trim() ? cleanMindText(raw.trim()) : "";
  if (node.text === text) return false;
  node.text = text;
  return true;
}

function addNode(kind: "child" | "sibling" | "before" | "parent") {
  const from = selected.value;
  if (props.readonly || !from) return;
  if (kind === "parent") {
    const ids = selection.value.length ? [...selection.value] : [from];
    if (ids.includes(doc.value.root.id)) return useNoticeStore().inform("根节点不能插入父主题");
    let id: string | null = null;
    snapshotThen((d) => {
      id = addParent(d, ids, NEW_TEXT);
    });
    if (!id) return useNoticeStore().inform("插入父主题要求选中的是同一父节点下的节点");
    startEdit(id, null, true);
    void nextTick(() => scrollIntoView(id!));
    return;
  }
  let id: string | null = null;
  mutate((d) => {
    id = kind === "child" ? addChild(d, from, NEW_TEXT) : kind === "before" ? addSiblingBefore(d, from, NEW_TEXT) : addSibling(d, from, NEW_TEXT);
  });
  if (!id) return;
  if (kind === "child" && collapsed.value.has(from)) toggleFold(from);
  startEdit(id, null, true);
  void nextTick(() => scrollIntoView(id!));
}

/** 先试着改一份副本，改成了才记入撤销并应用（改不成时不留下空的撤销步骤） */
function snapshotThen(fn: (d: MindDoc) => void) {
  if (props.readonly) return;
  const before = structuredClone(doc.value);
  fn(doc.value);
  if (JSON.stringify(before) === JSON.stringify(doc.value)) return;
  recordSnapshot(before);
  commit();
}

/* ---------- 复制、剪切、粘贴、克隆 ---------- */
function copySelection(cut: boolean, e?: ClipboardEvent) {
  const top = topSelection();
  const ids = top.length ? top : selected.value === doc.value.root.id ? [doc.value.root.id] : [];
  if (!ids.length) return;
  const trees = ids.map((id) => index.value.nodes.get(id)!).map((n) => cloneTree(n));
  const text = treesToText(trees);
  remember({ kind: "mind", text, trees, from: props.path });
  if (e?.clipboardData) {
    e.clipboardData.setData("text/plain", text);
    e.preventDefault();
  } else void navigator.clipboard?.writeText(text).catch(() => {});
  if (cut && !props.readonly) deleteSelected();
}

function photoUrl(image: string): string {
  const preview = previews.get(image);
  if (preview) return preview;
  if (!image || !props.path || !vault.root) return "";
  return convertFileSrc(vault.absolutePath(joinMindImage(props.path, image)));
}

function clearPhotoFollow() {
  photoFollow = null;
  if (photoFollowTimer != null) {
    window.clearTimeout(photoFollowTimer);
    photoFollowTimer = null;
  }
  window.removeEventListener("pointerdown", onPhotoFollowDown, true);
  window.removeEventListener("pointerup", onPhotoFollowUp, true);
  window.removeEventListener("pointercancel", onPhotoFollowCancel, true);
}

/** 灯箱已经打开。到点只是忘掉“这下一次点击算双击”，不会推迟打开 */
function armPhotoFollow(id: string, x: number, y: number) {
  clearPhotoFollow();
  photoFollow = { id, at: performance.now(), x, y, elapsed: 0, apart: 0, armed: false };
  window.addEventListener("pointerdown", onPhotoFollowDown, true);
  window.addEventListener("pointerup", onPhotoFollowUp, true);
  window.addEventListener("pointercancel", onPhotoFollowCancel, true);
  photoFollowTimer = window.setTimeout(() => {
    if (photoFollow?.armed) return;
    clearPhotoFollow();
  }, PHOTO_DBL_MS);
}

function onPhotoFollowDown(e: PointerEvent) {
  const f = photoFollow;
  if (!f || e.button !== 0) return;
  f.elapsed = performance.now() - f.at;
  f.apart = Math.hypot(e.clientX - f.x, e.clientY - f.y);
  f.x = e.clientX;
  f.y = e.clientY;
  if (mindPhotoSecondClick({ elapsedMs: f.elapsed, apartPx: f.apart, movedPx: 0, primaryButton: true }) !== "edit") {
    clearPhotoFollow();
    return;
  }
  f.armed = true;
}

function onPhotoFollowUp(e: PointerEvent) {
  const f = photoFollow;
  if (!f?.armed || e.button !== 0) return;
  const movedPx = Math.hypot(e.clientX - f.x, e.clientY - f.y);
  const id = f.id;
  const action = mindPhotoSecondClick({ elapsedMs: f.elapsed, apartPx: f.apart, movedPx, primaryButton: true });
  clearPhotoFollow();
  if (action !== "edit") return;
  e.preventDefault();
  e.stopPropagation();
  closeImageLightbox();
  openedHere = false;
  startEdit(id, null);
}

function onPhotoFollowCancel() {
  clearPhotoFollow();
}

/** 点在图片上才放大；点文字和两侧空白只选中。找不到的图片不放大。双击会再把它关掉并编辑说明 */
function openPhoto(id: string, x: number, y: number) {
  if (!alive || editing.value) return;
  const node = index.value.nodes.get(id);
  if (!node?.image || broken.value.has(id)) return;
  const src = photoUrl(node.image);
  if (!src) return;
  openedHere = true;
  openImageLightbox(src, node.text);
  armPhotoFollow(id, x, y);
}

function hitPhoto(target: EventTarget | null): boolean {
  const el = target as Element | null;
  return !!el?.closest?.("[data-photo]");
}

/** 贴到另一张图时按路径复制文件；同一张图共用原路径。读不到的图片丢掉，只留文字 */
async function importMindImages(trees: MindNode[], from: string, to: string): Promise<boolean> {
  const links = new Set<string>();
  const collect = (n: MindNode) => {
    if (n.image) links.add(n.image);
    n.children.forEach(collect);
    n.summaries?.forEach((s) => collect(s.node));
  };
  trees.forEach(collect);
  const map = new Map<string, string | null>();
  let dropped = false;
  await Promise.all([...links].map(async (link) => {
    try {
      if (!vault.root) throw new Error("未打开笔记库");
      map.set(link, await api.copyAttachment(vault.root, from, link, to));
    } catch {
      map.set(link, null);
      dropped = true;
    }
  }));
  const apply = (n: MindNode) => {
    if (n.image) {
      const next = map.get(n.image);
      if (next) n.image = next;
      else clearMindImage(n);
    }
    n.children.forEach(apply);
    n.summaries?.forEach((s) => apply(s.node));
  };
  trees.forEach(apply);
  return dropped;
}

/** 粘贴为选中节点的子节点（没有选中时粘贴到根节点下）。系统剪贴板的纯文字不含图片 */
async function pasteText(text: string) {
  if (props.readonly || !text.trim()) return;
  const target = selected.value || doc.value.root.id;
  const clip = recall("mind", text);
  const trees = clip ? clip.trees.map((t) => cloneTree(t)) : textToTrees(text);
  if (!trees.length) return;
  if (clip?.from && props.path && !sameMindFile(clip.from, props.path)) {
    const dropped = await importMindImages(trees, clip.from, props.path);
    if (!alive) return;
    if (dropped) useNoticeStore().inform(NOTICE_MISSING);
  }
  if (props.readonly) return;
  mutate((d) => {
    const parent = findMind(d, target);
    if (parent) parent.children.push(...trees);
  });
  if (collapsed.value.has(target)) toggleFold(target);
  selection.value = trees.map((t) => t.id);
  selected.value = trees[trees.length - 1].id;
  void nextTick(() => scrollIntoView(selected.value));
}

/** 图片只贴到主选中节点；没有选中时在根下新建一个只有图片的子节点。不改手动宽度 */
async function pasteImageFiles(files: File[]) {
  if (props.readonly || editing.value) return;
  const target = selected.value;
  const decision = classifyMindPaste(files);
  if (decision.kind === "none") return;
  if (decision.kind === "reject") {
    useNoticeStore().inform(decision.notice);
    return;
  }
  if (decision.notice) useNoticeStore().inform(decision.notice);
  if (!vault.root || !props.path) {
    useNoticeStore().inform("还没有打开笔记库，图片没有保存");
    return;
  }
  const file = decision.file;
  const preview = URL.createObjectURL(file);
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch {
    URL.revokeObjectURL(preview);
    useNoticeStore().inform(NOTICE_OPEN);
    return;
  }
  if (!alive || props.readonly || editing.value) {
    URL.revokeObjectURL(preview);
    return;
  }
  // 宽高从文件头读，不解码像素。认不出时先显示节点，后台解码补上，不挡这一步
  const header = imageHeaderSize(bytes);
  const later = header ? null : imageBitmapSize(file);
  let link: string;
  try {
    link = await api.saveAttachment(vault.root, props.path, attachmentName(file), bytes);
  } catch (err) {
    URL.revokeObjectURL(preview);
    useNoticeStore().report("保存附件失败", err);
    return;
  }
  if (!alive || props.readonly || editing.value) {
    URL.revokeObjectURL(preview);
    return;
  }
  previews.set(link, preview);
  let id: string | null = null;
  mutate((d) => {
    id = pasteMindImage(d, target, link, header?.iw, header?.ih);
  });
  if (!id) {
    previews.delete(link);
    URL.revokeObjectURL(preview);
    return;
  }
  const placed = id;
  freshPaste.add(placed);
  broken.value = new Set([...broken.value].filter((x) => x !== placed));
  if (!target) select(placed);
  else void nextTick(() => scrollIntoView(placed));
  if (later) {
    void later.then((size) => {
      if (size) applyFreshSize(placed, link, size.iw, size.ih);
    });
  }
}

/** 解码得到的像素写进同一次粘贴，不再压入新的撤销步骤 */
function applyFreshSize(id: string, link: string, iw: number, ih: number) {
  if (!alive || !freshPaste.has(id)) return;
  const node = index.value.nodes.get(id);
  if (!node || node.image !== link) return;
  const w = Math.max(1, Math.round(iw));
  const h = Math.max(1, Math.round(ih));
  if (node.iw === w && node.ih === h) return;
  node.iw = w;
  node.ih = h;
  commit();
}

function onCopy(e: ClipboardEvent) {
  if (editing.value) return;
  copySelection(false, e);
}

function onCut(e: ClipboardEvent) {
  if (editing.value) return;
  copySelection(true, e);
}

function onPaste(e: ClipboardEvent) {
  const files = clipboardFiles(e.clipboardData);
  // 正在改文字时忽略图片，不让文件名写进说明
  if (editing.value) {
    if (files.length) e.preventDefault();
    return;
  }
  e.preventDefault();
  if (files.length) void pasteImageFiles(files);
  else void pasteText(e.clipboardData?.getData("text/plain") ?? "");
}

/** 右键菜单里的“粘贴”拿不到粘贴事件，先读剪贴板里的图片，没有再读文字 */
async function pasteFromMenu() {
  if (props.readonly) return;
  try {
    if (navigator.clipboard?.read) {
      const items = await navigator.clipboard.read();
      const files = await imageFilesFromClipboard(items);
      if (files.length) {
        await pasteImageFiles(files);
        return;
      }
    }
  } catch {
    // 只有文字时 read() 可能失败，下面再读纯文字
  }
  try {
    await pasteText(await navigator.clipboard.readText());
  } catch (err) {
    useNoticeStore().report("读取剪贴板失败", err);
  }
}

/** 克隆：复制一份放在原节点后面作为同级节点 */
function duplicate() {
  const ids = topSelection();
  if (props.readonly || !ids.length) return;
  const made: string[] = [];
  mutate((d) => {
    for (const id of ids) {
      const own = ownerOf(d, id);
      if (!own) continue;
      const copy = cloneTree(findMind(d, id)!);
      const after = own.summary ? own.summary.to : id;
      own.parent.children.splice(own.parent.children.findIndex((c) => c.id === after) + 1, 0, copy);
      made.push(copy.id);
    }
  });
  if (!made.length) return;
  selection.value = made;
  selected.value = made[made.length - 1];
  void nextTick(() => scrollIntoView(selected.value));
}

function selectAll() {
  selection.value = [...layout.value.order];
  selected.value = doc.value.root.id;
  anchor = selected.value;
}

/** 选中的节点里去掉根节点，以及祖先也被选中的节点 */
function topSelection(): string[] {
  const set = selSet.value;
  if (set.has(doc.value.root.id)) return [];
  const { parents } = index.value;
  return selection.value.filter((id) => {
    for (let p = parents.get(id); p; p = parents.get(p)) if (set.has(p)) return false;
    return true;
  });
}

function deleteSelected() {
  const ids = topSelection();
  if (!ids.length) return;
  let next: string | null = null;
  mutate((d) => {
    for (const id of ids) next = removeMind(d, id) ?? next;
  });
  const target = next && findMind(doc.value, next) ? next : doc.value.root.id;
  select(target);
}

const isFish = computed(() => {
  void version.value;
  return doc.value.canvas.structure === "fishbone";
});

/** 概要：选中的节点能落在同一段同级分支上（跨层时用包含它们的最近一层） */
const summaryProblem = computed(() => {
  void version.value;
  if (isFish.value) return "鱼骨图不显示概要";
  const ids = selection.value;
  if (!ids.length) return "先选中要概括的节点";
  if (ids.includes(doc.value.root.id)) return "根节点不能加概要";
  const owners = ids.map((id) => ownerOf(doc.value, id));
  if (owners.some((o) => !o || o.summary)) return "概要节点不能再加概要";
  if (!summarySpan(doc.value, ids)) return "选中的节点里有上下级，不能放在同一个概要里";
  return null;
});

function makeSummary() {
  if (props.readonly) return;
  if (summaryProblem.value) {
    useNoticeStore().inform(summaryProblem.value);
    return;
  }
  const ids = [...selection.value];
  let id: string | null = null;
  mutate((d) => {
    id = addSummary(d, ids, SUMMARY_TEXT);
  });
  if (!id) return;
  startEdit(id, null, true);
  void nextTick(() => scrollIntoView(id!));
}

/* ---------- 样式 ---------- */
function applyStyle(patch: Partial<NodeStyle>) {
  const ids = [...selection.value];
  mutate((d) => {
    for (const id of ids) {
      const n = findMind(d, id);
      if (n) n.style = patchStyle(n.style, patch);
    }
  });
}

function resetStyle() {
  const ids = selection.value.filter((id) => index.value.nodes.get(id)?.style);
  if (!ids.length) return;
  mutate((d) => {
    for (const id of ids) delete findMind(d, id)!.style;
  });
}

function setCanvas(patch: Partial<CanvasStyle>) {
  const next: CanvasStyle = { ...doc.value.canvas, ...patch };
  for (const k of Object.keys(next) as (keyof CanvasStyle)[]) if (next[k] === undefined) delete next[k];
  if (JSON.stringify(next) === JSON.stringify(doc.value.canvas)) return;
  mutate((d) => void (d.canvas = next));
  fixSelection();
  void nextTick(() => scrollIntoView(selected.value));
}

/* ---------- 格式刷：单击刷一次，双击连续刷 ---------- */
const painter = ref<"off" | "once" | "sticky">("off");
let painterStyle: NodeStyle | undefined;

function setPainter(mode: "off" | "once" | "sticky") {
  if (mode !== "off") {
    const src = index.value.nodes.get(selected.value);
    if (!src) return;
    painterStyle = src.style ? { ...src.style } : undefined;
  }
  painter.value = mode;
  focusSink();
}

/** 把格式刷记下的样式刷到这些节点上 */
function paint(ids: string[]) {
  if (!ids.length) return;
  const style = painterStyle;
  mutate((d) => {
    for (const id of ids) {
      const n = findMind(d, id);
      if (!n) continue;
      if (style) n.style = { ...style };
      else delete n.style;
    }
  });
  if (painter.value === "once") painter.value = "off";
}

const focusStyle = computed(() => {
  void version.value;
  return index.value.nodes.get(selected.value)?.style;
});

/* ---------- 键盘导航 ---------- */
function nearest(key: string, filter: (b: MindBox) => boolean): MindBox | null {
  const me = boxAt(selected.value);
  if (!me) return null;
  const v = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[key];
  if (!v) return null;
  const cx = me.x + me.w / 2;
  const cy = me.y + me.h / 2;
  let best: MindBox | null = null;
  let bestScore = Infinity;
  for (const b of layout.value.boxes.values()) {
    if (b.id === me.id || !filter(b)) continue;
    const dx = b.x + b.w / 2 - cx;
    const dy = b.y + b.h / 2 - cy;
    const along = dx * v[0] + dy * v[1];
    if (along <= 1) continue;
    const score = along + (Math.abs(dx * v[1]) + Math.abs(dy * v[0])) * 2;
    if (score < bestScore) {
      bestScore = score;
      best = b;
    }
  }
  return best;
}

function navigate(key: string, extend: boolean) {
  const id = selected.value;
  if (!id) return select(doc.value.root.id);
  const node = index.value.nodes.get(id);
  const me = boxAt(id);
  if (!node || !me) return;
  const pick = (b: MindBox | null | undefined) => b && select(b.id, extend ? "range" : "only");
  if (me.dir === "fish" || (isFish.value && me.depth <= 1)) return pick(nearest(key, () => true));
  const isRoot = id === doc.value.root.id;
  const outKey = { right: "ArrowRight", left: "ArrowLeft", down: "ArrowDown", fish: "" }[me.dir];
  const inKey = { right: "ArrowLeft", left: "ArrowRight", down: "ArrowUp", fish: "" }[me.dir];
  const prevKey = me.sib === "h" ? "ArrowLeft" : "ArrowUp";
  const nextKey = me.sib === "h" ? "ArrowRight" : "ArrowDown";
  const kidsOn = (dir: string) => layout.value.order.map((k) => boxAt(k)!).filter((b) => b.parent === id && !b.summary && (isRoot ? b.dir === dir : true));
  const middle = (list: MindBox[]) => list[Math.floor((list.length - 1) / 2)];

  if (isRoot && doc.value.canvas.structure === "balanced" && (key === "ArrowLeft" || key === "ArrowRight")) {
    if (collapsed.value.has(id)) toggleFold(id);
    void nextTick(() => pick(middle(kidsOn(key === "ArrowLeft" ? "left" : "right"))));
    return;
  }
  if (!extend && key === inKey) return pick(boxAt(parentOf(doc.value, id)?.id ?? ""));
  if (!extend && key === outKey) {
    if (!hasKids(node)) return;
    if (collapsed.value.has(id)) toggleFold(id);
    void nextTick(() => pick(middle(kidsOn(me.dir))));
    return;
  }
  if (key !== prevKey && key !== nextKey) return;
  const list = (siblingsOf(id) ?? []).map((c) => boxAt(c.id)).filter((b): b is MindBox => !!b && b.dir === me.dir);
  const at = list.findIndex((b) => b.id === id);
  const sib = at >= 0 ? list[at + (key === prevKey ? -1 : 1)] : undefined;
  if (sib || extend) return pick(sib);
  // 没有同级时，跳到这个方向上最近的同层节点
  pick(nearest(key, (b) => b.depth === me.depth));
}

function run(action: DiagramAction) {
  if (editing.value) finishEdit(true);
  switch (action) {
    case "addChild": return addNode("child");
    case "addSibling": return addNode("sibling");
    case "delete": return deleteSelected();
    case "edit": return startEdit(selected.value, null);
    case "toggleFold": return toggleFold();
    case "undo": return undo();
    case "redo": return redo();
    case "center": return center();
    case "summary": return makeSummary();
    case "addSiblingBefore": return addNode("before");
    case "addParent": return addNode("parent");
    case "duplicate": return duplicate();
    case "zoomFit": return zoomFit();
    case "zoom100": return zoomTo(1);
    case "aiArrange": return;
  }
}

function onKey(e: KeyboardEvent) {
  if (imageLightboxOpen()) return;
  if (e.key === "Escape" && press) {
    e.preventDefault();
    if (press.kind === "resize" && press.moved) {
      doc.value = dragBefore ?? doc.value;
      dragBefore = undefined;
      version.value++;
    }
    press = null;
    drop.value = null;
    onMouseUp();
    return;
  }
  if (editing.value) {
    if (!composing.value && !e.isComposing && (e.key === "Process" || (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey))) liftIme();
    if (composing.value || e.isComposing) return;
    // Shift+Enter 换行，交给输入框
    if (e.key === "Enter" && e.shiftKey) return;
    if (e.key === "Enter") {
      e.preventDefault();
      finishEdit(true);
    } else if (e.key === "Escape") {
      e.preventDefault();
      finishEdit(false);
    } else if (e.key === "Tab") {
      e.preventDefault();
      finishEdit(true);
      addNode("child");
    }
    return;
  }
  const mod = e.ctrlKey || e.metaKey;
  // 复制、剪切、粘贴交给系统的剪贴板事件（onCopy / onCut / onPaste）
  if (mod && !e.altKey && !e.shiftKey && ["c", "x", "v"].includes(e.key.toLowerCase())) return;
  if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "a") {
    e.preventDefault();
    selectAll();
    return;
  }
  // 空格：按住拖动画布；按下又松开、中间没有拖动时才执行空格对应的命令（默认折叠 / 展开）
  if (e.key === " ") {
    e.preventDefault();
    if (!e.repeat && !space.down) {
      space.down = true;
      space.used = false;
      space.cmd = dispatchShortcut(e, "diagram");
      panReady.value = true;
    }
    return;
  }
  const cmd = dispatchShortcut(e, "diagram");
  if (cmd) {
    e.preventDefault();
    e.stopPropagation();
    void cmd.run();
    return;
  }
  if (e.key.startsWith("Arrow")) {
    e.preventDefault();
    navigate(e.key, e.shiftKey);
    return;
  }
  if (e.key === "Backspace") {
    e.preventDefault();
    run("delete");
    return;
  }
  if (e.key === "Escape") {
    if (painter.value !== "off") painter.value = "off";
    else if (selection.value.length > 1) select(selected.value);
    else clearSelection();
    return;
  }
  // 直接打字即替换节点文字；输入法开始组字时同样进入编辑
  const printable = e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey;
  if ((printable || e.key === "Process") && !props.readonly && selected.value) {
    liftIme();
    startEdit(selected.value, "");
  }
  else e.preventDefault();
}

const space = { down: false, used: false, cmd: null as ReturnType<typeof dispatchShortcut> };
const panReady = ref(false);

function onKeyUp(e: KeyboardEvent) {
  if (e.key !== " " || !space.down) return;
  const cmd = !space.used ? space.cmd : null;
  resetSpace();
  if (cmd) void cmd.run();
}

function resetSpace() {
  space.down = false;
  space.cmd = null;
  panReady.value = false;
}

function onCompositionStart() {
  composing.value = true;
  if (!editing.value && !props.readonly && selected.value) startEdit(selected.value, "");
  const el = sink.value;
  if (!el || !editing.value) return;
  el.classList.add("is-editing");
  liftIme();
  void el.offsetHeight;
  refreshImeAnchor();
}

/** 鼠标正按在输入框上时，忽略这次失焦（点文字会先 blur 再把光标放回去） */
let sinkPointer = false;
function onSinkPointerUp() {
  sinkPointer = false;
  window.removeEventListener("mouseup", onSinkPointerUp, true);
}
function onSinkPointerDown(e: MouseEvent) {
  if (e.button !== 0) return;
  e.stopPropagation();
  sinkPointer = true;
  window.addEventListener("mouseup", onSinkPointerUp, true);
}
function onBlur() {
  resetSpace();
  if (sinkPointer) return;
  if (editing.value && !dragging.value) finishEdit(true);
}

/* ---------- 输入框位置：视口坐标，给 Windows 输入法用 ---------- */
const sinkStyle = computed(() => {
  void scrollTick.value;
  const id = editing.value ?? selected.value;
  const b = boxAt(id);
  const el = host.value;
  if (!b || !el) return { position: "fixed" as const, left: "0px", top: "0px" };
  const z = props.zoom;
  const manual = id ? index.value.nodes.get(id)?.w : undefined;
  // 有图片时编辑框只盖住图片下面的说明，图片本身留在上面
  const w = b.photo ? b.w : manual ? b.w : Math.max(b.w, 140);
  const textTop = b.photo ? b.y + b.captionTop : b.y;
  const textH = b.photo ? Math.max(b.lineH, b.h - b.captionTop - (b.lines.length ? b.padY : 0)) : b.h;
  const p = contentToViewport((offsetX.value + b.x) * z, (offsetY.value + textTop) * z, hostOrigin(el));
  const width = w * z;
  const height = textH * z;
  return {
    position: "fixed" as const,
    left: `${p.left}px`,
    top: `${p.top}px`,
    width: `${width}px`,
    minHeight: `${height}px`,
    padding: b.photo ? `0px ${b.padX * z}px` : `${b.padY * z}px ${b.padX * z}px`,
    textAlign: b.photo ? "center" as const : "left" as const,
    fontSize: `${b.size * z}px`,
    lineHeight: `${b.lineH * z}px`,
    fontWeight: String(b.weight),
    whiteSpace: "pre-wrap" as const,
    overflowWrap: "break-word" as const,
  };
});

/* ---------- 鼠标：选中、拖动节点、拖动画布、拖动手柄改大小 ---------- */
type Drop = { id: string; where: "child" | "before" | "after" };
type ResizeDir = "n" | "s" | "e" | "w" | "nw" | "ne" | "sw" | "se";
const RESIZE_AXIS: Record<ResizeDir, { x: -1 | 0 | 1; y: -1 | 0 | 1 }> = {
  e: { x: 1, y: 0 }, w: { x: -1, y: 0 }, n: { x: 0, y: -1 }, s: { x: 0, y: 1 },
  ne: { x: 1, y: -1 }, nw: { x: -1, y: -1 }, se: { x: 1, y: 1 }, sw: { x: -1, y: 1 },
};
/** 与选框 .mind-focus 的外扩一致；热区沿这条边，不另画方点 */
const FRAME = 3;
const EDGE = 8;
function resizeCursor(dir: ResizeDir): string {
  if (dir === "e" || dir === "w") return "ew-resize";
  if (dir === "n" || dir === "s") return "ns-resize";
  if (dir === "ne" || dir === "sw") return "nesw-resize";
  return "nwse-resize";
}
/** 贴着选框四条边和四个角的透明热区，角在边上，后画的盖住边 */
function frameHits(b: MindBox) {
  const x = b.x - FRAME;
  const y = b.y - FRAME;
  const r = b.x + b.w + FRAME;
  const bt = b.y + b.h + FRAME;
  const half = EDGE / 2;
  const spanW = Math.max(0, r - x - EDGE);
  const spanH = Math.max(0, bt - y - EDGE);
  return [
    { dir: "n" as const, x: x + half, y: y - half, w: spanW, h: EDGE },
    { dir: "s" as const, x: x + half, y: bt - half, w: spanW, h: EDGE },
    { dir: "w" as const, x: x - half, y: y + half, w: EDGE, h: spanH },
    { dir: "e" as const, x: r - half, y: y + half, w: EDGE, h: spanH },
    { dir: "nw" as const, x: x - half, y: y - half, w: EDGE, h: EDGE },
    { dir: "ne" as const, x: r - half, y: y - half, w: EDGE, h: EDGE },
    { dir: "sw" as const, x: x - half, y: bt - half, w: EDGE, h: EDGE },
    { dir: "se" as const, x: r - half, y: bt - half, w: EDGE, h: EDGE },
  ];
}
function showFrameResize(id: string): boolean {
  return !props.readonly && !editing.value && id === selected.value && selection.value.length === 1;
}
const dragging = ref<string | null>(null);
const dragPos = ref({ x: 0, y: 0 });
const drop = ref<Drop | null>(null);
/** 按下的是节点、拖动画布还是框选；框选时 base 为按下前的选中（Ctrl 框选是加选） */
let press: {
  kind: "node" | "pan" | "marquee" | "resize";
  id: string | null;
  x: number;
  y: number;
  scrollX: number;
  scrollY: number;
  moved: boolean;
  drag: boolean;
  /** 按下时落在图片上，松手且几乎没移动才打开放大 */
  photo?: boolean;
  base: string[];
  start: { x: number; y: number };
  dir?: ResizeDir;
  startW?: number;
  startH?: number;
  minW?: number;
  minH?: number;
} | null = null;
const marquee = ref<{ x: number; y: number; w: number; h: number } | null>(null);
const panning = ref(false);

function toCanvas(e: MouseEvent) {
  const r = host.value!.getBoundingClientRect();
  return {
    x: (e.clientX - r.left + host.value!.scrollLeft) / props.zoom - offsetX.value,
    y: (e.clientY - r.top + host.value!.scrollTop) / props.zoom - offsetY.value,
  };
}

/** 正在拖动的节点（多选时一起拖） */
const moving = ref<string[]>([]);

function dropAt(p: { x: number; y: number }): Drop | null {
  for (const b of layout.value.boxes.values()) {
    if (p.x < b.x - 4 || p.x > b.x + b.w + 4 || p.y < b.y - 4 || p.y > b.y + b.h + 4) continue;
    const { parents } = index.value;
    for (let id: string | undefined = b.id; id; id = parents.get(id)) {
      if (moving.value.includes(id)) return null;
    }
    if (!b.parent || b.summary) return { id: b.id, where: "child" };
    const r = b.sib === "h" ? (p.x - b.x) / b.w : (p.y - b.y) / b.h;
    if (r < 0.25) return { id: b.id, where: "before" };
    if (r > 0.75) return { id: b.id, where: "after" };
    return { id: b.id, where: "child" };
  }
  return null;
}

/** 放入位置的预览框：作为子节点时放在最后一个子节点下面，作为同级时放在目标的前面或后面 */
const dropPreview = computed(() => {
  const d = drop.value;
  const t = d ? boxAt(d.id) : undefined;
  if (!d || !t) return null;
  const w = 110;
  const h = 26;
  const label = (() => {
    const first = findMind(doc.value, moving.value[0])?.text.split("\n")[0] ?? "";
    return moving.value.length > 1 ? `${first} 等 ${moving.value.length} 项` : first;
  })();
  if (d.where === "child") {
    const kids = [...layout.value.boxes.values()].filter((b) => b.parent === t.id && !b.summary);
    const last = kids[kids.length - 1];
    if (last) {
      // 放在最后一个子节点整棵子树的外面，免得压住它的子节点
      let right = last.x + last.w;
      let bottom = last.y + last.h;
      const lastNode = findMind(doc.value, last.id);
      if (lastNode) eachMind(lastNode, (n) => {
        const b = boxAt(n.id);
        if (!b) return;
        right = Math.max(right, b.x + b.w);
        bottom = Math.max(bottom, b.y + b.h);
      });
      if (t.dir === "down") return { x: right + 12, y: last.y, w, h, label };
      return { x: t.dir === "left" ? last.x + last.w - w : last.x, y: bottom + 8, w, h, label };
    }
    if (t.dir === "down") return { x: t.x + t.w / 2 - w / 2, y: t.y + t.h + 36, w, h, label };
    if (t.dir === "left") return { x: t.x - 44 - w, y: t.y + t.h / 2 - h / 2, w, h, label };
    return { x: t.x + t.w + 44, y: t.y + t.h / 2 - h / 2, w, h, label };
  }
  const before = d.where === "before";
  if (t.sib === "h") return { x: before ? t.x - w - 8 : t.x + t.w + 8, y: t.y, w, h, label };
  return { x: t.dir === "left" ? t.x + t.w - w : t.x, y: before ? t.y - h - 6 : t.y + t.h + 6, w, h, label };
});

function onMouseDown(e: MouseEvent) {
  clearPhotoFollow();
  if (e.button !== 0 && e.button !== 1) return;
  // 左键点在正在编辑的输入框上：不要提交，也不要 preventDefault，浏览器才能把光标放到点中的字上
  if (e.button === 0 && hitsEditorInput(e.target, sink.value)) return;
  const handle = (e.target as Element).closest<SVGElement>("[data-resize]");
  if (e.button === 0 && handle && !props.readonly) {
    e.preventDefault();
    if (editing.value) finishEdit(true);
    const id = handle.closest<SVGGElement>("[data-id]")?.dataset.id;
    const b = id ? boxAt(id) : undefined;
    const dir = handle.dataset.resize as ResizeDir | undefined;
    if (!id || !b || !dir || !RESIZE_AXIS[dir]) return;
    if (!(selected.value === id && selection.value.length === 1)) select(id);
    press = {
      kind: "resize", id, dir, x: e.clientX, y: e.clientY,
      scrollX: 0, scrollY: 0, moved: false, drag: false, base: [], start: toCanvas(e),
      startW: b.w, startH: b.h, minW: mindMinWidth(b.padX, b.size), minH: mindMinHeight(b.padY, b.lineH),
    };
    document.body.style.cursor = resizeCursor(dir);
    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
    return;
  }
  const target = (e.target as Element).closest<SVGGElement>("[data-id]");
  if (e.button === 0 && (e.target as Element).closest(".mind-badge")) return;
  if (editing.value && (e.button === 1 || target?.dataset.id !== editing.value)) finishEdit(true);
  if (editing.value) {
    // 点在当前节点上、但没点到输入框：保持编辑，别让这次按下把焦点带走后 blur 把编辑关掉
    e.preventDefault();
    sink.value?.focus({ preventScroll: true });
    return;
  }
  e.preventDefault();
  const pan = e.button === 1 || space.down;
  const id = pan ? null : target?.dataset.id ?? null;
  const multi = e.ctrlKey || e.metaKey || e.shiftKey;
  if (id && painter.value !== "off") {
    paint([id]);
    focusSink();
    return;
  }
  press = {
    kind: pan ? "pan" : id ? "node" : "marquee",
    id, x: e.clientX, y: e.clientY, scrollX: host.value!.scrollLeft, scrollY: host.value!.scrollTop, moved: false, drag: !multi,
    base: e.ctrlKey || e.metaKey ? [...selection.value] : [],
    start: toCanvas(e),
    photo: !!(id && hitPhoto(e.target)),
  };
  if (pan) {
    space.used = true;
    panning.value = true;
  }
  // 按住已选中的节点（没按修饰键）时先不改选中，拖动时一起拖；没拖动就在松开时只选它
  if (id && !multi && selSet.value.has(id) && selection.value.length > 1) {
    selected.value = id;
    focusSink();
  } else if (id) select(id, e.shiftKey ? "range" : e.ctrlKey || e.metaKey ? "toggle" : "only");
  else focusSink();
  window.addEventListener("mousemove", onMouseMove);
  window.addEventListener("mouseup", onMouseUp);
}

let dragBefore: MindDoc | undefined;
function onMouseMove(e: MouseEvent) {
  if (!press) return;
  if (press.kind === "resize") {
    const dx = (e.clientX - press.x) / props.zoom;
    const dy = (e.clientY - press.y) / props.zoom;
    if (!press.moved && Math.hypot(e.clientX - press.x, e.clientY - press.y) < PHOTO_DRAG_PX) return;
    if (!press.moved) dragBefore = structuredClone(doc.value);
    press.moved = true;
    const node = press.id ? findMind(doc.value, press.id) : null;
    const axis = press.dir ? RESIZE_AXIS[press.dir] : undefined;
    if (!node || !axis) return;
    if (axis.x) node.w = Math.round(Math.max(press.minW!, press.startW! + dx * axis.x));
    if (axis.y) node.h = Math.round(Math.max(press.minH!, press.startH! + dy * axis.y));
    version.value++;
    return;
  }
  const dx = e.clientX - press.x;
  const dy = e.clientY - press.y;
  if (!press.moved && Math.hypot(dx, dy) < PHOTO_DRAG_PX) return;
  press.moved = true;
  if (press.kind === "pan") {
    host.value!.scrollLeft = press.scrollX - dx;
    host.value!.scrollTop = press.scrollY - dy;
    return;
  }
  const p = toCanvas(e);
  if (press.kind === "marquee") {
    const r = { x: Math.min(p.x, press.start.x), y: Math.min(p.y, press.start.y), w: Math.abs(p.x - press.start.x), h: Math.abs(p.y - press.start.y) };
    marquee.value = r;
    const hit = [...layout.value.boxes.values()]
      .filter((b) => b.x < r.x + r.w && b.x + b.w > r.x && b.y < r.y + r.h && b.y + b.h > r.y)
      .map((b) => b.id);
    const next = [...press.base, ...hit.filter((id) => !press!.base.includes(id))];
    selection.value = next;
    selected.value = next[next.length - 1] ?? "";
    anchor = selected.value;
    return;
  }
  if (props.readonly || !press.drag || press.id === doc.value.root.id) return;
  if (!dragging.value) {
    const top = topSelection();
    moving.value = top.includes(press.id!) ? top : [press.id!];
  }
  dragging.value = press.id;
  dragPos.value = p;
  drop.value = dropAt(p);
}

function onMouseUp(e?: MouseEvent) {
  window.removeEventListener("mousemove", onMouseMove);
  window.removeEventListener("mouseup", onMouseUp);
  document.body.style.cursor = "";
  const id = dragging.value;
  const target = drop.value;
  const ids = [...moving.value];
  const p = press;
  // 点空白处（没有拖出选框）取消选中；格式刷时把框住的节点都刷上
  if (p?.kind === "marquee" && !p.moved && !p.base.length) clearSelection();
  if (p?.kind === "marquee" && p.moved && painter.value !== "off") paint([...selection.value]);
  // 按住多选中的一个节点没有拖动：只选它
  if (p?.kind === "node" && !p.moved && p.drag && p.id && selection.value.length > 1) select(p.id);
  dragging.value = null;
  drop.value = null;
  moving.value = [];
  marquee.value = null;
  panning.value = false;
  press = null;
  if (p?.kind === "node" && p.id && e) {
    const movedPx = p.moved ? PHOTO_DRAG_PX : Math.hypot(e.clientX - p.x, e.clientY - p.y);
    const action = mindPhotoRelease({
      onPhoto: !!p.photo,
      movedPx,
      broken: broken.value.has(p.id),
      hasImage: !!findMind(doc.value, p.id)?.image,
      detail: e.detail,
    });
    if (action === "edit") {
      clearPhotoFollow();
      if (imageLightboxOpen()) closeImageLightbox();
      openedHere = false;
      startEdit(p.id, null);
    } else if (action === "open") openPhoto(p.id, p.x, p.y);
  }
  if (p?.kind === "resize") {
    if (p.moved && p.id) {
      if (dragBefore) recordSnapshot(dragBefore);
      dragBefore = undefined;
      const node = findMind(doc.value, p.id);
      const b = boxAt(p.id);
        if (node && b && p.dir && RESIZE_AXIS[p.dir].y) {
          if ((node.h ?? 0) <= b.contentH + 0.5) delete node.h;
        }
      commit();
    }
    return focusSink();
  }
  if (!id || !target) return focusSink();
  mutate((d) => void moveMany(d, ids, target.id, target.where));
  if (target.where === "child" && collapsed.value.has(target.id)) toggleFold(target.id);
  selection.value = ids;
  selected.value = id;
  void nextTick(() => scrollIntoView(id));
  focusSink();
}

/* ---------- 右键菜单 ---------- */
const ctxMenu = useContextMenuStore();

function levelItems(): MenuEntry[] {
  return [
    ...[1, 2, 3, 4].map((n): MenuEntry => ({ kind: "item", label: `展开到第 ${n} 层`, action: () => expandTo(n) })),
    { kind: "sep" },
    { kind: "item", label: "全部展开", action: () => expandTo(Infinity) },
    { kind: "item", label: "全部折叠", action: () => expandTo(1) },
  ];
}

function onContextMenu(e: MouseEvent) {
  e.preventDefault();
  if (editing.value) finishEdit(true);
  const id = (e.target as Element).closest<SVGGElement>("[data-id]")?.dataset.id;
  const ro = !!props.readonly;
  if (!id) {
    ctxMenu.show(e, [
      { kind: "item", label: "新建子主题", disabled: ro, action: () => { select(doc.value.root.id); addNode("child"); } },
      { kind: "item", label: "粘贴", hint: "Ctrl+V", disabled: ro, action: () => pasteFromMenu() },
      { kind: "item", label: "全选", hint: "Ctrl+A", action: () => selectAll() },
      { kind: "sep" },
      { kind: "item", label: "适应窗口", command: "diagram.zoomFit" },
    ]);
    return;
  }
  if (!selSet.value.has(id)) select(id);
  const node = index.value.nodes.get(id);
  ctxMenu.show(e, [
    { kind: "item", label: "添加子主题", command: "diagram.addChild", disabled: ro },
    { kind: "item", label: "添加同级主题", command: "diagram.addSibling", disabled: ro },
    { kind: "item", label: "插入父主题", command: "diagram.addParent", disabled: ro || id === doc.value.root.id },
    { kind: "item", label: "概要", command: "diagram.summary", disabled: ro || !!summaryProblem.value },
    { kind: "sep" },
    { kind: "item", label: "复制", hint: "Ctrl+C", action: () => copySelection(false) },
    { kind: "item", label: "剪切", hint: "Ctrl+X", disabled: ro || id === doc.value.root.id, action: () => copySelection(true) },
    { kind: "item", label: "粘贴", hint: "Ctrl+V", disabled: ro, action: () => pasteFromMenu() },
    { kind: "item", label: "克隆", command: "diagram.duplicate", disabled: ro || id === doc.value.root.id },
    { kind: "sep" },
    { kind: "item", label: "折叠 / 展开", command: "diagram.toggleFold", disabled: !node || !hasKids(node) },
    { kind: "sub", label: "展开到", items: levelItems() },
    { kind: "sep" },
    { kind: "item", label: "删除", command: "diagram.delete", disabled: ro || id === doc.value.root.id },
  ]);
}

const foldMenuAt = ref<{ x: number; y: number } | null>(null);
function toggleFoldMenu(e: MouseEvent) {
  if (foldMenuAt.value) {
    foldMenuAt.value = null;
    return;
  }
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
  foldMenuAt.value = { x: r.left, y: r.bottom + 4 };
}
function foldItems(): MenuEntry[] {
  const node = index.value.nodes.get(selected.value);
  return [
    { kind: "item", label: "折叠 / 展开所选", command: "diagram.toggleFold", disabled: !node || !hasKids(node) },
    { kind: "sep" },
    ...levelItems(),
  ];
}
function onFoldOutside(e: MouseEvent) {
  if (foldMenuAt.value && !(e.target as Element).closest(".menu, .fold-btn")) foldMenuAt.value = null;
}

function onDblClick(e: MouseEvent) {
  clearPhotoFollow();
  if (openedHere && imageLightboxOpen()) {
    closeImageLightbox();
    openedHere = false;
  }
  if (hitsEditorInput(e.target, sink.value)) return;
  if ((e.target as Element).closest("[data-resize]")) return;
  const target = (e.target as Element).closest<SVGGElement>("[data-id]");
  if (target?.dataset.id) startEdit(target.dataset.id, null);
}

/* ---------- 缩放与滚动 ---------- */
const ZOOMS = [0.01, 0.025, 0.05, 0.1, 0.15, 0.2, 0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];
const MIN_ZOOM = 0.001;
const MAX_ZOOM = 3;

/** 缩放到 z，at（窗口坐标）处的图保持不动；不给 at 时以画面中心为准 */
function zoomTo(z: number, at?: { clientX: number; clientY: number }) {
  const el = host.value;
  const next = Math.round(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z)) * 1000) / 1000;
  if (!el || next === props.zoom) return;
  const r = el.getBoundingClientRect();
  const ax = at ? at.clientX - r.left : el.clientWidth / 2;
  const ay = at ? at.clientY - r.top : el.clientHeight / 2;
  const gx = (el.scrollLeft + ax) / props.zoom - offsetX.value;
  const gy = (el.scrollTop + ay) / props.zoom - offsetY.value;
  emit("zoom", next);
  void nextTick(() => {
    el.scrollLeft = (offsetX.value + gx) * next - ax;
    el.scrollTop = (offsetY.value + gy) * next - ay;
  });
}

function stepZoom(dir: 1 | -1) {
  const z = props.zoom;
  const next = dir > 0 ? ZOOMS.find((v) => v > z + 0.001) : [...ZOOMS].reverse().find((v) => v < z - 0.001);
  if (next) zoomTo(next);
}

/** Ctrl+滚轮按档缩放；触控板捏合（小幅度、连续）平滑缩放 */
function onWheel(e: WheelEvent) {
  if (!e.ctrlKey && !e.metaKey) return;
  e.preventDefault();
  if (Math.abs(e.deltaY) >= 50) {
    const z = props.zoom;
    const next = e.deltaY < 0 ? ZOOMS.find((v) => v > z + 0.001) : [...ZOOMS].reverse().find((v) => v < z - 0.001);
    if (next) zoomTo(next, e);
  } else zoomTo(props.zoom * Math.exp(-e.deltaY * 0.01), e);
}

/** 适应窗口：整张图放得下，最大 100% */
function zoomFit() {
  const el = host.value;
  if (!el) return;
  const z = Math.min(1, (el.clientWidth - 80) / Math.max(layout.value.width, 1), (el.clientHeight - 80) / Math.max(layout.value.height, 1));
  const next = z > 0 ? z : 1;
  if (next !== props.zoom) emit("zoom", next);
  void nextTick(center);
}

function scrollIntoView(id: string) {
  const b = boxAt(id);
  const el = host.value;
  if (!b || !el) return;
  const z = props.zoom;
  const left = (offsetX.value + b.x) * z;
  const top = (offsetY.value + b.y) * z;
  const right = left + b.w * z;
  const bottom = top + b.h * z;
  const pad = 40;
  if (left < el.scrollLeft + pad) el.scrollLeft = left - pad;
  else if (right > el.scrollLeft + el.clientWidth - pad) el.scrollLeft = right - el.clientWidth + pad;
  if (top < el.scrollTop + pad) el.scrollTop = top - pad;
  else if (bottom > el.scrollTop + el.clientHeight - pad) el.scrollTop = bottom - el.clientHeight + pad;
}

function center() {
  const el = host.value;
  if (!el) return;
  const z = props.zoom;
  el.scrollLeft = (offsetX.value + layout.value.width / 2) * z - el.clientWidth / 2;
  el.scrollTop = (offsetY.value + layout.value.height / 2) * z - el.clientHeight / 2;
  focusSink();
}

onMounted(() => {
  document.addEventListener("mousedown", onFoldOutside, true);
  resize = new ResizeObserver(() => {
    const el = host.value;
    if (!el?.clientWidth || !el.clientHeight || (viewW.value === el.clientWidth && viewH.value === el.clientHeight)) return;
    const point = viewportCenter(el, viewW.value, viewH.value, padX.value * props.zoom, padY.value * props.zoom);
    viewW.value = el.clientWidth;
    viewH.value = el.clientHeight;
    void nextTick(() => restoreCenter(el, point, padX.value * props.zoom, padY.value * props.zoom));
  });
  if (host.value) {
    resize.observe(host.value);
    host.value.addEventListener("scroll", onCanvasScroll, { passive: true });
    viewW.value = host.value.clientWidth;
    viewH.value = host.value.clientHeight;
  }
  void nextTick(() => {
    if (restored && host.value) {
      restoreCenter(host.value, restored.center, padX.value * props.zoom, padY.value * props.zoom);
    } else center();
    focusSink();
  });
});

/** 这次 load/error 必须还是节点上的那张图。撤销之后旧元素的解码结果不能写回来 */
function eventPhoto(id: string, e: Event): { node: MindNode; img: HTMLImageElement } | null {
  const img = e.target as HTMLImageElement | null;
  const link = img?.dataset.link || "";
  const node = link ? index.value.nodes.get(id) : undefined;
  if (!img || !node?.image || node.image !== link) return null;
  return { node, img };
}

function onPhotoLoad(id: string, e: Event) {
  if (!alive) return;
  const hit = eventPhoto(id, e);
  if (!hit) return;
  const { node, img } = hit;
  if (broken.value.has(id)) {
    const next = new Set(broken.value);
    next.delete(id);
    broken.value = next;
  }
  if (!img.naturalWidth || !img.naturalHeight) {
    freshPaste.delete(id);
    return;
  }
  const iw = img.naturalWidth;
  const ih = img.naturalHeight;
  if (node.iw === iw && node.ih === ih) {
    freshPaste.delete(id);
    return;
  }
  node.iw = iw;
  node.ih = ih;
  // 刚贴上的图把像素补进同一次撤销；打开旧文件时只改内存，不为此写盘
  if (freshPaste.delete(id)) commit();
  else version.value++;
}

function onPhotoError(id: string, e: Event) {
  const hit = eventPhoto(id, e);
  if (!hit) return;
  const fresh = freshPaste.delete(id);
  if (!broken.value.has(id)) {
    const next = new Set(broken.value);
    next.add(id);
    broken.value = next;
  }
  if (fresh && alive && hit.node.image) useNoticeStore().inform(NOTICE_OPEN);
}

function captionX(b: MindBox): number {
  return b.photo ? b.x + b.w / 2 : b.x + b.padX;
}

onBeforeUnmount(() => {
  alive = false;
  clearPhotoFollow();
  for (const url of previews.values()) URL.revokeObjectURL(url);
  previews.clear();
  if (openedHere) closeImageLightbox();
  if (dragBefore) doc.value = dragBefore;
  resize?.disconnect();
  host.value?.removeEventListener("scroll", onCanvasScroll);
  window.removeEventListener("mouseup", onSinkPointerUp, true);
  document.removeEventListener("mousedown", onFoldOutside, true);
  window.removeEventListener("mousemove", onMouseMove);
  window.removeEventListener("mouseup", onMouseUp);
  document.body.style.cursor = "";
  if (editing.value) finishEdit(true);
  const el = host.value;
  if (props.tab && el) sessions.save(props.tab, {
    doc: doc.value, past, future, focus: selected.value, selection: [...selection.value],
    center: viewportCenter(el, viewW.value, viewH.value, padX.value * props.zoom, padY.value * props.zoom),
  });
});

/** 从搜索结果打开时选中第一个包含该文字的节点 */
function selectText(text: string): boolean {
  const q = text.toLowerCase();
  let hit: MindNode | null = null;
  eachMind(doc.value.root, (n) => {
    if (!hit && n.text.toLowerCase().includes(q)) hit = n;
  });
  if (hit) select((hit as MindNode).id);
  return !!hit;
}

/* ---------- 查找与替换 ---------- */
const hits = ref<Set<string>>(new Set());

function matchesOf(pattern: RegExp): DiagramMatch[] {
  const items: { id: string; text: string }[] = [];
  eachMind(doc.value.root, (n) => items.push({ id: n.id, text: n.text }));
  return findInItems(items, pattern);
}

const find = {
  search(pattern: RegExp | null, current: number, sel: boolean): number {
    const ms = pattern ? matchesOf(pattern) : [];
    hits.value = new Set(ms.map((m) => m.item));
    const m = ms[current];
    if (sel && m) select(m.item, "only", false);
    return ms.length;
  },
  replaceOne(current: number, pattern: RegExp, replacement: string, regex: boolean) {
    const m = matchesOf(pattern)[current];
    if (!m) return;
    mutate((d) => {
      const n = findMind(d, m.item)!;
      n.text = commitCaption(n, replaceMatches(n.text, [m], pattern, replacement, regex));
    });
  },
  replaceAll(pattern: RegExp, replacement: string, regex: boolean): number {
    const ms = matchesOf(pattern);
    if (!ms.length) return 0;
    mutate((d) => {
      for (const [id, list] of groupMatches(ms)) {
        const n = findMind(d, id)!;
        n.text = commitCaption(n, replaceMatches(n.text, list, pattern, replacement, regex));
      }
    });
    return ms.length;
  },
  clear() {
    hits.value = new Set();
  },
  selectedText: () => "",
  focus: () => focusSink(),
  readonly: () => !!props.readonly,
};

/** 整张图换成 AI 生成的结果（根节点、分支和结构），算一步操作 */
function replaceDoc(d: MindDoc) {
  mutate((x) => {
    x.root = structuredClone(d.root);
    x.canvas = { ...x.canvas, ...d.canvas };
  });
  collapsed.value = new Set();
  select(doc.value.root.id);
  void nextTick(center);
}

defineExpose({ draftBody, confirmEdit: () => finishEdit(true), run, selectText, focus: focusSink, find, replaceDoc, svgElement: () => host.value?.querySelector("svg") ?? null });

const canDelete = computed(() => !props.readonly && topSelection().length > 0);
const bracketColor = (id: string) => {
  const c = colors.value.get(id);
  if (!c) return undefined;
  const style = styles.value.get(id);
  const own = style?.linecolor ? mindLinkColor(style, undefined, dark.value) : undefined;
  return summaryBracketColor(c, scheme.value.line, own);
};
</script>

<template>
  <div class="diagram-editor">
    <div v-if="!bare" class="diagram-bar">
      <button class="dbtn" :disabled="readonly || !selected" :title="tipFor('添加子主题', 'diagram.addChild')" @mousedown.prevent @click="run('addChild')">
        <Icon name="child" sm />子主题
      </button>
      <button class="dbtn" :disabled="readonly || !selected" :title="tipFor('添加同级主题', 'diagram.addSibling')" @mousedown.prevent @click="run('addSibling')">
        <Icon name="sibling" sm />同级
      </button>
      <button class="dbtn" :disabled="readonly || !selected || selected === doc.root.id" :title="tipFor('插入父主题', 'diagram.addParent')" @mousedown.prevent @click="run('addParent')">
        <Icon name="parent" sm />父主题
      </button>
      <button class="dbtn" :disabled="readonly || isFish" :title="isFish ? '鱼骨图不显示概要' : tipFor('给选中的节点加概要，跨层时概括它们所在的那段分支', 'diagram.summary')" @mousedown.prevent @click="run('summary')">
        <Icon name="brace" sm />概要
      </button>
      <span class="dsep" />
      <button class="dbtn icon" :disabled="readonly || !past.length" :title="tipFor('撤销', 'diagram.undo')" @mousedown.prevent @click="run('undo')"><Icon name="undo" sm /></button>
      <button class="dbtn icon" :disabled="readonly || !future.length" :title="tipFor('重做', 'diagram.redo')" @mousedown.prevent @click="run('redo')"><Icon name="redo" sm /></button>
      <button class="dbtn icon" :disabled="!canDelete" :title="tipFor('删除节点', 'diagram.delete')" @mousedown.prevent @click="run('delete')"><Icon name="trash" sm /></button>
      <span class="dsep" />
      <DiagramFormatBar
        kind="mind"
        :enabled="!readonly && selection.length > 0"
        :style="focusStyle"
        :font-px="boxAt(selected)?.size"
        :bold="(boxAt(selected)?.weight ?? 400) >= 600"
        :dark="dark"
        :painter="painter"
        @style="applyStyle"
        @reset="resetStyle"
        @painter="setPainter"
        @done="focusSink"
      />
      <span class="dsep" />
      <button class="dbtn fold-btn" :class="{ 'is-active': foldMenuAt }" :title="tipFor('折叠 / 展开', 'diagram.toggleFold')" @mousedown.prevent @click="toggleFoldMenu">
        <Icon name="collapse" sm />折叠 <Icon name="down" sm />
      </button>
      <span class="dflex" />
      <DiagramCanvasMenu kind="mind" :canvas="doc.canvas" :dark="dark" :readonly="readonly" @canvas="setCanvas" @done="focusSink" />
      <slot name="bar-end" />
    </div>
    <div class="diagram-work">
      <div v-if="!readonly && !bare && !hasKids(doc.root) && !editing" class="mind-start">
        <button class="dbtn" @mousedown.prevent @click="select(doc.root.id); addNode('child')">＋ {{ tipFor("添加子主题", "diagram.addChild") }}</button>
        <span>双击修改文字，或粘贴缩进大纲</span>
      </div>
      <div
        ref="host"
        class="diagram-canvas"
        :class="{ 'is-dragging': dragging, 'is-pan-ready': panReady, 'is-panning': panning, 'is-painting': painter !== 'off' }"
        @mousedown="onMouseDown"
        @dblclick="onDblClick"
        @contextmenu="onContextMenu"
        @wheel="onWheel"
      >
        <svg
          class="mind-svg"
          :width="canvasW * zoom"
          :height="canvasH * zoom"
          :viewBox="`0 0 ${canvasW} ${canvasH}`"
          xmlns="http://www.w3.org/2000/svg"
        >
          <g :transform="`translate(${offsetX} ${offsetY})`">
            <path v-if="layout.spine" class="mind-spine" :d="layout.spine" :style="{ stroke: linkStroke() }" />
            <path v-for="l in layout.links" :key="l.to" class="mind-link" :class="{ 'is-bone': isFish && boxAt(l.to)?.depth === 1 }" :d="l.d" :style="{ stroke: linkStroke(l.to) }" />
            <path v-for="br in layout.brackets" :key="`b${br.id}`" class="mind-bracket" :d="br.d" :style="{ stroke: bracketColor(br.id) }" />
            <g
              v-for="id in layout.order"
              :key="id"
              class="mind-node"
              :class="[
                `depth-${Math.min(boxAt(id)!.depth, 2)}`,
                { 'is-selected': selSet.has(id), 'is-editing': id === editing, 'is-dragged': dragging && moving.includes(id) },
                drop?.id === id ? `drop-${drop.where}` : '',
              ]"
              :style="nodeVars(id)"
              :data-id="id"
            >
              <rect
                v-if="selSet.has(id)"
                class="mind-focus"
                :class="{ 'is-anchor': id === selected && selection.length > 1 }"
                :x="boxAt(id)!.x - 3"
                :y="boxAt(id)!.y - 3"
                :width="boxAt(id)!.w + 6"
                :height="boxAt(id)!.h + 6"
                rx="7"
              />
              <rect
                class="mind-box"
                :class="{ 'is-plain': !boxAt(id)!.boxed, 'is-summary': boxAt(id)!.summary }"
                :x="boxAt(id)!.x"
                :y="boxAt(id)!.y"
                :width="boxAt(id)!.w"
                :height="boxAt(id)!.h"
                :rx="boxAt(id)!.depth === 0 ? 8 : 5"
              />
              <rect
                v-if="hits.has(id)"
                class="mind-hit"
                :x="boxAt(id)!.x + 2"
                :y="boxAt(id)!.y + 2"
                :width="boxAt(id)!.w - 4"
                :height="boxAt(id)!.h - 4"
                rx="3"
              />
              <foreignObject
                v-if="boxAt(id)!.photo && photoUrl(index.nodes.get(id)?.image || '') && !broken.has(id)"
                class="mind-photo"
                data-photo=""
                :x="boxAt(id)!.x + boxAt(id)!.photo!.x"
                :y="boxAt(id)!.y + boxAt(id)!.photo!.y"
                :width="boxAt(id)!.photo!.w"
                :height="boxAt(id)!.photo!.h"
              >
                <div xmlns="http://www.w3.org/1999/xhtml" class="mind-photo-html">
                  <img
                    :key="index.nodes.get(id)?.image"
                    :src="photoUrl(index.nodes.get(id)?.image || '')"
                    :data-link="index.nodes.get(id)?.image || ''"
                    alt=""
                    draggable="false"
                    decoding="async"
                    @load="onPhotoLoad(id, $event)"
                    @error="onPhotoError(id, $event)"
                  />
                </div>
              </foreignObject>
              <g v-else-if="boxAt(id)!.photo" class="mind-photo-miss">
                <rect
                  :x="boxAt(id)!.x + boxAt(id)!.photo!.x"
                  :y="boxAt(id)!.y + boxAt(id)!.photo!.y"
                  :width="boxAt(id)!.photo!.w"
                  :height="boxAt(id)!.photo!.h"
                  rx="3"
                />
                <text
                  :x="boxAt(id)!.x + boxAt(id)!.photo!.x + boxAt(id)!.photo!.w / 2"
                  :y="boxAt(id)!.y + boxAt(id)!.photo!.y + boxAt(id)!.photo!.h / 2 + 4"
                  text-anchor="middle"
                >找不到图片</text>
              </g>
              <text
                v-if="id !== editing && boxAt(id)!.lines.length"
                class="mind-text"
                :font-size="boxAt(id)!.size"
                :font-weight="boxAt(id)!.weight"
              >
                <tspan
                  v-for="(line, i) in boxAt(id)!.lines"
                  :key="i"
                  :x="captionX(boxAt(id)!)"
                  :text-anchor="boxAt(id)!.photo ? 'middle' : 'start'"
                  :y="boxAt(id)!.y + boxAt(id)!.captionTop + i * boxAt(id)!.lineH + boxAt(id)!.lineH * 0.7"
                >{{ line }}</tspan>
              </text>
              <g v-if="showFrameResize(id)" class="mind-handles">
                <rect
                  v-for="h in frameHits(boxAt(id)!)"
                  :key="h.dir"
                  class="mind-handle"
                  :class="'is-' + h.dir"
                  :x="h.x"
                  :y="h.y"
                  :width="h.w"
                  :height="h.h"
                  :data-resize="h.dir"
                />
              </g>
              <g
                v-for="m in foldMark(id)"
                :key="`${id}-fold`"
                class="mind-badge"
                :class="{ 'is-open': !m.hidden }"
                @mousedown.stop.prevent
                @click.stop="toggleFold(id)"
              >
                <title>{{ m.hidden ? "展开" : "收起" }}</title>
                <circle class="mind-badge-hit" :cx="m.x" :cy="m.y" :r="Math.max(m.hit, Math.min(20, 10 / zoom))" />
                <circle :cx="m.x" :cy="m.y" :r="m.r" />
                <text v-if="m.hidden" :x="m.x" :y="m.y + 2.8" text-anchor="middle">{{ m.label }}</text>
                <line v-else class="mind-fold-mark" :x1="m.x - m.arm" :x2="m.x + m.arm" :y1="m.y" :y2="m.y" />
              </g>
            </g>
            <g v-if="dropPreview" class="mind-preview">
              <rect :x="dropPreview.x" :y="dropPreview.y" :width="dropPreview.w" :height="dropPreview.h" rx="5" />
              <text :x="dropPreview.x + dropPreview.w / 2" :y="dropPreview.y + dropPreview.h / 2 + 4" text-anchor="middle">{{ dropPreview.label }}</text>
            </g>
            <rect v-if="marquee" class="diagram-marquee" :x="marquee.x" :y="marquee.y" :width="marquee.w" :height="marquee.h" />
          </g>
        </svg>
        <Teleport to="body">
          <textarea
            ref="sink"
            v-model="draft"
            @input="onDraftInput"
            class="diagram-input"
            :class="{ 'is-editing': editing }"
            :style="sinkStyle"
            :rows="editing ? Math.max(1, draft.split('\n').length) : 1"
            spellcheck="false"
            :readonly="readonly"
            aria-label="节点文字"
            @mousedown="onSinkPointerDown"
            @dblclick.stop
            @keydown="onKey"
            @keyup="onKeyUp"
            @copy="onCopy"
            @cut="onCut"
            @paste="onPaste"
            @compositionstart="onCompositionStart"
            @compositionend="composing = false"
            @blur="onBlur"
          />
        </Teleport>
        <div v-if="dragging" class="mind-ghost" :style="{ left: `${(offsetX + dragPos.x) * zoom + 12}px`, top: `${(offsetY + dragPos.y) * zoom + 8}px` }">
          {{ moving.length > 1 ? `拖动 ${moving.length} 个` : findMind(doc, dragging)?.text.split("\n")[0] }}
        </div>
      </div>
      <DiagramZoom v-if="!bare" :zoom="zoom" @zoom="zoomTo" @step="stepZoom" @fit="zoomFit" />
    </div>
    <MenuList v-if="foldMenuAt" :items="foldItems()" :at="foldMenuAt" @done="foldMenuAt = null" />
  </div>
</template>
