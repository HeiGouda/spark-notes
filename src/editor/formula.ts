import { $inputRule, $nodeSchema, $remark, $view } from "@milkdown/kit/utils";
import { InputRule } from "@milkdown/kit/prose/inputrules";
import type { Node } from "@milkdown/kit/prose/model";
import type { EditorView, NodeView } from "@milkdown/kit/prose/view";
import remarkMath from "remark-math";
import { renderFormulaInto } from "../lib/formula";

/**
 * 正文公式。remark-math 和 Milkdown 7.22 配套（Crepe 的公式功能也用它）。
 * 官方 @milkdown/plugin-math 停在 7.5；Crepe 的 latex 功能还要求换成 CodeMirror 代码块，
 * 所以这里只接解析、KaTeX 和写回，不动现有代码块。
 *
 * 单行 `$$...$$` 会被 remark-math 收成 inlineMath，写回时会变成单个 `$`。
 * 看到原文两侧是 `$$` 就标成 displayMath，保存仍写 `$$`。
 */

interface MdNode {
  type: string;
  value?: string;
  children?: MdNode[];
  position?: { start: { offset?: number }; end: { offset?: number } };
}

function fileText(file: unknown): string | null {
  const value = (file as { value?: unknown } | null)?.value;
  return typeof value === "string" ? value : null;
}

function isDisplaySource(raw: string): boolean {
  return raw.length >= 5 && raw.startsWith("$$") && raw.endsWith("$$");
}

const remarkMathPlugin = $remark("ttnote-remark-math", () => remarkMath);

const remarkDisplayMath = $remark("ttnote-display-math", () => () => (tree: unknown, file: unknown) => {
  const source = fileText(file);
  if (!source) return;
  const walk = (node: MdNode) => {
    if (node.type === "inlineMath" && node.position) {
      const start = node.position.start.offset;
      const end = node.position.end.offset;
      if (start != null && end != null && isDisplaySource(source.slice(start, end))) node.type = "displayMath";
    }
    node.children?.forEach(walk);
  };
  walk(tree as MdNode);
});

function fenceDollars(value: string, min: number): string {
  let size = min;
  while (new RegExp(`(^|[^$])${"\\$".repeat(size)}([^$]|$)`).test(value)) size++;
  const sequence = "$".repeat(size);
  return `${sequence}${value}${sequence}`;
}

export const formulaStringifyHandlers = {
  displayMath: (node: { value?: string }) => fenceDollars(node.value ?? "", 2),
};

const mathInlineSchema = $nodeSchema("math_inline", () => ({
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  attrs: { value: { default: "", validate: "string" } },
  parseDOM: [{ tag: "span.math-inline", getAttrs: (dom) => ({ value: (dom as HTMLElement).dataset.value ?? "" }) }],
  toDOM: (node) => ["span", { class: "math-inline", "data-value": node.attrs.value as string }],
  parseMarkdown: {
    match: (node) => node.type === "inlineMath",
    runner: (state, node, type) => {
      state.addNode(type, { value: String(node.value ?? "") });
    },
  },
  toMarkdown: {
    match: (node) => node.type.name === "math_inline",
    runner: (state, node) => {
      state.addNode("inlineMath", undefined, String(node.attrs.value ?? ""));
    },
  },
}));

const mathDisplaySchema = $nodeSchema("math_display", () => ({
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  attrs: { value: { default: "", validate: "string" } },
  parseDOM: [{ tag: "span.math-display", getAttrs: (dom) => ({ value: (dom as HTMLElement).dataset.value ?? "" }) }],
  toDOM: (node) => ["span", { class: "math-display", "data-value": node.attrs.value as string }],
  parseMarkdown: {
    match: (node) => node.type === "displayMath",
    runner: (state, node, type) => {
      state.addNode(type, { value: String(node.value ?? "") });
    },
  },
  toMarkdown: {
    match: (node) => node.type.name === "math_display",
    runner: (state, node) => {
      state.addNode("displayMath", undefined, String(node.attrs.value ?? ""));
    },
  },
}));

const mathBlockSchema = $nodeSchema("math_block", () => ({
  group: "block",
  atom: true,
  selectable: true,
  attrs: { value: { default: "", validate: "string" } },
  parseDOM: [{ tag: "div.math-block", getAttrs: (dom) => ({ value: (dom as HTMLElement).dataset.value ?? "" }) }],
  toDOM: (node) => ["div", { class: "math-block", "data-value": node.attrs.value as string }],
  parseMarkdown: {
    match: (node) => node.type === "math",
    runner: (state, node, type) => {
      state.addNode(type, { value: String(node.value ?? "") });
    },
  },
  toMarkdown: {
    match: (node) => node.type.name === "math_block",
    runner: (state, node) => {
      state.addNode("math", undefined, String(node.attrs.value ?? ""));
    },
  },
}));

function createMathView(displayMode: boolean, block: boolean) {
  return (initial: Node, view: EditorView, getPos: () => number | undefined): NodeView => {
    let node = initial;
    const dom = document.createElement(block ? "div" : "span");
    dom.className = block ? "math-block" : displayMode ? "math-display" : "math-inline";
    dom.contentEditable = "false";
    const out = document.createElement("span");
    out.className = "math-render";
    dom.append(out);
    const paint = (value: string) => renderFormulaInto(out, value, displayMode);
    paint(String(node.attrs.value ?? ""));

    let source: HTMLTextAreaElement | null = null;
    const onInput = () => {
      const pos = getPos();
      if (pos == null || !source) return;
      view.dispatch(view.state.tr.setNodeMarkup(pos, undefined, { value: source.value }));
    };

    return {
      dom,
      update(next) {
        if (next.type !== node.type) return false;
        const prev = String(node.attrs.value ?? "");
        node = next;
        const value = String(node.attrs.value ?? "");
        if (value !== prev) {
          if (source && source.value !== value) source.value = value;
          paint(value);
        }
        return true;
      },
      selectNode() {
        dom.classList.add("is-selected");
        if (!source) {
          source = document.createElement("textarea");
          source.className = "math-source";
          source.spellcheck = false;
          source.value = String(node.attrs.value ?? "");
          source.addEventListener("input", onInput);
          dom.append(source);
        }
        source.focus();
      },
      deselectNode() {
        dom.classList.remove("is-selected");
        source?.removeEventListener("input", onInput);
        source?.remove();
        source = null;
      },
      stopEvent(event) {
        const target = event.target;
        return !!source && target instanceof globalThis.Node && (target === source || source.contains(target));
      },
      ignoreMutation() {
        return true;
      },
    };
  };
}

const mathInlineView = $view(mathInlineSchema.node, () => createMathView(false, false));
const mathDisplayView = $view(mathDisplaySchema.node, () => createMathView(true, false));
const mathBlockView = $view(mathBlockSchema.node, () => createMathView(true, true));

const mathDisplayInput = $inputRule((ctx) =>
  new InputRule(/(?<!\$)\$\$([^$\n]+)\$\$(?!\$)$/, (state, match, start, end) => {
    const at = state.doc.resolve(start);
    if (at.parent.type.spec.code) return null;
    const value = match[1] ?? "";
    if (at.parent.type.name === "paragraph" && at.parent.textContent === match[0]) {
      return state.tr.replaceWith(at.before(), at.after(), mathBlockSchema.type(ctx).create({ value }));
    }
    return state.tr.replaceWith(start, end, mathDisplaySchema.type(ctx).create({ value }));
  }),
);

const mathInlineInput = $inputRule((ctx) =>
  new InputRule(/(?<!\$)\$(?!\$)([^$\n]+)\$(?!\$)$/, (state, match, start, end) => {
    if (state.doc.resolve(start).parent.type.spec.code) return null;
    return state.tr.replaceWith(start, end, mathInlineSchema.type(ctx).create({ value: match[1] ?? "" }));
  }),
);

export const formulaPlugins = [
  remarkMathPlugin,
  remarkDisplayMath,
  mathInlineSchema,
  mathDisplaySchema,
  mathBlockSchema,
  mathInlineView,
  mathDisplayView,
  mathBlockView,
  mathDisplayInput,
  mathInlineInput,
].flat();
