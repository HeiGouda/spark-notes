import { isHtmlPath, isImagePath } from "./doctype";

/** 资源相对 HTML 或 CSS 所在目录解析。拒绝网络地址、绝对路径和越过笔记库根目录的引用。 */
export function localResource(file: string, url: string): string | null {
  let path: string;
  try {
    path = decodeURIComponent(url.trim().split(/[?#]/, 1)[0]).replace(/\\/g, "/");
  } catch {
    return null;
  }
  if (!path || path.startsWith("/") || /[:\0]/.test(path)) return null;
  const parts = file.split("/").slice(0, -1);
  for (const part of path.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (!parts.length) return null;
      parts.pop();
    } else parts.push(part);
  }
  return parts.join("/");
}

function dataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

const POLICY = "default-src 'none'; connect-src 'none'; base-uri 'none'; form-action 'none'; img-src data: blob:; style-src 'unsafe-inline' data:; font-src data:";

export interface HtmlPreview {
  html: string;
  hasScripts: boolean;
  hasLinks: boolean;
  channel: string;
}

/** 单文件站点可以用 JSON 保存各页 HTML，用 #键名 做导航。
 * 只接收有对应链接的完整文档。每一页仍单独走预览沙箱，不开放嵌套框架权限。 */
export function embeddedPages(source: string) {
  if (!/application\/json/i.test(source)) return null;
  const doc = new DOMParser().parseFromString(source, "text/html");
  const links = Array.from(doc.querySelectorAll('a[href^="#"]'));
  for (const block of doc.querySelectorAll('script[type="application/json" i]')) {
    const text = block.textContent ?? "";
    if (!/<(?:!doctype html|html\b)|\\u003c(?:!doctype html|html\b)/i.test(text)) continue;
    let data: Record<string, unknown>;
    try { data = JSON.parse(text); } catch { continue; }
    if (!data || typeof data !== "object" || Array.isArray(data)) continue;
    const pages = new Map<string, { name: string; html: string }>();
    for (const a of links) {
      const key = a.getAttribute("href")!.slice(1);
      const html = data[key];
      if (!key || typeof html !== "string" || !/^\s*<(?:!doctype html|html\b)/i.test(html) || doc.getElementById(key)) continue;
      const name = a.textContent?.trim() || key;
      if (!pages.has(key) || a.closest("nav")) pages.set(key, { name: name.slice(0, 40), html });
    }
    if (pages.size) {
      // 首页只保留空索引，避免启动它自己的嵌套页面加载器和重复持有所有子页。
      block.textContent = "{}";
      return { pages, home: "<!doctype html>" + doc.documentElement.outerHTML };
    }
  }
  return null;
}

/** 此函数会作为独立脚本在隔离子框架运行，不能引用模块变量。 */
function installNavigation(channel: string, interactive: boolean) {
  // Windows 会给子框架注入 WebView2 消息接口。预览不用该通道，也不允许访问父窗口的 DOM。
  if ("chrome" in window) Object.defineProperty(window, "chrome", { value: undefined, configurable: false, writable: false });
  document.currentScript?.remove();
  if (interactive) {
    // 不带 allow-same-origin 的沙箱无法使用本地存储。仅在当前预览期间保留网页自己的临时状态。
    for (const key of ["localStorage", "sessionStorage"]) {
      const data = new Map<string, string>();
      Object.defineProperty(window, key, { value: {
        get length() { return data.size; },
        getItem: (name: string) => data.get(String(name)) ?? null,
        setItem(name: string, value: string) { data.set(String(name), String(value)); },
        removeItem(name: string) { data.delete(String(name)); },
        clear() { data.clear(); },
        key: (index: number) => [...data.keys()][index] ?? null,
      } });
    }
  }
  document.addEventListener("click", (event) => {
    const link = event.target instanceof Element ? event.target.closest("a, area") : null;
    if (!link) return;
    const href = link.getAttribute("data-spark-link") ?? link.getAttribute("href");
    if (!href) return;
    event.preventDefault();
    // srcdoc 的相对基址是应用页面，直接导航到 #id 会让子框架重新加载 Spark。
    if (href.startsWith("#")) {
      let id = href.slice(1);
      try { id = decodeURIComponent(id); } catch { /* 保留含有百分号的原始 ID */ }
      const section = document.getElementById(id) ?? document.getElementsByName(id)[0];
      if (section) section.scrollIntoView();
      else if (!id || id.toLowerCase() === "top") window.scrollTo(0, 0);
      else if (event.isTrusted) {
        parent.postMessage({ channel, section: id }, "*");
        if (id === "home") event.stopPropagation();
      }
    } else if (event.isTrusted) {
      parent.postMessage({ channel, href }, "*");
    }
  }, true);
}

/** 普通链接及页面运行后新增的链接，都在父窗口重新验证。 */
export function htmlTarget(file: string, href: unknown): string | null {
  if (typeof href !== "string") return null;
  const path = localResource(file, href);
  return path && isHtmlPath(path) ? path : null;
}

/** 只供不带 allow-same-origin 的 sandbox iframe 使用。网页脚本须用户本次明确启用。
 * WebView2 子框架不能直接访问 asset 协议，由主页面按需读入本地图片和 CSS。 */
export async function previewHtml(source: string, file: string, read: (path: string) => Promise<Blob>, interactive = false): Promise<HtmlPreview> {
  const doc = new DOMParser().parseFromString(source, "text/html");
  doc.querySelectorAll("base, meta[http-equiv], iframe, frame, object, embed, source, link:not([rel='stylesheet' i])")
    .forEach((el) => el.remove());

  let hasLinks = false;
  for (const link of doc.querySelectorAll("a, area")) {
    const href = (link.getAttribute("href") ?? link.getAttribute("xlink:href") ?? "").trim();
    for (const attr of ["href", "xlink:href", "target", "ping", "download", "data-spark-link"]) link.removeAttribute(attr);
    if (href.startsWith("#")) {
      hasLinks = true;
      link.setAttribute("href", href);
      continue;
    }
    if (!htmlTarget(file, href)) continue;
    link.setAttribute("data-spark-link", href);
    link.setAttribute("href", "#");
    hasLinks = true;
  }

  const channel = crypto.randomUUID();
  const nonce = crypto.randomUUID();
  let hasScripts = false;
  for (const script of doc.querySelectorAll("script")) {
    const type = script.getAttribute("type")?.trim().toLowerCase();
    if (type && !["module", "text/javascript", "application/javascript"].includes(type)) continue;
    const inline = !script.hasAttribute("src") && !script.hasAttribute("href") && !script.hasAttribute("xlink:href") && !!script.textContent?.trim();
    if (inline) hasScripts = true;
    if (interactive && inline) script.setAttribute("nonce", nonce);
    else script.remove();
  }

  // 仅含 onclick 等事件属性的独立网页也需明确启用。静态预览不保留事件处理器。
  if (/\son[a-z]+\s*=/i.test(source)) {
    for (const el of doc.querySelectorAll("*")) {
      for (const name of el.getAttributeNames()) {
        if (!/^on[a-z]+$/i.test(name)) continue;
        hasScripts = true;
        if (!interactive) el.removeAttribute(name);
      }
    }
  }

  const csp = doc.createElement("meta");
  csp.httpEquiv = "Content-Security-Policy";
  csp.content = POLICY + "; script-src 'nonce-" + nonce + "'" + (interactive ? "; script-src-attr 'unsafe-inline'" : "");
  doc.head.prepend(csp);
  if (hasLinks || interactive) {
    const bridge = doc.createElement("script");
    bridge.setAttribute("nonce", nonce);
    bridge.textContent = "(" + installNavigation.toString() + ")(" + JSON.stringify(channel) + "," + interactive + ")";
    csp.after(bridge);
  }

  const images = new Map<string, Promise<string>>();
  async function imageUrl(from: string, url: string) {
    if (/^data:image\//i.test(url)) return url;
    const path = localResource(from, url);
    if (!path || !isImagePath(path)) return "";
    let result = images.get(path);
    if (!result) {
      result = read(path).then(dataUrl).catch(() => "");
      images.set(path, result);
    }
    return result;
  }

  async function localCss(css: string, from: string) {
    const urls = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^'")]*))\s*\)/gi;
    const replacements = new Map<string, string>();
    for (const [token, quoted, single, plain] of css.matchAll(urls)) {
      const url = (quoted ?? single ?? plain).trim();
      if (!url || /^(#|data:)/i.test(url) || replacements.has(token)) continue;
      const src = await imageUrl(from, url);
      replacements.set(token, src ? 'url("' + src + '")' : "none");
    }
    return css.replace(urls, (token) => replacements.get(token) ?? token);
  }

  for (const img of doc.querySelectorAll("img, image")) {
    img.removeAttribute("srcset");
    const attr = img.localName === "img" ? "src" : "href";
    const url = img.getAttribute(attr) ?? img.getAttribute("xlink:href") ?? "";
    img.removeAttribute("xlink:href");
    const src = await imageUrl(file, url);
    if (src) img.setAttribute(attr, src);
    else img.removeAttribute(attr);
  }
  for (const link of doc.querySelectorAll("link")) {
    const path = localResource(file, link.getAttribute("href") ?? "");
    if (!path?.toLowerCase().endsWith(".css")) {
      link.remove();
      continue;
    }
    try {
      const css = await (await read(path)).text();
      link.setAttribute("href", "data:text/css;charset=utf-8," + encodeURIComponent(await localCss(css, path)));
    } catch {
      link.remove();
    }
  }
  for (const el of doc.querySelectorAll("style, [style]")) {
    if (el.localName === "style") el.textContent = await localCss(el.textContent ?? "", file);
    const style = el.getAttribute("style");
    if (style) el.setAttribute("style", await localCss(style, file));
  }
  return { html: "<!doctype html>" + doc.documentElement.outerHTML, hasScripts, hasLinks, channel };
}
