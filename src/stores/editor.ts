import { defineStore } from "pinia";
import { computed, markRaw, ref, shallowRef } from "vue";
import { editorViewCtx, type Editor } from "@milkdown/kit/core";
import { currentHeadingIndex, type Heading } from "../editor/navigate";

export interface ActiveMarks {
  strong: boolean;
  emphasis: boolean;
  strike: boolean;
  code: boolean;
  highlight: boolean;
  link: boolean;
}

/** 当前正在编辑的笔记的编辑器实例与光标状态，供工具栏和状态栏使用 */
export const useEditorStore = defineStore("editor", () => {
  const editor = shallowRef<Editor | null>(null);
  const path = ref<string | null>(null);
  const block = ref("正文");
  const marks = ref<ActiveMarks>({ strong: false, emphasis: false, strike: false, code: false, highlight: false, link: false });
  const line = ref(1);
  const col = ref(1);
  const words = ref(0);
  /** 文档每次变化加一，查找栏据此重新计算命中 */
  const docVersion = ref(0);
  const headings = shallowRef<Heading[]>([]);
  /** 光标位置（文档坐标），用于大纲高亮当前章节 */
  const cursor = ref(0);
  /** 滚动阅读时视口所在的章节下标；光标移动或跳转后清回 null，改看光标位置 */
  const readingHeading = ref<number | null>(null);
  const currentHeading = computed(() =>
    readingHeading.value !== null ? readingHeading.value : currentHeadingIndex(headings.value, cursor.value),
  );
  /** 立即把编辑器里的最新内容同步到标签页（跳过监听器的防抖） */
  let pullFn: (() => void) | null = null;
  /** 每个已挂载的笔记编辑器各有一份，切走后仍能按路径把未同步的内容收回来 */
  const pullers = new Map<string, { pull: () => void; hasHistory?: () => boolean }>();

  function attach(e: Editor, notePath: string, pull: () => void) {
    editor.value = markRaw(e);
    path.value = notePath;
    pullFn = pull;
  }

  function hasHistory(notePath: string) {
    return pullers.get(notePath)?.hasHistory?.() ?? false;
  }

  function bind(notePath: string, pull: () => void, hasHistory?: () => boolean) {
    pullers.set(notePath, { pull, hasHistory });
  }

  function unbind(notePath: string, pull?: () => void) {
    if (pull === undefined || pullers.get(notePath)?.pull === pull) pullers.delete(notePath);
  }

  function detach(e: Editor) {
    if (editor.value !== e) return;
    editor.value = null;
    path.value = null;
    pullFn = null;
    words.value = 0;
    line.value = 1;
    col.value = 1;
    block.value = "正文";
    headings.value = [];
    cursor.value = 0;
    readingHeading.value = null;
  }

  function pull(notePath?: string) {
    if (notePath !== undefined && notePath !== path.value) {
      pullers.get(notePath)?.pull();
      return;
    }
    if (pullFn) pullFn();
    else if (notePath !== undefined) pullers.get(notePath)?.pull();
  }

  /** 当前选中的文字（段落之间换行） */
  function selectionText(): string {
    const e = editor.value;
    if (!e) return "";
    return e.action((ctx) => {
      const { from, to } = ctx.get(editorViewCtx).state.selection;
      return ctx.get(editorViewCtx).state.doc.textBetween(from, to, "\n", " ");
    });
  }

  return { editor, path, block, marks, line, col, words, docVersion, headings, cursor, readingHeading, currentHeading, attach, detach, bind, unbind, pull, hasHistory, selectionText };
});
