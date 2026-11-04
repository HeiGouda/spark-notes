// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import type { Editor } from "@milkdown/kit/core";
import { createEditor, readMarkdown } from "./createEditor";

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

afterEach(async () => {
  await editor?.destroy();
  editor = null;
  document.body.innerHTML = "";
});

describe("换行标签", () => {
  it("表格里的 <br/> 显示成换行，保存仍写回标签", async () => {
    const src = "| 阶段 |\n| --- |\n| 会前 24 小时<br/>对齐骨干 |\n";
    const e = await setup(src);
    const cell = document.querySelector("td");
    expect(cell?.querySelector("br")).not.toBeNull();
    expect(cell?.textContent).not.toContain("<br");
    expect(cell?.textContent).toContain("会前 24 小时");
    expect(cell?.textContent).toContain("对齐骨干");
    const saved = readMarkdown(e);
    expect(saved).toContain("<br");
    expect(saved).toContain("会前 24 小时");
    expect(saved).toContain("对齐骨干");
    expect(saved).toContain("|");
  });

  it("代码里的 <br/> 保持原文", async () => {
    const e = await setup("行内 `<br/>`\n\n```\n<br/>\n```\n");
    expect(document.querySelector("br")).toBeNull();
    expect(document.body.textContent).toContain("<br/>");
    expect(readMarkdown(e)).toContain("<br/>");
  });
});
