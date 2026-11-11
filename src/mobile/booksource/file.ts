import { invoke } from "@tauri-apps/api/core";
import { decodeBase64, decodeBytes } from "./fetch";

/**
 * 读一个书源 JSON 文件。
 *
 * 安卓的文件选择器给的是 `content://`，Rust 那边会让 Kotlin 先拷到缓存再读；
 * 桌面就是普通路径。返回文本已经去掉 BOM，直接能 JSON.parse。
 */
export async function readSourceFile(path: string): Promise<string> {
  const b64 = await invoke<string>("bs_read_file", { path });
  return decodeBytes(decodeBase64(b64));
}

/** 选择器返回的可能是单个字符串，也可能是数组 */
export function firstPath(picked: string | string[] | null): string {
  if (!picked) return "";
  return Array.isArray(picked) ? (picked[0] ?? "") : picked;
}
