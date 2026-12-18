import { dirOf } from "./api";
import { DOC_LABEL, docKind, docName } from "./doctype";
import { bookOf, isBookPath, sheetLabel } from "./book";

/**
 * 与 Rust 端 notes.rs 的 strip_md / resolve_link 规则一致：笔记去掉 `.md`，图只去掉 `.mmd`，
 * 所以 `[[上线流程.flow]]` 指向流程图，不带后缀的 `[[上线流程]]` 只指向笔记
 */
const stripMd = (p: string) => p.replace(/(\.(?:flow|mind))\.mmd$/i, "$1").replace(/\.md$/i, "");
const stemOf = (p: string) => stripMd(p).split("/").pop() ?? p;

/** 链接目标带 `.flow` / `.mind` 后缀时，显示时去掉后缀并返回类型 */
export function linkDisplay(target: string): { label: string; kind: "flow" | "mind" | null } {
  const m = /^(.*)\.(flow|mind)$/i.exec(target.trim());
  if (m) return { label: m[1], kind: m[2].toLowerCase() as "flow" | "mind" };
  // 指向表格簿的 [[周报.book]] 显示成“周报”
  const book = /^(.+)\.book$/i.exec(target.trim());
  return book ? { label: book[1], kind: null } : { label: target, kind: null };
}

function normalizeRel(p: string): string {
  const out: string[] = [];
  for (const part of p.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return out.join("/");
}

/**
 * 带路径时按笔记库相对路径（其次相对当前笔记所在文件夹）匹配；
 * 只写笔记名时优先同一文件夹，其次路径最短的
 */
export function resolveLink(target: string, src: string, all: string[]): string | null {
  const t = stripMd(target.trim()).replace(/\\/g, "/");
  if (!t) return null;
  const tl = t.toLowerCase();
  if (t.includes("/")) {
    const abs = normalizeRel(tl);
    const rel = normalizeRel(`${dirOf(src)}/${tl}`.toLowerCase());
    return all.find((p) => stripMd(p).toLowerCase() === abs) ?? all.find((p) => stripMd(p).toLowerCase() === rel) ?? null;
  }
  const srcDir = dirOf(src);
  const candidates = all.filter((p) => stemOf(p).toLowerCase() === tl);
  candidates.sort((a, b) => {
    const sa = dirOf(a) === srcDir ? 0 : 1;
    const sb = dirOf(b) === srcDir ? 0 : 1;
    return sa - sb || a.split("/").length - b.split("/").length || (a.toLowerCase() < b.toLowerCase() ? -1 : 1);
  });
  return candidates[0] ?? null;
}

export interface Candidate {
  label: string;
  detail: string;
  value: string;
  /** 笔记库相对路径 */
  path: string;
}

function stemCounts(all: string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const p of all) {
    const stem = stemOf(p).toLowerCase();
    counts.set(stem, (counts.get(stem) ?? 0) + 1);
  }
  return counts;
}

function toCandidate(path: string, counts: Map<string, number>): Candidate {
  const kind = docKind(path);
  // 表格簿里的表显示成“簿名 › 表名”，所在文件夹按表格簿算
  const book = bookOf(path);
  const folder = dirOf(book ?? path) || "根目录";
  const stem = stemOf(path);
  return {
    label: sheetLabel(path),
    detail: isBookPath(path) ? `表格簿 · ${folder}` : kind && kind !== "note" ? `${DOC_LABEL[kind]} · ${folder}` : folder,
    value: (counts.get(stem.toLowerCase()) ?? 0) > 1 ? stripMd(path) : stem,
    path,
  };
}

/** 每次文件树更新只排序一次。匹配前缀与其他命中各自保持原来的顺序。 */
export function indexLinks(paths: string[]) {
  const collator = new Intl.Collator("zh-CN");
  const rows = paths.map(path => {
    const name = docName(path);
    return {
      path, name: name.toLowerCase(), length: name.length,
      kind: docKind(path) === "note" ? 0 : 1,
      label: sheetLabel(path).toLowerCase(), target: stripMd(path).toLowerCase(),
    };
  }).sort((a, b) => a.length - b.length || a.kind - b.kind || collator.compare(a.path, b.path));
  return { rows, counts: stemCounts(paths), known: new Set(paths) };
}

type LinkIndex = ReturnType<typeof indexLinks>;

export function linkCandidates(query: string, all: string[] | LinkIndex, exclude?: string, limit = Infinity): Candidate[] {
  const q = query.trim().toLowerCase();
  const { rows, counts } = Array.isArray(all) ? indexLinks(all) : all;
  const first: string[] = [];
  const rest: string[] = [];
  for (const row of rows) {
    if (row.path === exclude) continue;
    if (row.name.startsWith(q)) {
      first.push(row.path);
      if (first.length >= limit) break;
    } else if (rest.length < limit && (row.name.includes(q) || row.label.includes(q) || row.target.includes(q))) {
      rest.push(row.path);
    }
  }
  return first.concat(rest).slice(0, limit).map(path => toCandidate(path, counts));
}

/** 正文搜索命中的笔记转成补全候选：只要笔记，去掉当前笔记，保持搜索结果的顺序 */
export function contentCandidates(hits: string[], all: string[] | LinkIndex, exclude?: string): Candidate[] {
  const { counts, known } = Array.isArray(all) ? { counts: stemCounts(all), known: new Set(all) } : all;
  return hits.filter((p) => p !== exclude && known.has(p) && docKind(p) === "note").map((p) => toCandidate(p, counts));
}
