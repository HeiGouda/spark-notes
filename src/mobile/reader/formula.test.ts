// @vitest-environment happy-dom
// @ts-expect-error 项目未安装 @types/node，与 vite.config.ts 相同
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { mountMermaid } from "../../lib/mermaid";
import { renderNote } from "./render";

const NOTE = "C:/Users/admin/Desktop/笔记/产品/01-01-essence-of-pm.md";
const opts = { path: "工作/周报.md", notes: ["工作/周报.md"], resolveAsset: (rel: string) => rel };
const render = (src: string) => renderNote(src, opts);

function dom(html: string) {
  const el = document.createElement("div");
  el.innerHTML = html;
  return el;
}

describe("手机阅读公式", () => {
  it("行内公式早于下划线斜体", () => {
    const html = render("旧方案（$V_{\\text{old}}$）永远不是 0").html;
    const el = dom(html);
    expect(el.querySelector(".math-inline .katex")).toBeTruthy();
    expect(el.querySelector("em")).toBeNull();
    expect(html).not.toContain("V_{");
    expect(el.textContent).not.toContain("$$");
  });

  it("独立行 $$ 和多行 $$ 都是块级公式", () => {
    const single = dom(render("$$\\Delta V \\ge 3 \\times C_{\\text{switch}}$$").html);
    expect(single.querySelector(".math-block .katex")).toBeTruthy();
    expect(single.textContent).not.toContain("$$");
    expect(single.textContent).not.toContain("_{");
    const multi = dom(render("$$\n\\Delta V\n$$\n").html);
    expect(multi.querySelector(".math-block .katex")).toBeTruthy();
    expect(multi.textContent).toContain("Δ");
  });

  it("代码块和行内代码里的 $ 不排版", () => {
    const html = render("`$V_{\\text{old}}$`\n\n```\n$V_{\\text{old}}$\n```\n").html;
    const el = dom(html);
    expect(el.querySelector(".katex")).toBeNull();
    expect(el.textContent).toContain("$V_{\\text{old}}$");
  });

  it("列表里单独一行的 $$ 也会拆成公式", () => {
    const el = dom(render("- **公式**：\n  $$\\Delta V > 0$$\n  后文 $V_{\\text{old}}$\n").html);
    expect(el.querySelector(".math-block .katex")).toBeTruthy();
    expect(el.querySelector(".math-inline .katex")).toBeTruthy();
    expect(el.textContent).toContain("后文");
    expect(el.textContent).not.toContain("$$");
  });
});

describe("手机阅读 Mermaid", () => {
  it("代码块留给挂载，不当成普通高亮代码；失败只显示这一块的错误", async () => {
    const html = render("前文\n\n```mermaid\ngraph LR\n  A-->B\n```\n\n后文\n\n```mermaid\n这不是图 !!!\n```\n\n结尾\n").html;
    const el = dom(html);
    expect(el.querySelectorAll(".mermaid-block")).toHaveLength(2);
    expect(el.querySelector("pre.md-code")).toBeNull();
    expect(el.textContent).toContain("前文");
    document.body.append(el);
    await mountMermaid(el);
    expect(el.querySelectorAll(".mermaid-block svg").length).toBeGreaterThanOrEqual(1);
    expect(el.querySelectorAll(".mermaid-error").length).toBeGreaterThanOrEqual(1);
    expect(el.textContent).toContain("后文");
    expect(el.textContent).toContain("结尾");
    el.remove();
  });
});

describe("真实笔记", () => {
  it.skipIf(!existsSync(NOTE))("01-01-essence-of-pm.md 在手机阅读里排公式和两段图", async () => {
    const src = readFileSync(NOTE, "utf8");
    const html = render(src).html;
    const el = dom(html);
    expect(el.querySelectorAll(".math-inline .katex").length).toBeGreaterThan(5);
    expect(el.querySelectorAll(".math-block .katex").length).toBeGreaterThan(0);
    expect(el.textContent).not.toContain("$$");
    expect(html).not.toContain("V_{");
    expect(el.querySelectorAll(".mermaid-block")).toHaveLength(2);
    expect(el.querySelector("pre.md-code")).toBeNull();
    document.body.append(el);
    await mountMermaid(el);
    expect(el.querySelectorAll(".mermaid-block svg")).toHaveLength(2);
    expect(el.querySelectorAll(".mermaid-error")).toHaveLength(0);
    el.remove();
  }, 90000);
});
