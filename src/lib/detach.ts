/** 把标签拖出当前窗口时，判断指针是否已经离开窗口，并解析新窗口的启动参数。 */

export function pointOutside(px: number, py: number, x: number, y: number, width: number, height: number): boolean {
  if (!(width > 0) || !(height > 0)) return false;
  if (!Number.isFinite(px) || !Number.isFinite(py)) return false;
  return px < x || py < y || px >= x + width || py >= y + height;
}

/** 新窗口左上角放在松开鼠标的位置附近，标题栏还能被按住。 */
export function detachedOrigin(cursorX: number, cursorY: number): { x: number; y: number } {
  return { x: Math.round(cursorX - 48), y: Math.round(cursorY - 12) };
}

export interface DetachedLaunch {
  vault: string;
  doc: string;
}

/** 从地址栏读出要单独打开的笔记库和笔记。主窗口没有这两个参数。 */
export function detachedLaunch(search: string): DetachedLaunch | null {
  const q = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const vault = q.get("vault");
  const doc = q.get("doc");
  if (!vault || !doc) return null;
  return { vault, doc };
}

/** 沿用当前页面的地址，只带上笔记库和要打开的笔记。 */
export function detachedUrl(href: string, vault: string, doc: string): string {
  const url = new URL(href);
  url.search = "";
  url.hash = "";
  url.searchParams.set("vault", vault);
  url.searchParams.set("doc", doc);
  return url.toString();
}
