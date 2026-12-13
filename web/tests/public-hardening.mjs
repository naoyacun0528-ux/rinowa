import { testOutput } from "./testFiles.mjs";
import { browserExecutable } from "./browser.mjs";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
const base = "https://echo.nextlab.blog/rinowa/app/";
const release = JSON.parse(
  await readFile(
    new URL("../dist/update/release.json", import.meta.url),
    "utf8",
  ),
);
const local = await readFile(
  new URL("../dist/index.html", import.meta.url),
  "utf8",
);
const browser = await chromium.launch({
  executablePath: browserExecutable(),
  headless: true,
});
try {
  const page = await browser.newPage();
  await page.addInitScript(() => {
    window.policyErrors = [];
    window.addEventListener("securitypolicyviolation", (e) =>
      window.policyErrors.push({
        directive: e.violatedDirective,
        blocked: e.blockedURI,
      }),
    );
  });
  const failures = [];
  page.on("pageerror", (e) => failures.push(e.message));
  const response = await page.goto(base);
  const headers = await response.allHeaders();
  assert.equal(response.status(), 200);
  assert.ok(
    headers["content-security-policy"].includes("frame-ancestors 'none'"),
  );
  assert.ok(headers["strict-transport-security"].includes("max-age=31536000"));
  assert.equal(headers["x-frame-options"], "DENY");
  const remote = await response.text();
  assert.equal(remote, local, "Published HTML is byte-exact");
  await page
    .getByRole("button", { name: "Googleで続ける", exact: true })
    .waitFor();
  const wasm = await readFile(
    new URL(
      "../dist/update/files-" + release.revision + ".json",
      import.meta.url,
    ),
    "utf8",
  );
  const manifest = JSON.parse(wasm);
  const wasmURL = manifest.files.find((f) => f.url.endsWith(".wasm")).url;
  await page.evaluate(async (url) => {
    await WebAssembly.compileStreaming(fetch(url));
  }, wasmURL);
  await page.evaluate(async () => {
    await new Promise((resolve, reject) => {
      if (window.google?.accounts?.oauth2) {
        resolve();
        return;
      }
      const script = document.createElement("script");
      script.src = "https://accounts.google.com/gsi/client";
      script.onload = resolve;
      script.onerror = reject;
      document.head.append(script);
    });
  });
  const published = await (
    await fetch("https://echo.nextlab.blog/rinowa/update/release.php", {
      cache: "no-store",
    })
  ).json();
  assert.deepEqual(published, release);
  for (const file of manifest.files.filter(
    (f) => f.url.endsWith(".js") || f.url.endsWith(".css"),
  )) {
    const result = await fetch(new URL(file.url, base));
    assert.equal(result.status, 200);
    const bytes = Buffer.from(await result.arrayBuffer());
    assert.equal(createHash("sha256").update(bytes).digest("hex"), file.sha256);
  }
  const policies = await page.evaluate(() => window.policyErrors);
  assert.deepEqual(policies, []);
  assert.deepEqual(failures, []);
  for (const path of [
    "media_bind.php",
    "media_get.php?id=" + "a".repeat(64),
    "push.php",
    "ice.php",
    "drive-session.php",
  ]) {
    const result = await fetch("https://echo.nextlab.blog/" + path, {
      method: path.startsWith("media_get") ? "GET" : "POST",
      headers: { "Content-Type": "application/json" },
      body: path.startsWith("media_get") ? undefined : "{}",
    });
    assert.ok(
      [401, 403].includes(result.status),
      path + " unauthenticated request refused",
    );
  }
  await writeFile(
    testOutput(import.meta.url, "public-verification.json"),
    JSON.stringify(
      {
        release,
        htmlExact: true,
        assetHashes: true,
        wasmCompiled: true,
        googleScript: true,
        csp: headers["content-security-policy"],
        hsts: headers["strict-transport-security"],
        policyViolations: policies,
        browserErrors: failures,
        anonymousAPIsDenied: true,
      },
      null,
      2,
    ),
  );
  console.log(
    `PASS live ${release.version} HTML and asset hashes; CSP, WASM, Google script; no policy/runtime errors; anonymous APIs denied`,
  );
} finally {
  await browser.close();
}
