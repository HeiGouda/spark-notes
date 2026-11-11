import { describe, expect, it } from "vitest";
import { walkSearchChapters } from "./searchWalk";

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("阅读页搜索", () => {
  it("搜索面板关掉后不再请求下一章", async () => {
    let cancel = false;
    const opened: number[] = [];
    const held = deferred<void>();
    const run = walkSearchChapters({
      count: 3,
      cancelled: () => cancel,
      load: async (index) => {
        opened.push(index);
        if (index === 0) {
          cancel = true;
          await held.promise;
        }
        return `第${index}章`;
      },
      wait: async () => {},
      accept: () => {},
    });
    await new Promise((done) => setTimeout(done, 0));
    expect(opened).toEqual([0]);
    held.resolve();
    await run;
    expect(opened).toEqual([0]);
  });

  it("书源书只搜已经下载的章，缺的章不会去抓", async () => {
    const opened: number[] = [];
    const found: string[] = [];
    await walkSearchChapters({
      count: 3,
      cancelled: () => false,
      sourceText: (index) => (index === 1 ? "已经下载" : undefined),
      load: async (index) => {
        opened.push(index);
        return "不该下载";
      },
      wait: async () => {},
      accept: (_index, plain) => found.push(plain),
    });
    expect(opened).toEqual([]);
    expect(found).toEqual(["已经下载"]);
  });
});