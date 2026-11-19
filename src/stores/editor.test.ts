// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp, nextTick } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { editorViewCtx } from "@milkdown/kit/core";
import { useEditorStore } from "./editor";
import { createEditor } from "../editor/createEditor";
import { goTo, headingsOf, scrolledHeadingIndex } from "../editor/navigate";
import OutlineView from "../components/OutlineView.vue";

afterEach(() => {
  document.body.innerHTML = "";
});

describe("editor store 按路径收回正文", () => {
  beforeEach(() => setActivePinia(createPinia()));

  it("当前编辑器切走后，保存仍能拿到那一篇里还没同步的内容", () => {
    const store = useEditorStore();
    const calls: string[] = [];
    const flushA = () => calls.push("a");
    const flushB = () => calls.push("b");
    const open = {} as never;
    store.bind("a.md", flushA);
    store.bind("b.md", flushB);
    store.attach(open, "a.md", flushA);
    store.detach(open);
    store.pull("b.md");
    store.pull("a.md");
    expect(calls).toEqual(["b", "a"]);
    store.unbind("b.md", flushB);
    store.pull("b.md");
    expect(calls).toEqual(["b", "a"]);
  });

  it("滚动阅读笔记时大纲跟随阅读章节，移动光标或跳转后回到光标章节", () => {
    const store = useEditorStore();
    store.headings = [
      { level: 1, text: "一", pos: 0 },
      { level: 1, text: "二", pos: 100 },
      { level: 1, text: "三", pos: 260 },
    ];
    store.cursor = 5;
    expect(store.currentHeading).toBe(0);
    store.readingHeading = 2;
    expect(store.currentHeading).toBe(2);
    store.readingHeading = null;
    store.cursor = 120;
    expect(store.currentHeading).toBe(1);
  });
});

describe("笔记阅读滚动章节定位", () => {
  it("二分找到视口上沿已滚过的最后一个标题，区分开头即标题与带前言的笔记", () => {
    const tops = [-620, -140, 20, 310, 760];
    expect(scrolledHeadingIndex(tops.length, (i) => tops[i], 0, true)).toBe(2);
    const beforeFirst = [140, 420];
    expect(scrolledHeadingIndex(beforeFirst.length, (i) => beforeFirst[i], 0, true)).toBe(0);
    expect(scrolledHeadingIndex(beforeFirst.length, (i) => beforeFirst[i], 0, false)).toBe(-1);
    expect(scrolledHeadingIndex(0, () => 0, 0, true)).toBe(-1);
  });

  it("每次打开大纲视图都定位到当前正在阅读的章节，而不是停在顶部", async () => {
    const pinia = createPinia();
    setActivePinia(pinia);
    const store = useEditorStore();
    store.attach({} as never, "毛泽东选集笔记.md", () => {});
    store.headings = Array.from({ length: 30 }, (_, i) => ({
      level: 1,
      text: `${i + 1}、章节`,
      pos: i * 40,
    }));
    store.readingHeading = 18;

    for (let round = 0; round < 2; round++) {
      const host = document.createElement("div");
      document.body.append(host);
      const app = createApp(OutlineView).use(pinia);
      app.mount(host);

      const list = host.querySelector<HTMLElement>("ul.tree")!;
      Object.defineProperty(list, "clientHeight", { value: 300, configurable: true });
      Object.defineProperty(list, "scrollHeight", { value: 900, configurable: true });
      list.getBoundingClientRect = () => ({ top: 50 }) as DOMRect;
      Array.from(list.children).forEach((child, idx) => {
        (child as HTMLElement).getBoundingClientRect = () => ({ top: 50 + idx * 30, height: 30 }) as DOMRect;
      });

      // 重新挂载一次以验证挂载即按真实布局滚到中间
      app.unmount();
      host.innerHTML = "";
      const app2 = createApp(OutlineView).use(pinia);
      app2.mount(host);
      const list2 = host.querySelector<HTMLElement>("ul.tree")!;
      Object.defineProperty(list2, "clientHeight", { value: 300, configurable: true });
      Object.defineProperty(list2, "scrollHeight", { value: 900, configurable: true });
      list2.getBoundingClientRect = () => ({ top: 50 }) as DOMRect;
      Array.from(list2.children).forEach((child, idx) => {
        (child as HTMLElement).getBoundingClientRect = () => ({ top: 50 + idx * 30, height: 30 }) as DOMRect;
      });
      await nextTick();
      expect(list2.children[18].classList.contains("is-active")).toBe(true);
      expect(list2.scrollTop).toBe(405);
      app2.unmount();
      host.remove();
    }
  });

  it("编辑器空事务不触发 moved，显式跳转 goTo 触发 moved", async () => {
    const root = document.createElement("div");
    document.body.append(root);
    const events: boolean[] = [];
    const e = await createEditor({
      root,
      markdown: "# 一\n\n正文\n\n# 二\n\n后文\n",
      onChange: () => {},
      onCursor: (info) => events.push(!!info.moved),
      onWords: () => {},
      onError: (c, err) => { throw new Error(`${c}: ${err}`); },
    });
    expect(events).toEqual([false]);

    // 模拟切回标签页时的空同步事务：不应清除阅读位置
    e.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      view.dispatch(view.state.tr.setMeta("addToHistory", false));
    });
    expect(events[events.length - 1]).toBe(false);

    // 显式跳转到标题（即使已经在同一位置也能标记 moved）
    const hs = e.action((ctx) => headingsOf(ctx.get(editorViewCtx).state.doc));
    goTo(e, hs[0].pos);
    expect(events[events.length - 1]).toBe(true);
    await e.destroy();
  });
});
