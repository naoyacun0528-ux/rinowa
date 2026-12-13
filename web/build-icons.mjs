import { chromium } from "playwright-core";
import { readFile, writeFile } from "node:fs/promises";
import { browserExecutable } from "./tests/browser.mjs";

const foreground = await readFile(
  "../android/app/src/main/res/drawable/ic_launcher_foreground.xml",
  "utf8",
);
const paths = [...foreground.matchAll(/<path\s+([\s\S]*?)\/>/g)].map(
  ([, attributes]) => {
    const value = (name) =>
      attributes.match(new RegExp(`android:${name}="([^"]+)"`))?.[1];
    return {
      d: value("pathData"),
      stroke: value("strokeColor"),
      opacity: Number(value("strokeAlpha") || 1),
      width: Number(value("strokeWidth")),
    };
  },
);
const colors = await readFile(
  "../android/app/src/main/res/values/colors.xml",
  "utf8",
);
const background =
  "#" +
  colors.match(
    /name="ic_launcher_background">#(?:[0-9A-F]{2})?([0-9A-F]{6})</i,
  )[1];
const artwork = paths
  .map(
    (path) =>
      `<path d="${path.d}" stroke="${path.stroke}" stroke-opacity="${path.opacity}" stroke-width="${path.width}" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`,
  )
  .join("");
const svg = (round) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 108 108">${round ? `<circle cx="54" cy="54" r="54" fill="${background}"/>` : `<rect width="108" height="108" rx="24" fill="${background}"/>`}${artwork}</svg>`;
await writeFile("public/icon.svg", svg(false));
await writeFile(
  "src/brand-paths.json",
  JSON.stringify({ background, paths }, null, 2) + "\n",
);
const browser = await chromium.launch({
  executablePath: browserExecutable(),
  headless: true,
});
try {
  const page = await browser.newPage();
  async function render(size, round, path) {
    const png = await page.evaluate(
      async ({ svg, size }) => {
        const image = new Image();
        image.src = "data:image/svg+xml;base64," + btoa(svg);
        await image.decode();
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        canvas.getContext("2d").drawImage(image, 0, 0, size, size);
        return canvas.toDataURL("image/png").split(",")[1];
      },
      { svg: svg(round), size },
    );
    await writeFile(path, Buffer.from(png, "base64"));
  }
  for (const size of [32, 180, 192, 512])
    await render(size, false, `public/icon-${size}.png`);
  for (const [density, size] of process.argv.includes("--android")
    ? [
        ["mdpi", 48],
        ["hdpi", 72],
        ["xhdpi", 96],
        ["xxhdpi", 144],
        ["xxxhdpi", 192],
      ]
    : []) {
    for (const round of [false, true])
      await render(
        size,
        round,
        `../android/app/src/main/res/mipmap-${density}/ic_launcher${round ? "_round" : ""}.png`,
      );
  }
} finally {
  await browser.close();
}
console.log(
  process.argv.includes("--android")
    ? "WebとAndroidのアイコンを生成しました。"
    : "Webのアイコンを生成しました。",
);
