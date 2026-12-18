/** 导出图（需求文档 5.18）：按当前主题配色，导出整张图；编辑用的选中框、连接点不导出 */

const STYLE_PROPS = [
  "fill", "fill-opacity", "stroke", "stroke-width", "stroke-dasharray", "stroke-linecap", "stroke-linejoin",
  "opacity", "font-family", "font-size", "font-weight", "text-anchor",
];
const EDIT_ONLY = ".mind-focus, .mind-drop-line, .mind-hit, .mind-box.is-plain, .diagram-marquee, .mind-preview, .mind-handles, .mind-handle, .flow-handle, .flow-ghost, .flow-edge-hit, .flow-hit, .flow-guide, .flow-text-box, .flow-arrow-btn, .flow-corner, .flow-port, .flow-seg";
const PAD = 24;

export interface ExportedSvg {
  text: string;
  width: number;
  height: number;
}

export function buildSvg(svg: SVGSVGElement): ExportedSvg {
  const content = [...svg.children].filter((c): c is SVGGElement => c.tagName.toLowerCase() === "g").pop();
  if (!content) throw new Error("图还没有显示出来");
  const box = content.getBBox();
  const m = content.transform.baseVal.consolidate()?.matrix;
  const x = box.x + (m?.e ?? 0) - PAD;
  const y = box.y + (m?.f ?? 0) - PAD;
  const width = Math.ceil(box.width + PAD * 2);
  const height = Math.ceil(box.height + PAD * 2);

  const clone = svg.cloneNode(true) as SVGSVGElement;
  const from = [svg, ...svg.querySelectorAll("*")];
  const to = [clone, ...clone.querySelectorAll("*")];
  // 读取样式期间让选中、拖放目标的高亮失效（见 diagram.css 的 is-exporting）
  const canvas = svg.closest(".diagram-canvas");
  canvas?.classList.add("is-exporting");
  try {
    from.forEach((el, i) => {
      const target = to[i] as SVGElement;
      const cs = getComputedStyle(el);
      target.setAttribute("style", STYLE_PROPS.map((p) => `${p}:${cs.getPropertyValue(p)}`).join(";"));
      // 流程图节点的位置写在 CSS transform 里，导出时转成属性
      if (el !== svg && cs.transform && cs.transform !== "none") target.setAttribute("transform", cs.transform);
      if (target.getAttribute("marker-end") === "url(#flow-arrow-on)") target.setAttribute("marker-end", "url(#flow-arrow)");
      target.removeAttribute("class");
    });
  } finally {
    canvas?.classList.remove("is-exporting");
  }
  to.forEach((el, i) => {
    if ((from[i] as Element).matches?.(EDIT_ONLY)) el.remove();
  });
  embedMindPhotos(svg, clone);

  const paper = getComputedStyle(document.documentElement).getPropertyValue("--paper").trim() || "#fff";
  const bg = document.createElementNS("http://www.w3.org/2000/svg", "rect");
  bg.setAttribute("x", String(x));
  bg.setAttribute("y", String(y));
  bg.setAttribute("width", String(width));
  bg.setAttribute("height", String(height));
  bg.setAttribute("style", `fill:${paper}`);
  clone.insertBefore(bg, clone.firstChild);

  clone.setAttribute("viewBox", `${x} ${y} ${width} ${height}`);
  clone.setAttribute("width", String(width));
  clone.setAttribute("height", String(height));
  clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  const text = `<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(clone)}\n`;
  return { text, width, height };
}

/** 把节点里的图片嵌进导出的 SVG（按节点上的显示尺寸），这样文件单独打开也能看到。找不到的画成“找不到图片” */
function embedMindPhotos(svg: SVGSVGElement, clone: SVGSVGElement) {
  const sources = [...svg.querySelectorAll("foreignObject.mind-photo")];
  const slots = [...clone.querySelectorAll("foreignObject")];
  slots.forEach((fo, i) => {
    const img = sources[i]?.querySelector("img") as HTMLImageElement | null;
    const w = Number(fo.getAttribute("width")) || 1;
    const h = Number(fo.getAttribute("height")) || 1;
    const x = Number(fo.getAttribute("x")) || 0;
    const y = Number(fo.getAttribute("y")) || 0;
    const ns = "http://www.w3.org/2000/svg";
    if (img && img.naturalWidth > 0) {
      try {
        const href = rasterMindImage(img, w, h);
        const image = document.createElementNS(ns, "image");
        image.setAttribute("x", String(x));
        image.setAttribute("y", String(y));
        image.setAttribute("width", String(Math.round(w)));
        image.setAttribute("height", String(Math.round(h)));
        image.setAttribute("href", href);
        image.setAttributeNS("http://www.w3.org/1999/xlink", "href", href);
        fo.replaceWith(image);
        return;
      } catch {
        // 画布被污染或图片还没画出来时，改画占位文字
      }
    }
    const text = document.createElementNS(ns, "text");
    text.setAttribute("x", String(x + w / 2));
    text.setAttribute("y", String(y + h / 2));
    text.setAttribute("text-anchor", "middle");
    text.textContent = "找不到图片";
    fo.replaceWith(text);
  });
}

function rasterMindImage(img: HTMLImageElement, w: number, h: number): string {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w));
  canvas.height = Math.max(1, Math.round(h));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas");
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const url = canvas.toDataURL("image/png");
  if (!url.startsWith("data:image/")) throw new Error("empty");
  return url;
}

/** 优先使用双倍分辨率，限制单边和总像素，避免超大画布分配失败。 */
export function pngSize(width: number, height: number, scale = 2) {
  const ratio = Math.min(scale, 32767 / Math.max(width, height), Math.sqrt(32_000_000 / (width * height)));
  return { width: Math.max(1, Math.floor(width * ratio)), height: Math.max(1, Math.floor(height * ratio)) };
}

export async function svgToPng(svg: ExportedSvg, scale = 2): Promise<Blob> {
  const img = new Image();
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg.text)}`;
  await img.decode();
  const canvas = document.createElement("canvas");
  const size = pngSize(svg.width, svg.height, scale);
  canvas.width = size.width;
  canvas.height = size.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("无法创建画布");
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("生成图片失败，请尝试导出 SVG"))), "image/png"));
}
