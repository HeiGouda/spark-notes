import { load, type Store } from "@tauri-apps/plugin-store";
import { isTheme, type Theme } from "../lib/themes";

export interface VaultMeta {
  /** 上次成功同步的时间（毫秒），0 表示还没下载过 */
  lastSyncMs: number;
  files: number;
}

/** 笔记阅读字号（像素）。以前的小 / 中 / 大 / 特大按 14 / 16 / 18 / 20 换算 */
export const READ_FONT_MIN = 10;
export const READ_FONT_MAX = 32;
export const READ_FONT_DEFAULT = 16;

const LEGACY_READ_SIZE: Record<string, number> = { small: 14, medium: 16, large: 18, xlarge: 20 };

export function normalizeReadSize(raw: unknown): number {
  if (typeof raw === "number" && Number.isFinite(raw)) return clampReadSize(Math.round(raw));
  if (typeof raw === "string") {
    if (raw in LEGACY_READ_SIZE) return LEGACY_READ_SIZE[raw];
    const n = Number(raw);
    if (Number.isFinite(n)) return clampReadSize(Math.round(n));
  }
  return READ_FONT_DEFAULT;
}

function clampReadSize(n: number): number {
  return Math.min(READ_FONT_MAX, Math.max(READ_FONT_MIN, n));
}

export interface ReaderPrefs {
  theme: Theme;
  size: number;
}

export const DEFAULT_READER: ReaderPrefs = { theme: "light", size: READ_FONT_DEFAULT };

export interface RecentOpen {
  path: string;
  openedAt: number;
}

export interface MobilePrefs {
  current: string | null;
  meta: Record<string, VaultMeta>;
  reader: ReaderPrefs;
  /** 每个笔记库最近打开的文件，新的在前 */
  recent: Record<string, RecentOpen[]>;
}

let store: Store | null = null;

async function open(): Promise<Store> {
  store ??= await load("mobile.json", { defaults: {}, autoSave: false });
  return store;
}

function readerPrefs(raw: Partial<ReaderPrefs> | undefined): ReaderPrefs {
  return {
    theme: isTheme(raw?.theme) ? raw.theme : DEFAULT_READER.theme,
    size: normalizeReadSize(raw?.size),
  };
}

export async function loadPrefs(): Promise<MobilePrefs> {
  const s = await open();
  return {
    current: (await s.get<string>("current")) ?? null,
    meta: (await s.get<Record<string, VaultMeta>>("meta")) ?? {},
    reader: readerPrefs(await s.get<Partial<ReaderPrefs>>("reader")),
    recent: (await s.get<Record<string, RecentOpen[]>>("recent")) ?? {},
  };
}

export async function savePrefs(prefs: MobilePrefs): Promise<void> {
  const s = await open();
  await s.set("current", prefs.current);
  await s.set("meta", prefs.meta);
  await s.set("reader", prefs.reader);
  await s.set("recent", prefs.recent);
  await s.save();
}
