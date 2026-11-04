import type MarkdownIt from "markdown-it";
import type { StateCore, Token } from "markdown-it";

/**
 * CommonMark 把汉字既不当空白、也不当标点，`*` 的开合会配错：
 * - `是**「定义」**`：开 `**` 紧挨汉字、后面是标点，星号留在正文里。
 * - `（注）**的`：闭 `**` 前面是标点、后面是汉字，不能当右侧定界符，于是和后面的 `**` 配成一段过长的粗体。
 * 下划线 `_` 保持 CommonMark，避免改动公式里的 `\_`。
 */

const CJK = /\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}|\p{Script=Hangul}/u;
const PUNCT = /[\p{P}\p{S}]/u;

export function isCjkChar(ch: string): boolean {
  return CJK.test(ch);
}

function isPunctChar(ch: string): boolean {
  return PUNCT.test(ch);
}

function isWsChar(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f";
}

function charBefore(s: string, index: number): string {
  if (index <= 0) return " ";
  const prev = index - 1;
  if (prev > 0 && s.charCodeAt(prev) >= 0xdc00 && s.charCodeAt(prev) <= 0xdfff) {
    return String.fromCodePoint(s.codePointAt(prev - 1) ?? s.charCodeAt(prev));
  }
  return s[prev] ?? " ";
}

function charAfter(s: string, index: number): string {
  if (index >= s.length) return " ";
  return String.fromCodePoint(s.codePointAt(index) ?? 32);
}

/** `*` 两侧有汉字、且都不是空白时，开合都允许。其余情况沿用 CommonMark。 */
export function starFlanking(prev: string, next: string): { open: boolean; close: boolean } {
  const prevWs = isWsChar(prev);
  const nextWs = isWsChar(next);
  if (!prevWs && !nextWs && (isCjkChar(prev) || isCjkChar(next))) return { open: true, close: true };
  const prevPunct = isPunctChar(prev);
  const nextPunct = isPunctChar(next);
  return {
    open: !nextWs && (!nextPunct || prevWs || prevPunct),
    close: !prevWs && (!prevPunct || nextWs || nextPunct),
  };
}

export interface CjkPiece {
  type: "text" | "strong";
  value: string;
}

const PAIR = /\*\*(\p{P}[^*\n]*)\*\*/gu;
const WORD = /^[\p{L}\p{N}]$/u;

function unescapedInSource(source: string, literal: string): boolean {
  let from = 0;
  while (from < source.length) {
    const at = source.indexOf(literal, from);
    if (at < 0) return false;
    let slashes = 0;
    for (let j = at - 1; j >= 0 && source[j] === "\\"; j--) slashes++;
    if (slashes % 2 === 0) return true;
    from = at + 1;
  }
  return false;
}

/** 把落在文字里的 `字**「粗体」**` 拆成文本和粗体。没有可补的配对时返回 null。source 用来跳过 `\*\*` 转义。 */
export function splitCjkStrong(value: string, source: string | null = null): CjkPiece[] | null {
  const out: CjkPiece[] = [];
  let last = 0;
  let changed = false;
  for (const m of value.matchAll(PAIR)) {
    const i = m.index ?? 0;
    const before = i > 0 ? value.charAt(i - 1) : "";
    if (!WORD.test(before)) continue;
    const literal = m[0];
    if (source != null && !unescapedInSource(source, literal)) continue;
    if (i > last) out.push({ type: "text", value: value.slice(last, i) });
    out.push({ type: "strong", value: m[1] });
    last = i + literal.length;
    changed = true;
  }
  if (!changed) return null;
  if (last < value.length) out.push({ type: "text", value: value.slice(last) });
  return out;
}

interface StarMarker {
  at: number;
  open: boolean;
  close: boolean;
  /** 配到的另一端在 markers 数组里的下标；没配上是 -1 */
  pair: number;
}

function findDoubleMarkers(slice: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < slice.length - 1; i++) {
    if (slice[i] !== "*") continue;
    let slashes = 0;
    for (let j = i - 1; j >= 0 && slice[j] === "\\"; j--) slashes++;
    if (slashes % 2 === 1) continue;
    let k = i;
    while (k < slice.length && slice[k] === "*") k++;
    if (k - i === 2) out.push(i);
    i = k - 1;
  }
  return out;
}

/**
 * 源码里按汉字规则把 `**` 配成粗体。
 * 正常的 CommonMark 粗体配出来和解析器一致；汉字贴着标点时，解析器会配错或留下星号，这里按开合都能成立来配。
 * 没有配上任何一对时返回 null。
 */
export function pairCjkStrong(slice: string): CjkPiece[] | null {
  const ats = findDoubleMarkers(slice);
  if (ats.length < 2) return null;
  const marks: StarMarker[] = ats.map((at) => {
    const flank = starFlanking(at === 0 ? " " : charBefore(slice, at), charAfter(slice, at + 2));
    return { at, open: flank.open, close: flank.close, pair: -1 };
  });
  let paired = false;
  for (let i = 0; i < marks.length; i++) {
    if (!marks[i].close) continue;
    for (let j = i - 1; j >= 0; j--) {
      if (marks[j].pair !== -1 || !marks[j].open) continue;
      marks[j].pair = i;
      marks[i].pair = j;
      marks[i].open = false;
      paired = true;
      break;
    }
  }
  if (!paired) return null;
  const out: CjkPiece[] = [];
  let cursor = 0;
  for (const mark of marks) {
    if (mark.pair <= marks.indexOf(mark)) continue;
    const closer = marks[mark.pair];
    if (mark.at > cursor) out.push({ type: "text", value: slice.slice(cursor, mark.at) });
    out.push({ type: "strong", value: slice.slice(mark.at + 2, closer.at) });
    cursor = closer.at + 2;
  }
  if (cursor < slice.length) out.push({ type: "text", value: slice.slice(cursor) });
  const pieces = out.filter((p) => p.value !== "");
  return pieces.length > 1 || pieces.some((p) => p.type === "strong") ? pieces : null;
}

/**
 * 源码里已经有多对 `**`、但被配成一段嵌套粗体时，按汉字规则拆开。
 * 正常的单对 `**` 返回 null。slice 含两端的 `**`。
 */
export function resplitCjkStrong(slice: string): CjkPiece[] | null {
  if (!slice.startsWith("**")) return null;
  if (findDoubleMarkers(slice).length < 4) return null;
  return pairCjkStrong(slice);
}

function expandInline(state: StateCore, children: Token[]): Token[] {
  const out: Token[] = [];
  for (const tok of children) {
    if (tok.type !== "text" || !tok.content.includes("**")) {
      out.push(tok);
      continue;
    }
    const parts = splitCjkStrong(tok.content, state.src);
    if (!parts) {
      out.push(tok);
      continue;
    }
    for (const part of parts) {
      if (part.type === "text") {
        out.push(Object.assign(new state.Token("text", "", 0), { content: part.value }));
        continue;
      }
      const open = new state.Token("strong_open", "strong", 1);
      open.markup = "**";
      const text = Object.assign(new state.Token("text", "", 0), { content: part.value });
      const close = new state.Token("strong_close", "strong", -1);
      close.markup = "**";
      out.push(open, text, close);
    }
  }
  return out;
}

interface DelimScan {
  can_open: boolean;
  can_close: boolean;
  length: number;
}

interface InlineState {
  src: string;
  scanDelims(start: number, canSplitWord: boolean): DelimScan;
}

/** 汉字贴着 `*` 时让开合都能成立。只改这一处，`_` 仍走原来的 scanDelims。 */
function patchStarFlanking(md: MarkdownIt): void {
  const inline = md.inline as unknown as { State: new (...args: unknown[]) => InlineState };
  const Base = inline.State;
  class CjkState extends Base {
    override scanDelims(start: number, canSplitWord: boolean): DelimScan {
      const scanned = super.scanDelims(start, canSplitWord);
      if (!canSplitWord || this.src.charCodeAt(start) !== 42) return scanned;
      const prev = charBefore(this.src, start);
      const next = charAfter(this.src, start + scanned.length);
      if (isWsChar(prev) || isWsChar(next) || (!isCjkChar(prev) && !isCjkChar(next))) return scanned;
      return { can_open: true, can_close: true, length: scanned.length };
    }
  }
  inline.State = CjkState;
}

/** 先修正 `*` 的开合，再补上仍留在文字里的 `字**「粗体」**`。规则要插在会拆开文字节点的规则前面。 */
export function enableCjkStrong(md: MarkdownIt): void {
  patchStarFlanking(md);
  md.core.ruler.after("text_join", "cjk_strong", (state) => {
    for (const token of state.tokens) {
      if (token.type !== "inline" || !token.children) continue;
      token.children = expandInline(state, token.children);
    }
  });
}
