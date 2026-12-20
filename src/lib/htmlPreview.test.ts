// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"disableCSSFileLoading":true,"handleDisabledFileLoadingAsSuccess":true}}
import { describe, expect, it, vi } from "vitest";
import { readPreviewFile } from "./api";
import { embeddedPages, htmlTarget, localResource, previewHtml } from "./htmlPreview";

vi.mock("@tauri-apps/api/core", () => ({ convertFileSrc: (path: string) => path }));

describe("本地 HTML 预览", () => {
  it("识别单文件内的多页导航，保留普通锚点并忽略未链接的数据", () => {
    const html = "<!doctype html><html><body>内容</body></html>";
    const json = JSON.stringify({ art: html, ui: html, toc: html, hidden: html, data: 42 }).replace(/</g, "\\u003c");
    const source = '<a href="#art">很长的入口介绍</a><nav><a href="#art">图鉴</a><a href="#ui">界面</a></nav>' +
      '<a href="#toc">章节</a><div id="toc"></div><script type="application/json">' + json + '</script>';
    const bundle = embeddedPages(source)!;
    expect([...bundle.pages.keys()]).toEqual(["art", "ui"]);
    expect(bundle.pages.get("art")).toEqual({ name: "图鉴", html });
    expect(bundle.home).not.toContain("内容");
    expect(embeddedPages('<script type="application/json">{bad}</script>')).toBeNull();
    expect(embeddedPages('<a href="#toc">目录</a><div id="toc"></div>')).toBeNull();
  });
  it("把误报为 HTML 的大写 SVG 按原始矢量数据交给图片查看器", async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"/>';
    vi.stubGlobal("fetch", async () => new Response(svg, { headers: { "Content-Type": "text/html" } }));
    try {
      const file = await readPreviewFile("图.SVG", new AbortController().signal);
      expect(file.type).toBe("image/svg+xml");
      expect(await file.text()).toBe(svg);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("保留目录层级、中文、空格和特殊字符，拒绝库外路径和网址", () => {
    const page = "学习/第 1 节/a.htm";
    expect(localResource(page, "../图%20%23一.svg?v=2")).toBe("学习/图 #一.svg");
    expect(localResource(page, "./样式.css")).toBe("学习/第 1 节/样式.css");
    for (const url of ["../../../a.svg", "..%2f..%2f..%2fa.svg", "C:\\a.png", "//host/a.png", "https://host/a.svg", "file:///a.svg"]) {
      expect(localResource(page, url)).toBeNull();
    }
  });

  it("只读取库内样式和图片，重复引用同一资源只读取一次", async () => {
    const read = vi.fn(async (path: string) => path.endsWith(".css")
      ? new Blob(["p { background: url('../a.svg') }"], { type: "text/css" })
      : new Blob(["<svg/>"], { type: "image/svg+xml" }));
    const text = await previewHtml(`<!DOCTYPE html><html><head><base href="https://example.org/">
      <meta http-equiv="refresh" content="0;url=https://example.org/">
      <link rel="preload" href="a.js"><link rel="stylesheet" href="css/a.css">
      <style>p { color: red }</style></head><body>
      <p>示例</p><a href="https://example.org/">网址</a><img src="a.svg">
      <img src="https://example.org/a.png"><img src="../../a.jpg">
      <svg><circle r="5"/></svg><iframe></iframe><script>bad()</script></body></html>`, "a/page.htm", read);
    const doc = new DOMParser().parseFromString(text.html, "text/html");
    expect(read.mock.calls).toEqual([["a/a.svg"], ["a/css/a.css"]]);
    expect(doc.querySelector("base, script, iframe, a[href], link[rel=preload], meta[http-equiv=refresh]")).toBeNull();
    expect(decodeURIComponent(doc.querySelector("link")!.getAttribute("href")!)).toContain("data:image/svg+xml");
    expect(doc.querySelector("svg circle")).not.toBeNull();
    expect(doc.querySelector("p")?.textContent).toBe("示例");
    expect(doc.querySelector("img")?.getAttribute("src")).toContain("data:image/svg+xml");
    expect(doc.head.firstElementChild?.getAttribute("content")).toContain("default-src 'none'");
  });

  it("只接受库内的相对 HTML 链接，兼容子目录、空格、中文和大小写", () => {
    expect(htmlTarget("其他/index.html", "Logo-Atlas.html")).toBe("其他/Logo-Atlas.html");
    expect(htmlTarget("其他/index.html", "./资料/第%201页.HTM?lang=zh#title")).toBe("其他/资料/第 1页.HTM");
    expect(htmlTarget("其他/子页.htm", "../首页.html")).toBe("首页.html");
    for (const href of [null, 1, "#id", "a.js", "a.md", "../回到库外.html", "https://example.org/1.html", "file:///1.html", "//host/a.html", "a.html.exe", "%2e%2e%2fa.htm"]) {
      expect(htmlTarget("index.html", href)).toBeNull();
    }
  });

  it("目录页保留可用入口和页内锚点，生成预览不预读目标文件", async () => {
    const read = vi.fn();
    const page = await previewHtml('<a href="Logo-Atlas.html" target="_blank" download>图鉴</a><a href="#toc">目录</a><a href="https://example.org">外链</a>', "其他/index.html", read);
    expect(page.hasLinks).toBe(true);
    expect(page.hasScripts).toBe(false);
    expect(read).not.toHaveBeenCalled();
    const doc = new DOMParser().parseFromString(page.html, "text/html");
    const links = doc.querySelectorAll("a");
    expect(links[0].getAttribute("data-spark-link")).toBe("Logo-Atlas.html");
    expect(links[0].getAttribute("target")).toBeNull();
    expect(links[0].hasAttribute("download")).toBe(false);
    expect(links[1].getAttribute("href")).toBe("#toc");
    expect(links[2].hasAttribute("href")).toBe(false);
    expect(doc.head.firstElementChild?.getAttribute("content")).toContain("connect-src 'none'");
  });

  it("每次从静态模式开始，仅显式启用时允许本页内嵌脚本和事件", async () => {
    const source = '<button onclick="this.hidden=true">按钮</button><script>/* 标记脚本 */</script><script src="demo.js"></script>';
    const off = await previewHtml(source, "a.html", vi.fn());
    const on = await previewHtml(source, "a.html", vi.fn(), true);
    const again = await previewHtml(source, "a.html", vi.fn());
    expect(off.hasScripts).toBe(true);
    expect(off.html).not.toContain("标记脚本");
    expect(off.html).not.toContain("onclick=");
    expect(on.html).toContain("标记脚本");
    expect(on.html).toContain("onclick=");
    expect(on.html).not.toContain("demo.js");
    expect(on.html).toContain("script-src 'nonce-");
    expect(again.html).not.toContain("标记脚本");
    expect(again.channel).not.toBe(on.channel);
  });

  it("找不到配图时保留正文和替代文字", async () => {
    const { html } = await previewHtml('<h1>标题</h1><img alt="说明" src="gone.png">', "页.html", async () => {
      throw new Error("未找到");
    });
    expect(html).toContain("标题");
    expect(html).toContain('alt="说明"');
    expect(html).not.toContain("gone.png");
  });
});
