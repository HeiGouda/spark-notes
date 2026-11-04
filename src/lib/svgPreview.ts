/**
 * 把已经画好的 SVG 复制出来放大。复制时换掉内部 id，避免和正文里的图抢引用。
 */

let seq = 0;

export function svgPixelSize(svg: SVGElement): { w: number; h: number } {
  const raw = svg.getAttribute("viewBox");
  if (raw) {
    const parts = raw.trim().split(/[\s,]+/).map(Number);
    if (parts.length === 4 && parts[2] > 0 && parts[3] > 0) return { w: parts[2], h: parts[3] };
  }
  const rect = svg.getBoundingClientRect();
  return { w: Math.max(1, rect.width || 1), h: Math.max(1, rect.height || 1) };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 换掉一个 id，以及样式表里的 `#id` 选择器。只改 id 不改选择器时，节点会掉回默认黑底。 */
function rewriteId(xml: string, id: string, next: string): string {
  xml = xml.split(`id="${id}"`).join(`id="${next}"`);
  xml = xml.split(`id='${id}'`).join(`id='${next}'`);
  xml = xml.split(`url(#${id})`).join(`url(#${next})`);
  xml = xml.split(`url('#${id}')`).join(`url('#${next}')`);
  xml = xml.split(`url("#${id}")`).join(`url("#${next}")`);
  xml = xml.split(`href="#${id}"`).join(`href="#${next}"`);
  xml = xml.split(`href='#${id}'`).join(`href='#${next}'`);
  if (!/^[0-9a-fA-F]{3,8}$/.test(id)) {
    xml = xml.replace(new RegExp(`#${escapeRegExp(id)}(?![\\w-])`, "g"), `#${next}`);
  }
  return xml;
}

/** 复制一张图，内部 url(#id) 和样式选择器跟着新 id 走。插进页面前再去掉 max-width，否则灯箱里缩不回去。 */
export function cloneSvg(svg: SVGElement): SVGSVGElement {
  const prefix = `pv${++seq}_`;
  const ids = new Set<string>();
  if (svg.id) ids.add(svg.id);
  svg.querySelectorAll("[id]").forEach((el) => {
    if (el.id) ids.add(el.id);
  });
  let xml = new XMLSerializer().serializeToString(svg);
  const ordered = [...ids].sort((a, b) => b.length - a.length);
  for (const id of ordered) {
    const next = prefix + id.replace(/[^\w:-]/g, "_");
    xml = rewriteId(xml, id, next);
  }
  const doc = new DOMParser().parseFromString(xml, "image/svg+xml");
  const root = doc.documentElement;
  if (root.tagName.toLowerCase() !== "svg" || root.querySelector("parsererror")) {
    throw new Error("图表无法放大");
  }
  const style = (root.getAttribute("style") ?? "").replace(/max-width\s*:[^;]+;?/gi, "").trim();
  if (style) root.setAttribute("style", style);
  else root.removeAttribute("style");
  return root as unknown as SVGSVGElement;
}

export function svgDataUrl(svg: SVGElement): string {
  const clone = cloneSvg(svg);
  const { w, h } = svgPixelSize(svg);
  clone.setAttribute("width", String(Math.round(w)));
  clone.setAttribute("height", String(Math.round(h)));
  const xml = new XMLSerializer().serializeToString(clone);
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(xml)}`;
}
