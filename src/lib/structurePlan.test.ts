import { describe, expect, it } from "vitest";
import { checkProtected } from "./ai";
import { applyStructureReply, structureMessages, structureRequestExtras } from "./structurePlan";

function blocksOf(note: string): { id: string; type: string; text: string }[] {
  const content = structureMessages(note)[1].content;
  const text = typeof content === "string" ? content : "";
  const marker = "\n块列表：\n";
  return JSON.parse(text.slice(text.indexOf(marker) + marker.length)) as { id: string; type: string; text: string }[];
}

function ok(note: string, reply: unknown): string {
  const applied = applyStructureReply(note, typeof reply === "string" ? reply : JSON.stringify(reply));
  expect(applied.ok, applied.ok ? "" : applied.error).toBe(true);
  return applied.ok ? applied.markdown : "";
}

describe("整理结构的分块", () => {
  const note = ["---", "tags: [a]", "---", "", "见 [[甲]]", "", "```js", "const x = 1", "```", "", "![图](a.png)", "", "> 引用", ""].join("\n");

  it("空操作原样拼回，代码和 Front Matter 不发给模型", () => {
    expect(ok(note, { ops: [] })).toBe(note);
    const blocks = blocksOf(note);
    expect(blocks.map((b) => b.type)).toEqual(["lock", "p", "lock", "lock", "quote"]);
    expect(blocks[0].text).toBe("Front Matter");
    expect(blocks[2].text).toBe("代码块");
    expect(blocks[3].text).toBe("图片或附件");
    const sent = JSON.stringify(blocks);
    expect(sent).not.toContain("const x");
    expect(sent).not.toContain("tags:");
    expect(sent).not.toContain("a.png");
    expect(sent).toContain("见 [[甲]]");
    expect(sent).toContain("> 引用");
  });

  it("表格、分隔线和已有列表保持原样，正文不发给模型", () => {
    const note = ["| 甲 | 乙 |", "| --- | --- |", "| 1 | 2 |", "", "---", "", "- 已有", "  续行", ""].join("\n");
    expect(ok(note, { ops: [] })).toBe(note);
    const blocks = blocksOf(note);
    expect(blocks.map((b) => `${b.type}:${b.text}`)).toEqual(["lock:表格", "lock:分隔线", "list:- 已有\n  续行"]);
    const refused = applyStructureReply(note, JSON.stringify({ ops: [{ op: "list", ids: ["b1", "b3"] }] }));
    expect(refused.ok).toBe(false);
  });

  it("换行符不同也原样保留", () => {
    const crlf = "## 标题\r\n\r\n正文\r\n";
    expect(ok(crlf, { ops: [] })).toBe(crlf);
  });

  it("提示词要求返回操作而不是全文", () => {
    const messages = structureMessages("正文");
    expect(messages[0].content).toContain("JSON");
    const user = String(messages[1].content);
    expect(user).toContain("不要输出笔记全文");
    expect(user).not.toContain("完整 Markdown");
  });
});

describe("整理结构的操作", () => {
  it("改标题层级，保留行首空格和结尾的 #", () => {
    expect(ok("  ## 标题 ##\n\n正文\n", { ops: [{ op: "level", id: "b1", level: "1" }] })).toBe("  # 标题 ##\n\n正文\n");
  });

  it("把段落开头提成标题，其余仍是段落", () => {
    expect(ok("第一节\n这里是正文。\n", { ops: [{ op: "heading", id: "b1", level: 2, title: "第一节" }] })).toBe("## 第一节\n\n这里是正文。\n");
  });

  it("在指定原文后面分段", () => {
    expect(ok("第一句。第二句。\n", { ops: [{ op: "split", id: "b1", after: "第一句。" }] })).toBe("第一句。\n\n第二句。\n");
  });

  it("合并相邻段落，后面的段落留在原地", () => {
    expect(ok("甲。\n\n乙。\n\n丙。\n", { ops: [{ op: "merge", ids: ["b1", "b2"] }] })).toBe("甲。\n乙。\n\n丙。\n");
  });

  it("相邻段落改成列表，链接和图片仍核对通过", () => {
    const note = "见图 ![图](a.png)\n\n见 [[甲]]\n";
    const markdown = ok(note, { ops: [{ op: "list", ids: ["b1", "b2"] }] });
    expect(markdown).toBe("- 见图 ![图](a.png)\n- 见 [[甲]]\n");
    expect(checkProtected(note, markdown)).toEqual([]);
  });

  it("一段按原文拆成列表", () => {
    expect(ok("苹果。\n香蕉。\n", { ops: [{ op: "list", id: "b1", parts: ["苹果。\n", "香蕉。"] }] })).toBe("- 苹果。\n- 香蕉。\n");
  });

  it("互不重叠的操作一起生效", () => {
    const reply = { ops: [{ op: "level", id: "b1", level: 3 }, { op: "list", ids: ["b2", "b3"] }] };
    expect(ok("## 标题\n\n甲\n\n乙\n", reply)).toBe("### 标题\n\n- 甲\n- 乙\n");
  });

  it("代码块外的说明和代码块包裹都能读到操作", () => {
    const note = "## 标题\n";
    expect(ok(note, "先看 [笔记]\n{\"ops\":[{\"op\":\"level\",\"id\":\"b1\",\"level\":3}]}")).toBe("### 标题\n");
    expect(ok(note, "```json\n{\"ops\":[{\"op\":\"level\",\"id\":\"b1\",\"level\":3}]}\n```")).toBe("### 标题\n");
  });

  it("无法执行时说明原因", () => {
    const note = "见 [[甲]] 完毕\n\n乙\n";
    const error = (reply: unknown) => {
      const applied = applyStructureReply(note, JSON.stringify(reply));
      expect(applied.ok).toBe(false);
      return applied.ok ? "" : applied.error;
    };
    expect(error({ ops: [{ op: "split", id: "b1", after: "见 [[" }] })).toContain("落在链接或代码里");
    expect(error({ ops: [{ op: "merge", ids: ["b1", "b9"] }] })).toContain("找不到 b9");
    expect(error({ ops: [{ op: "list", id: "b1", parts: ["见", "其它"] }] })).toContain("parts 拼起来和原文不一致");
    expect(error({ ops: [{ op: "split", id: "b1", after: "见" }, { op: "split", id: "b1", after: "完毕" }] })).toContain("同一块被多次修改");
    expect(error({ ops: [{ op: "dance" }] })).toContain("不认识的操作");
    expect(applyStructureReply(note, "不是 JSON").ok).toBe(false);
  });

  it("不能改引用、代码块，也不能跨过它们合并", () => {
    const note = ["甲", "", "```js", "x", "```", "", "乙", "", "> 引用", ""].join("\n");
    const applied = applyStructureReply(note, JSON.stringify({ ops: [{ op: "merge", ids: ["b1", "b3"] }] }));
    expect(applied.ok).toBe(false);
    if (!applied.ok) expect(applied.error).toContain("不相邻");
    const quote = applyStructureReply(note, JSON.stringify({ ops: [{ op: "heading", id: "b4", level: 2, title: "> 引用" }] }));
    expect(quote.ok).toBe(false);
    if (!quote.ok) expect(quote.error).toContain("不能改（引用）");
    expect(ok(note, { ops: [] })).toBe(note);
  });
});

describe("整理结构关闭思考", () => {
  it("只给支持的服务商附带参数", () => {
    for (const provider of ["deepseek", "zhipu", "kimi", "doubao"]) {
      expect(structureRequestExtras(provider)).toEqual({ thinking: { type: "disabled" } });
    }
    expect(structureRequestExtras("qwen")).toEqual({ enable_thinking: false });
    expect(structureRequestExtras("openai")).toBeNull();
    expect(structureRequestExtras("custom")).toBeNull();
    expect(structureRequestExtras("siliconflow")).toBeNull();
  });
});
