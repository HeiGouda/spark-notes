import { describe, expect, it, vi } from "vitest";
import { claimGlobalShortcut, isHotkeyAlreadyRegistered, type GlobalShortcutApi } from "./bossKey";

const accel = "CommandOrControl+`";
const handler = () => {};

function api(partial: Partial<GlobalShortcutApi> = {}): GlobalShortcutApi {
  return {
    isRegistered: vi.fn(async () => false),
    register: vi.fn(async () => {}),
    unregister: vi.fn(async () => {}),
    ...partial,
  };
}

describe("老板键热键登记", () => {
  it("认出系统返回的重复登记", () => {
    const text = "HotKey already registered: HotKey { mods: Modifiers(CONTROL), key: Backquote, id: 1 }";
    expect(isHotkeyAlreadyRegistered(new Error(text))).toBe(true);
    expect(isHotkeyAlreadyRegistered(text)).toBe(true);
    expect(isHotkeyAlreadyRegistered({ message: text })).toBe(true);
    expect(isHotkeyAlreadyRegistered(new Error("快捷键无效"))).toBe(false);
  });

  it("本应用已经登记过时，先解注册再注册", async () => {
    const order: string[] = [];
    const shortcut = api({
      isRegistered: vi.fn(async () => { order.push("isRegistered"); return true; }),
      unregister: vi.fn(async () => { order.push("unregister"); }),
      register: vi.fn(async () => { order.push("register"); }),
    });
    await claimGlobalShortcut(accel, handler, shortcut);
    expect(order).toEqual(["isRegistered", "unregister", "register"]);
  });

  it("第一次注册撞上已登记时，再解注册并重试一次", async () => {
    const taken = new Error("HotKey already registered: HotKey { mods: Modifiers(CONTROL), key: Backquote, id: 1 }");
    let calls = 0;
    const shortcut = api({
      unregister: vi.fn(async () => {}),
      register: vi.fn(async () => {
        calls += 1;
        if (calls === 1) throw taken;
      }),
    });
    await claimGlobalShortcut(accel, handler, shortcut);
    expect(shortcut.unregister).toHaveBeenCalledTimes(1);
    expect(shortcut.register).toHaveBeenCalledTimes(2);
  });

  it("别的进程占着同一热键时，重试后仍把错误抛出", async () => {
    const taken = new Error("HotKey already registered: HotKey { mods: Modifiers(CONTROL), key: Backquote, id: 1 }");
    const shortcut = api({
      unregister: vi.fn(async () => { throw new Error("Failed to unregister hotkey"); }),
      register: vi.fn(async () => { throw taken; }),
    });
    await expect(claimGlobalShortcut(accel, handler, shortcut)).rejects.toBe(taken);
    expect(shortcut.register).toHaveBeenCalledTimes(2);
  });

  it("其他注册错误不重试", async () => {
    const broken = new Error("快捷键无效");
    const shortcut = api({
      register: vi.fn(async () => { throw broken; }),
    });
    await expect(claimGlobalShortcut(accel, handler, shortcut)).rejects.toBe(broken);
    expect(shortcut.register).toHaveBeenCalledTimes(1);
    expect(shortcut.unregister).not.toHaveBeenCalled();
  });
});
