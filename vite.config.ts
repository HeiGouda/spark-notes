import { defineConfig, type Plugin } from "vite";
import vue from "@vitejs/plugin-vue";
// @ts-expect-error type error without @types/node package
import process from "node:process";
// @ts-expect-error type error without @types/node package
import { cpSync, createReadStream, existsSync, statSync } from "node:fs";
// @ts-expect-error type error without @types/node package
import { join, normalize } from "node:path";
const host = process.env.TAURI_DEV_HOST;
const PDFJS = "vendor/foliate-js/vendor/pdfjs";

/** PDF.js 的 worker、字体和 CMap 要按路径读取，开发和打包时都放到站点根上的同一位置。 */
function pdfjsAssets(outDir: string): Plugin {
  return {
    name: "copy-pdfjs-assets",
    configureServer(server) {
      const root = join(process.cwd(), PDFJS);
      server.middlewares.use("/vendor/foliate-js/vendor/pdfjs", (req, res, next) => {
        const url = decodeURIComponent((req.url ?? "/").split("?")[0]).replace(/^[/\\]+/, "");
        const file = normalize(join(root, url));
        if (!file.startsWith(normalize(root)) || !existsSync(file) || statSync(file).isDirectory()) return next();
        const type = file.endsWith(".css") ? "text/css" : file.endsWith(".mjs") || file.endsWith(".js") ? "text/javascript" : "application/octet-stream";
        res.setHeader("Content-Type", type);
        createReadStream(file).pipe(res);
      });
    },
    closeBundle() {
      cpSync(PDFJS, join(outDir, PDFJS), { recursive: true, filter: (src: string) => !src.endsWith(".map") });
    },
  };
}

// https://vite.dev/config/
export default defineConfig(({ mode }) => ({
  plugins: [
    vue(),
    pdfjsAssets(mode === "mobile" ? "dist-mobile" : "dist"),
  ],

  // 安卓只读版单独打包，桌面的 dist/ 里没有手机代码
  build: mode === "mobile" ? { outDir: "dist-mobile", rolldownOptions: { input: "mobile.html" } } : undefined,

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));
