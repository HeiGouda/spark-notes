/**
 * 规则引擎：只实现书源真正用到的子集。
 *
 *   CSS     class.list@li@tag.a@text / @html / @href / @src / @attr:data-id / @data-original
 *   索引    tag.li@0 / tag.li.-1 / tag.li!0 / tag.li.0:5 / children
 *   文本    text.下一页@href（按元素自己的文本，不是整页）
 *   组合    a||b 取第一个有结果的，单独的整页 html/body 不会挡住后面的列表；a&&b 把结果接起来
 *   XPath   @XPath://div[@id="list"]/a
 *   JSON    $.data.list  /  $[0].name  /  JSON 页上的 name、data.list
 *   正则    :<p>([^<]+)
 *   替换    rule##正则##替换；只写 rule##正则 时删掉匹配。`##正则##替换` 从当前节点的 HTML 上取
 *
 * `{{book.xxx}}` / `{{chapter.xxx}}` / `{{baseUrl}}` 会先换成已有字段。
 * `@js:`、`<js>` 只跑字符串加工（拼接、replace、match 等）和同一次解析里的 java.put/get。
 * 需要发网络、读文件、跑任意循环或函数时，抛出说明原因的 `UnsupportedRuleError`。
 * `||` 里如果有一支失败、另一支是普通规则，用得上的那支仍然生效。
 */

import { RuleJsError, runRuleJs, type JsEnv } from "./ruleJs";

export class UnsupportedRuleError extends Error {
  constructor(readonly rule: string, message = "这条书源用了 JS 规则，当前版本还不支持") {
    super(message);
    this.name = "UnsupportedRuleError";
  }
}

export type SelKind = "el" | "json" | "text";

export interface Sel {
  kind: SelKind;
  el?: Element;
  value?: unknown;
  text?: string;
}

/** 规则里能读到的书和章节。字段都是已经拿到的字符串，没有的就是空。 */
export interface RuleScope {
  baseUrl?: string;
  key?: string;
  page?: string;
  book?: Record<string, string>;
  chapter?: Record<string, string>;
  source?: Record<string, string>;
  /** java.put / java.get，同一次目录或正文解析里共用 */
  vars?: Map<string, string>;
  /** {{规则}} 里取出的链接先保持相对路径，避免和外面的站点再拼一次 */
  rawUrls?: boolean;
}

export interface Ctx {
  /** 解析后的 HTML；JSON 源可以没有 */
  doc?: Document | null;
  /** 原始文本，正则规则和 JSON 规则都用它 */
  text?: string;
  /** 相对链接的基准地址 */
  baseUrl: string;
  /** 当前 JSON 节点（列表里的一条，或整页 JSON） */
  value?: unknown;
  scope?: RuleScope;
}

interface Replace {
  re: RegExp;
  to: string;
}

interface IndexRange {
  start: number;
  end: number;
  exclude: boolean;
  /** 三个及以上下标时按列举排除或选取，例如 `tag.dd!0:1:2` */
  picks?: number[];
}

interface Step {
  /** 标准 CSS；`children` 表示直接子元素 */
  css: string;
  /** `text.关键字`：元素自己的文本里要包含它 */
  text?: string;
  index?: IndexRange;
}

const OUTPUTS = new Set(["text", "html", "href", "src", "ownText", "textNodes"]);
/** 最后一段是这些词时读属性，不当成标签名。`option@value`、`meta@content` 都靠它 */
const ATTR_NAMES = new Set(["content", "value", "alt"]);

/**
 * `||` / `&&` 只在 `##` 替换段、引号、`{{ }}` 和 `<js>` 外面切开。
 * `@js:` 后面的 `||` 仍然是另一条规则，这样脚本失败时还能走普通规则。
 */
function splitTop(raw: string, sep: "||" | "&&"): string[] | null {
  const parts: string[] = [];
  let hash = 0;
  let curly = 0;
  let quote = "";
  let js = false;
  let start = 0;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (js) {
      if (raw.startsWith("</js>", i)) {
        js = false;
        i += 4;
      }
      continue;
    }
    if (quote) {
      if (ch === "\\") {
        i += 1;
        continue;
      }
      if (ch === quote) quote = "";
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (raw.startsWith("<js>", i)) {
      js = true;
      i += 3;
      continue;
    }
    if (ch === "{" && raw[i + 1] === "{") {
      curly += 1;
      i += 1;
      continue;
    }
    if (ch === "}" && raw[i + 1] === "}" && curly > 0) {
      curly -= 1;
      i += 1;
      continue;
    }
    if (ch === "#" && raw[i + 1] === "#") {
      hash += 1;
      i += 1;
      continue;
    }
    if (curly === 0 && hash % 2 === 0 && raw.startsWith(sep, i)) {
      parts.push(raw.slice(start, i));
      i += sep.length - 1;
      start = i + 1;
    }
  }
  if (!parts.length) return null;
  const out = parts
    .concat(raw.slice(start))
    .map((s) => s.trim())
    .filter(Boolean);
  return out.length ? out : null;
}

/**
 * `##` 替换。列表选择默认只认三段式，避免 `书名##广告` 把节点拆成纯文本。
 * 读字段时 `pair` 为真：两段 `$.name##<.*?>` 表示删掉标签。
 */
function splitReplace(raw: string, pair = false): { body: string; replace: Replace | null } {
  const parts = raw.split("##");
  if (parts.length < 2 || (!pair && parts.length < 3)) return { body: raw, replace: null };
  const pattern = parts[1] ?? "";
  if (!pattern) return { body: raw, replace: null };
  let to = parts.length === 2 ? "" : parts.slice(2).join("##");
  // 规则以 ### 收尾时，最后的 # 是结束符，不属于替换内容
  if (raw.endsWith("###") && to.endsWith("#")) to = to.slice(0, -1);
  try {
    return { body: parts[0] ?? "", replace: { re: new RegExp(pattern, "g"), to } };
  } catch {
    return { body: parts[0] || raw, replace: null };
  }
}

function pickKind(expr: string): { kind: "css" | "xpath" | "json" | "regex"; expr: string } {
  const e = expr.trim();
  if (e.startsWith("@js:") || e.startsWith("<js>") || e.includes("{{")) {
    throw new UnsupportedRuleError(expr, "这条规则里的脚本没能执行");
  }
  if (e.startsWith("@get:")) throw new UnsupportedRuleError(expr, "这条规则用了 @get:，当前版本还不支持");
  if (e.startsWith("@XPath:")) return { kind: "xpath", expr: e.slice(7).trim() };
  if (e.startsWith("@Json:")) return { kind: "json", expr: e.slice(6).trim() };
  if (e.startsWith("@CSS:")) return { kind: "css", expr: e.slice(5).trim() };
  if (e.startsWith("@@")) return { kind: "css", expr: e.slice(2).trim() };
  if (e.startsWith("$.") || e.startsWith("$[")) return { kind: "json", expr: e };
  if (e.startsWith("/")) return { kind: "xpath", expr: e };
  if (e.startsWith(":")) return { kind: "regex", expr: e.slice(1) };
  return { kind: "css", expr: e };
}

function looksLikeCss(expr: string): boolean {
  return /[@#>\s[\]]/.test(expr) || /^(class|id|tag|text)\./i.test(expr) || expr.startsWith(".");
}

/** 整页是 JSON 对象/数组时才认；普通 HTML 不会被误判 */
export function tryParseJson(text: string | undefined): unknown {
  if (!text) return undefined;
  const trimmed = text.trim().replace(/^\uFEFF/, "");
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return undefined;
  try {
    const value = JSON.parse(trimmed) as unknown;
    if (value && typeof value === "object") return value;
  } catch {
    return undefined;
  }
  return undefined;
}

function jsonPath(expr: string): string {
  return expr.startsWith("$") ? expr : `$.${expr}`;
}

/** JSON 页上 `name`、`data.list` 这种不带 `$.` 的字段，按 JSON 路径读 */
function resolveKind(expr: string, ctx: Ctx): { kind: "css" | "xpath" | "json" | "regex"; expr: string } {
  const picked = pickKind(expr);
  if (picked.kind !== "css" || looksLikeCss(picked.expr)) return picked;
  const inJson =
    (ctx.value !== undefined && ctx.value !== null && typeof ctx.value === "object") ||
    tryParseJson(ctx.text) !== undefined;
  if (!inJson) return picked;
  return { kind: "json", expr: jsonPath(picked.expr) };
}

function isAttrToken(token: string): boolean {
  return OUTPUTS.has(token) || ATTR_NAMES.has(token) || token.startsWith("attr:") || /^data-[\w:-]+$/i.test(token);
}

/** CSS 规则拆成「逐级选择器 + 输出方式」。`img@data-original` 的最后一段是属性，不是标签。 */
function parseCss(expr: string): { steps: string[]; output: string } {
  const tokens = expr
    .split("@")
    .map((s) => s.trim())
    .filter(Boolean);
  if (!tokens.length) return { steps: [], output: "text" };
  let output = "text";
  const last = tokens[tokens.length - 1];
  if (isAttrToken(last)) {
    output = OUTPUTS.has(last) || last.startsWith("attr:") ? last : `attr:${last}`;
    tokens.pop();
  }
  return { steps: tokens, output };
}

function indexFrom(mark: string, spec: string): IndexRange | null {
  const nums = spec.split(":").map((part) => Number(part));
  if (!nums.length || nums.some((n) => !Number.isInteger(n))) return null;
  const exclude = mark === "!";
  if (nums.length >= 3) return { start: nums[0], end: nums[nums.length - 1], exclude, picks: nums };
  if (nums.length === 2) return { start: nums[0], end: nums[1], exclude };
  return { start: nums[0], end: nums[0], exclude };
}

/** `tag.li.0`、`tag.li!0:2`、`tag.dd!0:1:2`、`@-1` 都是索引，不能交给 querySelector（`0` 会直接抛 SyntaxError） */
function parseStep(raw: string): Step {
  const s = raw.trim();
  if (/^-?\d+$/.test(s)) {
    const n = Number(s);
    return { css: "", index: { start: n, end: n, exclude: false } };
  }
  const range = /^(-?\d+):(-?\d+)$/.exec(s);
  if (range) return { css: "", index: { start: Number(range[1]), end: Number(range[2]), exclude: false } };

  let body = s;
  let index: IndexRange | undefined;
  const suff = /^(.*?)([!.])(-?\d+(?::-?\d+)*)$/.exec(s);
  if (suff) {
    const parsed = indexFrom(suff[2], suff[3]);
    if (parsed) {
      body = suff[1];
      index = parsed;
      if (!body) return { css: "", index };
    }
  }

  const text = /^text\.(.+)$/i.exec(body);
  if (text) return { css: "", text: text[1], index };
  const prefixed = /^(class|id|tag)\.(.+)$/i.exec(body);
  if (!prefixed) return { css: body, index };
  const kind = prefixed[1].toLowerCase();
  const css = kind === "class" ? `.${prefixed[2]}` : kind === "id" ? `#${prefixed[2]}` : prefixed[2];
  return { css, index };
}

function applyIndex(list: Element[], index: IndexRange): Element[] {
  const n = list.length;
  const norm = (i: number) => (i < 0 ? n + i : i);
  if (index.picks?.length) {
    const picked = new Set(index.picks.map(norm));
    if (index.exclude) return list.filter((_, i) => !picked.has(i));
    const out: Element[] = [];
    for (const item of index.picks) {
      const at = norm(item);
      if (at >= 0 && at < n && list[at]) out.push(list[at]);
    }
    return out;
  }
  const start = norm(index.start);
  const end = norm(index.end);
  const lo = Math.min(start, end);
  const hi = Math.max(start, end);
  if (index.exclude) return list.filter((_, i) => i < lo || i > hi);
  if (index.start === index.end) return start >= 0 && start < n ? [list[start]] : [];
  if (lo >= n || hi < 0) return [];
  return list.slice(Math.max(0, lo), Math.min(n, hi + 1));
}

function uniqueElements(list: Element[]): Element[] {
  const seen = new Set<Element>();
  const out: Element[] = [];
  for (const el of list) {
    if (seen.has(el)) continue;
    seen.add(el);
    out.push(el);
  }
  return out;
}

function ownText(el: Element): string {
  return Array.from(el.childNodes)
    .filter((n) => n.nodeType === Node.TEXT_NODE)
    .map((n) => n.textContent ?? "")
    .join("");
}

/** `<a><span>下一页</span></a>` 文本在 span 上，链接在 a 上。只往上走「只有一个子元素」的包装。 */
function liftToLink(el: Element): Element {
  let cur = el;
  for (let i = 0; i < 3; i++) {
    if (cur.hasAttribute("href") || cur.hasAttribute("src")) return cur;
    const parent = cur.parentElement;
    if (!parent || parent.tagName === "BODY" || parent.tagName === "HTML") break;
    if (parent.children.length !== 1) break;
    cur = parent;
  }
  return cur.hasAttribute("href") || cur.hasAttribute("src") ? cur : el;
}

function queryStep(root: Element, step: Step): Element[] {
  let found: Element[] = [];
  if (step.text) {
    const keyword = step.text;
    const scope = [root, ...Array.from(root.querySelectorAll("*"))];
    found = scope.filter((el) => ownText(el).includes(keyword)).map(liftToLink);
  } else if (step.css === "children") {
    found = Array.from(root.children);
  } else if (step.css) {
    try {
      if (root.matches(step.css)) found.push(root);
      found.push(...Array.from(root.querySelectorAll(step.css)));
    } catch {
      return [];
    }
  } else {
    return [];
  }
  found = uniqueElements(found);
  return step.index ? applyIndex(found, step.index) : found;
}

function collect(roots: Element[], steps: string[]): Element[] {
  let current = roots;
  for (const raw of steps) {
    const step = parseStep(raw);
    if (!step.css && !step.text && step.index) current = applyIndex(current, step.index);
    else {
      const next: Element[] = [];
      for (const root of current) next.push(...queryStep(root, step));
      current = uniqueElements(next);
    }
    if (!current.length) break;
  }
  return current;
}

function jsonTokens(expr: string): (string | number | "*")[] {
  const body = expr.replace(/^\$/, "");
  const out: (string | number | "*")[] = [];
  const re = /\[(\d+|\*)\]|\.?([^.[\]]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body))) {
    if (m[1] !== undefined) out.push(m[1] === "*" ? "*" : Number(m[1]));
    else if (m[2]) out.push(m[2]);
  }
  return out;
}

function deepFind(root: unknown, key: string): unknown {
  const stack: unknown[] = [root];
  const seen = new Set<unknown>();
  while (stack.length) {
    const cur = stack.pop();
    if (!cur || typeof cur !== "object") continue;
    if (seen.has(cur)) continue;
    seen.add(cur);
    if (Array.isArray(cur)) {
      for (let i = cur.length - 1; i >= 0; i--) stack.push(cur[i]);
      continue;
    }
    const rec = cur as Record<string, unknown>;
    if (Object.prototype.hasOwnProperty.call(rec, key)) return rec[key];
    for (const value of Object.values(rec)) stack.push(value);
  }
  return undefined;
}

function walkJson(root: unknown, expr: string): unknown[] {
  const deep = /^(?:\$)?\.\.([A-Za-z_][\w]*)$/.exec(expr.trim());
  if (deep) {
    const found = deepFind(root, deep[1]);
    return found === undefined ? [] : [found];
  }
  let current: unknown[] = [root];
  for (const token of jsonTokens(expr)) {
    const next: unknown[] = [];
    for (const value of current) {
      if (token === "*") {
        if (Array.isArray(value)) next.push(...value);
        else if (value && typeof value === "object") next.push(...Object.values(value as Record<string, unknown>));
        continue;
      }
      if (typeof token === "number") {
        if (Array.isArray(value) && token < value.length) next.push(value[token]);
        continue;
      }
      if (value && typeof value === "object" && !Array.isArray(value)) {
        const rec = value as Record<string, unknown>;
        if (token in rec) next.push(rec[token]);
      }
    }
    current = next;
    if (!current.length) break;
  }
  return current;
}

function nodesFromXPath(context: Node, expr: string): Sel[] {
  const doc = context.nodeType === Node.DOCUMENT_NODE ? (context as Document) : context.ownerDocument;
  if (!doc) return [];
  const out: Sel[] = [];
  try {
    const res = doc.evaluate(expr, context, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
    for (let i = 0; i < res.snapshotLength; i++) {
      const node = res.snapshotItem(i);
      if (!node) continue;
      if (node.nodeType === Node.ELEMENT_NODE) out.push({ kind: "el", el: node as Element });
      else if (node.nodeType === Node.ATTRIBUTE_NODE || node.nodeType === Node.TEXT_NODE) {
        out.push({ kind: "text", text: node.textContent ?? "" });
      }
    }
  } catch {
    return [];
  }
  return out;
}

function applyReplace(out: Sel[], replace: Replace | null, baseUrl: string): Sel[] {
  if (!replace) return out;
  return out.map((sel) => {
    replace.re.lastIndex = 0;
    const text = stringOf(sel, baseUrl);
    return { kind: "text", text: text.replace(replace.re, replace.to) } as Sel;
  });
}

function scopeVars(scope?: RuleScope): Map<string, string> {
  if (!scope) return new Map();
  if (!scope.vars) scope.vars = new Map();
  return scope.vars;
}

function jsEnv(result: string, baseUrl: string, scope: RuleScope | undefined, readRule?: (rule: string) => string): JsEnv {
  return {
    result,
    baseUrl: scope?.baseUrl || baseUrl,
    key: scope?.key ?? "",
    page: scope?.page ?? "",
    book: scope?.book ?? {},
    chapter: scope?.chapter ?? {},
    source: scope?.source ?? {},
    vars: scopeVars(scope),
    readRule,
  };
}

function liftJs(e: unknown, rule: string): never {
  if (e instanceof UnsupportedRuleError) throw e;
  if (e instanceof RuleJsError) throw new UnsupportedRuleError(rule, e.message);
  throw e;
}

function splitJsTail(rule: string): { prefix: string; code: string } | null {
  const tagAt = rule.lastIndexOf("<js>");
  const tagEnd = rule.lastIndexOf("</js>");
  const at = rule.lastIndexOf("@js:");
  const tagOk = tagAt >= 0 && tagEnd > tagAt && rule.slice(tagEnd + 5).trim() === "";
  if (tagOk && tagAt >= at) return { prefix: rule.slice(0, tagAt).trim(), code: rule.slice(tagAt + 4, tagEnd) };
  if (at >= 0) return { prefix: rule.slice(0, at).trim(), code: rule.slice(at + 4) };
  return null;
}

function nestedRule(expr: string): string | null {
  if (expr.startsWith("@@")) return expr.slice(2).trim();
  if (expr.startsWith("@.")) return expr.slice(2).trim();
  if (expr.startsWith("@") && !/^@(js:|get:|XPath:|CSS:|Json:)/.test(expr)) return expr.slice(1).trim();
  if (/^(\$|\/|class\.|id\.|tag\.|text\.)/i.test(expr)) return expr;
  return null;
}

function rootSel(ctx: Ctx): Sel {
  if (ctx.value !== undefined) return { kind: "json", value: ctx.value };
  if (ctx.doc?.documentElement) return { kind: "el", el: ctx.doc.documentElement };
  return { kind: "text", text: ctx.text ?? "" };
}

let mustacheDepth = 0;

function expandMustache(raw: string, sel: Sel | null, baseUrl: string, scope?: RuleScope): string {
  if (!raw.includes("{{")) return raw;
  if (mustacheDepth > 8) throw new RuleJsError("这条规则里的 {{ }} 套得太深");
  mustacheDepth += 1;
  try {
    return raw.replace(/\{\{([\s\S]*?)\}\}/g, (_all, inner: string) => {
      const expr = String(inner).trim();
      if (!expr) return "";
      const nested = nestedRule(expr);
      if (nested != null) {
        if (!sel) return "";
        return read(nested, sel, baseUrl, { ...scope, rawUrls: true });
      }
      const env = jsEnv(sel ? stringOf(sel, baseUrl) : "", baseUrl, scope, (rule) => (sel ? read(rule, sel, baseUrl, scope) : ""));
      const value = runRuleJs(expr, env);
      return value == null ? "" : String(value);
    });
  } finally {
    mustacheDepth -= 1;
  }
}

function looksLikeSelector(expr: string): boolean {
  const e = expr.trim();
  if (!e) return false;
  if (/^https?:\/\//i.test(e) || e.startsWith("//")) return false;
  if (e.startsWith("@") || e.startsWith("$") || e.startsWith("/") || e.startsWith(":")) return true;
  if (/^(class|id|tag|text)\./i.test(e)) return true;
  return e.includes("@");
}

/** 整段就是地址或变量替换结果时，不再拿去当选择器 */
function asLiteral(original: string, expanded: string, scope?: RuleScope, pair = false): string | null {
  const { body, replace } = splitReplace(expanded, pair);
  const text = body.trim();
  const url = /^https?:\/\//i.test(text) || text.startsWith("//");
  const templated = original.includes("{{") && !looksLikeSelector(text);
  if (!url && !templated) return null;
  let value = text;
  if (replace) {
    replace.re.lastIndex = 0;
    value = value.replace(replace.re, replace.to);
  }
  value = value.replace(/@put:\{[^{}]*\}/g, "");
  value = value.replace(/@get:\{([^{}]+)\}/g, (_m, key: string) => scope?.vars?.get(key.trim()) ?? "");
  return value.trim();
}

function jsText(out: unknown): string {
  if (out == null) return "";
  if (typeof out === "string" || typeof out === "number" || typeof out === "boolean") return String(out);
  try {
    return JSON.stringify(out);
  } catch {
    return "";
  }
}

/** JS 交回来的 HTML 按链接拆开。整页只剩一个链接时不收成一条章节。 */
function nodesFromMarkup(raw: string): Sel[] | null {
  const html = raw.trim();
  if (!looksLikeMarkup(html)) return null;
  const body = parseHtml(html).body;
  if (!body) return [];
  const anchors = [...body.querySelectorAll("a[href]")];
  const documentLike = /<!doctype/i.test(html) || /<html[\s>]/i.test(html) || /<body[\s>]/i.test(html);
  if (documentLike && anchors.length <= 1) return [];
  if (anchors.length > 1) return anchors.map((el) => ({ kind: "el", el }));
  if (anchors.length === 1) return [{ kind: "el", el: anchors[0] }];
  return null;
}

function selsFromJs(out: unknown, nodes: Sel[], resultText: string): Sel[] | null {
  if (typeof out === "string") {
    if (nodes.length && out.trim() === resultText.trim()) return nodes;
    if (!out.trim()) return nodes.length ? nodes : [];
    const markup = nodesFromMarkup(out);
    if (markup) return markup;
    return [{ kind: "text", text: out }];
  }
  if (Array.isArray(out)) {
    const sels: Sel[] = [];
    for (const item of out) {
      if (typeof item === "string") {
        if (!item) continue;
        const markup = nodesFromMarkup(item);
        if (markup) sels.push(...markup);
        else sels.push({ kind: "text", text: item });
      } else if (item && typeof item === "object") sels.push({ kind: "json", value: item });
    }
    if (sels.length) return sels;
    return nodes.length ? nodes : [];
  }
  if (out && typeof out === "object") return [{ kind: "json", value: out }];
  if (nodes.length && (out == null || out === true)) return nodes;
  return null;
}

function selectWithJs(prefix: string, code: string, ctx: Ctx): Sel[] {
  let nodes: Sel[] = [];
  if (prefix) {
    try {
      nodes = select(prefix, ctx);
    } catch (e) {
      if (!(e instanceof UnsupportedRuleError)) liftJs(e, prefix);
    }
  }
  const htmlPrefix = /@html\s*$/i.test(prefix);
  const selected = htmlPrefix
    ? nodes.map((node) => (node.kind === "el" ? (node.el?.innerHTML ?? "") : stringOf(node, ctx.baseUrl))).join("\n")
    : nodes.map((node) => stringOf(node, ctx.baseUrl)).filter(Boolean).join("\n");
  const result = selected || ctx.text || "";
  const env = jsEnv(result, ctx.baseUrl, ctx.scope, (rule) => readRuleText(rule, result, ctx.text ?? "", ctx.baseUrl, ctx.scope));
  try {
    const made = selsFromJs(runRuleJs(code, env), nodes, result);
    return made ?? nodes;
  } catch (e) {
    if (nodes.length) return nodes;
    liftJs(e, code);
  }
}

function readRuleText(rule: string, primary: string, page: string, baseUrl: string, scope?: RuleScope): string {
  const once = (text: string) => {
    const json = tryParseJson(text);
    const sel: Sel = json !== undefined ? { kind: "json", value: json } : { kind: "text", text };
    return read(rule, sel, baseUrl, scope);
  };
  try {
    const first = once(primary);
    if (first) return first;
    if (page && page !== primary) return once(page);
    return "";
  } catch (e) {
    if (e instanceof UnsupportedRuleError) return "";
    throw e;
  }
}

function readWithJs(prefix: string, code: string, sel: Sel, baseUrl: string, scope?: RuleScope): string {
  let base = "";
  if (prefix) {
    try {
      base = read(prefix, sel, baseUrl, scope);
    } catch (e) {
      if (!(e instanceof UnsupportedRuleError)) liftJs(e, prefix);
    }
  }
  const env = jsEnv(prefix ? base : stringOf(sel, baseUrl), baseUrl, scope, (rule) => read(rule, sel, baseUrl, scope));
  try {
    const text = jsText(runRuleJs(code, env)).trim();
    if (text) return text;
    return prefix ? base.trim() : "";
  } catch (e) {
    if (prefix && base.trim()) return base.trim();
    liftJs(e, code);
  }
}

/** 结果是整页这一个节点（html 或 body），不能拿它挡住后面的章节列表。 */
export function wholePageSelection(nodes: Sel[], ctx: Ctx): boolean {
  if (nodes.length !== 1) return false;
  const sel = nodes[0];
  if (sel.kind !== "el" || !sel.el) return false;
  const tag = sel.el.tagName;
  if (tag === "HTML" || tag === "BODY") return true;
  const doc = ctx.doc;
  return Boolean(doc && (sel.el === doc.documentElement || sel.el === doc.body));
}

/** 选择一组节点。列表规则（bookList / chapterList）用它。 */
export function select(raw: string | null | undefined, ctx: Ctx): Sel[] {
  const rule = (raw ?? "").trim();
  if (!rule) return [];
  const ors = splitTop(rule, "||");
  if (ors) {
    let unsupported: unknown;
    let page: Sel[] | null = null;
    for (const part of ors) {
      try {
        const got = select(part, ctx);
        if (!got.length) continue;
        if (wholePageSelection(got, ctx)) {
          page ??= got;
          continue;
        }
        return got;
      } catch (e) {
        if (!(e instanceof UnsupportedRuleError)) throw e;
        unsupported = e;
      }
    }
    if (page) return page;
    if (unsupported) throw unsupported;
    return [];
  }
  const ands = splitTop(rule, "&&");
  if (ands) return ands.flatMap((part) => select(part, ctx));

  let expanded = rule;
  try {
    expanded = expandMustache(rule, rootSel(ctx), ctx.baseUrl, ctx.scope);
  } catch (e) {
    liftJs(e, rule);
  }
  const js = splitJsTail(expanded);
  if (js) return selectWithJs(js.prefix, js.code, ctx);
  const literal = asLiteral(rule, expanded, ctx.scope);
  if (literal != null && (rule.includes("{{") || /^https?:\/\//i.test(literal) || literal.startsWith("//"))) {
    return literal ? [{ kind: "text", text: literal }] : [];
  }

  const { body, replace } = splitReplace(expanded);
  const { kind, expr } = resolveKind(body, ctx);

  let out: Sel[] = [];
  if (kind === "css") {
    const { steps } = parseCss(expr);
    const doc = ctx.doc;
    if (!doc?.documentElement) return [];
    out = collect([doc.documentElement], steps).map((el) => ({ kind: "el", el }));
  } else if (kind === "xpath") {
    if (!ctx.doc) return [];
    out = nodesFromXPath(ctx.doc, expr);
  } else if (kind === "json") {
    const root = ctx.value !== undefined ? ctx.value : tryParseJson(ctx.text);
    // 列表规则通常指向一个数组；把数组摊平，一条记录一个结果
    out = walkJson(root, expr)
      .flatMap((value) => (Array.isArray(value) ? value : [value]))
      .map((value) => ({ kind: "json", value }) as Sel);
  } else {
    const src = ctx.text ?? "";
    let re: RegExp;
    try {
      re = new RegExp(expr, "gi");
    } catch (e) {
      throw new Error(`正则写错了：${e instanceof Error ? e.message : expr}`);
    }
    const matches = Array.from(src.matchAll(re)).map((m) => (m[1] !== undefined ? m[1] : m[0]));
    out = matches.map((text) => ({ kind: "text", text }));
  }

  return applyReplace(out, replace, ctx.baseUrl);
}

function attrUrl(base: string, raw: string): string {
  if (!raw) return "";
  try {
    return new URL(raw, base).toString();
  } catch {
    return raw;
  }
}

function elementText(el: Element, output: string): string {
  switch (output) {
    case "html":
      return el.innerHTML.trim();
    case "href": {
      const own = el.getAttribute("href")?.trim() ?? "";
      if (own) return own;
      return el.querySelector("a[href]")?.getAttribute("href")?.trim() ?? "";
    }
    case "src":
      return el.getAttribute("src") ?? el.getAttribute("data-src") ?? "";
    case "ownText":
      return ownText(el).trim();
    case "textNodes":
      return el.textContent?.trim() ?? "";
    default:
      if (output.startsWith("attr:")) return el.getAttribute(output.slice(5)) ?? "";
      return el.textContent?.trim() ?? "";
  }
}

/** 把一个选择结果读成字符串（相对链接会补全） */
export function stringOf(sel: Sel, _baseUrl: string): string {
  if (sel.kind === "text") return sel.text ?? "";
  if (sel.kind === "json") {
    const v = sel.value;
    if (v === null || v === undefined) return "";
    return typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : JSON.stringify(v);
  }
  return sel.el ? elementText(sel.el, "text") : "";
}

function readOne(raw: string, sel: Sel, baseUrl: string, scope?: RuleScope): string {
  const { body, replace } = splitReplace(raw.trim(), true);
  if (!body.trim()) {
    if (!replace) return "";
    const base = sel.kind === "el" && sel.el ? sel.el.outerHTML : stringOf(sel, baseUrl);
    replace.re.lastIndex = 0;
    return base.replace(replace.re, replace.to).trim();
  }
  const { kind, expr } = resolveKind(body, { baseUrl, value: sel.kind === "json" ? sel.value : undefined, text: sel.text });

  let value = "";
  if (sel.kind === "el" && sel.el) {
    if (kind === "css") {
      const { steps, output } = parseCss(expr);
      const el = collect([sel.el], steps)[0];
      value = el ? elementText(el, output) : "";
      if ((output === "href" || output === "src") && !scope?.rawUrls) value = attrUrl(baseUrl, value);
    } else if (kind === "xpath") {
      const list = nodesFromXPath(sel.el, expr);
      value = list.length ? stringOf(list[0], baseUrl) : "";
    } else if (kind === "json") {
      value = "";
    } else {
      const re = new RegExp(expr, "i");
      const m = re.exec(sel.el.textContent ?? "");
      value = m ? (m[1] ?? m[0]) : "";
    }
  } else if (sel.kind === "json") {
    if (kind === "regex") {
      const re = new RegExp(expr, "i");
      const m = re.exec(stringOf(sel, baseUrl));
      value = m ? (m[1] ?? m[0]) : "";
    } else if (kind === "json" || (kind === "css" && !looksLikeCss(expr))) {
      const found = walkJson(sel.value, jsonPath(expr));
      value = found.length ? stringOf({ kind: "json", value: found[0] }, baseUrl) : "";
    } else {
      value = stringOf(sel, baseUrl);
    }
  } else {
    const src = sel.text ?? "";
    if (kind === "regex") {
      const m = new RegExp(expr, "i").exec(src);
      value = m ? (m[1] ?? m[0]) : "";
    } else if ((kind === "css" || kind === "xpath") && looksLikeMarkup(src)) {
      const el = parseHtml(src).body;
      if (el) value = readOne(body, { kind: "el", el }, baseUrl, scope);
      if (!value) value = src;
    } else {
      value = src;
    }
  }

  if (replace) {
    replace.re.lastIndex = 0;
    value = value.replace(replace.re, replace.to);
  }
  return value.trim();
}

/** 读单个字段：`rule` 里带 @ 输出说明就按它来，否则取文本 */
export function read(raw: string | null | undefined, sel: Sel | null, baseUrl: string, scope?: RuleScope): string {
  if (!raw || !sel) return "";
  const trimmed = raw.trim();
  const ors = splitTop(trimmed, "||");
  if (ors) {
    let unsupported: unknown;
    for (const part of ors) {
      try {
        const value = read(part, sel, baseUrl, scope);
        if (value) return value;
      } catch (e) {
        if (!(e instanceof UnsupportedRuleError)) throw e;
        unsupported = e;
      }
    }
    if (unsupported) throw unsupported;
    return "";
  }
  const ands = splitTop(trimmed, "&&");
  if (ands) return ands.map((part) => read(part, sel, baseUrl, scope)).filter(Boolean).join("\n");
  let expanded = trimmed;
  try {
    expanded = expandMustache(trimmed, sel, baseUrl, scope);
  } catch (e) {
    liftJs(e, trimmed);
  }
  const js = splitJsTail(expanded);
  if (js) return readWithJs(js.prefix, js.code, sel, baseUrl, scope);
  const literal = asLiteral(trimmed, expanded, scope, true);
  if (literal != null) return literal;
  return readOne(expanded, sel, baseUrl, scope);
}

/** 解析 HTML 文本；DOMParser 在安卓 WebView 里可用 */
export function parseHtml(html: string): Document {
  return new DOMParser().parseFromString(html, "text/html");
}

function looksLikeMarkup(value: string): boolean {
  return /<\/?[a-zA-Z!][^>\n]*>/.test(value) || /&(?:lt|gt|amp|quot|nbsp|#\d+|#x[\da-f]+);/i.test(value);
}

function htmlPass(html: string): string {
  const doc = parseHtml(html);
  doc.querySelectorAll("script,style,noscript").forEach((el) => el.remove());
  doc.querySelectorAll("br").forEach((el) => el.append("\n"));
  doc.querySelectorAll("p,div,li,h1,h2,h3,h4,h5,h6,section,article,blockquote,tr,dd,dt").forEach((el) => {
    el.append("\n\n");
  });
  const text = doc.body?.textContent ?? "";
  return text
    .replace(/\u00a0/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** 把页面变成纯文本：去 script/style，段落之间留空行。转义过的标签会再解一次。 */
export function htmlToText(html: string): string {
  let cur = String(html ?? "");
  for (let i = 0; i < 3; i++) {
    if (!looksLikeMarkup(cur)) break;
    const next = htmlPass(cur);
    if (next === cur) break;
    cur = next;
  }
  if (looksLikeMarkup(cur)) cur = cur.replace(/<\/?[a-zA-Z!][^>]*>/g, "");
  return cur.replace(/\n{3,}/g, "\n\n").trim();
}

/** 书名、作者、来源名：没有标签就原样返回，有标签或转义标签就换成纯文本 */
export function plainText(value: string | null | undefined): string {
  const raw = String(value ?? "").replace(/\u00a0/g, " ").trim();
  if (!raw || !looksLikeMarkup(raw)) return raw;
  const text = htmlToText(raw).trim();
  return text || raw.replace(/<\/?[a-zA-Z!][^>]*>/g, "").replace(/&(?:lt|gt|amp|quot|nbsp);/gi, " ").trim();
}
