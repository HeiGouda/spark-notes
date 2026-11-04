import { $view } from "@milkdown/kit/utils";
import { codeBlockSchema } from "@milkdown/kit/preset/commonmark";
import { TextSelection } from "@milkdown/kit/prose/state";
import type { Node } from "@milkdown/kit/prose/model";
import type { NodeView } from "@milkdown/kit/prose/view";
import { refractor } from "refractor";
import { openSvgLightbox } from "./imageLightbox";
import { isMermaidLang, renderMermaidSvg } from "../lib/mermaid";

/** 与 @milkdown/plugin-prism 使用同一个 refractor 实例，列表里只出现能高亮的语言 */
const LANGUAGES = ["", ...refractor.listLanguages().sort()];

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  return e;
}

function icon(name: string): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "ico ico-sm");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", `#i-${name}`);
  svg.append(use);
  return svg;
}

/** Typora 风格代码框：顶部语言选择与复制按钮，左侧行号（设计稿风格 A） */
export const codeBlockView = $view(codeBlockSchema.node, () => (initial, view, getPos): NodeView => {
  let node: Node = initial;
  let menu: HTMLElement | null = null;
  let copyTimer = 0;
  let lineCount = 0;
  let editing = false;
  let paintGen = 0;
  let openTimer = 0;

  const dom = el("div", "codeblock");
  const head = el("div", "cb-head");
  head.contentEditable = "false";
  const langBtn = el("button", "lang");
  langBtn.type = "button";
  langBtn.title = "选择语言";
  const langLabel = el("span");
  langBtn.append(langLabel, icon("down"));
  const copyBtn = el("button", "copy");
  copyBtn.type = "button";
  copyBtn.title = "复制代码";
  const copyLabel = el("span");
  copyLabel.textContent = "复制";
  copyBtn.append(icon("copy"), copyLabel);
  head.append(langBtn, copyBtn);

  const diagram = el("div", "cb-diagram");
  diagram.contentEditable = "false";
  const body = el("div", "cb-body");
  const gutter = el("div", "cb-gutter");
  gutter.contentEditable = "false";
  const pre = el("pre");
  const code = el("code");
  pre.append(code);
  body.append(gutter, pre);
  dom.append(head, diagram, body);

  function mermaidOn() {
    return isMermaidLang(node.attrs.language as string);
  }

  function clipSource(clip: boolean) {
    body.style.position = clip ? "absolute" : "";
    body.style.width = clip ? "1px" : "";
    body.style.height = clip ? "1px" : "";
    body.style.overflow = clip ? "hidden" : "";
    body.style.clipPath = clip ? "inset(50%)" : "";
  }

  async function paintDiagram() {
    const gen = ++paintGen;
    const source = node.textContent;
    diagram.replaceChildren();
    try {
      const svg = await renderMermaidSvg(source);
      if (gen !== paintGen) return;
      diagram.replaceChildren(svg);
    } catch (err) {
      if (gen !== paintGen) return;
      const box = el("div", "mermaid-error");
      box.textContent = err instanceof Error ? err.message : String(err);
      diagram.replaceChildren(box);
    }
  }

  function syncDiagram() {
    const show = mermaidOn() && !editing;
    dom.classList.toggle("is-mermaid", show);
    if (show) {
      diagram.hidden = false;
      clipSource(true);
      void paintDiagram();
      return;
    }
    paintGen++;
    diagram.hidden = true;
    diagram.replaceChildren();
    clipSource(false);
  }

  function editDiagram() {
    if (!mermaidOn()) return;
    editing = true;
    syncDiagram();
    const pos = getPos();
    if (pos == null) return;
    view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(pos + 1))));
    view.focus();
  }

  function onDocDown(event: MouseEvent) {
    if (!editing) return;
    const target = event.target;
    if (target instanceof globalThis.Node && dom.contains(target)) return;
    editing = false;
    syncDiagram();
  }

  function render() {
    const lang = (node.attrs.language as string) || "";
    langLabel.textContent = lang || "text";
    code.dataset.language = lang;
    const lines = node.textContent.split("\n").length;
    if (lines !== lineCount) {
      lineCount = lines;
      gutter.textContent = Array.from({ length: lines }, (_, i) => i + 1).join("\n");
    }
  }

  function setLanguage(language: string) {
    const pos = getPos();
    if (pos == null) return;
    view.dispatch(view.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, language }));
    closeMenu();
    view.focus();
  }

  function onOutside(e: MouseEvent) {
    if (menu && !menu.contains(e.target as globalThis.Node) && !langBtn.contains(e.target as globalThis.Node)) closeMenu();
  }

  function closeMenu() {
    menu?.remove();
    menu = null;
    document.removeEventListener("mousedown", onOutside, true);
  }

  function openMenu() {
    if (menu) return closeMenu();
    const current = (node.attrs.language as string) || "";
    menu = el("div", "menu lang-menu");
    menu.contentEditable = "false";
    const input = el("input");
    input.placeholder = "搜索语言";
    input.spellcheck = false;
    const list = el("div", "lang-list");
    const fill = (q: string) => {
      list.replaceChildren();
      const query = q.trim().toLowerCase();
      for (const lang of LANGUAGES) {
        const label = lang || "text";
        if (query && !label.includes(query)) continue;
        const item = el("button", "menu-item" + (lang === current ? " is-current" : ""));
        item.type = "button";
        item.textContent = label;
        item.addEventListener("click", () => setLanguage(lang));
        list.append(item);
      }
    };
    input.addEventListener("input", () => fill(input.value));
    input.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        closeMenu();
        view.focus();
      } else if (e.key === "Enter") {
        e.preventDefault();
        (list.firstElementChild as HTMLButtonElement | null)?.click();
      }
    });
    fill("");
    menu.append(input, list);
    dom.append(menu);
    document.addEventListener("mousedown", onOutside, true);
    input.focus();
  }

  diagram.addEventListener("click", (event) => {
    const svg = (event.target as Element | null)?.closest?.("svg");
    if (!(svg instanceof SVGSVGElement) || !diagram.contains(svg)) return;
    event.preventDefault();
    event.stopPropagation();
    window.clearTimeout(openTimer);
    openTimer = window.setTimeout(() => {
      openTimer = 0;
      openSvgLightbox(svg);
    }, 250);
  });
  diagram.addEventListener("dblclick", (event) => {
    window.clearTimeout(openTimer);
    openTimer = 0;
    event.preventDefault();
    editDiagram();
  });
  document.addEventListener("mousedown", onDocDown, true);
  langBtn.addEventListener("click", openMenu);
  copyBtn.addEventListener("click", async () => {
    clearTimeout(copyTimer);
    try {
      await navigator.clipboard.writeText(node.textContent);
      copyLabel.textContent = "已复制";
    } catch (e) {
      console.error("复制代码失败", e);
      copyLabel.textContent = "复制失败";
    }
    copyTimer = window.setTimeout(() => (copyLabel.textContent = "复制"), 1500);
  });

  render();
  syncDiagram();

  return {
    dom,
    contentDOM: code,
    update(next) {
      if (next.type !== node.type) return false;
      const prevText = node.textContent;
      const prevLang = node.attrs.language;
      node = next;
      if (!mermaidOn()) editing = false;
      render();
      if (prevText !== node.textContent || prevLang !== node.attrs.language || mermaidOn() !== dom.classList.contains("is-mermaid")) syncDiagram();
      return true;
    },
    stopEvent(e) {
      const t = e.target as globalThis.Node | null;
      return !!t && (head.contains(t) || diagram.contains(t) || !!menu?.contains(t));
    },
    ignoreMutation(m) {
      return !code.contains(m.target);
    },
    destroy() {
      paintGen++;
      window.clearTimeout(openTimer);
      document.removeEventListener("mousedown", onDocDown, true);
      closeMenu();
      clearTimeout(copyTimer);
    },
  };
});
