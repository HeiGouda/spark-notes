import { ref, shallowRef, type Ref } from "vue";
import type { Tab } from "../stores/tabs";

interface Session<D> {
  body: string;
  doc: D;
  past: D[];
  future: D[];
  selection: string[];
  focus: string;
  center: { x: number; y: number };
}

// 与标签同寿命，不保留编辑器 DOM。外部重载后不能恢复旧文档的撤销记录。
export function diagramSessions<D>() {
  const sessions = new WeakMap<Tab, Session<D>>();
  return {
    take(tab?: Tab) {
      if (!tab) return;
      const state = sessions.get(tab);
      sessions.delete(tab);
      return state?.body === tab.body ? state : undefined;
    },
    save(tab: Tab, state: Omit<Session<D>, "body">) {
      sessions.set(tab, { ...state, body: tab.body });
    },
  };
}

/** 画布四边各留一屏，记住相对于图左上角的中心位置，不依赖窗口尺寸。 */
export function viewportCenter(el: HTMLElement, width: number, height: number, padX: number, padY: number) {
  return { x: el.scrollLeft + width / 2 - padX, y: el.scrollTop + height / 2 - padY };
}

export function restoreCenter(el: HTMLElement, point: { x: number; y: number }, padX: number, padY: number) {
  // 窗口变窄后若整张图都出了视口，回到图的中心。
  const offset = (pos: number, pad: number, size: number, extent: number) => {
    const end = extent - 2 * pad;
    const half = size / 2;
    if (end + 48 <= size) pos = Math.max(end - half + 24, Math.min(half - 24, pos));
    else if (pos < -half + 24 || pos > end + half - 24) pos = end / 2;
    return pos + pad - half;
  };
  el.scrollLeft = offset(point.x, padX, el.clientWidth, el.scrollWidth);
  el.scrollTop = offset(point.y, padY, el.clientHeight, el.scrollHeight);
}

/** 两种编辑器共用草稿生命周期，自动保存只读取副本，不打断输入或拆分撤销历史。 */
export function useDiagramEdit<D, Target>(options: {
  doc: Ref<D>;
  past: D[];
  applyText: (doc: D, target: Target, raw: string) => boolean;
  serialize: (doc: D) => string;
  recordSnapshot: (doc: D) => void;
  fixSelection: () => void;
  commit: () => void;
  typing: (pending: boolean) => void;
}) {
  const { doc, past, applyText, serialize, recordSnapshot, fixSelection, commit, typing } = options;
  const editing = shallowRef<Target | null>(null);
  const editIsNew = ref(false);
  const draft = ref("");

  function onDraftInput(event: Event) {
    if (editing.value && !(event as InputEvent).isComposing) typing(true);
  }

  function draftBody() {
    const target = editing.value;
    if (!target) return;
    if (editIsNew.value && !draft.value.trim() && past.length) return serialize(past[past.length - 1]);
    const copy = structuredClone(doc.value);
    if (applyText(copy, target, draft.value)) return serialize(copy);
  }

  function finishEdit(keep: boolean) {
    const target = editing.value;
    if (!target) return;
    editing.value = null;
    const raw = draft.value;
    draft.value = "";
    if (editIsNew.value && (!keep || !raw.trim())) {
      // 插入父主题或带连线节点时必须整体回滚，不能直接删除子树。
      const before = past.pop();
      if (before) {
        doc.value = before;
        fixSelection();
        commit();
      }
    } else if (keep) {
      const before = editIsNew.value ? null : structuredClone(doc.value);
      if (applyText(doc.value, target, raw)) {
        if (before) recordSnapshot(before);
        commit();
      }
    }
    typing(false);
  }

  return { editing, editIsNew, draft, draftBody, onDraftInput, finishEdit };
}
