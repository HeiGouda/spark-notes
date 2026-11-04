import { describe, expect, it } from "vitest";
import MarkdownIt from "markdown-it";
import { enableCjkStrong, pairCjkStrong, resplitCjkStrong, splitCjkStrong } from "./cjkStrong";

describe("splitCjkStrong", () => {
  it("把汉字后、标点前的 ** 补成粗体", () => {
    expect(splitCjkStrong("而是**「帮特定用户」**。")).toEqual([
      { type: "text", value: "而是" },
      { type: "strong", value: "「帮特定用户」" },
      { type: "text", value: "。" },
    ]);
  });

  it("同一段里可以有多处", () => {
    const parts = splitCjkStrong("甲**「一」**乙**「二」**");
    expect(parts?.filter((p) => p.type === "strong").map((p) => p.value)).toEqual(["「一」", "「二」"]);
  });

  it("内容里可以再出现成对书名号", () => {
    expect(splitCjkStrong("成了**「搜得更准」「刷得更爽」**的体验")?.[1]).toEqual({
      type: "strong",
      value: "「搜得更准」「刷得更爽」",
    });
  });

  it("数字后、百分号开头也补", () => {
    expect(splitCjkStrong("拿你这**15**分")).toBeNull();
    expect(splitCjkStrong("约占**%**")?.[1]).toEqual({ type: "strong", value: "%" });
  });

  it("前面是标点或空白时不处理，留给 CommonMark", () => {
    expect(splitCjkStrong("，**「已经能解析」**")).toBeNull();
    expect(splitCjkStrong(" **「有空格」**")).toBeNull();
    expect(splitCjkStrong("**开头就是粗体**")).toBeNull();
  });

  it("转义的星号保持原文", () => {
    const value = "是**「不是粗体」**";
    const source = "是\\*\\*「不是粗体」\\*\\*";
    expect(splitCjkStrong(value, source)).toBeNull();
  });

  it("同一段里只补未转义的那一对", () => {
    const value = "是**「要粗」**，也是**「不要」**";
    const source = "是**「要粗」**，也是\\*\\*「不要」\\*\\*";
    expect(splitCjkStrong(value, source)).toEqual([
      { type: "text", value: "是" },
      { type: "strong", value: "「要粗」" },
      { type: "text", value: "，也是**「不要」**" },
    ]);
  });
});

const PRO_DEF = "进行**价值交换（Value Exchange）**的媒介；产品经理（PM）的核心职责，就是在**高度不确定的市场环境与有限的研发资源之间**，持续寻找并验证**「做什么（What）以及为什么做（Why）」**的最优解";

describe("pairCjkStrong", () => {
  it("两段「」粗体被中间的星号配错时，按汉字规则拆开", () => {
    const slice = "说**「为什么要做这个？」**或者**「这个做不了 / 太复杂要干两个月！」**时";
    expect(pairCjkStrong(slice)?.filter((p) => p.type === "strong").map((p) => p.value)).toEqual([
      "「为什么要做这个？」",
      "「这个做不了 / 太复杂要干两个月！」",
    ]);
  });

  it("句号前的「」粗体也能配上", () => {
    const slice = "就是**「在写代码之前（修改成本为 1 行字的时候），利用全团队的智慧找出漏洞，避免上线后（修改成本为 100 小时代码的时候）爆发事故」**。";
    expect(pairCjkStrong(slice)?.some((p) => p.type === "strong" && p.value.startsWith("「在写代码之前"))).toBe(true);
  });

  it("普通粗体配出来不变", () => {
    expect(pairCjkStrong("这**四步拆解破局法**应对")?.filter((p) => p.type === "strong").map((p) => p.value)).toEqual([
      "四步拆解破局法",
    ]);
  });
});

describe("resplitCjkStrong", () => {
  it("标点 + ** + 汉字 不能闭时，拆成两段独立粗体", () => {
    const slice = "**价值交换（Value Exchange）**的媒介；产品经理（PM）的核心职责，就是在**高度不确定的市场环境与有限的研发资源之间**";
    expect(resplitCjkStrong(slice)).toEqual([
      { type: "strong", value: "价值交换（Value Exchange）" },
      { type: "text", value: "的媒介；产品经理（PM）的核心职责，就是在" },
      { type: "strong", value: "高度不确定的市场环境与有限的研发资源之间" },
    ]);
  });

  it("只有一对 ** 时不拆", () => {
    expect(resplitCjkStrong("**什么是产品**")).toBeNull();
  });
});

describe("markdown-it", () => {
  const md = new MarkdownIt({ html: false });
  enableCjkStrong(md);

  it("渲染 strong，代码块里的同样写法不动", () => {
    const html = md.render("前提是**「技术必须打在靶心上」**。\n\n```\n前提是**「不要渲染」**\n```\n");
    expect(html).toContain("<strong>「技术必须打在靶心上」</strong>");
    expect(html).toContain("前提是**「不要渲染」**");
    expect(html.match(/<strong>/g)).toHaveLength(1);
  });

  it("标点后的 ** 后面是汉字时各自闭合", () => {
    const html = md.render(PRO_DEF + "\n");
    expect(html).toContain("<strong>价值交换（Value Exchange）</strong>的媒介");
    expect(html).toContain("<strong>高度不确定的市场环境与有限的研发资源之间</strong>");
    expect(html).toContain("<strong>「做什么（What）以及为什么做（Why）」</strong>");
    expect(html).not.toContain("<strong>价值交换（Value Exchange）<strong>");
    expect(html).not.toContain("的媒介</strong>");
  });

  it("相邻两段「」粗体不会把星号留在汉字旁边", () => {
    const html = md.render("当你听到程序员说**「为什么要做这个？」**或者**「这个做不了 / 太复杂要干两个月！」**时，千万不要慌\n");
    expect(html).toContain("<strong>「为什么要做这个？」</strong>或者<strong>「这个做不了 / 太复杂要干两个月！」</strong>时");
    expect(html).not.toContain("**");
  });

  it("转义星号不变成粗体", () => {
    const html = md.render("是\\*\\*「不是」\\*\\*\n");
    expect(html).not.toContain("<strong>");
    expect(html).toContain("**「不是」**");
  });
});
