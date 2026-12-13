import { testOutput } from "./testFiles.mjs";
import { testOutputURL } from "./testFiles.mjs";
import { browserExecutable } from "./browser.mjs";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import { build } from "esbuild";
import { chromium } from "playwright-core";

const metadata = JSON.parse(
  await readFile(
    new URL("../dist/update/release.json", import.meta.url),
    "utf8",
  ),
);
const shellManifest = JSON.parse(
  await readFile(
    new URL(`../dist/update/files-${metadata.revision}.json`, import.meta.url),
    "utf8",
  ),
);
const base = "http://127.0.0.1:8089/rinowa/app/";
const initial = { version: "3.0.6", revision: "a".repeat(20) };
const expected = (
  await readFile(new URL("../dist/index.html", import.meta.url), "utf8")
).match(/assets\/index-[^" ]+\.js/)[0];
const css = (
  await readFile(new URL("../dist/index.html", import.meta.url), "utf8")
).match(/assets\/index-[^" ]+\.css/)[0];
async function waitForInstalled(page) {
  for (let attempt = 0; attempt < 150; attempt++) {
    if (
      await page.evaluate(
        async () =>
          (await navigator.serviceWorker.getRegistration())?.waiting?.state ===
          "installed",
      )
    )
      return;
    await page.waitForTimeout(200);
  }
  throw new Error("Synthetic update worker did not finish installation");
}
async function publish(release) {
  const response = await fetch(
    "http://127.0.0.1:8080/v1/projects/echo-cfe37/databases/(default)/documents/appReleases/web",
    {
      method: "PATCH",
      headers: {
        Authorization: "Bearer owner",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        fields: {
          version: { stringValue: release.version },
          revision: { stringValue: release.revision },
        },
      }),
    },
  );
  assert.equal(
    response.status,
    200,
    "Synthetic release publication must use the local emulator",
  );
}
await publish(initial);
const coordinator = (
  await build({
    absWorkingDir: new URL("../", import.meta.url).pathname.replace(
      /^\/([A-Za-z]:)/,
      "$1",
    ),
    stdin: {
      contents: `import * as cache from './src/appCache'; import * as boot from './src/shellBoot'; import React from 'react'; import {createRoot} from 'react-dom/client'; import {VersionSettings} from './src/VersionSettings'; window.fixtureBoot=boot; window.fixtureUpdates={...cache,settings(){document.getElementById('existing').hidden=true;createRoot(document.getElementById('settings')).render(React.createElement(VersionSettings,{onBack(){}}));}};`,
      resolveDir: new URL("../", import.meta.url).pathname.replace(
        /^\/([A-Za-z]:)/,
        "$1",
      ),
      loader: "tsx",
    },
    bundle: true,
    write: false,
    format: "esm",
    define: {
      "import.meta.env": JSON.stringify({
        PROD: true,
        DEV: false,
        BASE_URL: "/rinowa/app/",
        VITE_FIREBASE_EMULATOR: "1",
      }),
      __APP_VERSION__: '"3.0.6"',
    },
  })
).outputFiles[0].text;
const oldHTML = `<meta name="rinowa-version" content="${initial.version}"><link rel="stylesheet" href="/rinowa/app/${css}"><div id="existing"><h1>Existing fixture</h1><textarea aria-label="Synthetic draft"></textarea><button onclick="fixtureUpdates.settings()">Version settings</button></div><div id="settings"></div><script>navigator.serviceWorker.register('/rinowa/app/sw.js');</script><script type="module" src="/rinowa/app/coordinator.js"></script>`;
// 古い作り物の版を使い、実際の worker の「次に開いたときに切り替える」方針を試す。
// 最初の作り物はそのページを受け持つ。新しい本番の worker が横取りしてはいけない。
const initialEntry = `/rinowa/app/shell-${initial.revision}.html`;
const wasm = (
  await readFile(new URL("../dist/sw.js", import.meta.url), "utf8")
).match(/\/rinowa\/app\/assets\/matrix_sdk_crypto_wasm_bg[^" ]+\.wasm/)[0];
const oldWorker =
  (
    await build({
      entryPoints: [
        new URL("../src/sw.ts", import.meta.url).pathname.replace(
          /^\/([A-Za-z]:)/,
          "$1",
        ),
      ],
      bundle: true,
      write: false,
      format: "iife",
      // 入れた作り物は、worker 側の起動の修復より古い。その動きは
      // 新しい本番の worker にだけ持たせる（実際の更新と同じ）。
      plugins: [
        {
          name: "legacy-worker-boot",
          setup(builder) {
            builder.onLoad({ filter: /shellBoot\.ts$/ }, () => ({
              contents: "export async function commitShellBoot() {}",
              loader: "ts",
            }));
          },
        },
      ],
      define: {
        "import.meta.url": "self.location.href",
        __CRYPTO_WASM_URL__: JSON.stringify(wasm),
        __SHELL_FILES__: JSON.stringify([
          initialEntry,
          "/rinowa/app/assets/old-fixture.js",
        ]),
        __SHELL_ENTRY__: JSON.stringify(initialEntry),
        __APP_VERSION__: JSON.stringify(initial.version),
        __SHELL_REVISION__: JSON.stringify(initial.revision),
      },
    })
  ).outputFiles[0].text +
  "\nself.addEventListener('activate', event => event.waitUntil(self.clients.claim()));";
// 方針より前のページは controllerchange に反応する。準備でそれを起こしてはいけない。
const legacyHTML = `<h1>Legacy fixture</h1><textarea aria-label="Legacy draft"></textarea><script>navigator.serviceWorker.register('/rinowa/app/sw.js?legacy');navigator.serviceWorker.addEventListener('controllerchange',()=>{if(window.guardReload)location.reload();});</script>`;
const legacyWorker = `self.addEventListener('install',e=>e.waitUntil(caches.open('rinowa-shell-legacy-fixture').then(c=>c.add('/rinowa/app/?legacy'))));self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));self.addEventListener('fetch',e=>{if(e.request.mode==='navigate')e.respondWith(caches.match('/rinowa/app/?legacy'));});`;
let latest = false,
  failAsset = false,
  swRequests = 0,
  failures = 0;
const workerRequests = [];
const server = createServer(async (request, response) => {
  const url = new URL(request.url, "http://localhost"),
    path = url.pathname;
  if (path === "/outside") {
    response.setHeader("Content-Type", "text/html");
    response.end("<!doctype html><h1>Outside the app scope</h1>");
    return;
  }
  if (path.startsWith("/rinowa/update/")) {
    const file = path.slice("/rinowa/update/".length);
    if (file === "file.php") {
      const name = url.searchParams.get("name");
      if (
        url.searchParams.get("revision") !== metadata.revision ||
        !shellManifest.files.some((file) => file.url === "/rinowa/app/" + name)
      ) {
        response.writeHead(404);
        response.end();
        return;
      }
      if (failAsset && name.endsWith(".wasm")) {
        failures++;
        response.writeHead(503);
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
      response.end(await readFile(new URL(`../dist/${name}`, import.meta.url)));
      return;
    }
    if (!/^(?:release\.php|files-[a-f0-9]{20}\.json)$/.test(file)) {
      response.writeHead(404);
      response.end();
      return;
    }
    response.setHeader("Content-Type", "application/json");
    response.setHeader("Cache-Control", "no-store");
    if (file === "release.php")
      response.end(JSON.stringify(latest ? metadata : initial));
    else {
      try {
        response.end(
          await readFile(new URL(`../dist/update/${file}`, import.meta.url)),
        );
      } catch {
        response.writeHead(404);
        response.end();
      }
    }
    return;
  }
  const relative = path.slice("/rinowa/app/".length) || "index.html";
  if (!path.startsWith("/rinowa/app/") || relative.includes("..")) {
    response.writeHead(404);
    response.end();
    return;
  }
  response.setHeader("Cache-Control", "no-store");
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
    if (relative === "sw.js" || /^worker-[a-f0-9]{20}\.js$/.test(relative)) {
      swRequests++;
      workerRequests.push(url.pathname + url.search);
      response.end(
        latest
          ? await readFile(new URL(`../dist/${relative}`, import.meta.url))
          : url.searchParams.has("legacy")
            ? legacyWorker
            : oldWorker,
      );
    } else if (relative === "coordinator.js") response.end(coordinator);
    else if (relative === "assets/old-fixture.js")
      response.end("/* Synthetic old cached chunk */");
    else if (path === initialEntry) response.end(oldHTML);
    else if (!latest && relative === "index.html")
      response.end(url.searchParams.has("legacy") ? legacyHTML : oldHTML);
    else if (failAsset && relative.endsWith(".wasm")) {
      failures++;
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
await new Promise((resolve) => server.listen(8089, "127.0.0.1", resolve));
const browser = await chromium.launch({
  executablePath: browserExecutable(),
  headless: true,
});
try {
  let context = await browser.newContext(),
    page = await context.newPage();
  const requests = [];
  page.on("request", (request) => {
    if (request.url().startsWith("http://127.0.0.1:8089/"))
      requests.push(new URL(request.url()).pathname);
  });
  page.on("pageerror", (error) =>
    console.error("Synthetic fixture error:", error.message),
  );
  await page.goto(base);
  await page.waitForFunction(
    () => window.fixtureUpdates && navigator.serviceWorker.controller,
  );
  await page.reload();
  await page.waitForFunction(
    () => window.fixtureUpdates && navigator.serviceWorker.controller,
  );
  await page.getByLabel("Synthetic draft").fill("Synthetic unsent draft");
  await page.evaluate(() => {
    window.originalController = navigator.serviceWorker.controller;
  });
  const legacyContext = await browser.newContext(),
    legacy = await legacyContext.newPage();
  await legacy.goto(`${base}?legacy`);
  await legacy.waitForFunction(() => navigator.serviceWorker.controller);
  await legacy.reload();
  await legacy.evaluate(() => {
    window.guardReload = true;
    window.originalController = navigator.serviceWorker.controller;
  });
  await legacy.getByLabel("Legacy draft").fill("Synthetic legacy unsent draft");
  await page.bringToFront();
  await page.waitForTimeout(3500);
  const before = swRequests;
  latest = true;
  // 公開の知らせなしにファイルだけを置いても、60秒ごとの問い合わせを起こさない。
  if (!process.argv.includes("--quick")) {
    await page.waitForTimeout(62000);
    assert.equal(
      swRequests,
      before,
      "No fixed 60-second worker request while release metadata is unchanged",
    );
    console.log(
      "PASS no periodic update request when no new release is announced.",
    );
  }
  await page.evaluate(() => {
    window.releaseTask = window.fixtureUpdates.holdUpdate();
  });
  failAsset = true;
  await publish(metadata);
  await page.waitForTimeout(1800);
  assert.equal(
    swRequests,
    before,
    "A busy operation defers the update download",
  );
  await page.evaluate(() => window.releaseTask());
  for (let i = 0; i < 100 && failures === 0; i++)
    await page.waitForTimeout(200);
  if (!failures)
    console.log(
      "Synthetic fixture request state",
      requests.slice(-20),
      await page.evaluate(() => ({
        visibility: document.visibilityState,
        online: navigator.onLine,
      })),
    );
  assert.ok(failures > 0);
  await page.getByRole("heading", { name: "Existing fixture" }).waitFor();
  assert.equal(
    await page.getByLabel("Synthetic draft").inputValue(),
    "Synthetic unsent draft",
  );
  assert.equal(
    await page.evaluate(
      () => navigator.serviceWorker.controller === window.originalController,
    ),
    true,
  );
  failAsset = false;
  let staged;
  for (let i = 0; i < 80; i++) {
    staged = await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.getRegistration();
      return reg.waiting?.state || "";
    });
    if (staged === "installed") break;
    await page.waitForTimeout(200);
  }
  if (staged !== "installed")
    console.log("Synthetic staging state", {
      swRequests,
      failures,
      workerRequests,
      state: await page.evaluate(async () => {
        const reg = await navigator.serviceWorker.getRegistration();
        return {
          active: reg.active?.state,
          waiting: reg.waiting?.state,
          installing: reg.installing?.state,
          controller: !!navigator.serviceWorker.controller,
          caches: await caches.keys(),
        };
      }),
    });
  assert.equal(staged, "installed");
  assert.equal(
    await page.evaluate(
      () => navigator.serviceWorker.controller === window.originalController,
    ),
    true,
  );
  assert.equal(
    await page.getByLabel("Synthetic draft").inputValue(),
    "Synthetic unsent draft",
  );
  console.log(
    "PASS release signal stages a fully cached build, defers busy work, recovers download failure, and never reloads the current page.",
  );
  const guards = await page.evaluate(
    async ({ initial, metadata }) => {
      const { bootCache, bootState, commitShellBoot } = window.fixtureBoot;
      const cache = await caches.open(bootCache);
      const before = await (await cache.match(bootState)).text();
      const html = (version) =>
        new Response(`<meta name="rinowa-version" content="${version}">`);
      await commitShellBoot(
        initial,
        html(initial.version),
        `rinowa-shell-${initial.revision}`,
      );
      const olderKept =
        (await (await cache.match(bootState)).text()) === before;
      let conflict = false,
        cancelled = false;
      try {
        await commitShellBoot(
          { ...metadata, revision: "f".repeat(20) },
          html(metadata.version),
          "rinowa-shell-conflict",
        );
      } catch {
        conflict = true;
      }
      try {
        await commitShellBoot(
          metadata,
          html(metadata.version),
          "rinowa-shell-cancel",
          () => false,
        );
      } catch {
        cancelled = true;
      }
      return {
        olderKept,
        conflict,
        cancelled,
        unchanged: (await (await cache.match(bootState)).text()) === before,
      };
    },
    { initial, metadata },
  );
  assert.deepEqual(guards, {
    olderKept: true,
    conflict: true,
    cancelled: true,
    unchanged: true,
  });
  console.log(
    "PASS older installs, conflicting revisions and cancelled preparation cannot replace the prepared release.",
  );
  if (!process.argv.includes("--manual-only")) {
    await legacy.evaluate(async () => {
      const reg = await navigator.serviceWorker.getRegistration();
      await reg.update();
    });
    await waitForInstalled(legacy);
    const legacyBoot = await legacy.evaluate(async () => ({
      worker: await navigator.serviceWorker.getRegistration().then((reg) => ({
        active: reg.active?.scriptURL,
        waiting: reg.waiting?.scriptURL,
        installing: reg.installing?.scriptURL,
      })),
      entries: await (
        await caches.open("rinowa-boot")
      )
        .keys()
        .then((keys) => keys.map((key) => key.url)),
      boot: await (
        await caches.open("rinowa-boot")
      )
        .match("/rinowa/app/.boot-release")
        .then((value) => value?.json()),
      html: await (
        await caches.open("rinowa-shell-legacy-fixture")
      )
        .match("/rinowa/app/?legacy")
        .then((value) => value?.text()),
    }));
    if (!legacyBoot.boot)
      console.log("Synthetic legacy boot", legacyBoot, workerRequests);
    assert.equal(
      legacyBoot.boot?.revision,
      metadata.revision,
      "The waiting worker commits its complete shell for the next launch",
    );
    assert.ok(
      legacyBoot.html?.includes(
        `name="rinowa-version" content="${metadata.version}"`,
      ),
      "The waiting worker repairs legacy navigation HTML",
    );
    await legacy.getByRole("heading", { name: "Legacy fixture" }).waitFor();
    assert.equal(
      await legacy.getByLabel("Legacy draft").inputValue(),
      "Synthetic legacy unsent draft",
    );
    assert.equal(
      await legacy.evaluate(
        () => navigator.serviceWorker.controller === window.originalController,
      ),
      true,
    );
    await legacy.close();
    const legacyNext = await legacyContext.newPage();
    legacyNext.on("pageerror", (error) =>
      console.error("Synthetic legacy launch error:", error.message),
    );
    await legacyNext.goto("http://127.0.0.1:8089/outside");
    for (let i = 0; i < 100; i++) {
      if (
        await legacyNext.evaluate(async () => {
          const reg =
            await navigator.serviceWorker.getRegistration("/rinowa/app/");
          return !reg.waiting && reg.active?.state === "activated";
        })
      )
        break;
      await legacyNext.waitForTimeout(100);
    }
    await legacyNext.goto(base);
    try {
      await legacyNext
        .getByRole("button", { name: "Googleで続ける" })
        .waitFor();
    } catch (error) {
      console.error(
        "Synthetic legacy launch state:",
        await legacyNext.locator("body").innerText(),
        await legacyNext.evaluate(async () => {
          const reg = await navigator.serviceWorker.getRegistration();
          return {
            scripts: [...document.scripts].map((script) => script.src),
            controller: navigator.serviceWorker.controller?.scriptURL,
            active: reg?.active?.scriptURL,
            waiting: reg?.waiting?.scriptURL,
            installing: reg?.installing?.state,
            caches: await caches.keys(),
          };
        }),
      );
      throw error;
    }
    console.log(
      "PASS legacy pages with a reload handler are not taken over; a new launch after closing them uses the prepared build.",
    );
    await legacyContext.close();
    await context.setOffline(true);
    assert.equal(
      await page.evaluate(async () =>
        (await fetch("/rinowa/app/assets/old-fixture.js")).text(),
      ),
      "/* Synthetic old cached chunk */",
    );

    const next = await context.newPage();
    await next.goto(base);
    await next.getByRole("button", { name: "Googleで続ける" }).waitFor();
    assert.equal(await next.locator(`script[src$="${expected}"]`).count(), 1);
    await page.getByRole("heading", { name: "Existing fixture" }).waitFor();
    assert.equal(
      await page.getByLabel("Synthetic draft").inputValue(),
      "Synthetic unsent draft",
    );
    console.log(
      "PASS next launch uses the new exact build offline while the existing page and its old chunks stay usable.",
    );
    await next.close();
    await context.close();
    // 手動の更新は、上のオフライン起動や古いクライアントの確認とは別の、
    // オンラインの場面として試す。
    latest = false;
    await publish(initial);
    context = await browser.newContext();
    page = await context.newPage();
    await page.goto(base);
    await page.waitForFunction(
      () => window.fixtureUpdates && navigator.serviceWorker.controller,
    );
    latest = true;
    await publish(metadata);
    await waitForInstalled(page);
  } else await legacyContext.close();
  await page.bringToFront();
  await page.getByRole("button", { name: "Version settings" }).click();
  await page.getByRole("heading", { name: "バージョン" }).waitFor();
  await page.getByRole("button", { name: "アップデートを確認" }).click();
  await page
    .getByRole("status")
    .filter({ hasText: `Web ${metadata.version} にアップデートできます` })
    .waitFor();
  await mkdir(testOutputURL(import.meta.url), { recursive: true });
  await page.screenshot({
    path: testOutput(import.meta.url, "version-settings.png"),
  });
  await page.getByRole("button", { name: "アップデートする" }).click();
  try {
    await page.getByRole("button", { name: "Googleで続ける" }).waitFor();
  } catch (error) {
    console.log(
      "Synthetic manual-update state",
      await page.evaluate(async () => {
        const reg = await navigator.serviceWorker.getRegistration();
        return {
          path: location.pathname,
          status: document.querySelector("[role=status]")?.textContent,
          error: document.querySelector("[role=alert]")?.textContent,
          active: reg.active?.state,
          waiting: reg.waiting?.state,
          controller: navigator.serviceWorker.controller?.scriptURL,
          activeURL: reg.active?.scriptURL,
          waitingURL: reg.waiting?.scriptURL,
          scripts: [...document.scripts].map((s) => s.src),
          caches: await caches.keys(),
        };
      }),
    );
    throw error;
  }
  assert.equal(await page.locator(`script[src$="${expected}"]`).count(), 1);
  assert.equal(await page.locator(".update-ready").count(), 0);
  assert.equal(new URL(page.url()).pathname, "/rinowa/app/");
  console.log(
    "PASS explicit version settings check and manual update reload in place, without the dedicated update site.",
  );
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}
