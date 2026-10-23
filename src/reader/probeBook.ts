/**
 * 打开前能确定的版式。
 * PDF 看扩展名就够了。TXT 不是固定版式。
 * EPUB、MOBI、AZW3 要等阅读页里那一次 makeBook，这里不再整本解析。
 */
export function preOpenFixed(name: string): boolean | null {
  if (/\.pdf$/i.test(name)) return true;
  if (/\.txt$/i.test(name)) return false;
  return null;
}
