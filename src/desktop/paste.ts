export const modes = [
  "纯文本",
  "原格式",
  "Markdown",
  "代码块",
  "引用",
  "表格",
  "合并断行",
  "清理空格",
  "去行号",
  "行去重",
  "列表",
  "链接",
  "附来源",
] as const;
export type Mode = (typeof modes)[number];

export function convert(input: string, mode: Mode, source = "") {
  const s = input.replace(/\r\n?/g, "\n");
  const lines = s.split("\n");
  switch (mode) {
    case "代码块": {
      const fence = "`".repeat(
        Math.max(3, ...(s.match(/`+/g) ?? []).map((x) => x.length + 1)),
      );
      return fence + "\n" + s + "\n" + fence;
    }
    case "引用":
      return lines.map((x) => "> " + x).join("\n");
    case "列表":
      return lines
        .filter((x) => x.trim())
        .map((x) => "- " + x)
        .join("\n");
    case "链接":
      return /^https?:\/\/[^\s<>]+$/i.test(s.trim()) ? "<" + s.trim() + ">" : s;
    case "附来源":
      return s + "\n\n来源：" + source.trim();
    case "去行号":
      return lines
        .map((x) => x.replace(/^\s*\d+[.、:|)]?[ \t]/, ""))
        .join("\n");
    case "行去重":
      return [...new Set(lines)].join("\n");
    case "清理空格":
      return lines.map((x) => x.trim().replace(/[ \t　]+/g, " ")).join("\n");
    case "合并断行":
      return s.replace(
        /([^\n。！？.!?])\n[ \t]*(?=[^\s])/gu,
        (_, c, i, str) =>
          c +
          (/[a-z0-9]/i.test(c) &&
          /[a-z0-9]/i.test(str.slice(i + 2).trimStart()[0])
            ? " "
            : ""),
      );
    case "表格": {
      const rows = s
        .replace(/\n+$/, "")
        .split("\n")
        .map((x) => x.split("\t"));
      const n = Math.max(...rows.map((r) => r.length));
      rows.splice(1, 0, Array(n).fill("---"));
      return rows
        .map(
          (r) =>
            "| " +
            Array.from({ length: n }, (_, i) =>
              (r[i] ?? "").trim().replace(/\|/g, "\\|"),
            ).join(" | ") +
            " |",
        )
        .join("\n");
    }
    default:
      return s;
  }
}
