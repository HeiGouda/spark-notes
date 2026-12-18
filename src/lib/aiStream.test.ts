import { afterEach, expect, it, vi } from "vitest";
import { AiCancelled, streamText } from "./aiStream";
import { api, type AiEvent } from "./api";

vi.mock("@tauri-apps/api/core", () => ({ Channel: class {}, invoke: vi.fn() }));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function request() {
  const update = vi.fn();
  let send!: (e: AiEvent) => void;
  let complete!: () => void;
  const run = streamText((_, channel) => {
    send = e => channel.onmessage(e);
    return new Promise<void>(resolve => { complete = resolve; });
  }, update, vi.fn());
  return { ...run, update, complete, push: (text: string) => send({ kind: "delta", text }) };
}

it("快速片段批量显示，末尾不足一帧也交付完整回复", async () => {
  vi.useFakeTimers();
  const run = request();
  for (let i = 0; i < 1000; i++) run.push("字");
  expect(run.update).toHaveBeenCalledExactlyOnceWith("字");
  await vi.advanceTimersByTimeAsync(32);
  expect(run.update).toHaveBeenCalledTimes(2);
  run.push("。");
  run.complete();
  await expect(run.done).resolves.toBe("字".repeat(1000) + "。");
  expect(run.update).toHaveBeenCalledTimes(3);
  expect(vi.getTimerCount()).toBe(0);
});

it("取消无需等服务器返回，保留缓冲文字并忽略晚到的消息", async () => {
  const cancel = vi.spyOn(api, "aiCancel").mockResolvedValue();
  const run = request();
  run.push("甲");
  run.push("乙");
  run.cancel();
  run.cancel();
  await expect(run.done).rejects.toBeInstanceOf(AiCancelled);
  run.push("丙");
  run.complete();
  expect(run.update).toHaveBeenLastCalledWith("甲乙");
  expect(cancel).toHaveBeenCalledTimes(1);
});
