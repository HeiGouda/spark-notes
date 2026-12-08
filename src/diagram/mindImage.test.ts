import { describe, expect, it } from "vitest";
import {
  MIND_IMAGE_MAX_BYTES, NOTICE_ONE_IMAGE, NOTICE_SIZE, NOTICE_TYPE, PHOTO_DBL_MS, PHOTO_DBL_PX, PHOTO_DRAG_PX,
  classifyMindPaste, imageHeaderSize, joinMindImage, mindAssetKey, mindPhotoClick, mindPhotoRelease, mindPhotoSecondClick, sameMindFile,
} from "./mindImage";

function file(name: string, type: string, bytes = 4): File {
  return new File([new Uint8Array(bytes)], name, { type });
}

describe("思维导图粘贴图片", () => {
  it("没有文件时仍走文字粘贴", () => {
    expect(classifyMindPaste([])).toEqual({ kind: "none" });
  });

  it("只收 png、jpg、gif、webp，多张只用第一张", () => {
    const png = file("a.png", "image/png");
    const gif = file("b.gif", "image/gif");
    expect(classifyMindPaste([png])).toEqual({ kind: "image", file: png, notice: undefined });
    const many = classifyMindPaste([file("shot.png", "image/png"), gif]);
    expect(many.kind === "image" && many.notice).toBe(NOTICE_ONE_IMAGE);
    expect(classifyMindPaste([file("a.svg", "image/svg+xml")])).toEqual({ kind: "reject", notice: NOTICE_TYPE });
    expect(classifyMindPaste([file("a.bmp", "image/bmp")])).toEqual({ kind: "reject", notice: NOTICE_TYPE });
    expect(classifyMindPaste([file("a.pdf", "application/pdf")])).toEqual({ kind: "reject", notice: NOTICE_TYPE });
    expect(classifyMindPaste([file("照片.JPEG", "")]).kind).toBe("image");
    const big = file("a.png", "image/png", MIND_IMAGE_MAX_BYTES + 1);
    expect(classifyMindPaste([big])).toEqual({ kind: "reject", notice: NOTICE_SIZE });
  });

  it("同一张图共用附件目录，另一张图要另存", () => {
    expect(sameMindFile("笔记/读书.mind.mmd", "笔记/读书.mind.mmd")).toBe(true);
    expect(sameMindFile("笔记/读书.MIND.MMD", "笔记/读书.mind.mmd")).toBe(true);
    expect(sameMindFile("笔记/读书.mind.mmd", "其他/读书.mind.mmd")).toBe(false);
    expect(mindAssetKey("笔记/读书 记.mind.mmd")).toBe("笔记/读书 记.mind.assets");
    expect(joinMindImage("笔记/读书.mind.mmd", "读书.mind.assets/a b.png")).toBe("笔记/读书.mind.assets/a b.png");
    expect(joinMindImage("读书.mind.mmd", "读书.mind.assets/a.png")).toBe("读书.mind.assets/a.png");
  });

  it("从文件头读宽高，不解码像素；JPEG 旋转方向会交换宽高", () => {
    expect(imageHeaderSize(new Uint8Array([1, 2, 3, 4]))).toBeNull();
    const png = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
      0x00, 0x00, 0x01, 0x40, 0x00, 0x00, 0x00, 0xb4,
    ]);
    expect(imageHeaderSize(png)).toEqual({ iw: 320, ih: 180 });
    const gif = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 40, 0, 20, 0]);
    expect(imageHeaderSize(gif)).toEqual({ iw: 40, ih: 20 });
    const webp = new Uint8Array(30);
    webp.set([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x58]);
    webp[24] = 199;
    webp[27] = 99;
    expect(imageHeaderSize(webp)).toEqual({ iw: 200, ih: 100 });
    const lossy = new Uint8Array(30);
    lossy.set([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20]);
    lossy[23] = 0x9d;
    lossy[24] = 0x01;
    lossy[25] = 0x2a;
    lossy[26] = 15;
    lossy[28] = 10;
    expect(imageHeaderSize(lossy)).toEqual({ iw: 15, ih: 10 });
    const lossless = new Uint8Array(25);
    lossless.set([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x4c]);
    lossless[20] = 0x2f;
    lossless[21] = 0x01;
    lossless[22] = 0x40;
    expect(imageHeaderSize(lossless)).toEqual({ iw: 2, ih: 2 });
    expect(imageHeaderSize(jpeg(30, 20))).toEqual({ iw: 30, ih: 20 });
    expect(imageHeaderSize(jpeg(30, 20, 6))).toEqual({ iw: 20, ih: 30 });
    expect(imageHeaderSize(jpeg(30, 20, 1))).toEqual({ iw: 30, ih: 20 });
    expect(imageHeaderSize(jpeg(30, 20, 8))).toEqual({ iw: 20, ih: 30 });
  });
});

function jpeg(width: number, height: number, orientation?: number): Uint8Array {
  const sof = [0xff, 0xc0, 0x00, 0x0b, 0x08, height >> 8, height & 255, width >> 8, width & 255, 0x01, 0x01, 0x11, 0x00];
  if (!orientation) return new Uint8Array([0xff, 0xd8, ...sof]);
  const payload = [
    0x45, 0x78, 0x69, 0x66, 0x00, 0x00,
    0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00,
    0x01, 0x00,
    0x12, 0x01, 0x03, 0x00, 0x01, 0x00, 0x00, 0x00, orientation, 0x00, 0x00, 0x00,
  ];
  const len = payload.length + 2;
  return new Uint8Array([0xff, 0xd8, 0xff, 0xe1, len >> 8, len & 255, ...payload, ...sof]);
}

describe("点图片放大还是编辑说明", () => {
  const photo = { onPhoto: true, movedPx: 0, broken: false, hasImage: true };

  it("点在图片上且没拖动就立刻打开，拖动、文字、坏图只选中", () => {
    expect(mindPhotoClick(photo)).toBe("open");
    expect(mindPhotoClick({ ...photo, movedPx: PHOTO_DRAG_PX - 1 })).toBe("open");
    expect(mindPhotoClick({ ...photo, movedPx: PHOTO_DRAG_PX })).toBe("select");
    expect(mindPhotoClick({ ...photo, onPhoto: false })).toBe("select");
    expect(mindPhotoClick({ ...photo, broken: true })).toBe("select");
    expect(mindPhotoClick({ ...photo, hasImage: false })).toBe("select");
    expect(mindPhotoRelease({ ...photo, detail: 1 })).toBe("open");
    expect(mindPhotoRelease({ ...photo, detail: 2 })).toBe("edit");
    expect(mindPhotoRelease({ ...photo, detail: 2, movedPx: PHOTO_DRAG_PX })).toBe("select");
    expect(mindPhotoRelease({ ...photo, detail: 2, onPhoto: false })).toBe("select");
  });

  it("紧接着的第二次点击编辑说明；拖远、拖动、超时或右键留给灯箱", () => {
    const dbl = { elapsedMs: 100, apartPx: 0, movedPx: 0, primaryButton: true };
    expect(mindPhotoSecondClick(dbl)).toBe("edit");
    expect(mindPhotoSecondClick({ ...dbl, elapsedMs: PHOTO_DBL_MS })).toBe("edit");
    expect(mindPhotoSecondClick({ ...dbl, apartPx: PHOTO_DBL_PX })).toBe("edit");
    expect(mindPhotoSecondClick({ ...dbl, movedPx: PHOTO_DRAG_PX - 1 })).toBe("edit");
    expect(mindPhotoSecondClick({ ...dbl, elapsedMs: PHOTO_DBL_MS + 1 })).toBe("leave");
    expect(mindPhotoSecondClick({ ...dbl, apartPx: PHOTO_DBL_PX + 1 })).toBe("leave");
    expect(mindPhotoSecondClick({ ...dbl, movedPx: PHOTO_DRAG_PX })).toBe("leave");
    expect(mindPhotoSecondClick({ ...dbl, primaryButton: false })).toBe("leave");
  });
});
