import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { readdir, readFile, writeFile, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
const root = fileURLToPath(new URL(".", import.meta.url));
// 旧コピーが残った場合も、未生成のworkerを配布しない。
await rm(new URL("dist/sw.js", import.meta.url), { force: true });
const assets = (await readdir(new URL("dist/assets/", import.meta.url)))
  .sort()
  .map((name) => `/rinowa/app/assets/${name}`);
const release = JSON.parse(
  await readFile(new URL("package.json", import.meta.url), "utf8"),
).version;
const indexPath = new URL("dist/index.html", import.meta.url);
const markedIndex = (await readFile(indexPath, "utf8")).replace(
  "</head>",
  `<meta name="rinowa-version" content="${release}"></head>`,
);
await writeFile(indexPath, markedIndex);
const files = [
  "/rinowa/app/",
  ...assets,
  ...[
    "icon-32.png",
    "icon-180.png",
    "icon-192.png",
    "icon-512.png",
    "icon.svg",
    "rinowa-icon-180-v2.png",
    "rinowa-icon-192-v2.png",
    "rinowa-icon-512-v2.png",
    "google-g.png",
    "manifest.webmanifest",
  ].map((name) => `/rinowa/app/${name}`),
];
const revision = createHash("sha256");
for (const path of files)
  revision.update(
    await readFile(
      new URL(
        path === "/rinowa/app/"
          ? "dist/index.html"
          : `dist/${path.slice("/rinowa/app/".length)}`,
        import.meta.url,
      ),
    ),
  );
const revisionId = revision.digest("hex").slice(0, 20);
const entry = `/rinowa/app/shell-${revisionId}.html`;
const launch = `/rinowa/app/launch-${revisionId}.html`;
await writeFile(
  new URL(`dist/shell-${revisionId}.html`, import.meta.url),
  await readFile(new URL("dist/index.html", import.meta.url)),
);
await writeFile(
  new URL(`dist/launch-${revisionId}.html`, import.meta.url),
  await readFile(new URL("dist/index.html", import.meta.url)),
);
const releaseInfo = JSON.stringify({ version: release, revision: revisionId });
await writeFile(
  new URL("dist/update/release.json", import.meta.url),
  releaseInfo,
);
await writeFile(
  new URL("dist/update/release.php", import.meta.url),
  `<?php\nheader('Content-Type: application/json; charset=UTF-8');\nheader('Cache-Control: no-store');\necho '${releaseInfo}';\n`,
);
const precacheFiles = [entry, launch, ...files.slice(1)];
const manifestFiles = await Promise.all(
  precacheFiles.map(async (url) => {
    const bytes = await readFile(
      new URL(`dist/${url.slice("/rinowa/app/".length)}`, import.meta.url),
    );
    return {
      url,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      size: bytes.length,
    };
  }),
);
await writeFile(
  new URL(`dist/update/files-${revisionId}.json`, import.meta.url),
  JSON.stringify({
    version: release,
    revision: revisionId,
    entry,
    launch,
    files: manifestFiles,
  }),
);
const updateHTML = (
  await readFile(new URL("public/update/index.html", import.meta.url), "utf8")
).replace(/update\.js\?v=[0-9.]+/, `update.js?v=${release}`);
await writeFile(new URL("dist/repair.html", import.meta.url), updateHTML);
await writeFile(new URL("dist/update/index.html", import.meta.url), updateHTML);
await build({
  absWorkingDir: root,
  entryPoints: ["src/updatePage.ts"],
  outfile: "dist/update/update.js",
  bundle: true,
  minify: true,
  target: "es2022",
  format: "esm",
});
const wasm = assets.find((path) =>
  /matrix_sdk_crypto_wasm_bg.*\.wasm$/.test(path),
);
if (!wasm) throw new Error("Notification crypto runtime is missing");
await build({
  absWorkingDir: root,
  entryPoints: ["src/sw.ts"],
  outfile: "dist/sw.js",
  bundle: true,
  minify: true,
  target: "es2022",
  format: "iife",
  define: {
    "import.meta.url": "self.location.href",
    __CRYPTO_WASM_URL__: JSON.stringify(wasm),
    __SHELL_FILES__: JSON.stringify(precacheFiles),
    __SHELL_ENTRY__: JSON.stringify(entry),
    __APP_VERSION__: JSON.stringify(release),
    __SHELL_REVISION__: JSON.stringify(revisionId),
  },
});
await writeFile(
  new URL(`dist/worker-${revisionId}.js`, import.meta.url),
  await readFile(new URL("dist/sw.js", import.meta.url)),
);
