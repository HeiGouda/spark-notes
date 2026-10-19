import type { ChatMessage } from "./api";
import { splitFrontMatter } from "./frontmatter";

/**
 * AI 整理结构不让模型重写全文：笔记切成带编号的块，模型只返回短操作，
 * 程序用原文拼回去。输出从“和笔记一样长”变成几十到几百 token。
 */

export type StructureResult = { ok: true; markdown: string } | { ok: false; error: string };

/** 和整理结果分开，避免和 `{ ok: true; markdown }` 混在一个联合类型里，收窄失败 */
interface Fail {
  ok: false;
  error: string;
}

interface Block {
  id: string;
  kind: "h" | "p" | "list" | "quote" | "lock";
  level: number;
  /** lock 显示给模型的种类；其它块为空 */
  label: string;
  raw: string;
}

interface Piece {
  raw: string;
  block: Block | null;
}

type Op =
  | { kind: "level"; id: string; level: number }
  | { kind: "heading"; id: string; level: number; title: string }
  | { kind: "split"; id: string; after: string }
  | { kind: "merge"; ids: string[] }
  | { kind: "list"; ids: string[] }
  | { kind: "items"; id: string; parts: string[] };

const STRUCTURE_SYSTEM = "你只输出一个 JSON 对象，不要解释，不要用代码块包裹。";

const INSTRUCTIONS = [
  "请整理这篇笔记的结构，不要改写、增删任何句子。",
  "下面是块列表。type 为 h1–h6 的是标题，p 是段落，list 是已有列表，quote 是引用，lock 是不可改动的内容（text 只是种类，不是正文）。",
  "只输出 JSON，形式为 {\"ops\":[]}。没有要改的就输出 {\"ops\":[]}。说明里的编号只是格式示例，实际编号以块列表为准。",
  "每一项只能是下面之一：",
  "{\"op\":\"level\",\"id\":\"b1\",\"level\":2} 只改标题层级，level 为 1 到 6",
  "{\"op\":\"heading\",\"id\":\"b2\",\"level\":2,\"title\":\"必须是该段 text 的开头\"} 把段落开头提成标题，剩下的仍是段落",
  "{\"op\":\"split\",\"id\":\"b3\",\"after\":\"必须在该段 text 里原样出现\"} 在该片段第一次出现的末尾另起一段，前后都要留下文字",
  "{\"op\":\"merge\",\"ids\":[\"b4\",\"b5\"]} 按顺序合并相邻段落",
  "{\"op\":\"list\",\"ids\":[\"b6\",\"b7\"]} 把相邻段落改成列表，每段一条",
  "{\"op\":\"list\",\"id\":\"b8\",\"parts\":[\"片段1\",\"片段2\"]} 把一段拆成列表，parts 按顺序拼接后必须与 text 逐字相同",
  "title、after、parts 必须从对应 text 里原样拷贝。不要修改 list、quote 和 lock，不要重复修改同一块，不要输出笔记全文。",
  "",
  "块列表：",
].join("\n");

/** 整理结构发给模型的消息：不可改的大块只占位，不把正文再写一遍 */
export function structureMessages(note: string): ChatMessage[] {
  const blocks = parsePieces(note).flatMap((p) => (p.block ? [promptBlock(p.block)] : []));
  return [
    { role: "system", content: STRUCTURE_SYSTEM },
    { role: "user", content: `${INSTRUCTIONS}\n${JSON.stringify(blocks)}` },
  ];
}

/**
 * 这些服务商的思考模式会先想很久再写回复。只给确认接受该字段的服务商附带关闭参数，
 * 其它服务商不传，避免不认识的字段导致请求失败。
 */
export function structureRequestExtras(provider: string): Record<string, unknown> | null {
  switch (provider) {
    case "deepseek":
    case "zhipu":
    case "kimi":
    case "doubao":
      return { thinking: { type: "disabled" } };
    case "qwen":
      return { enable_thinking: false };
    default:
      return null;
  }
}

/** 把模型回复里的操作套回原文。无法执行时不改笔记 */
export function applyStructureReply(note: string, reply: string): StructureResult {
  const parsed = parseReply(reply);
  if (!parsed.ok) return parsed;
  return applyOps(note, parsed.ops);
}

function unusable(reason: string): Fail {
  return { ok: false, error: `AI 的回复无法使用（${reason}），可以重新生成` };
}

function promptBlock(b: Block): { id: string; type: string; text: string } {
  if (b.kind === "h") return { id: b.id, type: `h${b.level}`, text: headingTitle(b.raw) };
  if (b.kind === "lock") return { id: b.id, type: "lock", text: b.label };
  return { id: b.id, type: b.kind, text: b.raw };
}

function headingTitle(raw: string): string {
  return raw.replace(/\r$/, "").replace(/^ {0,3}#{1,6}(?!#)[ \t]+/, "").replace(/[ \t]+#+\s*$/, "");
}

interface Line {
  start: number;
  end: number;
  text: string;
}

function linesOf(text: string): Line[] {
  const out: Line[] = [];
  let i = 0;
  while (i < text.length) {
    const nl = text.indexOf("\n", i);
    const end = nl < 0 ? text.length : nl;
    out.push({ start: i, end, text: text.slice(i, end).replace(/\r$/, "") });
    if (nl < 0) break;
    i = nl + 1;
  }
  return out;
}

function fenceOf(text: string): { ch: "`" | "~"; len: number } | null {
  const m = /^ {0,3}(`{3,}|~{3,})/.exec(text);
  if (!m) return null;
  return { ch: m[1][0] as "`" | "~", len: m[1].length };
}

function closesFence(text: string, fence: { ch: string; len: number }): boolean {
  const mark = fence.ch === "`" ? "`" : "~";
  return new RegExp(`^ {0,3}${mark}{${fence.len},}[ \\t]*$`).test(text);
}

function headingLevel(text: string): number | null {
  const m = /^ {0,3}(#{1,6})(?!#)[ \t]+/.exec(text);
  return m ? m[1].length : null;
}

const isHr = (text: string) => /^ {0,3}(?:(?:-[ \t]*){3,}|(?:_[ \t]*){3,}|(?:\*[ \t]*){3,})$/.test(text);
const isTable = (text: string) => /^\s*\|/.test(text);
const isQuote = (text: string) => /^ {0,3}>/.test(text);
const isHtml = (text: string) => /^ {0,3}<\/?[A-Za-z]/.test(text);
const isList = (text: string) => /^ {0,3}(?:[-*+]|\d{1,9}[.)])[ \t]+/.test(text);

function isContinuation(text: string): boolean {
  return /^[ \t]/.test(text) && !!text.trim() && headingLevel(text) === null && !fenceOf(text) && !isHr(text);
}

function isMediaLine(text: string): boolean {
  const t = text.trim();
  if (/^!\[[^\]\n]*\]\([^)\n]+\)$/.test(t)) return true;
  const m = /^\[[^\]\n]*\]\(([^)\n]+)\)$/.exec(t);
  return !!m && !/^(?:[a-z][a-z0-9+.-]*:|#)/i.test(m[1]);
}

function isStructural(text: string): boolean {
  return !!fenceOf(text) || headingLevel(text) !== null || isHr(text) || isTable(text) || isQuote(text) || isHtml(text) || isList(text);
}

/** 切成块和块之间的空白。按顺序拼回 raw 即原文 */
function parsePieces(note: string): Piece[] {
  const { frontMatter, body } = splitFrontMatter(note);
  const pieces: Piece[] = [];
  let seq = 0;
  if (frontMatter && frontMatter !== "\uFEFF") {
    pieces.push(lockPiece(frontMatter, "Front Matter", ++seq));
  } else if (frontMatter) {
    pieces.push({ raw: frontMatter, block: null });
  }
  const lines = linesOf(body);
  let cursor = 0;
  const take = (start: number, end: number, kind: Block["kind"], level: number, label: string) => {
    if (start > cursor) pieces.push({ raw: body.slice(cursor, start), block: null });
    const raw = body.slice(start, end);
    const id = `b${++seq}`;
    pieces.push({ raw, block: { id, kind, level, label, raw } });
    cursor = end;
  };
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.text.trim()) {
      i++;
      continue;
    }
    const fence = fenceOf(line.text);
    if (fence) {
      let j = i + 1;
      while (j < lines.length && !closesFence(lines[j].text, fence)) j++;
      const last = j < lines.length ? j : lines.length - 1;
      take(line.start, lines[last].end, "lock", 0, "代码块");
      i = last + 1;
      continue;
    }
    const level = headingLevel(line.text);
    if (level !== null) {
      take(line.start, line.end, "h", level, "");
      i++;
      continue;
    }
    if (isHr(line.text)) {
      take(line.start, line.end, "lock", 0, "分隔线");
      i++;
      continue;
    }
    if (isTable(line.text)) {
      let j = i;
      while (j + 1 < lines.length && isTable(lines[j + 1].text)) j++;
      take(line.start, lines[j].end, "lock", 0, "表格");
      i = j + 1;
      continue;
    }
    if (isQuote(line.text)) {
      let j = i;
      while (j + 1 < lines.length && isQuote(lines[j + 1].text)) j++;
      take(line.start, lines[j].end, "quote", 0, "");
      i = j + 1;
      continue;
    }
    if (isHtml(line.text)) {
      let j = i;
      while (j + 1 < lines.length && lines[j + 1].text.trim()) j++;
      take(line.start, lines[j].end, "lock", 0, "HTML");
      i = j + 1;
      continue;
    }
    if (isList(line.text)) {
      let j = i;
      while (j + 1 < lines.length && (isList(lines[j + 1].text) || isContinuation(lines[j + 1].text))) j++;
      take(line.start, lines[j].end, "list", 0, "");
      i = j + 1;
      continue;
    }
    let j = i;
    while (j + 1 < lines.length && lines[j + 1].text.trim() && !isStructural(lines[j + 1].text)) j++;
    const media = lines.slice(i, j + 1).every((l) => isMediaLine(l.text));
    take(line.start, lines[j].end, media ? "lock" : "p", 0, media ? "图片或附件" : "");
    i = j + 1;
  }
  if (cursor < body.length) pieces.push({ raw: body.slice(cursor), block: null });
  return pieces;
}

function lockPiece(raw: string, label: string, seq: number): Piece {
  const id = `b${seq}`;
  return { raw, block: { id, kind: "lock", level: 0, label, raw } };
}

function joinPieces(pieces: Piece[]): string {
  return pieces.map((p) => p.raw).join("");
}

function parseReply(reply: string): { ok: true; ops: Op[] } | Fail {
  const json = extractJson(reply);
  if (!json) return unusable("没有找到 JSON");
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return unusable("JSON 无法解析");
  }
  const list = Array.isArray(value) ? value : isRecord(value) ? value.ops : null;
  if (!Array.isArray(list)) return unusable("没有 ops 数组");
  const ops: Op[] = [];
  for (const item of list) {
    const op = parseOp(item);
    if (!op.ok) return op;
    ops.push(op.op);
  }
  return { ok: true, ops };
}

function parseOp(item: unknown): { ok: true; op: Op } | Fail {
  if (!isRecord(item) || typeof item.op !== "string") return unusable("有一项不是操作");
  const level = () => readLevel(item.level);
  if (item.op === "level") {
    const id = readId(item.id);
    const lv = level();
    if (!id || lv === null) return unusable("level 需要编号和 1 到 6 的层级");
    return { ok: true, op: { kind: "level", id, level: lv } };
  }
  if (item.op === "heading") {
    const id = readId(item.id);
    const lv = level();
    if (!id || lv === null || typeof item.title !== "string" || !item.title) return unusable("heading 需要编号、层级和原文开头");
    return { ok: true, op: { kind: "heading", id, level: lv, title: item.title } };
  }
  if (item.op === "split") {
    const id = readId(item.id);
    if (!id || typeof item.after !== "string" || !item.after) return unusable("split 需要编号和原文片段");
    return { ok: true, op: { kind: "split", id, after: item.after } };
  }
  if (item.op === "merge") {
    const ids = readIds(item.ids);
    if (!ids || ids.length < 2) return unusable("merge 至少要两段相邻段落");
    return { ok: true, op: { kind: "merge", ids } };
  }
  if (item.op === "list") {
    if (Array.isArray(item.ids)) {
      const ids = readIds(item.ids);
      if (!ids || ids.length < 2) return unusable("列表至少要两段相邻段落");
      return { ok: true, op: { kind: "list", ids } };
    }
    const id = readId(item.id);
    if (!id || !Array.isArray(item.parts) || item.parts.length < 2 || item.parts.some((p) => typeof p !== "string" || !p)) {
      return unusable("拆成列表时 parts 至少要两项，且都不能为空");
    }
    return { ok: true, op: { kind: "items", id, parts: item.parts as string[] } };
  }
  return unusable(`不认识的操作 ${item.op}`);
}

function readId(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

function readIds(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.some((id) => typeof id !== "string" || !id)) return null;
  return value as string[];
}

function readLevel(value: unknown): number | null {
  const n = typeof value === "number" ? value : typeof value === "string" && /^[1-6]$/.test(value) ? Number(value) : NaN;
  return Number.isInteger(n) && n >= 1 && n <= 6 ? n : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** 取出回复里的 JSON。允许外面套代码块或简短说明；优先要带 ops 的对象 */
function extractJson(reply: string): string | null {
  const text = reply.trim().replace(/^\uFEFF/, "");
  const fenced = /^\s*```(?:json|javascript)?[ \t]*\n([\s\S]*?)\n```\s*$/.exec(text);
  const source = fenced ? fenced[1] : text;
  let fallback: string | null = null;
  for (let i = 0; i < source.length; i++) {
    if (source[i] !== "{" && source[i] !== "[") continue;
    const slice = balancedJson(source, i);
    if (!slice) continue;
    try {
      const value: unknown = JSON.parse(slice);
      if (Array.isArray(value) || (isRecord(value) && Array.isArray(value.ops))) return slice;
      fallback ??= slice;
    } catch {
      /* 这段括号配平了，但不是 JSON */
    }
  }
  return fallback;
}

function balancedJson(source: string, start: number): string | null {
  const open = source[start];
  if (open !== "{" && open !== "[") return null;
  const close = open === "{" ? "}" : "]";
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < source.length; i++) {
    const c = source[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === open) depth++;
    else if (c === close) {
      depth--;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  return null;
}

function applyOps(note: string, ops: Op[]): StructureResult {
  const pieces = parsePieces(note);
  if (!ops.length) return { ok: true, markdown: joinPieces(pieces) };
  const used = new Set<string>();
  const reps: { from: number; to: number; next: Piece[] }[] = [];
  for (const op of ops) {
    const rep = planOp(pieces, op, used);
    if (!rep.ok) return rep;
    reps.push(rep.rep);
  }
  reps.sort((a, b) => a.from - b.from);
  for (let i = 1; i < reps.length; i++) {
    if (reps[i].from <= reps[i - 1].to) return unusable("这些操作改到了同一段");
  }
  let out = pieces;
  for (let i = reps.length - 1; i >= 0; i--) {
    const rep = reps[i];
    out = [...out.slice(0, rep.from), ...rep.next, ...out.slice(rep.to + 1)];
  }
  return { ok: true, markdown: joinPieces(out) };
}

function planOp(pieces: Piece[], op: Op, used: Set<string>): { ok: true; rep: { from: number; to: number; next: Piece[] } } | Fail {
  if (op.kind === "level") {
    const found = claimOne(pieces, op.id, used);
    if (!found.ok) return found;
    if (found.block.kind !== "h") return unusable(`${op.id} 不是标题`);
    const m = /^( {0,3})#{1,6}/.exec(found.block.raw);
    if (!m) return unusable(`${op.id} 不是标题`);
    const raw = `${m[1]}${"#".repeat(op.level)}${found.block.raw.slice(m[0].length)}`;
    return { ok: true, rep: { from: found.index, to: found.index, next: [blockPiece(raw, "h", op.level)] } };
  }
  if (op.kind === "heading") {
    const found = claimOne(pieces, op.id, used);
    if (!found.ok) return found;
    const reason = requireParagraph(found.block);
    if (reason) return unusable(reason);
    if (!found.block.raw.startsWith(op.title)) return unusable("title 不是这段原文的开头");
    if (!cutIsSafe(found.block.raw, [op.title.length])) return unusable("分段位置落在链接或代码里");
    const rest = found.block.raw.slice(op.title.length).replace(/^(?:\r?\n)+/, "");
    const heading = blockPiece(`${"#".repeat(op.level)} ${op.title}`, "h", op.level);
    if (!rest.trim()) return { ok: true, rep: { from: found.index, to: found.index, next: [heading] } };
    return { ok: true, rep: { from: found.index, to: found.index, next: [heading, { raw: "\n\n", block: null }, blockPiece(rest, "p", 0)] } };
  }
  if (op.kind === "split") {
    const found = claimOne(pieces, op.id, used);
    if (!found.ok) return found;
    const reason = requireParagraph(found.block);
    if (reason) return unusable(reason);
    const at = found.block.raw.indexOf(op.after);
    if (at < 0) return unusable("after 在这段原文里找不到");
    const cut = at + op.after.length;
    if (cut <= 0 || cut >= found.block.raw.length) return unusable("分段后有一边是空的");
    if (!cutIsSafe(found.block.raw, [cut])) return unusable("分段位置落在链接或代码里");
    const left = found.block.raw.slice(0, cut);
    const right = found.block.raw.slice(cut).replace(/^(?:\r?\n)+/, "");
    if (!left.trim() || !right.trim()) return unusable("分段后有一边是空的");
    return {
      ok: true,
      rep: { from: found.index, to: found.index, next: [blockPiece(left, "p", 0), { raw: "\n\n", block: null }, blockPiece(right, "p", 0)] },
    };
  }
  if (op.kind === "merge" || op.kind === "list") {
    const span = claimSpan(pieces, op.ids, used);
    if (!span.ok) return span;
    for (const block of span.blocks) {
      const reason = requireParagraph(block);
      if (reason) return unusable(reason);
    }
    if (op.kind === "merge") {
      return { ok: true, rep: { from: span.from, to: span.to, next: [blockPiece(span.blocks.map((b) => b.raw).join("\n"), "p", 0)] } };
    }
    const items = span.blocks.map((b) => toItem(b.raw));
    if (items.some((item) => !item)) return unusable("列表项是空的");
    return { ok: true, rep: { from: span.from, to: span.to, next: [blockPiece(items.join("\n"), "list", 0)] } };
  }
  const found = claimOne(pieces, op.id, used);
  if (!found.ok) return found;
  const reason = requireParagraph(found.block);
  if (reason) return unusable(reason);
  if (op.parts.join("") !== found.block.raw) return unusable("parts 拼起来和原文不一致");
  const cuts: number[] = [];
  let acc = 0;
  for (let i = 0; i < op.parts.length - 1; i++) {
    acc += op.parts[i].length;
    cuts.push(acc);
  }
  if (!cutIsSafe(found.block.raw, cuts)) return unusable("分段位置落在链接或代码里");
  const items = op.parts.map(toItem);
  if (items.some((item) => !item)) return unusable("列表项是空的");
  return { ok: true, rep: { from: found.index, to: found.index, next: [blockPiece(items.join("\n"), "list", 0)] } };
}

function blockPiece(raw: string, kind: Block["kind"], level: number): Piece {
  return { raw, block: { id: "", kind, level, label: "", raw } };
}

function claimOne(pieces: Piece[], id: string, used: Set<string>): { ok: true; index: number; block: Block } | Fail {
  if (used.has(id)) return unusable(`同一块被多次修改（${id}）`);
  const index = pieces.findIndex((p) => p.block?.id === id);
  const block = index >= 0 ? pieces[index].block : null;
  if (!block) return unusable(`找不到 ${id}`);
  used.add(id);
  return { ok: true, index, block };
}

function claimSpan(
  pieces: Piece[],
  ids: string[],
  used: Set<string>,
): { ok: true; from: number; to: number; blocks: Block[] } | Fail {
  if (new Set(ids).size !== ids.length) return unusable("有重复的块");
  for (const id of ids) {
    if (used.has(id)) return unusable(`同一块被多次修改（${id}）`);
  }
  const indexes = ids.map((id) => pieces.findIndex((p) => p.block?.id === id));
  if (indexes.some((index) => index < 0)) return unusable(`找不到 ${ids[indexes.findIndex((index) => index < 0)]}`);
  for (let i = 1; i < indexes.length; i++) {
    if (indexes[i] <= indexes[i - 1]) return unusable("块的顺序和原文不一致");
  }
  const from = indexes[0];
  const to = indexes[indexes.length - 1];
  const blocks: Block[] = [];
  for (let i = from; i <= to; i++) {
    const block = pieces[i].block;
    if (block) blocks.push(block);
  }
  if (blocks.length !== ids.length || blocks.some((block, i) => block.id !== ids[i])) {
    return unusable("这些块不相邻，中间还有别的内容");
  }
  ids.forEach((id) => used.add(id));
  return { ok: true, from, to, blocks };
}

function requireParagraph(block: Block): string | null {
  if (block.kind === "p") return null;
  if (block.kind === "h") return `${block.id} 不是段落（标题）`;
  if (block.kind === "list") return `${block.id} 不能改（列表）`;
  if (block.kind === "quote") return `${block.id} 不能改（引用）`;
  return `${block.id} 不能改（${block.label}）`;
}

function toItem(text: string): string | null {
  const body = text.replace(/^(?:\r?\n)+/, "").replace(/(?:\r?\n)+$/, "");
  if (!body.trim()) return null;
  return body.split("\n").map((line, i) => (i === 0 ? `- ${line}` : `  ${line}`)).join("\n");
}

const PROTECTED_SPAN = /!\[[^\]\n]*\]\([^)\n]*\)|\[[^\]\n]*\]\([^)\n]*\)|\[\[[^\]\n]+\]\]|`[^`\n]+`/g;

function cutIsSafe(text: string, cuts: number[]): boolean {
  const ranges: [number, number][] = [];
  for (const m of text.matchAll(PROTECTED_SPAN)) {
    if (m.index !== undefined) ranges.push([m.index, m.index + m[0].length]);
  }
  return cuts.every((cut) => cut <= 0 || cut >= text.length || ranges.every(([start, end]) => cut <= start || cut >= end));
}
