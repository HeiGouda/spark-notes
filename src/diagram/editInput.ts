/**
 * 导图节点上的文字输入框。
 * 画布可以滚动、缩放；输入框若用绝对定位留在内容坐标里，Windows 输入法会按滚动前的位置弹候选窗。
 * 这里把内容坐标换成视口坐标，输入框用 position:fixed 贴在节点看见的位置上。
 */

export interface HostOrigin {
  left: number;
  top: number;
  clientLeft: number;
  clientTop: number;
  scrollLeft: number;
  scrollTop: number;
}

export function hostOrigin(el: HTMLElement): HostOrigin {
  const r = el.getBoundingClientRect();
  return {
    left: r.left,
    top: r.top,
    clientLeft: el.clientLeft,
    clientTop: el.clientTop,
    scrollLeft: el.scrollLeft,
    scrollTop: el.scrollTop,
  };
}

/** contentLeft/Top 是缩放后的画布内容坐标（以前直接写进 left/top 的那个数）。 */
export function contentToViewport(contentLeft: number, contentTop: number, host: HostOrigin): { left: number; top: number } {
  return {
    left: host.left + host.clientLeft + contentLeft - host.scrollLeft,
    top: host.top + host.clientTop + contentTop - host.scrollTop,
  };
}

/**
 * 输入框超出画布可见区域的部分裁掉，免得盖住工具栏。
 * 完全在画布里时不设 clip-path。文字输入框本身不要用这个结果：
 * 只要设了 clip-path，Windows 就可能读不到光标，候选窗会跑到窗口左上角。
 */
export function clipToHost(
  box: { left: number; top: number; width: number; height: number },
  host: { left: number; top: number; right: number; bottom: number },
): string | undefined {
  const top = Math.max(0, host.top - box.top);
  const left = Math.max(0, host.left - box.left);
  const right = Math.max(0, box.left + box.width - host.right);
  const bottom = Math.max(0, box.top + box.height - host.bottom);
  if (top < 0.5 && left < 0.5 && right < 0.5 && bottom < 0.5) return undefined;
  return `inset(${top}px ${right}px ${bottom}px ${left}px)`;
}

/** 按下的是不是这个输入框。是的话不要结束编辑，让浏览器把光标放到点击的字上。 */
export function hitsEditorInput(target: EventTarget | null, input: HTMLElement | null): boolean {
  if (!input || !(target instanceof Node)) return false;
  return target === input || input.contains(target);
}

/**
 * 光标距窗口底边至少留出这么多，候选窗才放得下。
 * 贴着底边时 WebView2 不会把候选窗翻到光标上方，而是直接画到窗口左上角。
 */
export const IME_BOTTOM_GAP = 200;

/** 输入框底边越过「窗口底边 - gap」时，画布 scrollTop 要增加的像素。不够 0.5 像素则不动。 */
export function imeLift(boxBottom: number, viewBottom: number, gap = IME_BOTTOM_GAP): number {
  if (!Number.isFinite(boxBottom) || !Number.isFinite(viewBottom)) return 0;
  const overflow = boxBottom - (viewBottom - gap);
  return overflow > 0.5 ? overflow : 0;
}

/**
 * 输入框太靠窗口底边时，把画布往上滚，并立刻改输入框的 top。
 * 不等下一次渲染，组字开始前光标就已经离开底边。返回实际滚过的像素。
 */
export function liftCaretForIme(host: HTMLElement, input: HTMLElement, viewBottom = window.innerHeight): number {
  const lift = imeLift(input.getBoundingClientRect().bottom, viewBottom);
  if (lift <= 0) return 0;
  const before = host.scrollTop;
  const max = Math.max(0, host.scrollHeight - host.clientHeight);
  const applied = Math.min(lift, Math.max(0, max - before));
  if (applied <= 0) return 0;
  host.scrollTop = before + applied;
  const top = Number.parseFloat(input.style.top);
  if (Number.isFinite(top)) input.style.top = `${top - applied}px`;
  void input.offsetHeight;
  return applied;
}

/**
 * 透明无边框窗口里，WebView2 有时还记着 (0, 0)，候选窗就钉在窗口左上角。
 * 组字开始时通知它父窗口的真实位置。不在桌面壳里时什么都不做。
 */
export function refreshImeAnchor(): void {
  if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return;
  void import("@tauri-apps/api/core")
    .then(({ invoke }) => invoke("ime_anchor"))
    .catch(() => {});
}
