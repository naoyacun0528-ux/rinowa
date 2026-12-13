import { defineConfig } from "vite";
import { readFileSync } from "node:fs";

const version = JSON.parse(
  readFileSync(new URL("./package.json", import.meta.url), "utf8"),
).version;
if (!/^\d+\.\d+\.\d+$/.test(version))
  throw new Error("Invalid application version");
export default defineConfig({
  base: "/rinowa/app/",
  build: { target: "es2022" },
  define: { __APP_VERSION__: JSON.stringify(version) },
});
