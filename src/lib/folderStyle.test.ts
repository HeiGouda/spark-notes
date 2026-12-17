import { describe, expect, it } from "vitest";
import { parseFolderStyles, styleOf } from "./folderStyle";

describe("folder appearance", () => {
  it.each([
    ["工作项目", "brief", 0],
    ["旅行手记", "peak", 1],
    ["读书笔记", "open", 2],
    ["生活随笔", "nib", 3],
    ["灵感收集", "lamp", 4],
    ["其他", "folder", 5],
  ])("selects the expected icon and tint for %s", (name, icon, color) => {
    expect(styleOf({}, name)).toEqual({ icon, color });
  });

  it("uses the last directory and lets a saved choice override it", () => {
    const styles = parseFolderStyles({ "旅行/学习": { icon: "target", color: 0 } });
    expect(styleOf(styles, "旅行/学习")).toEqual({ icon: "target", color: 0 });
    expect(styleOf(styles, "旅行/读书")).toEqual({ icon: "open", color: 2 });
  });
  it("rejects invalid colors, unknown symbols and inherited keys", () => {
    const styles = parseFolderStyles({ a: { icon: "nib", color: 6 }, b: { icon: "constructor", color: 1 }, c: null });
    expect(Object.keys(styles)).toEqual([]);
    expect(styleOf({}, "__proto__").icon).toBe("folder");
    expect(Object.keys(parseFolderStyles(null))).toEqual([]);
  });
});
