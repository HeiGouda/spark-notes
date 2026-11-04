import { $remark } from "@milkdown/kit/utils";
import { pairCjkStrong, resplitCjkStrong, splitCjkStrong, type CjkPiece } from "../lib/cjkStrong";

interface MdNode {
  type: string;
  value?: string;
  marker?: string;
  children?: MdNode[];
  position?: { start: { offset?: number }; end: { offset?: number } };
}

interface VFileLike {
  value?: unknown;
}

function fileText(file: unknown): string | null {
  const value = (file as VFileLike | null)?.value;
  return typeof value === "string" ? value : null;
}

function toNode(piece: CjkPiece): MdNode {
  if (piece.type === "text") return { type: "text", value: piece.value };
  return { type: "strong", marker: "*", children: [{ type: "text", value: piece.value }] };
}

function plainStrong(node: MdNode): boolean {
  return (node.children ?? []).every((child) => child.type === "text" || (child.type === "strong" && plainStrong(child)));
}

function plainInline(node: MdNode): boolean {
  return node.type === "text" || (node.type === "strong" && plainStrong(node));
}

function offset(node: MdNode, edge: "start" | "end"): number | null {
  const value = node.position?.[edge].offset;
  return value == null ? null : value;
}

function contiguous(prev: MdNode, next: MdNode): boolean {
  const end = offset(prev, "end");
  const start = offset(next, "start");
  return end != null && start != null && end === start;
}

function strongKey(pieces: CjkPiece[]): string {
  return pieces.filter((p) => p.type === "strong").map((p) => p.value).join("\n");
}

function runPieces(run: MdNode[]): CjkPiece[] {
  const out: CjkPiece[] = [];
  for (const node of run) {
    if (node.type === "text") out.push({ type: "text", value: node.value ?? "" });
    else out.push({ type: "strong", value: node.children?.map((c) => c.value ?? "").join("") ?? "" });
  }
  return out;
}

/** 把解析器配错的一整段文字和粗体，按源码里的汉字规则重新配。 */
function repairRun(run: MdNode[], source: string): MdNode[] | null {
  const start = offset(run[0], "start");
  const end = offset(run[run.length - 1], "end");
  if (start == null || end == null) return null;
  const parts = pairCjkStrong(source.slice(start, end));
  if (!parts || strongKey(parts) === strongKey(runPieces(run))) return null;
  return parts.map(toNode);
}

function recover(node: MdNode, source: string | null): void {
  if (!node.children) return;
  const next: MdNode[] = [];
  let i = 0;
  while (i < node.children.length) {
    const child = node.children[i];
    if (source == null || !plainInline(child)) {
      if (child.type === "strong" && source != null && plainStrong(child)) {
        const start = offset(child, "start");
        const end = offset(child, "end");
        if (start != null && end != null) {
          const parts = resplitCjkStrong(source.slice(start, end));
          if (parts) {
            next.push(...parts.map(toNode));
            i++;
            continue;
          }
        }
      }
      if (child.type === "text" && child.value?.includes("**")) {
        const start = offset(child, "start");
        const end = offset(child, "end");
        const slice = source != null && start != null && end != null ? source.slice(start, end) : null;
        const parts = splitCjkStrong(child.value, slice);
        if (parts) {
          next.push(...parts.map(toNode));
          i++;
          continue;
        }
      }
      recover(child, source);
      next.push(child);
      i++;
      continue;
    }
    let j = i + 1;
    while (j < node.children.length && plainInline(node.children[j]) && contiguous(node.children[j - 1], node.children[j])) j++;
    const run = node.children.slice(i, j);
    const repaired = repairRun(run, source);
    if (repaired) next.push(...repaired);
    else {
      for (const item of run) {
        if (item.type === "text" && item.value?.includes("**")) {
          const start = offset(item, "start");
          const end = offset(item, "end");
          const slice = start != null && end != null ? source.slice(start, end) : null;
          const parts = splitCjkStrong(item.value, slice);
          if (parts) {
            next.push(...parts.map(toNode));
            continue;
          }
        }
        recover(item, source);
        next.push(item);
      }
    }
    i = j;
  }
  node.children = next;
}

/** 解析后按源码把汉字旁边配错的 `**` 收成粗体。序列化仍写回 `**`。 */
const remarkCjkStrong = $remark("ttnote-cjk-strong", () => () => (tree: unknown, file: unknown) => {
  recover(tree as MdNode, fileText(file));
});

export const cjkStrongPlugins = [remarkCjkStrong].flat();
