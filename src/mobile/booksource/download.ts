import { invoke } from "@tauri-apps/api/core";
import { loadBookInfo, loadChapters, loadContent } from "./engine";
import type { Hit } from "./search";
import type { BookSource } from "./types";

export interface DownloadProgress {
  done: number;
  total: number;
  title: string;
}

export interface DownloadedBook {
  path: string;
  chapters: number;
  failed: number;
  chars: number;
}

/**
 * 把一本书抓成本地 txt，交给书架导入，用现有的阅读页读。
 * 顺序请求：小站并发多了就 403，下载是个后台活儿，慢一点没关系。
 */
export async function downloadBook(
  source: BookSource,
  hit: Hit,
  onProgress: (p: DownloadProgress) => void,
  shouldStop: () => boolean,
): Promise<DownloadedBook> {
  const retry = { shouldStop };
  let info;
  try {
    info = await loadBookInfo(source, hit, undefined, undefined, retry);
  } catch (e) {
    if (shouldStop()) throw new Error("已停止");
    throw e;
  }
  if (shouldStop()) throw new Error("已停止");
  let chapters;
  try {
    chapters = await loadChapters(source, info.tocUrl || hit.bookUrl, undefined, undefined, undefined, retry);
  } catch (e) {
    if (shouldStop()) throw new Error("已停止");
    throw e;
  }
  if (shouldStop()) throw new Error("已停止");
  if (!chapters.length) throw new Error("目录是空的，这个源可能已经失效");

  const parts: string[] = [`${hit.name}`, hit.author ? `作者：${hit.author}` : "", `来源：${source.bookSourceName}`, ""];
  let failed = 0;
  let chars = 0;
  let finished = 0;

  for (let i = 0; i < chapters.length; i++) {
    if (shouldStop()) break;
    const chapter = chapters[i];
    onProgress({ done: i, total: chapters.length, title: chapter.title });
    try {
      const content = await loadContent(source, chapter.url, undefined, undefined, retry);
      chars += content.length;
      parts.push(chapter.title, "", content, "");
    } catch {
      if (shouldStop()) break;
      failed++;
      parts.push(chapter.title, "", "（本章下载失败，可以稍后重新下载）", "");
    }
    finished++;
  }
  onProgress({ done: finished, total: chapters.length, title: "" });
  if (!finished) throw new Error("已停止");

  const text = parts.join("\n").replace(/\n{3,}/g, "\n\n");
  const path = await invoke<string>("bs_write_text", { name: `${hit.name}-${source.bookSourceName}`, content: text });
  return { path, chapters: finished, failed, chars };
}
