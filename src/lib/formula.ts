import type MarkdownIt from "markdown-it";
import type { StateInline, Token } from "markdown-it";
import katex from "katex";

/**
 * 正文公式。桌面用 remark-math 在 CommonMark 强调之前切开 `$` / `$$`，
 * 这里给手机阅读的 markdown-it 做同样的事，再用 KaTeX 排版。
 * 代码块和行内代码走更早的规则，里面的 `$` 不会进这里。
 */

const KATEX = {
  throwOnError: true,
  output: "html" as const,
  strict: "ignore" as const,
  trust: false,
};

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function renderFormulaInto(el: HTMLElement, value: string, display: boolean): void {
  // renderToString 不依赖页面的 compatMode。katex.render 在没有 doctype 时会直接抛掉。
  el.innerHTML = formulaHtml(value, display);
}

export function formulaHtml(value: string, display: boolean): string {
  try {
    return katex.renderToString(value, { ...KATEX, displayMode: display });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return `<span class="math-error">${escapeHtml(msg)}</span>`;
  }
}

interface BlockState {
  src: string;
  bMarks: number[];
  eMarks: number[];
  tShift: number[];
  sCount: number[];
  blkIndent: number;
  line: number;
  push(type: string, tag: string, nesting: number): Token;
}

function trimmedLine(state: BlockState, line: number): string {
  let from = state.bMarks[line] + state.tShift[line];
  let to = state.eMarks[line];
  while (to > from && (state.src.charCodeAt(to - 1) === 32 || state.src.charCodeAt(to - 1) === 9)) to--;
  return state.src.slice(from, to);
}

/** 独立成行的 `$$...$$`，或单独成行的 `$$` 围栏。能打断段落，所以列表里的公式行也会拆出来。 */
function mathBlock(state: BlockState, startLine: number, endLine: number, silent: boolean): boolean {
  if (state.sCount[startLine] - state.blkIndent >= 4) return false;
  const line = trimmedLine(state, startLine);
  if (!line.startsWith("$$")) return false;

  if (line.length >= 5 && line.endsWith("$$") && !line.slice(2, -2).includes("$$")) {
    if (silent) return true;
    const token = state.push("math_block", "div", 0);
    token.content = line.slice(2, -2);
    token.markup = "$$";
    token.block = true;
    token.map = [startLine, startLine + 1];
    state.line = startLine + 1;
    return true;
  }

  if (line !== "$$") return false;
  const content: string[] = [];
  let next = startLine;
  for (;;) {
    next++;
    if (next >= endLine) return false;
    if (trimmedLine(state, next) === "$$") break;
    const from = Math.min(state.bMarks[next] + state.blkIndent, state.eMarks[next]);
    content.push(state.src.slice(from, state.eMarks[next]).replace(/[ \t]+$/, ""));
  }
  if (silent) return true;
  const token = state.push("math_block", "div", 0);
  token.content = content.join("\n");
  token.markup = "$$";
  token.block = true;
  token.map = [startLine, next + 1];
  state.line = next + 1;
  return true;
}

function closingDollars(src: string, i: number): number {
  let slashes = 0;
  for (let j = i - 1; j >= 0 && src.charCodeAt(j) === 0x5c; j--) slashes++;
  if (slashes % 2 === 1) return 0;
  let n = 0;
  while (src.charCodeAt(i + n) === 0x24) n++;
  return n;
}

/** 行内 `$...$`；同一行上的 `$$...$$` 当成独立公式（块级规则没吃掉的）。 */
function mathInline(state: StateInline, silent: boolean): boolean {
  const { src, pos } = state;
  if (src.charCodeAt(pos) !== 0x24) return false;
  if (pos > 0 && src.charCodeAt(pos - 1) === 0x24) return false;
  let size = 0;
  while (src.charCodeAt(pos + size) === 0x24) size++;
  if (!size) return false;

  let i = pos + size;
  while (i < src.length) {
    if (src.charCodeAt(i) === 0x0a) return false;
    if (src.charCodeAt(i) === 0x24) {
      const close = closingDollars(src, i);
      if (close === size) {
        const content = src.slice(pos + size, i);
        if (!content) return false;
        if (!silent) {
          const display = size >= 2;
          const token = state.push(display ? "math_display" : "math_inline", display ? "div" : "span", 0);
          token.content = content;
          token.markup = "$".repeat(size);
        }
        state.pos = i + close;
        return true;
      }
      if (close > 0) {
        i += close;
        continue;
      }
    }
    i++;
  }
  return false;
}

export function enableFormula(md: MarkdownIt): void {
  md.block.ruler.before("fence", "math_block", mathBlock, {
    alt: ["paragraph", "reference", "blockquote", "list"],
  });
  md.inline.ruler.before("emphasis", "math", mathInline);
  md.renderer.rules.math_inline = (tokens, idx) => `<span class="math-inline">${formulaHtml(tokens[idx].content, false)}</span>`;
  md.renderer.rules.math_display = (tokens, idx) => `<span class="math-display">${formulaHtml(tokens[idx].content, true)}</span>`;
  md.renderer.rules.math_block = (tokens, idx) => `<div class="math-block">${formulaHtml(tokens[idx].content, true)}</div>\n`;
}
