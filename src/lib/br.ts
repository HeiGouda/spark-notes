import type MarkdownIt from "markdown-it";
import type { Token } from "markdown-it";

/** 只认换行标签。其它 HTML 仍按文字显示，不执行。 */
const BR = /<br\s*\/?\s*>/gi;

export function hasLiteralBr(value: string): boolean {
  BR.lastIndex = 0;
  return BR.test(value);
}

export function isBrHtml(value: string): boolean {
  return /^<br\s*\/?\s*>$/i.test(value.trim());
}

/** 把文字里的 `<br>` 拆成文本和换行。没有标签时返回 null。 */
export function splitLiteralBr(value: string): Array<{ type: "text"; value: string } | { type: "br" }> | null {
  BR.lastIndex = 0;
  if (!BR.test(value)) return null;
  BR.lastIndex = 0;
  const out: Array<{ type: "text"; value: string } | { type: "br" }> = [];
  let last = 0;
  for (const match of value.matchAll(BR)) {
    const at = match.index ?? 0;
    if (at > last) out.push({ type: "text", value: value.slice(last, at) });
    out.push({ type: "br" });
    last = at + match[0].length;
  }
  if (last < value.length) out.push({ type: "text", value: value.slice(last) });
  return out;
}

function expand(children: Token[], TokenCtor: typeof Token): Token[] {
  const out: Token[] = [];
  for (const tok of children) {
    if (tok.type !== "text" || !tok.content || !hasLiteralBr(tok.content)) {
      out.push(tok);
      continue;
    }
    const parts = splitLiteralBr(tok.content);
    if (!parts) {
      out.push(tok);
      continue;
    }
    for (const part of parts) {
      if (part.type === "text") {
        out.push(Object.assign(new TokenCtor("text", "", 0), { content: part.value }));
        continue;
      }
      out.push(new TokenCtor("hardbreak", "br", 0));
    }
  }
  return out;
}

/** 挂到 markdown-it：正文里的 `<br>` 变成换行，代码里的不动。 */
export function enableLiteralBr(md: MarkdownIt): void {
  md.core.ruler.after("text_join", "literal_br", (state) => {
    for (const token of state.tokens) {
      if (token.type !== "inline" || !token.children) continue;
      token.children = expand(token.children, state.Token);
    }
  });
}
