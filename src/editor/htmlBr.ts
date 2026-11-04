import { $view } from "@milkdown/kit/utils";
import { htmlSchema } from "@milkdown/kit/preset/commonmark";
import { isBrHtml } from "../lib/br";

/** `<br>` 画成换行。其它 HTML 仍按原文显示，不执行。 */
export const htmlBrView = $view(htmlSchema.node, () => (node) => {
  const value = () => String(node.attrs.value ?? "");
  if (!isBrHtml(value())) {
    const span = document.createElement("span");
    span.dataset.type = "html";
    span.dataset.value = value();
    span.textContent = value();
    return {
      dom: span,
      update(next: typeof node) {
        if (next.type !== node.type) return false;
        const nextValue = String(next.attrs.value ?? "");
        if (isBrHtml(nextValue)) return false;
        span.dataset.value = nextValue;
        span.textContent = nextValue;
        return true;
      },
    };
  }
  return {
    dom: document.createElement("br"),
    update(next: typeof node) {
      return next.type === node.type && isBrHtml(String(next.attrs.value ?? ""));
    },
  };
});
