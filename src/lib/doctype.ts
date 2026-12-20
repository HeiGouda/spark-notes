import { baseName } from "./api";

/** 笔记库里认识的三种文档，规则与 Rust 侧 doctype.rs 一致。HTML 和图片单独预览。 */
export type DocKind = "note" | "mind" | "flow";
/** 目录里的 HTML 和图片只保留路径，不创建编辑器。 */
export type PreviewKind = "html" | "image";
export type OpenKind = DocKind | PreviewKind;

export function isReadOnly(kind: OpenKind | undefined): kind is PreviewKind {
  return kind === "image" || kind === "html";
}

export const DOC_EXT: Record<DocKind, string> = { note: ".md", mind: ".mind.mmd", flow: ".flow.mmd" };
export const DOC_LABEL: Record<DocKind, string> = { note: "笔记", mind: "思维导图", flow: "流程图" };
/** 文件树行尾的类型小字，笔记不显示 */
export const DOC_TAG: Record<DocKind, string> = { note: "", mind: "导图", flow: "流程" };
export const DOC_ICON: Record<DocKind, string> = { note: "file", mind: "mind", flow: "flow" };

const ORDER: DocKind[] = ["mind", "flow", "note"];

/** 拆成去掉扩展名的部分和类型；不认识的文件返回 null */
export function splitDoc(path: string): { stem: string; kind: DocKind } | null {
  const lower = path.toLowerCase();
  for (const kind of ORDER) {
    const ext = DOC_EXT[kind];
    if (lower.length > ext.length && lower.endsWith(ext)) {
      const stem = path.slice(0, path.length - ext.length);
      if (!stem.endsWith("/")) return { stem, kind };
    }
  }
  return null;
}

export function docKind(path: string): DocKind | null {
  return splitDoc(path)?.kind ?? null;
}

export function isDiagram(path: string): boolean {
  const k = docKind(path);
  return k === "mind" || k === "flow";
}

/** 文件名去掉扩展名，用于显示 */
export function docName(path: string): string {
  const file = baseName(path);
  return splitDoc(file)?.stem ?? file;
}

/** 目录图片。与 Rust `image_parts` 一致，大小写不敏感；`.jpeg` 先于 `.jpg` */
const IMAGE_EXTS = [".jpeg", ".jpg", ".png", ".gif", ".webp", ".svg"];
const HTML_EXTS = [".html", ".htm"];

/** 只看最后一段，改名时保留含点的原扩展名。 */
function fileParts(path: string, extensions: string[]) {
  const file = baseName(path);
  const dot = file.lastIndexOf(".");
  if (dot <= 0 || !extensions.includes(file.slice(dot).toLowerCase())) return null;
  return { stem: file.slice(0, dot), ext: file.slice(dot) };
}

export const imageParts = (path: string) => fileParts(path, IMAGE_EXTS);
export const isHtmlPath = (path: string) => fileParts(path, HTML_EXTS) !== null;
export const previewParts = (path: string) => fileParts(path, HTML_EXTS) ?? imageParts(path);

export function isImagePath(path: string): boolean {
  return imageParts(path) != null;
}

/** 目录图片的显示名：完整文件名，保留扩展名 */
export function imageDisplayName(path: string): string {
  return baseName(path);
}

/** 空名字不算；`image.png` 这类通用名与 `attachmentName` 同一判断，并且扩展名必须是目录图片 */
export function isGenericImageName(name: string): boolean {
  return /^image\.\w+$/i.test(name.trim()) && isImagePath(name);
}

const IMAGE_MIME: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/svg+xml": "svg",
};

/**
 * 拖入或粘贴的文件若能放进目录，返回交给后端的文件名；否则返回 null。
 * 没有真正文件名的截图收成 `image.ext`，由后端改成带时间的名字。
 */
export function incomingImageName(file: { name?: string; type?: string }): string | null {
  const name = file.name?.trim() ?? "";
  if (name && isImagePath(name) && !isGenericImageName(name)) return name;
  if (!name || isGenericImageName(name)) {
    const fromName = name ? imageParts(name)?.ext.slice(1) : "";
    const ext = fromName || IMAGE_MIME[file.type ?? ""] || (name ? "" : "png");
    if (!ext || !isImagePath(`image.${ext}`)) return null;
    return `image.${ext}`;
  }
  return null;
}

export function fileIcon(path: string): string {
  if (isHtmlPath(path)) return "code";
  if (isImagePath(path)) return "image";
  const kind = docKind(path);
  return kind ? DOC_ICON[kind] : "file";
}

/** 文件名颜色。普通文件夹和不认识的文件没有专属色。`book` 表示这一项本身是表格簿。 */
export type FileNameTone = OpenKind | "book" | "svg";

export function fileNameTone(path: string, book = false): FileNameTone | null {
  if (book) return "book";
  if (isHtmlPath(path)) return "html";
  const image = imageParts(path);
  if (image) return image.ext.toLowerCase() === ".svg" ? "svg" : "image";
  return docKind(path);
}

/** 文件名颜色类。没有专属色时不返回，调用处保持正文色。 */
export function fileNameClass(path: string, book = false): string | undefined {
  const tone = fileNameTone(path, book);
  return tone ? `name-${tone}` : undefined;
}

export function openIcon(kind: OpenKind): string {
  return kind === "html" ? "code" : kind === "image" ? "image" : DOC_ICON[kind];
}
