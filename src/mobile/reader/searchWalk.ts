/**
 * 阅读页搜索逐章往下走。
 * 书源书只看已经下载的正文，缺的章不会去抓。
 * `cancelled` 在每一章之前看一眼，关掉搜索或离开阅读页就停，不再打开下一章。
 */
export async function walkSearchChapters(args: {
  count: number;
  start?: number;
  cancelled: () => boolean;
  /** 有这个函数就是书源书：缺章返回空，不会调用 load */
  sourceText?: (index: number) => string | undefined;
  load?: (index: number) => Promise<string | undefined>;
  wait: () => Promise<void>;
  accept: (index: number, plain: string) => void;
  stepped?: (index: number) => void;
}): Promise<void> {
  const start = args.start ?? 0;
  for (let index = start; index < args.count; index++) {
    if (args.cancelled()) return;
    let plain = "";
    if (args.sourceText) {
      plain = args.sourceText(index) ?? "";
    } else if (args.load) {
      try {
        plain = (await args.load(index)) ?? "";
      } catch {
        plain = "";
      }
      if (args.cancelled()) return;
    }
    args.stepped?.(index);
    if (plain.trim()) args.accept(index, plain);
    await args.wait();
  }
}
