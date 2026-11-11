import { type FetchOptions, type FetchRetryControl, type Page, fetchPage, fetchWithRetry, headersOf } from "./fetch";
import { type Ctx, type RuleScope, type Sel, UnsupportedRuleError, htmlToText, parseHtml, plainText, read, select, stringOf, tryParseJson, wholePageSelection } from "./rule";
import type { BookSource } from "./types";

export interface SearchHit {
  name: string;
  author: string;
  bookUrl: string;
  coverUrl: string;
  intro: string;
  lastChapter: string;
  kind: string;
}

export interface BookInfo {
  name: string;
  author: string;
  intro: string;
  tocUrl: string;
  coverUrl: string;
  lastChapter: string;
}

export interface Chapter {
  title: string;
  url: string;
}

export interface UrlSpec {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
  charset?: string;
}

type PageFetcher = (url: string, opts?: FetchOptions) => Promise<Page>;

/** 目录最多翻这么多页，避免 nextTocUrl 指回自己时一直请求 */
const MAX_TOC_PAGES = 80;
const collapsedCatalogs = new WeakSet<Chapter[]>();

/** 这次目录是整页被收成一个节点，不能当成已经拿到整本目录。 */
export function catalogCollapsed(chapters: readonly Chapter[]): boolean {
  return collapsedCatalogs.has(chapters as Chapter[]);
}

const truncatedCatalogs = new WeakSet<Chapter[]>();

/** 目录翻到页数上限时还有下一页，书架上的目录可能不完整。 */
export function catalogTruncated(chapters: readonly Chapter[]): boolean {
  return truncatedCatalogs.has(chapters as Chapter[]);
}

/** 预取被阅读章或离开页面打断，这一章的后续页不再请求。 */
export class ContentPaused extends Error {
  constructor() {
    super("已停下这一章的后续页");
    this.name = "ContentPaused";
  }
}
/** 一章最多接这么多页。正文分页少，上限小一点 */
const MAX_CONTENT_PAGES = 8;

const KEY_VARS = new Set(["key", "searchKey"]);

/**
 * 和 Java `URLEncoder.encode` 对齐：空格是 `+`，其余按 UTF-8 百分号编码。
 * 关键字里的 `&`、`#`、空格不编码的话，搜索地址会被截断或串参数。
 */
export function legacyEncode(value: string): string {
  return encodeURIComponent(value)
    .replace(/[!'()~]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`)
    .replace(/%20/g, "+");
}

/** `{{key}}` / `{{page}}` 以及老写法 `{{searchKey}}` / `{{searchPage}}` */
function applyVars(template: string, vars: Record<string, string>, encodeKeys = false): string {
  return template.replace(/\{\{\s*([\w$.]+)\s*\}\}/g, (_, name: string) => {
    const value = vars[name] ?? "";
    return encodeKeys && KEY_VARS.has(name) ? legacyEncode(value) : value;
  });
}

/**
 * 多行 searchUrl：第一行是第一页，后面的行是后续页（Legado 的写法）。
 * 先按行切开，再让每一行自己带逗号后的 JSON。不能先把整段的 JSON 剪下来：
 * 第一行一带选项，后面的地址会粘进同一次 JSON.parse，选项丢失，地址也不合法。
 */
function pickSearchLine(template: string, page: number): string {
  const lines = template
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (lines.length <= 1) return lines[0] ?? "";
  const index = Math.min(Math.max(page, 1), lines.length) - 1;
  return lines[index];
}

/**
 * 书源的 url 字段可以是 `https://host/search?q={{key}},{"method":"POST","body":"..."}`，
 * 逗号后面那个 JSON 是请求选项（和 Legado 一致）。
 */
export function buildUrl(template: string, vars: Record<string, string>, single = false): UrlSpec {
  const page = Number(vars.page ?? "1") || 1;
  // 目录和章节地址里的 JSON 选项常被写成多行。搜索地址才按行拆页。
  const picked = single ? template.trim() : pickSearchLine(template, page);
  const cut = picked.search(/\s*,\s*(?=\{)/);
  let urlPart = picked;
  let opts: Record<string, unknown> = {};
  if (cut >= 0) {
    urlPart = picked.slice(0, cut);
    const tail = picked.slice(cut).replace(/^\s*,\s*/, "");
    try {
      const parsed: unknown = JSON.parse(tail);
      if (parsed && typeof parsed === "object") opts = parsed as Record<string, unknown>;
    } catch {
      opts = {};
    }
  }
  const url = applyVars(urlPart.trim(), vars, true);
  const method = typeof opts.method === "string" ? opts.method.toUpperCase() : "GET";
  const charset = typeof opts.charset === "string" ? opts.charset : undefined;
  const type = typeof opts.type === "string" ? opts.type.toLowerCase() : "";
  const headers: Record<string, string> = {};
  if (opts.headers && typeof opts.headers === "object") {
    for (const [k, v] of Object.entries(opts.headers as Record<string, unknown>)) {
      if (typeof v === "string") headers[k] = applyVars(v, vars, false);
    }
  }
  let body: string | undefined;
  if (typeof opts.body === "string") {
    const form = type !== "json" && !/^\s*[{[]/.test(opts.body);
    body = applyVars(opts.body, vars, form);
  } else if (opts.body && typeof opts.body === "object") {
    body = applyVars(JSON.stringify(opts.body), vars, false);
  }
  if (body && method !== "GET" && method !== "HEAD") {
    const hasType = Object.keys(headers).some((k) => k.toLowerCase() === "content-type");
    if (!hasType) {
      const jsonBody = type === "json" || /^\s*[{[]/.test(body);
      headers["Content-Type"] = jsonBody
        ? "application/json; charset=UTF-8"
        : "application/x-www-form-urlencoded; charset=UTF-8";
    }
  }
  return { url, method, headers, body, charset };
}

export function mergeHeaders(src: BookSource, extra: Record<string, string>): Record<string, string> {
  return { ...headersOf(src.header), ...extra };
}

/** 把可能是相对地址的书籍/章节链接补全 */
export function absUrl(base: string, href: string): string {
  const raw = (href ?? "").trim();
  if (!raw) return "";
  try {
    return new URL(raw, base).toString();
  } catch {
    return raw;
  }
}

/** 封面、章节地址：相对路径补全；已经是绝对地址就保持原样 */
export function absoluteCover(cover: string | null | undefined, base?: string): string {
  const raw = (cover ?? "").trim();
  if (!raw || /^(data|blob):/i.test(raw)) return raw;
  return absUrl(base || raw, raw);
}

/**
 * 章节地址后面可能带着 Legado 的请求选项：`url,{"method":"POST","body":"..."}`。
 * 只把真正的链接补全，选项原样留着，交给 buildUrl。
 */
export function normalizeTarget(base: string, raw: string): string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return "";
  const cut = trimmed.search(/\s*,\s*(?=\{)/);
  const urlPart = (cut >= 0 ? trimmed.slice(0, cut) : trimmed).trim();
  const options = cut >= 0 ? trimmed.slice(cut).trim() : "";
  if (!urlPart) return "";
  // 测试里的章节号、以及还不是路径的占位地址不要拿去拼 base，否则 c0 会变成站点根上的 /c0
  const resolvable = /^(https?:)?\/\//i.test(urlPart) || urlPart.startsWith("/") || urlPart.startsWith(".") || urlPart.includes("/") || /\.[a-z0-9]{1,8}(?:$|\?)/i.test(urlPart);
  if (!resolvable) return options ? `${urlPart}${options}` : urlPart;
  let canon = absUrl(base, urlPart);
  try {
    const u = new URL(canon);
    u.hash = "";
    canon = u.toString();
  } catch {
    /* 补不了就保留原样 */
  }
  return options ? `${canon}${options}` : canon;
}

/** 搜索结果和详情页上已经有的字段，给 {{book.xxx}} 用 */
export function sourceScope(src: BookSource, hit: Partial<SearchHit> & { tocUrl?: string }, vars?: Map<string, string>): RuleScope {
  const bookUrl = hit.bookUrl ?? "";
  const book: Record<string, string> = {
    name: hit.name ?? "",
    author: hit.author ?? "",
    bookUrl,
    tocUrl: hit.tocUrl || bookUrl,
    coverUrl: hit.coverUrl ?? "",
    intro: hit.intro ?? "",
    kind: hit.kind ?? "",
    lastChapter: hit.lastChapter ?? "",
    origin: src.bookSourceUrl ?? "",
    originName: src.bookSourceName ?? "",
  };
  return {
    vars: vars ?? new Map(),
    baseUrl: bookUrl,
    book,
    source: {
      bookSourceUrl: src.bookSourceUrl ?? "",
      bookSourceName: src.bookSourceName ?? "",
    },
    chapter: {},
  };
}

function readOr(rule: string | null | undefined, fallbackRule: string, sel: Sel, base: string, scope?: RuleScope): string {
  const primary = (rule ?? "").trim() || fallbackRule;
  if (!primary) return "";
  try {
    const value = read(primary, sel, base, scope);
    if (value) return value;
  } catch (e) {
    if (!(e instanceof UnsupportedRuleError)) throw e;
    if (fallbackRule && primary !== fallbackRule) {
      try {
        return read(fallbackRule, sel, base, scope);
      } catch (err) {
        if (!(err instanceof UnsupportedRuleError)) throw err;
      }
    }
  }
  return "";
}

async function fetchRuleUrl(
  src: BookSource,
  target: string,
  fetchImpl: PageFetcher,
  vars: Record<string, string> = {},
  retry?: FetchRetryControl,
): Promise<Page> {
  const spec = buildUrl(target, vars, true);
  if (!spec.url) throw new Error("地址是空的");
  return fetchWithRetry(
    () =>
      fetchImpl(spec.url, {
        method: spec.method,
        headers: mergeHeaders(src, spec.headers),
        body: spec.body,
        charset: spec.charset,
      }),
    retry,
  );
}

function textOf(sel: Sel, base: string): string {
  return stringOf(sel, base).trim();
}

/** `<base href>` 不认的话，相对章节地址会接到最终 URL 上，目录点进去就是 404 */
function pageBase(doc: Document | null | undefined, fallback: string): string {
  const href = doc?.querySelector("base[href]")?.getAttribute("href")?.trim();
  if (!href) return fallback;
  try {
    return new URL(href, fallback).toString();
  } catch {
    return fallback;
  }
}

function ctxFrom(res: Page): Ctx {
  const doc = parseHtml(res.text);
  return { doc, text: res.text, baseUrl: pageBase(doc, res.url), value: tryParseJson(res.text) };
}

function rootOf(ctx: Ctx): Sel {
  if (ctx.value !== undefined) return { kind: "json", value: ctx.value };
  if (ctx.doc?.documentElement) return { kind: "el", el: ctx.doc.documentElement };
  return { kind: "text", text: ctx.text ?? "" };
}

function canonUrl(url: string): string {
  try {
    const u = new URL(url);
    u.hash = "";
    return u.toString();
  } catch {
    return url;
  }
}

/** 章节地址得能打开。空链接、脚本和还夹着标签的片段不算 */
export function chapterLink(href: string): string {
  const text = (href ?? "").trim();
  if (!text || text === "#" || /^javascript:/i.test(text) || /[<>]/.test(text)) return "";
  return text;
}

function looksLikeUrl(value: string): boolean {
  if (/^(https?:)?\/\//i.test(value) || value.startsWith("/") || value.startsWith("./") || value.startsWith("../")) return true;
  if (/[@\s]/.test(value) || /^(class|id|tag|text)\./i.test(value)) return false;
  return /\.html?($|\?)/i.test(value) || value.includes("/");
}

function readNext(rule: string | null | undefined, ctx: Ctx, base: string, page: number): string {
  const raw = (rule ?? "").trim();
  if (!raw) return "";
  const scope: RuleScope = { ...ctx.scope, page: String(page), baseUrl: base, vars: ctx.scope?.vars };
  try {
    const value = read(raw, rootOf(ctx), base, scope);
    if (!value) return "";
    if (looksLikeUrl(value) || /^https?:\/\//i.test(value)) return normalizeTarget(base, value);
    return normalizeTarget(base, value);
  } catch (e) {
    if (e instanceof UnsupportedRuleError) return "";
    throw e;
  }
}

/**
 * 正文净化。一行一个规则：`正则` 表示删掉，`正则##替换` 表示换成后面的文本。
 * 某一行正则不合法就跳过，不把整章正文丢掉。
 */
export function applyReplaceRegex(text: string, rule: string | null | undefined): string {
  if (!rule) return text;
  let out = text;
  for (const line of rule.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split("##");
    const pattern = parts[0];
    if (!pattern) continue;
    try {
      const to = parts.length > 1 ? parts.slice(1).join("##") : "";
      out = out.replace(new RegExp(pattern, "g"), to);
    } catch {
      // 这一行写坏了，留下原文继续下一行
    }
  }
  return out;
}

/** 搜索：返回列表页里的每一条 */
export async function searchSource(
  src: BookSource,
  key: string,
  page = 1,
  fetchImpl: PageFetcher = fetchPage,
): Promise<SearchHit[]> {
  if (!src.searchUrl) throw new Error("书源没有配置 searchUrl");
  const rule = src.ruleSearch ?? {};
  if (!rule.bookList) throw new Error("书源没有配置 ruleSearch.bookList");

  const vars = {
    key,
    page: String(page),
    searchKey: key,
    searchPage: String(page),
  };
  const spec = buildUrl(src.searchUrl, vars);
  const res = await fetchImpl(spec.url, {
    method: spec.method,
    headers: mergeHeaders(src, spec.headers),
    body: spec.body,
    charset: spec.charset,
  });
  if (res.status >= 400) throw new Error(`搜索页返回 ${res.status}`);
  const keyword = applyVars(rule.checkKeyWord ?? "", vars, false);
  if (keyword && !res.text.includes(keyword)) {
    throw new Error("搜索页没通过关键词校验");
  }

  const ctx = ctxFrom(res);
  const scope = sourceScope(src, { bookUrl: res.url, name: "", author: "", coverUrl: "", intro: "", lastChapter: "", kind: "" });
  scope.key = key;
  scope.page = String(page);
  scope.baseUrl = ctx.baseUrl;
  ctx.scope = scope;
  const nodes = select(rule.bookList, ctx);
  return nodes.flatMap((sel) => {
    try {
      const name = readOr(rule.name, "tag.a@text", sel, ctx.baseUrl, scope);
      const bookUrl = normalizeTarget(ctx.baseUrl, readOr(rule.bookUrl, "tag.a@href", sel, ctx.baseUrl, scope));
      if (!name || !bookUrl) return [];
      const found: SearchHit = {
        name: plainText(name) || name,
        author: plainText(readOr(rule.author, "", sel, ctx.baseUrl, scope)),
        bookUrl,
        coverUrl: absoluteCover(readOr(rule.coverUrl, "", sel, ctx.baseUrl, scope), ctx.baseUrl),
        intro: plainText(readOr(rule.intro, "", sel, ctx.baseUrl, scope)),
        lastChapter: plainText(readOr(rule.lastChapter, "", sel, ctx.baseUrl, scope)),
        kind: plainText(readOr(rule.kind, "", sel, ctx.baseUrl, scope)),
      };
      return [found];
    } catch (e) {
      if (e instanceof UnsupportedRuleError) return [];
      throw e;
    }
  });
}

/** 详情页：补书名、简介和目录地址 */
export async function loadBookInfo(
  src: BookSource,
  hit: SearchHit,
  fetchImpl: PageFetcher = fetchPage,
  scope?: RuleScope,
  retry?: FetchRetryControl,
): Promise<BookInfo> {
  const rule = src.ruleBookInfo ?? {};
  const res = await fetchRuleUrl(src, hit.bookUrl, fetchImpl, {}, retry);
  if (res.status >= 400) throw new Error(`详情页返回 ${res.status}`);
  const ctx = ctxFrom(res);
  const infoScope = scope ?? sourceScope(src, hit);
  infoScope.baseUrl = ctx.baseUrl;
  if (infoScope.book) infoScope.book.bookUrl = infoScope.book.bookUrl || hit.bookUrl;
  ctx.scope = infoScope;
  let root = rootOf(ctx);
  const pageRoot = root;
  if (rule.init) {
    try {
      const found = select(rule.init, ctx)[0];
      if (found?.kind === "el" && found.el) root = found;
      else if (found?.kind === "json") root = found;
    } catch (e) {
      if (!(e instanceof UnsupportedRuleError)) throw e;
    }
  }
  const readScoped = (ruleText: string | null | undefined): string => {
    const primary = (ruleText ?? "").trim();
    if (!primary) return "";
    const first = readOr(primary, "", root, ctx.baseUrl, infoScope);
    if (first || root === pageRoot) return first;
    return readOr(primary, "", pageRoot, ctx.baseUrl, infoScope);
  };
  const tocUrl = normalizeTarget(ctx.baseUrl, readScoped(rule.tocUrl));
  const coverUrl = absoluteCover(readScoped(rule.coverUrl), ctx.baseUrl);
  return {
    name: plainText(readScoped(rule.name)) || plainText(hit.name) || hit.name,
    author: plainText(readScoped(rule.author)) || plainText(hit.author),
    intro: plainText(readScoped(rule.intro)) || plainText(hit.intro),
    tocUrl: tocUrl || hit.bookUrl,
    coverUrl: coverUrl || hit.coverUrl,
    lastChapter: plainText(readScoped(rule.lastChapter)) || plainText(hit.lastChapter),
  };
}

/**
 * 目录。`nextTocUrl` 有的话继续翻页，地址重复或到达上限就停。
 * `enough` 给检测用：够判断书源还活着就不必把整本目录拉完。
 */
export async function loadChapters(
  src: BookSource,
  tocUrl: string,
  fetchImpl: PageFetcher = fetchPage,
  limit?: {
    maxPages?: number;
    enough?: number;
    /** 每一页解析完就交出去，调用方可以先画出已经拿到的章节 */
    onPage?: (chapters: Chapter[], info: { truncated: boolean }) => void;
  },
  scope?: RuleScope,
  retry?: FetchRetryControl,
): Promise<Chapter[]> {
  const rule = src.ruleToc ?? {};
  if (!rule.chapterList) throw new Error("书源没有配置 ruleToc.chapterList");
  const maxPages = limit?.maxPages ?? MAX_TOC_PAGES;
  const chapters: Chapter[] = [];
  const seenPage = new Set<string>();
  const seenChapter = new Set<string>();
  let pageNodeOnly = false;
  const infoScope = scope ?? sourceScope(src, { bookUrl: tocUrl, tocUrl, name: "", author: "", coverUrl: "", intro: "", lastChapter: "", kind: "" });
  if (infoScope.book) infoScope.book.tocUrl = infoScope.book.tocUrl || tocUrl;
  let url = tocUrl;
  let listError = "";
  let truncated = false;
  for (let page = 1; url && page <= maxPages; page++) {
    if (retry?.shouldStop?.()) break;
    const canon = canonUrl(splitTarget(url).url || url);
    if (seenPage.has(canon)) break;
    seenPage.add(canon);
    const res = await fetchRuleUrl(src, url, fetchImpl, { page: String(page) }, retry);
    if (res.status >= 400) {
      if (page === 1) throw new Error(`目录页返回 ${res.status}`);
      break;
    }
    const ctx = ctxFrom(res);
    infoScope.baseUrl = ctx.baseUrl;
    infoScope.page = String(page);
    ctx.scope = infoScope;
    let nodes: Sel[] = [];
    try {
      nodes = select(rule.chapterList, ctx);
    } catch (e) {
      if (e instanceof UnsupportedRuleError) {
        listError = e.message;
        break;
      }
      throw e;
    }
    if (wholePageSelection(nodes, ctx)) {
      if (!chapters.length) pageNodeOnly = true;
      nodes = [];
    } else if (nodes.length) {
      pageNodeOnly = false;
    }
    for (const sel of nodes) {
      const chapterScope: RuleScope = {
        ...infoScope,
        baseUrl: ctx.baseUrl,
        chapter: { index: String(chapters.length), title: "", name: "", url: "" },
      };
      let title = "";
      let href = "";
      try {
        title = readOr(rule.chapterName, "tag.a@text", sel, ctx.baseUrl, chapterScope);
        chapterScope.chapter = { index: String(chapters.length), title, name: title, url: "" };
        const rawHref = chapterLink(readOr(rule.chapterUrl, "tag.a@href", sel, ctx.baseUrl, chapterScope));
        href = rawHref ? normalizeTarget(ctx.baseUrl, rawHref) : "";
      } catch (e) {
        if (!(e instanceof UnsupportedRuleError)) throw e;
        if (!listError) listError = e.message;
        href = "";
      }
      href = chapterLink(href);
      if (!href) {
        try {
          const rawHref = chapterLink(read("tag.a@href", sel, ctx.baseUrl, chapterScope));
          href = rawHref ? normalizeTarget(ctx.baseUrl, rawHref) : "";
        } catch {
          href = "";
        }
      }
      if (!href && sel.kind === "el" && sel.el) {
        const node = sel.el.matches("a[href]") ? sel.el : sel.el.querySelector("a[href]");
        const raw = node?.getAttribute("href") ?? "";
        if (raw) href = chapterLink(normalizeTarget(ctx.baseUrl, raw));
      }
      if (!href && sel.text) {
        const found = [...sel.text.matchAll(/href\s*=\s*["']([^"']+)["']/gi)];
        if (found.length === 1 && found[0]?.[1]) href = chapterLink(normalizeTarget(ctx.baseUrl, found[0][1]));
      }
      if (!href || seenChapter.has(href)) continue;
      title = plainText(title);
      seenChapter.add(href);
      chapters.push({ title: title || "(无标题)", url: href });
    }
    const enough = Boolean(limit?.enough && chapters.length >= limit.enough);
    let nextUrl = "";
    if (!enough && rule.nextTocUrl) {
      const next = readNext(rule.nextTocUrl, ctx, ctx.baseUrl, page);
      if (next && !seenPage.has(canonUrl(splitTarget(next).url || next))) nextUrl = next;
    }
    const hitCap = Boolean(nextUrl && page >= maxPages);
    if (hitCap) truncated = true;
    limit?.onPage?.(chapters.slice(), { truncated: hitCap });
    if (enough || !nextUrl || hitCap) break;
    url = nextUrl;
  }
  if (truncated) truncatedCatalogs.add(chapters);
  if (!chapters.length && listError) throw new UnsupportedRuleError(rule.chapterList ?? "", listError);
  if (pageNodeOnly && !chapters.length) collapsedCatalogs.add(chapters);
  return chapters;
}

function splitTarget(raw: string): { url: string } {
  const cut = raw.search(/\s*,\s*(?=\{)/);
  return { url: (cut >= 0 ? raw.slice(0, cut) : raw).trim() };
}

function contentFrom(res: Page, contentRule: string, scope?: RuleScope): string {
  const ctx = ctxFrom(res);
  if (scope) {
    scope.baseUrl = ctx.baseUrl;
    ctx.scope = scope;
  }
  const nodes = select(contentRule, ctx);
  if (!nodes.length) return "";
  const raw = nodes
    .map((sel) => (sel.kind === "el" ? (sel.el?.innerHTML ?? "") : textOf(sel, ctx.baseUrl)))
    .join("\n");
  return htmlToText(raw);
}

/** 正文：正文元素里的 HTML 转成纯文本，段落保留换行。有下一页就接上。 */
export async function loadContent(
  src: BookSource,
  chapterUrl: string,
  fetchImpl: PageFetcher = fetchPage,
  scope?: RuleScope,
  retry?: FetchRetryControl,
): Promise<string> {
  const rule = src.ruleContent ?? {};
  if (!rule.content) throw new Error("书源没有配置 ruleContent.content");
  const chunks: string[] = [];
  const seen = new Set<string>();
  const pageScope = scope ?? sourceScope(src, { bookUrl: chapterUrl, tocUrl: chapterUrl, name: "", author: "", coverUrl: "", intro: "", lastChapter: "", kind: "" });
  if (scope?.chapter) pageScope.chapter = { ...scope.chapter, url: scope.chapter.url || chapterUrl };
  let url = chapterUrl;
  for (let page = 1; url && page <= MAX_CONTENT_PAGES; page++) {
    if (retry?.yieldPage?.()) throw new ContentPaused();
    const canon = canonUrl(splitTarget(url).url || url);
    if (seen.has(canon)) break;
    seen.add(canon);
    const res = await fetchRuleUrl(src, url, fetchImpl, { page: String(page) }, retry);
    if (res.status >= 400) {
      if (page === 1) throw new Error(`正文页返回 ${res.status}`);
      break;
    }
    pageScope.page = String(page);
    const piece = contentFrom(res, rule.content, pageScope);
    if (piece) chunks.push(piece);
    if (!rule.nextContentUrl) break;
    const nextCtx = ctxFrom(res);
    nextCtx.scope = pageScope;
    const next = readNext(rule.nextContentUrl, nextCtx, nextCtx.baseUrl, page);
    if (!next || seen.has(canonUrl(splitTarget(next).url || next))) break;
    url = next;
  }
  const text = applyReplaceRegex(chunks.join("\n"), rule.replaceRegex).trim();
  if (!text) throw new Error("正文规则没有匹配到内容");
  return text;
}
