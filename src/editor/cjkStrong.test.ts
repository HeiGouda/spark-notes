// @vitest-environment happy-dom
// @ts-expect-error 项目未安装 @types/node，与 vite.config.ts 相同
import { existsSync, readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import type { Editor } from "@milkdown/kit/core";
import { editorViewCtx } from "@milkdown/kit/core";
import type { Node } from "@milkdown/kit/prose/model";
import { createEditor, readMarkdown } from "./createEditor";

const NOTE = "C:/Users/admin/Desktop/笔记/产品/01-01-essence-of-pm.md";
const REVIEW = "C:/Users/admin/Desktop/笔记/产品/第四阶段：产品设计与方案定义/6.2 PRD 铁面自审与需求评审会实战.md";

let editor: Editor | null = null;

async function setup(markdown: string) {
  const root = document.createElement("div");
  document.body.append(root);
  editor = await createEditor({
    root,
    markdown,
    onChange: () => {},
    onCursor: () => {},
    onWords: () => {},
    onError: (c, e) => {
      throw new Error(`${c}: ${e}`);
    },
  });
  return editor;
}

function literalStars(doc: Node): string[] {
  const out: string[] = [];
  doc.descendants((node) => {
    if (node.type.name === "code_block") return false;
    if (!node.isText || !node.text?.includes("**")) return;
    if (node.marks.some((m) => m.type.name === "inlineCode")) return;
    out.push(node.text);
  });
  return out;
}

afterEach(async () => {
  await editor?.destroy();
  editor = null;
  document.body.innerHTML = "";
});

describe("汉字与标点之间的粗体", () => {
  it("把 **「…」** 渲染成 strong，保存时仍写回星号", async () => {
    const src = "在这个故事里，**「用什么钢材」是工程问题**；而**「到底有没有人需要去对岸」则是产品问题**。\n";
    const e = await setup(src);
    const view = e.action((ctx) => ctx.get(editorViewCtx));
    expect(literalStars(view.state.doc)).toEqual([]);
    const strong = [...document.querySelectorAll(".pm strong")].map((el) => el.textContent);
    expect(strong).toContain("「用什么钢材」是工程问题");
    expect(strong).toContain("「到底有没有人需要去对岸」则是产品问题");
    expect(readMarkdown(e)).toContain("而**「到底有没有人需要去对岸」则是产品问题**");
  });

  it("代码块和转义星号保持原文", async () => {
    const src = "是\\*\\*「不是」\\*\\*\n\n```\n是**「代码」**\n```\n";
    const e = await setup(src);
    const view = e.action((ctx) => ctx.get(editorViewCtx));
    expect(document.querySelector(".pm strong")).toBeNull();
    expect(literalStars(view.state.doc)).toEqual(["是**「不是」**"]);
    expect(view.state.doc.textContent).toContain("**「代码」**");
  });

  it("标点 + ** + 汉字 时三段各自是粗体，回写不丢星号", async () => {
    const src = "进行**价值交换（Value Exchange）**的媒介；产品经理（PM）的核心职责，就是在**高度不确定的市场环境与有限的研发资源之间**，持续寻找并验证**「做什么（What）以及为什么做（Why）」**的最优解\n";
    const e = await setup(src);
    const strong = [...document.querySelectorAll(".pm strong")].map((el) => el.textContent);
    expect(strong).toEqual([
      "价值交换（Value Exchange）",
      "高度不确定的市场环境与有限的研发资源之间",
      "「做什么（What）以及为什么做（Why）」",
    ]);
    const md = readMarkdown(e);
    expect(md).toContain("**价值交换（Value Exchange）**的媒介");
    expect(md).toContain("**高度不确定的市场环境与有限的研发资源之间**");
    expect(md).toContain("**「做什么（What）以及为什么做（Why）」**");
    expect(md).not.toContain("\\*\\*");
    expect(md.split("*").length - 1).toBe(12);
  });

  it("相邻两段「」粗体都加粗，汉字旁边不留下 **", async () => {
    const src = "当你听到程序员说**「为什么要做这个？」**或者**「这个做不了 / 太复杂要干两个月！」**时，千万不要慌。\n";
    const e = await setup(src);
    const view = e.action((ctx) => ctx.get(editorViewCtx));
    expect(literalStars(view.state.doc)).toEqual([]);
    const strong = [...document.querySelectorAll(".pm strong")].map((el) => el.textContent);
    expect(strong).toEqual(["「为什么要做这个？」", "「这个做不了 / 太复杂要干两个月！」"]);
    const md = readMarkdown(e);
    expect(md).toContain("**「为什么要做这个？」**或者**「这个做不了 / 太复杂要干两个月！」**时");
  });

  it.skipIf(!existsSync(REVIEW))("6.2 评审会笔记正文里不再留下未解析的 **", async () => {
    const src = readFileSync(REVIEW, "utf8");
    const e = await setup(src);
    const view = e.action((ctx) => ctx.get(editorViewCtx));
    expect(literalStars(view.state.doc)).toEqual([]);
    const strong = [...document.querySelectorAll(".pm strong")].map((el) => el.textContent ?? "");
    expect(strong).toContain("「为什么要做这个？」");
    expect(strong).toContain("「这个做不了 / 太复杂要干两个月！」");
    expect(strong).toContain("「价值质疑（我不信这东西有用，怕自己辛苦写出来的代码又变成没人用的废代码）」");
    expect(strong).toContain("「成本与风险恐惧（按你画的这个表面交互写，底层要动大手术，怕延期背锅或线上出故障）」");
    expect(strong.some((text) => text.includes("**"))).toBe(false);
    const em = [...document.querySelectorAll(".pm em")].map((el) => el.textContent ?? "");
    expect(em.some((text) => text.includes("对齐骨干"))).toBe(true);
    expect(em.some((text) => text.includes("3分钟熔断机制"))).toBe(true);
  });

  it("普通粗体仍然渲染", async () => {
    const src = "彻底搞懂**什么是产品**。\n";
    const e = await setup(src);
    expect(document.querySelector(".pm strong")?.textContent).toBe("什么是产品");
    expect(readMarkdown(e)).toContain("**什么是产品**");
  });

  it.skipIf(!existsSync(NOTE))("01-01-essence-of-pm.md 正文里不再留下未解析的 **", async () => {
    const src = readFileSync(NOTE, "utf8");
    const e = await setup(src);
    const view = e.action((ctx) => ctx.get(editorViewCtx));
    expect(literalStars(view.state.doc)).toEqual([]);
    const strong = [...document.querySelectorAll(".pm strong")].map((el) => el.textContent ?? "");
    for (const phrase of [
      "到底有没有人需要去对岸",
      "我给你什么输入",
      "帮特定用户在特定情境下",
      "做什么（What）以及为什么做（Why）",
      "确定性构建思维",
      "我掌握了什么新技术",
      "特定人群在什么具体场景下",
      "面向开发者的超级代码片段管理工具",
      "技术必须精准作用在用户感知的痛点靶心上",
      "搜得更准",
      "酒店点菜服务员",
      "物理隔离戴帽子",
      "所属章节",
      "我们在哪",
    ]) {
      expect(strong.some((text) => text.includes(phrase)), phrase).toBe(true);
    }
    expect(strong).toContain("价值交换（Value Exchange）");
    expect(strong).toContain("高度不确定的市场环境与有限的研发资源之间");
    expect(strong.some((text) => text.includes("价值交换（Value Exchange）") && text.includes("的媒介"))).toBe(false);
    const mathValues: string[] = [];
    view.state.doc.descendants((node) => {
      const value = node.attrs.value;
      if (typeof value === "string") mathValues.push(value);
    });
    expect(view.state.doc.textContent + mathValues.join("\n")).toContain("用户净收益");
    const round = readMarkdown(e);
    expect(round).toContain("**价值交换（Value Exchange）**的媒介");
    expect(round).toContain("**高度不确定的市场环境与有限的研发资源之间**，持续寻找并验证**「做什么（What）以及为什么做（Why）」**");
    expect(round).toContain("而**「到底有没有人需要去对岸");
    expect(round).toContain("```mermaid");
  });
});
