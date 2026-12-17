import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";

// 管理者ページ。アプリ本体（/app/）とは別に出し、Service Worker の範囲にも入れない。
export default defineConfig({
  root: fileURLToPath(new URL("./src/admin", import.meta.url)),
  base: "/admin/",
  build: {
    target: "es2022",
    outDir: fileURLToPath(new URL("./dist-admin", import.meta.url)),
    emptyOutDir: true,
  },
});
