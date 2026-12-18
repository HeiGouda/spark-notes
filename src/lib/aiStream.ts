import { Channel } from "@tauri-apps/api/core";
import { api, type AiEvent } from "./api";

export class AiCancelled extends Error {
  constructor() {
    super("已取消");
  }
}

let seq = 0;

/** 首段立即显示，后续片段合并。停止不等待阻塞中的网络读取，也不丢掉最后一批文字。 */
export function streamText(
  start: (id: string, channel: Channel<AiEvent>) => Promise<void>,
  onText: (full: string) => void,
  onCancelError: (error: unknown) => void,
) {
  const id = `ai-${Date.now()}-${++seq}`;
  const channel = new Channel<AiEvent>();
  let ended = false;
  let text = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stop!: () => void;
  const done = new Promise<string>((resolve, reject) => {
    function flush() {
      clearTimeout(timer);
      timer = undefined;
      onText(text);
    }
    function finish(error?: Error) {
      if (ended) return;
      ended = true;
      try {
        if (timer !== undefined) flush();
        if (error) reject(error);
        else resolve(text);
      } catch (e) {
        reject(e);
      }
    }
    stop = () => {
      if (ended) return;
      finish(new AiCancelled());
      void api.aiCancel(id).catch(onCancelError);
    };
    channel.onmessage = (event) => {
      if (ended || event.kind !== "delta" || !event.text) return;
      const first = !text;
      text += event.text;
      if (first) flush();
      else timer ??= setTimeout(flush, 32);
    };
    start(id, channel).then(() => finish(), e => finish(e instanceof Error ? e : new Error(String(e))));
  });
  return { done, cancel: stop };
}
