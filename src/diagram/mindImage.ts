/** 思维导图粘贴图片：能贴哪些、一次一张、跨图时要不要另存一份。 */

export const MIND_IMAGE_MAX_BYTES = 10 * 1024 * 1024;

export const NOTICE_ONE_IMAGE = "一次只能粘贴一张图片";
export const NOTICE_TYPE = "只能粘贴 png、jpg、gif、webp 图片";
export const NOTICE_SIZE = "图片超过 10MB，没有粘贴";
export const NOTICE_MISSING = "有的图片读不到，只粘贴了文字";
export const NOTICE_OPEN = "这张图片打不开";

const ACCEPT_MIME = ["image/png", "image/jpeg", "image/gif", "image/webp"];
const EXT = /\.(png|jpe?g|gif|webp)$/i;

export function isMindImageFile(file: File): boolean {
  if (ACCEPT_MIME.includes(file.type)) return true;
  return EXT.test(file.name);
}

export type MindPasteClass =
  | { kind: "none" }
  | { kind: "reject"; notice: string }
  | { kind: "image"; file: File; notice?: string };

/** 剪贴板里有文件时：没有合格图片就整次放弃；多张时只用第一张 */
export function classifyMindPaste(files: File[]): MindPasteClass {
  if (!files.length) return { kind: "none" };
  const images = files.filter(isMindImageFile);
  if (!images.length) return { kind: "reject", notice: NOTICE_TYPE };
  const file = images[0];
  if (file.size > MIND_IMAGE_MAX_BYTES) return { kind: "reject", notice: NOTICE_SIZE };
  return { kind: "image", file, notice: images.length > 1 ? NOTICE_ONE_IMAGE : undefined };
}

/** 右键粘贴没有 paste 事件，从 `clipboard.read()` 的条目里取出图片。截图常常没有文件名，这里补成 image.png */
export async function imageFilesFromClipboard(items: ClipboardItem[]): Promise<File[]> {
  const out: File[] = [];
  for (const item of items) {
    const type = ACCEPT_MIME.find((t) => item.types.includes(t));
    if (!type) continue;
    const blob = await item.getType(type);
    const ext = type === "image/jpeg" ? "jpg" : type.slice("image/".length);
    out.push(new File([blob], `image.${ext}`, { type }));
  }
  return out;
}

/**
 * 从文件头读出宽高，不解码像素。JPEG 的 EXIF 方向 5–8 会交换宽高，和浏览器显示的一致。
 * 认不出时返回 null，调用方先把节点显示出来，再用图片自己的解码结果补上。
 */
export function imageHeaderSize(bytes: Uint8Array): { iw: number; ih: number } | null {
  if (bytes.length >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return pngSize(bytes);
  if (bytes.length >= 10 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return gifSize(bytes);
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) return jpegSize(bytes);
  if (bytes.length >= 16 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return webpSize(bytes);
  return null;
}

function box(iw: number, ih: number, swap = false): { iw: number; ih: number } | null {
  if (!iw || !ih) return null;
  return swap ? { iw: ih, ih: iw } : { iw, ih };
}

function pngSize(b: Uint8Array): { iw: number; ih: number } | null {
  if (b[12] !== 0x49 || b[13] !== 0x48 || b[14] !== 0x44 || b[15] !== 0x52) return null;
  const iw = ((b[16] << 24) | (b[17] << 16) | (b[18] << 8) | b[19]) >>> 0;
  const ih = ((b[20] << 24) | (b[21] << 16) | (b[22] << 8) | b[23]) >>> 0;
  return box(iw, ih);
}

function gifSize(b: Uint8Array): { iw: number; ih: number } | null {
  const sig = String.fromCharCode(b[3], b[4], b[5]);
  if (sig !== "87a" && sig !== "89a") return null;
  return box(b[6] | (b[7] << 8), b[8] | (b[9] << 8));
}

function jpegSize(b: Uint8Array): { iw: number; ih: number } | null {
  let o = 2;
  let orient = 1;
  let iw = 0;
  let ih = 0;
  while (o + 1 < b.length) {
    if (b[o] !== 0xff) break;
    while (o < b.length && b[o] === 0xff) o++;
    if (o >= b.length) break;
    const marker = b[o++];
    if (marker === 0xda || marker === 0xd9) break;
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
    if (o + 2 > b.length) break;
    const len = (b[o] << 8) | b[o + 1];
    if (len < 2 || o + len > b.length) break;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc && len >= 7) {
      ih = (b[o + 3] << 8) | b[o + 4];
      iw = (b[o + 5] << 8) | b[o + 6];
    } else if (marker === 0xe1) {
      const got = exifOrientation(b, o + 2, len - 2);
      if (got) orient = got;
    }
    o += len;
  }
  return box(iw, ih, orient >= 5 && orient <= 8);
}

/** APP1 里的 Exif 方向。只看第一张 IFD，读不到就当没有旋转 */
function exifOrientation(b: Uint8Array, start: number, len: number): number | null {
  if (len < 16 || start < 0 || start + len > b.length) return null;
  if (b[start] !== 0x45 || b[start + 1] !== 0x78 || b[start + 2] !== 0x69 || b[start + 3] !== 0x66 || b[start + 4] !== 0 || b[start + 5] !== 0) return null;
  const tiff = start + 6;
  const le = b[tiff] === 0x49 && b[tiff + 1] === 0x49;
  const be = b[tiff] === 0x4d && b[tiff + 1] === 0x4d;
  if (!le && !be) return null;
  const u16 = (o: number) => (le ? b[o] | (b[o + 1] << 8) : (b[o] << 8) | b[o + 1]);
  const u32 = (o: number) => (le ? (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0 : ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0);
  if (tiff + 8 > start + len || u16(tiff + 2) !== 42) return null;
  const ifd = tiff + u32(tiff + 4);
  if (ifd + 2 > start + len || ifd < tiff) return null;
  const count = Math.min(u16(ifd), 128);
  for (let i = 0; i < count; i++) {
    const e = ifd + 2 + i * 12;
    if (e + 12 > start + len) break;
    if (u16(e) !== 0x0112 || u16(e + 2) !== 3) continue;
    const val = u16(e + 8);
    return val >= 1 && val <= 8 ? val : null;
  }
  return null;
}

function webpSize(b: Uint8Array): { iw: number; ih: number } | null {
  const kind = String.fromCharCode(b[12], b[13], b[14], b[15]);
  if (kind === "VP8X" && b.length >= 30) {
    return box(1 + (b[24] | (b[25] << 8) | (b[26] << 16)), 1 + (b[27] | (b[28] << 8) | (b[29] << 16)));
  }
  if (kind === "VP8 " && b.length >= 30 && b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a) {
    return box((b[26] | (b[27] << 8)) & 0x3fff, (b[28] | (b[29] << 8)) & 0x3fff);
  }
  if (kind === "VP8L" && b.length >= 25 && b[20] === 0x2f) {
    const bits = (b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24)) >>> 0;
    return box((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
  }
  return null;
}

/**
 * 文件头认不出时，在后台线程解码拿宽高。不读第二遍磁盘文件，用剪贴板里的那一份。
 * 失败返回 null，不抛错，免得挡住已经显示出来的节点。
 */
export function imageBitmapSize(file: Blob): Promise<{ iw: number; ih: number } | null> {
  if (typeof createImageBitmap !== "function") return Promise.resolve(null);
  return createImageBitmap(file).then(
    (bmp) => {
      try {
        return bmp.width > 0 && bmp.height > 0 ? { iw: bmp.width, ih: bmp.height } : null;
      } finally {
        bmp.close();
      }
    },
    () => null,
  );
}

/** 按下后移动少过这么多像素，才算点击，不算拖动节点 */
export const PHOTO_DRAG_PX = 4;
/**
 * 第一次点击已经打开灯箱之后，这段时间内、离原点不远的第二次点击算双击。
 * 只用来收起灯箱并进入编辑，不会推迟第一次打开。
 */
export const PHOTO_DBL_MS = 500;
/** 两次点击隔得比拖动阈值宽一点，手抖仍算双击，点到灯箱别处则只关掉不编辑 */
export const PHOTO_DBL_PX = 24;

/** 松手时：点在图片上且几乎没移动就立刻放大；拖动、点文字、坏图只选中 */
export function mindPhotoClick(input: { onPhoto: boolean; movedPx: number; broken: boolean; hasImage: boolean }): "open" | "select" {
  if (!input.onPhoto || input.broken || !input.hasImage) return "select";
  if (input.movedPx >= PHOTO_DRAG_PX) return "select";
  return "open";
}

/** 同一次手势里的第二次松手（detail ≥ 2）直接编辑，不再打开灯箱 */
export function mindPhotoRelease(input: { onPhoto: boolean; movedPx: number; broken: boolean; hasImage: boolean; detail: number }): "open" | "edit" | "select" {
  if (mindPhotoClick(input) !== "open") return "select";
  return input.detail >= 2 ? "edit" : "open";
}

/** 灯箱已经打开后的下一次点击。拖动留给灯箱平移，其余双击去编辑说明 */
export function mindPhotoSecondClick(input: { elapsedMs: number; apartPx: number; movedPx: number; primaryButton: boolean }): "edit" | "leave" {
  if (!input.primaryButton) return "leave";
  if (input.elapsedMs > PHOTO_DBL_MS) return "leave";
  if (input.apartPx > PHOTO_DBL_PX) return "leave";
  if (input.movedPx >= PHOTO_DRAG_PX) return "leave";
  return "edit";
}

/** `读书笔记.mind.mmd` → 目录键 `所在文件夹/读书笔记.mind.assets`，用来判断是不是同一张图 */
export function mindAssetKey(docPath: string): string {
  const slash = Math.max(docPath.lastIndexOf("/"), docPath.lastIndexOf("\\"));
  const dir = slash < 0 ? "" : docPath.slice(0, slash);
  const file = slash < 0 ? docPath : docPath.slice(slash + 1);
  const stem = file.toLowerCase().endsWith(".mind.mmd") ? file.slice(0, -4).toLowerCase() : file.toLowerCase();
  return `${dir}/${stem}.assets`;
}

export function sameMindFile(a: string, b: string): boolean {
  return !!a && !!b && mindAssetKey(a) === mindAssetKey(b);
}

/** 图片路径相对图所在目录，拼成相对笔记库的路径 */
export function joinMindImage(docPath: string, image: string): string {
  const slash = Math.max(docPath.lastIndexOf("/"), docPath.lastIndexOf("\\"));
  const dir = slash < 0 ? "" : docPath.slice(0, slash).replace(/\\/g, "/");
  const raw = `${dir ? `${dir}/` : ""}${image}`.replace(/\\/g, "/");
  const out: string[] = [];
  for (const part of raw.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return out.join("/");
}
