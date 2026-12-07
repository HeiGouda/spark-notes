import { invoke } from "@tauri-apps/api/core";
import { isRegistered, register, unregister, type ShortcutHandler } from "@tauri-apps/plugin-global-shortcut";
import { watch } from "vue";
import { shortcutOf } from "./commands";
import { toGlobalAccelerator } from "./shortcut";
import { useNoticeStore } from "../stores/notice";
import { useUiStore } from "../stores/ui";

export const BOSS_COMMAND_ID = "app.boss";

let started = false;
let generation = 0;
let chain: Promise<void> = Promise.resolve();
/** 当前已向系统注册的全局快捷键 */
let registered: string | null = null;
/** 全局快捷键生效时，隐藏可以连任务栏按钮一起去掉 */
let armed = false;

/** 隐藏所有窗口；再执行一次全部恢复。窗口没有焦点时靠全局快捷键触发。 */
export function toggleBoss(): Promise<void> {
  return invoke("boss_toggle", { skipTaskbar: armed });
}

/** 快捷键被清掉或注册失败时，把已经藏起来的窗口找回来，避免再也打不开 */
function revealIfStuck(): Promise<void> {
  return invoke("boss_reveal");
}

function publishArmed(value: boolean): Promise<void> {
  return invoke("boss_set_armed", { armed: value });
}

/** 插件把 Windows 的 ERROR_HOTKEY_ALREADY_REGISTERED 写成这句。 */
export function isHotkeyAlreadyRegistered(error: unknown): boolean {
  return errorText(error).includes("HotKey already registered");
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  if (error && typeof error === "object" && "message" in error) return String(error.message);
  return String(error);
}

export interface GlobalShortcutApi {
  isRegistered(accelerator: string): Promise<boolean>;
  register(accelerator: string, handler: ShortcutHandler): Promise<void>;
  unregister(accelerator: string | string[]): Promise<void>;
}

/**
 * 本应用已经登记过同一热键时先解除再注册。
 * 页面重新加载后 JS 状态清空，但插件和系统里仍留着上一次的 RegisterHotKey；
 * 不先解注册，第二次会报 HotKey already registered。
 * 别的进程占着同一组合时解不掉，重试一次后仍把错误抛出去。
 */
export async function claimGlobalShortcut(
  accelerator: string,
  handler: ShortcutHandler,
  api: GlobalShortcutApi,
): Promise<void> {
  if (await owns(accelerator, api)) await releaseOwn(accelerator, api);
  try {
    await api.register(accelerator, handler);
  } catch (error) {
    if (!isHotkeyAlreadyRegistered(error)) throw error;
    await releaseOwn(accelerator, api);
    await api.register(accelerator, handler);
  }
}

async function owns(accelerator: string, api: GlobalShortcutApi): Promise<boolean> {
  try {
    return await api.isRegistered(accelerator);
  } catch {
    return true;
  }
}

async function releaseOwn(accelerator: string, api: GlobalShortcutApi): Promise<void> {
  try {
    await api.unregister(accelerator);
  } catch {
    // 本应用没有这条登记时，系统拒绝解注册
  }
}

const shortcutApi: GlobalShortcutApi = { isRegistered, register, unregister };

function onBossShortcut(event: { state: string }): void {
  if (event.state !== "Pressed") return;
  toggleBoss().catch((e) => useNoticeStore().report("老板键失败", e));
}

async function apply(gen: number, spec: string | null, recording: boolean): Promise<void> {
  if (gen !== generation) return;
  const next = !recording && spec ? toGlobalAccelerator(spec) : null;
  if (registered && registered !== next) {
    const prev = registered;
    registered = null;
    armed = false;
    await publishArmed(false);
    await releaseOwn(prev, shortcutApi);
    if (gen !== generation) return;
  }
  if (!next) {
    await revealIfStuck();
    return;
  }
  if (registered === next) return;
  try {
    await claimGlobalShortcut(next, onBossShortcut, shortcutApi);
  } catch (e) {
    armed = false;
    await publishArmed(false);
    useNoticeStore().report("老板键无法在窗口失焦时生效", e);
    await revealIfStuck();
    return;
  }
  if (gen !== generation) {
    await releaseOwn(next, shortcutApi);
    return;
  }
  registered = next;
  armed = true;
  await publishArmed(true);
}

function enqueue(spec: string | null, recording: boolean): void {
  const gen = ++generation;
  chain = chain.then(() => apply(gen, spec, recording)).catch((e) => useNoticeStore().report("老板键设置失败", e));
}

export function installBossKey(): void {
  if (started) return;
  started = true;
  const ui = useUiStore();
  watch(
    () => [shortcutOf(BOSS_COMMAND_ID), ui.recording] as const,
    ([spec, recording]) => enqueue(spec, recording),
    { immediate: true },
  );
}
