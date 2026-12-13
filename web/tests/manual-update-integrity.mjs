import { browserExecutable } from "./browser.mjs";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium, webkit } from "playwright-core";

const root = fileURLToPath(new URL("../", import.meta.url));
const release = JSON.parse(
  await readFile(
    new URL("../dist/update/release.json", import.meta.url),
    "utf8",
  ),
);
const oldRelease = { version: "3.0.13", revision: "b".repeat(20) };
const oldEntry = `/rinowa/app/shell-${oldRelease.revision}.html`,
  oldCache = `rinowa-shell-${oldRelease.revision}`;
const base = "http://127.0.0.1:8092/rinowa/app/";
const expected = (
  await readFile(new URL("../dist/index.html", import.meta.url), "utf8")
).match(/assets\/index-[^" ]+\.js/)[0];
const css = (
  await readFile(new URL("../dist/index.html", import.meta.url), "utf8")
).match(/assets\/index-[^" ]+\.css/)[0];
const metadataFunctions = (
  await readFile(new URL("../src/releaseSignal.ts", import.meta.url), "utf8")
)
  .split("export function watchWebRelease")[0]
  .replace(/^import[^\n]+\n/gm, "");
// 作り物なのは公開の知らせの経路だけ。更新の取りまとめと設定画面は
// 本番と同じ実装。アカウント・会話・エミュレーターは使わない。
const coordinator = (
  await build({
    absWorkingDir: root,
    stdin: {
      contents: `export * from './src/appCache'; import React from 'react'; import {createRoot} from 'react-dom/client'; import {VersionSettings} from './src/VersionSettings'; export function settings(){document.getElementById('existing').hidden=true;createRoot(document.getElementById('settings')).render(React.createElement(VersionSettings,{onBack(){}}));}`,
      resolveDir: root,
      loader: "tsx",
    },
    bundle: true,
    write: false,
    format: "iife",
    globalName: "fixtureUpdates",
    define: {
      "import.meta.env.PROD": "true",
      "import.meta.env.BASE_URL": '"/rinowa/app/"',
      __APP_VERSION__: JSON.stringify(oldRelease.version),
    },
    plugins: [
      {
        name: "synthetic-publication",
        setup(builder) {
          builder.onResolve({ filter: /releaseSignal$/ }, () => ({
            path: "publication-fixture",
            namespace: "fixture",
          }));
          builder.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({
            contents:
              metadataFunctions +
              `export async function publishedWebRelease(){return window.fixtureRelease;} export function watchWebRelease(receive){window.fixtureReceive=receive;receive(window.fixtureRelease);return()=>{};}`,
            loader: "ts",
          }));
        },
      },
    ],
  })
).outputFiles[0].text;
const html = `<!doctype html><meta name="rinowa-version" content="${oldRelease.version}"><link rel="stylesheet" href="/rinowa/app/${css}"><div id="existing"><h1>Existing fixture</h1><textarea aria-label="Synthetic draft"></textarea><button onclick="fixtureUpdates.settings()">Version settings</button></div><div id="settings"></div><script>window.fixtureRelease=${JSON.stringify(oldRelease)};</script><script src="/rinowa/app/coordinator.js"></script>`;
const wasm = (
  await readFile(new URL("../dist/sw.js", import.meta.url), "utf8")
).match(/\/rinowa\/app\/assets\/matrix_sdk_crypto_wasm_bg[^" ]+\.wasm/)[0];
const worker =
  (
    await build({
      absWorkingDir: root,
      entryPoints: ["src/sw.ts"],
      bundle: true,
      write: false,
      format: "iife",
      define: {
        "import.meta.url": "self.location.href",
        __CRYPTO_WASM_URL__: JSON.stringify(wasm),
        __SHELL_FILES__: JSON.stringify([
          oldEntry,
          "/rinowa/app/coordinator.js",
          `/rinowa/app/${css}`,
        ]),
        __SHELL_ENTRY__: JSON.stringify(oldEntry),
        __APP_VERSION__: JSON.stringify(oldRelease.version),
        __SHELL_REVISION__: JSON.stringify(oldRelease.revision),
      },
    })
  ).outputFiles[0].text +
  '\nself.addEventListener("activate", e=>e.waitUntil(self.clients.claim()));';
async function waitingReady(page) {
  for (let i = 0; i < 100; i++) {
    const ready = await page.evaluate(async (revision) => {
      const worker = (await navigator.serviceWorker.getRegistration()).waiting;
      if (!worker || worker.state !== "installed") return false;
      const value = await new Promise((resolve) => {
        const c = new MessageChannel();
        const t = setTimeout(() => {
          c.port1.close();
          resolve(null);
        }, 3000);
        c.port1.onmessage = (e) => {
          clearTimeout(t);
          c.port1.close();
          resolve(e.data);
        };
        worker.postMessage({ type: "rinowa-release" }, [c.port2]);
      });
      return value?.revision === revision && value.ready;
    }, release.revision);
    if (ready) return;
    await page.waitForTimeout(100);
  }
  throw new Error("The expected complete waiting worker was not installed");
}
let latest = false,
  failRepair = false;
const server = createServer(async (request, response) => {
  const url = new URL(request.url, base),
    path = url.pathname;
  const update = path.startsWith("/rinowa/update/");
  const relative = update
    ? `update/${path.slice("/rinowa/update/".length) || "index.html"}`
    : path.slice("/rinowa/app/".length) || "index.html";
  response.setHeader("Cache-Control", "no-store");
  if (relative === "update/release.php") {
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify(latest ? release : oldRelease));
    return;
  }
  if (relative === "update/file.php") {
    const name = url.searchParams.get("name") || "";
    if (
      url.searchParams.get("revision") !== release.revision ||
      !/^(assets\/)?[A-Za-z0-9_.-]+$/.test(name)
    ) {
      response.writeHead(404);
      response.end();
      return;
    }
    response.setHeader(
      "Content-Type",
      name.endsWith(".js")
        ? "application/javascript"
        : name.endsWith(".css")
          ? "text/css"
          : name.endsWith(".wasm")
            ? "application/wasm"
            : name.endsWith(".html")
              ? "text/html"
              : "application/octet-stream",
    );
    try {
      if (failRepair && name.endsWith(".wasm")) {
        response.writeHead(503);
        response.end();
      } else
        response.end(
          await readFile(new URL(`../dist/${name}`, import.meta.url)),
        );
    } catch {
      response.writeHead(404);
      response.end();
    }
    return;
  }
  response.setHeader(
    "Content-Type",
    relative.endsWith(".js")
      ? "application/javascript"
      : relative.endsWith(".css")
        ? "text/css"
        : relative.endsWith(".wasm")
          ? "application/wasm"
          : relative.endsWith(".html")
            ? "text/html"
            : "application/octet-stream",
  );
  try {
    if (
      (!update && !path.startsWith("/rinowa/app/")) ||
      relative.includes("..")
    ) {
      response.writeHead(404);
      response.end();
    } else if (path === oldEntry || relative === "index.html")
      response.end(html);
    else if (relative === "coordinator.js") response.end(coordinator);
    else if (!latest && relative === "sw.js") response.end(worker);
    else if (failRepair && relative.endsWith(".wasm")) {
      response.writeHead(503);
      response.end();
    } else
      response.end(
        await readFile(new URL(`../dist/${relative}`, import.meta.url)),
      );
  } catch {
    response.writeHead(404);
    response.end();
  }
});
await new Promise((resolve) => server.listen(8092, "127.0.0.1", resolve));
const useWebKit = process.argv.includes("--webkit");
const browser = await (useWebKit ? webkit : chromium).launch({
  headless: true,
  ...(useWebKit ? {} : { executablePath: browserExecutable() }),
});
try {
  const context = await browser.newContext(),
    old = await context.newPage();
  await old.goto(base);
  await old.evaluate(async () => {
    await navigator.serviceWorker.register("/rinowa/app/sw.js");
    await navigator.serviceWorker.ready;
  });
  await old.waitForFunction(
    () => navigator.serviceWorker.controller && window.fixtureUpdates,
  );
  await old.reload();
  await old.getByLabel("Synthetic draft").fill("Preserved draft");
  latest = true;
  await old.evaluate((release) => {
    window.fixtureRelease = release;
    window.fixtureReceive(release);
  }, release);
  await waitingReady(old);
  await old.evaluate(async () => {
    const reg = await navigator.serviceWorker.getRegistration();
    reg.active.postMessage({ type: "rinowa-prune-cache", version: "3.0.13" });
  });
  await old.waitForTimeout(300);
  assert.equal(
    await old.evaluate(
      (name) => caches.has(name),
      `rinowa-shell-${release.revision}`,
    ),
    true,
    "Pruning must preserve a waiting shell",
  );
  assert.equal(
    await old.getByLabel("Synthetic draft").inputValue(),
    "Preserved draft",
  );
  console.log(
    "PASS publication stages without reloading, and cache pruning preserves a waiting newer release.",
  );
  const next = await context.newPage();
  await next.goto(base);
  await next.getByRole("button", { name: "Googleで続ける" }).waitFor();
  assert.equal(await next.locator(`script[src$="${expected}"]`).count(), 1);
  assert.equal(
    await old.getByLabel("Synthetic draft").inputValue(),
    "Preserved draft",
  );
  assert.equal(await old.evaluate((name) => caches.has(name), oldCache), true);
  console.log(
    "PASS next navigation loads the exact staged build while the existing page and old cache remain usable.",
  );
  await next.close();
  await context.close();

  latest = false;
  const manualContext = await browser.newContext(),
    manual = await manualContext.newPage();
  await manual.goto(base);
  await manual.evaluate(async () => {
    await navigator.serviceWorker.register("/rinowa/app/sw.js");
    await navigator.serviceWorker.ready;
  });
  await manual.waitForFunction(
    () => navigator.serviceWorker.controller && window.fixtureUpdates,
  );
  latest = true;
  await manual.evaluate((release) => {
    window.fixtureRelease = release;
    window.fixtureReceive(release);
  }, release);
  await waitingReady(manual);
  await manual.evaluate(
    (name) => caches.delete(name),
    `rinowa-shell-${release.revision}`,
  );
  failRepair = true;
  await manual.getByRole("button", { name: "Version settings" }).click();
  await manual.getByRole("button", { name: "アップデートを確認" }).click();
  await manual
    .getByRole("status")
    .filter({ hasText: `Web ${release.version} にアップデートできます` })
    .waitFor();
  await manual.getByRole("button", { name: "アップデートする" }).click();
  await manual.getByRole("alert").waitFor({ timeout: 45000 });
  assert.equal(
    await manual.getByText("Web 3.0.13", { exact: true }).count(),
    1,
  );
  failRepair = false;
  await manual.getByRole("button", { name: "アップデートする" }).click();
  await manual.getByRole("button", { name: "Googleで続ける" }).waitFor();
  assert.equal(await manual.locator(`script[src$="${expected}"]`).count(), 1);
  assert.equal(new URL(manual.url()).pathname, "/rinowa/app/");
  console.log(
    "PASS actual settings refuses an incomplete update, retries its repair, and loads the exact build in place despite a stale server index.",
  );
  if (!useWebKit) {
    await manualContext.setOffline(true);
    await manual.reload();
    await manual.getByRole("button", { name: "Googleで続ける" }).waitFor();
    console.log("PASS repaired manual update reopens offline in Chromium.");
  } else
    console.log(
      "NOT VERIFIED: offline reopening; the Windows WebKit port reports an internal navigation error when its context is offline.",
    );
  await manualContext.close();
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}
