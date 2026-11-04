/**
 * 正文里的 ```mermaid。完整库按需加载；5.18 的独立图文件不用这条路径。
 * 用 loose 是因为笔记里的节点文字带 `<br/>`，strict 会把标签当普通文字；
 * 同时 mermaid 自带的 DOMPurify 在部分环境下会把整张 svg 清掉。
 * 插进页面之前会去掉 script 和事件属性，也不调用 mermaid 的点击回调。
 */

let loading: Promise<typeof import("mermaid").default> | null = null;
let seq = 0;
const measured = new WeakSet<object>();

function loadMermaid(): Promise<typeof import("mermaid").default> {
  if (!loading) {
    loading = import("mermaid").then((mod) => {
      const mermaid = mod.default;
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: "loose",
        suppressErrorRendering: true,
        fontFamily: "inherit",
      });
      return mermaid;
    });
  }
  return loading;
}

/** 测不出文字尺寸时按字数估一个盒子，避免图被压成 0。浏览器能测到真实尺寸时仍用原结果。 */
function ensureSvgMeasure(): void {
  const proto = typeof SVGGraphicsElement === "undefined" ? undefined : SVGGraphicsElement.prototype;
  if (!proto || measured.has(proto)) return;
  measured.add(proto);
  const original = proto.getBBox;
  try {
    proto.getBBox = function getBBox(this: SVGGraphicsElement) {
      try {
        const box = original?.apply(this);
        if (box && box.width > 0 && box.height > 0) return box;
      } catch {
        // 继续用估算
      }
      const width = Math.min(640, Math.max(48, (this.textContent ?? "").trim().length * 8));
      return { x: 0, y: 0, width, height: 22, top: 0, left: 0, right: width, bottom: 22, toJSON() { return {}; } } as DOMRect;
    };
  } catch {
    // 原型不可写时保持原样
  }
}

function hardenSvg(root: Element): void {
  const drop: Element[] = [];
  const walk = (node: Element) => {
    [...node.attributes].forEach((attr) => {
      const name = attr.name.toLowerCase();
      const value = attr.value.trim().toLowerCase();
      if (name.startsWith("on") || ((name === "href" || name.endsWith(":href")) && value.startsWith("javascript:"))) {
        node.removeAttribute(attr.name);
      }
    });
    const tag = node.tagName.toLowerCase();
    if (tag === "script" || tag === "iframe" || tag === "object" || tag === "embed") drop.push(node);
    [...node.children].forEach(walk);
  };
  walk(root);
  drop.forEach((node) => node.remove());
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function isMermaidLang(lang: string | null | undefined): boolean {
  return (lang ?? "").trim().toLowerCase() === "mermaid";
}

export function mermaidBlockHtml(source: string): string {
  return `<div class="mermaid-block"><div class="mermaid-out"></div><pre class="mermaid-src" hidden>${escapeHtml(source)}</pre></div>\n`;
}

export async function renderMermaidSvg(source: string): Promise<SVGElement> {
  const text = source.trim();
  if (!text) throw new Error("Mermaid 图表是空的");
  ensureSvgMeasure();
  const mermaid = await loadMermaid();
  const id = `spark-mmd-${++seq}`;
  try {
    const { svg } = await mermaid.render(id, text);
    const parsed = new DOMParser().parseFromString(svg, "image/svg+xml");
    const root = parsed.documentElement;
    if (!svg.trim() || root.nodeName.toLowerCase() !== "svg" || root.querySelector("parsererror")) {
      throw new Error("Mermaid 返回的图无法解析");
    }
    hardenSvg(root);
    return document.importNode(root, true) as unknown as SVGElement;
  } catch (err) {
    document.getElementById(id)?.remove();
    throw err instanceof Error ? err : new Error(String(err));
  }
}

/** 把阅读页里的占位换成 SVG。单张图失败只在那一块显示错误。 */
export async function mountMermaid(root: ParentNode): Promise<void> {
  const blocks = [...root.querySelectorAll<HTMLElement>(".mermaid-block")];
  for (const block of blocks) {
    const out = block.querySelector(".mermaid-out");
    if (!out) continue;
    const source = block.querySelector(".mermaid-src")?.textContent ?? "";
    try {
      out.replaceChildren(await renderMermaidSvg(source));
    } catch (err) {
      const box = document.createElement("div");
      box.className = "mermaid-error";
      box.textContent = err instanceof Error ? err.message : String(err);
      out.replaceChildren(box);
    }
  }
}
