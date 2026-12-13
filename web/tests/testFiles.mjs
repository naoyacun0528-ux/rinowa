import { mkdirSync, readFileSync, existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { basename, join } from "node:path";
import { execFileSync } from "node:child_process";

const version = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
).version;
if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error("Invalid test version");
const root = fileURLToPath(
  new URL("../../outputs/web-tests/", import.meta.url),
);
/** 試験の出力先を作業ディレクトリや過去のリリース番号から切り離す。 */
export function testOutput(moduleURL, name = "") {
  if (name && (basename(name) !== name || name === "." || name === ".."))
    throw Error("Invalid fixture filename");
  const directory = join(
    root,
    version,
    basename(fileURLToPath(moduleURL), ".mjs"),
  );
  mkdirSync(directory, { recursive: true });
  return name ? join(directory, name) : directory;
}
export function testOutputURL(moduleURL) {
  return pathToFileURL(testOutput(moduleURL) + "/");
}
/** 個人の動画は使わず、どの環境でも同じ縦回転の合成動画を作る。ffmpegが必要。 */
export function videoFixture() {
  const directory = join(root, "fixtures");
  mkdirSync(directory, { recursive: true });
  const landscape = join(directory, "synthetic-landscape.mp4");
  const rotated = join(directory, "synthetic-display-rotated.mov");
  if (!existsSync(rotated)) {
    execFileSync("ffmpeg", [
      "-loglevel",
      "error",
      "-y",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=size=1920x1080:rate=30",
      "-t",
      "0.6",
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-pix_fmt",
      "yuv420p",
      landscape,
    ]);
    execFileSync("ffmpeg", [
      "-loglevel",
      "error",
      "-y",
      "-display_rotation",
      "90",
      "-i",
      landscape,
      "-c",
      "copy",
      rotated,
    ]);
  }
  return rotated;
}
