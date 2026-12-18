import { describe, expect, it } from "vitest";
import { diffLines } from "./diff";

describe("按行对比", () => {
  it("标出新增和删除", () => {
    expect(diffLines("甲\n乙\n丙", "甲\n丁\n丙")).toEqual([
      { kind: "same", text: "甲" },
      { kind: "del", text: "乙" },
      { kind: "add", text: "丁" },
      { kind: "same", text: "丙" },
    ]);
  });

  it("忽略换行符差异", () => {
    expect(diffLines("甲\r\n乙", "甲\n乙").every((l) => l.kind === "same")).toBe(true);
  });
});

it("长笔记只修改一行时，其他行保留为未修改", () => {
  const lines = Array.from({ length: 2000 }, (_, i) => String(i));
  const before = lines.join("\n");
  lines[999] = "更新";
  const changes = diffLines(before, lines.join("\n")).filter(l => l.kind !== "same");
  expect(changes).toEqual([{ kind: "del", text: "999" }, { kind: "add", text: "更新" }]);
});
