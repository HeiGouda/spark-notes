import text from "./bundled-sources.json?raw";

/**
 * 安装包内置书源原文。
 * 手机端由 Vite 打进 `dist-mobile`，安卓包用的就是这份前端产物，不依赖用户机器上的桌面路径。
 */
export function bundledCatalogText(): string {
  return text;
}
