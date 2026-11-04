// @vitest-environment happy-dom
// @ts-expect-error 项目未安装 @types/node，与 vite.config.ts 相同
import { existsSync, readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import type { Editor } from "@milkdown/kit/core";
import { createEditor, readMarkdown } from "./createEditor";
import { closeImageLightbox } from "./imageLightbox";

const NOTE = "C:/Users/admin/Desktop/笔记/产品/01-01-essence-of-pm.md";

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

function visibleText() {
  const root = document.querySelector(".pm");
  if (!root) return "";
  const clone = root.cloneNode(true) as HTMLElement;
  clone.querySelectorAll(".cb-body, .math-source, .mermaid-src").forEach((node) => node.remove());
  return clone.textContent ?? "";
}

async function waitFor(pred: () => boolean, ms = 20000) {
  const start = Date.now();
  while (Date.now() - start < ms) {
    if (pred()) return;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error("等待超时");
}

afterEach(async () => {
  closeImageLightbox();
  await editor?.destroy();
  editor = null;
  document.body.innerHTML = "";
});

describe("公式", () => {
  it("行内公式排成公式，下划线不当斜体，保存仍是 $...$", async () => {
    const e = await setup("旧方案体验价值（$V_{\\text{old}}$）永远不是 0\n");
    const math = document.querySelector(".math-inline .katex");
    expect(math).toBeTruthy();
    expect(document.querySelector(".pm em")).toBeNull();
    expect(visibleText()).not.toContain("$$");
    expect(visibleText()).not.toContain("V_{");
    expect(readMarkdown(e)).toContain("$V_{\\text{old}}$");
  });

  it("独立行 $$ 排成块级公式，保存仍写 $$", async () => {
    const e = await setup("$$\\Delta V \\ge 3 \\times C_{\\text{switch}}$$\n");
    expect(document.querySelector(".math-display .katex, .math-block .katex")).toBeTruthy();
    expect(visibleText()).not.toContain("$$");
    expect(visibleText()).not.toContain("_{");
    const saved = readMarkdown(e);
    expect(saved).toContain("$$");
    expect(saved).toContain("\\Delta V");
    expect(saved).toContain("C_{\\text{switch}}");
  });

  it("多行 $$ 围栏也排成公式并写回", async () => {
    const e = await setup("$$\n\\Delta V\n$$\n");
    expect(document.querySelector(".math-block .katex")).toBeTruthy();
    expect(readMarkdown(e)).toContain("\\Delta V");
    expect(readMarkdown(e)).toContain("$$");
  });

  it("代码块和行内代码里的 $ 不排版", async () => {
    const e = await setup("行内 `$V_{\\text{old}}$` 结束\n\n```\n$V_{\\text{old}}$\n```\n");
    expect(document.querySelector(".katex")).toBeNull();
    const inline = [...document.querySelectorAll(".pm code")].filter((el) => !el.closest(".codeblock"));
    expect(inline.some((el) => el.textContent?.includes("$V_{\\text{old}}$"))).toBe(true);
    expect(document.querySelector(".codeblock code")?.textContent).toContain("$V_{\\text{old}}$");
    expect(readMarkdown(e)).toContain("`$V_{\\text{old}}$`");
    expect(readMarkdown(e)).toContain("$V_{\\text{old}}$");
  });
});

describe("Mermaid", () => {
  it("代码块画成图，非法图显示错误，后面的正文还在，保存仍是 mermaid 代码块", async () => {
    const e = await setup("前文\n\n```mermaid\ngraph LR\n  A-->B\n```\n\n后文还在\n\n```mermaid\n这不是图 !!!\n```\n\n结尾\n");
    await waitFor(() => document.querySelectorAll(".codeblock.is-mermaid .cb-diagram svg").length >= 1);
    await waitFor(() => document.querySelectorAll(".mermaid-error").length >= 1);
    expect(visibleText()).toContain("前文");
    expect(visibleText()).toContain("后文还在");
    expect(visibleText()).toContain("结尾");
    const saved = readMarkdown(e);
    expect(saved).toContain("```mermaid");
    expect(saved).toContain("graph LR");
    expect(saved).toContain("这不是图 !!!");
    expect(saved.match(/```mermaid/g)).toHaveLength(2);
    const svg = document.querySelector(".codeblock.is-mermaid .cb-diagram svg") as SVGSVGElement;
    const block = svg.closest(".codeblock");
    svg.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await waitFor(() => document.querySelector(".img-lightbox svg") != null, 2000);
    expect(document.querySelector(".img-lightbox")?.getAttribute("aria-label")).toBe("图表预览");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(document.querySelector(".img-lightbox")).toBeNull();
    svg.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    svg.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(document.querySelector(".img-lightbox")).toBeNull();
    expect(block?.classList.contains("is-mermaid")).toBe(false);
  }, 30000);
});

describe("真实笔记", () => {
  it.skipIf(!existsSync(NOTE))("01-01-essence-of-pm.md 的公式和两段 mermaid 都排出来，原文写回不变味", async () => {
    const src = readFileSync(NOTE, "utf8");
    const e = await setup(src);
    await waitFor(() => document.querySelectorAll(".codeblock.is-mermaid .cb-diagram svg").length >= 2, 60000);
    expect(document.querySelectorAll(".mermaid-error")).toHaveLength(0);
    expect(document.querySelectorAll(".math-inline .katex").length).toBeGreaterThan(5);
    expect(document.querySelectorAll(".math-display .katex, .math-block .katex").length).toBeGreaterThan(0);
    const shown = visibleText();
    expect(shown).not.toContain("$$");
    expect(shown).not.toContain("V_{");
    expect(shown).not.toContain("\\text{old}");
    expect([...document.querySelectorAll(".pm em")].some((el) => (el.textContent ?? "").includes("text{"))).toBe(false);
    const round = readMarkdown(e);
    expect(round).toContain("$V_{\\text{old}}$");
    expect(round).toContain("$$");
    expect(round).toContain("\\underbrace");
    expect(round).toContain("\\mathbf");
    expect(round.match(/```mermaid/g)).toHaveLength(2);
    expect(round).toContain("subgraph");
  }, 90000);
});
