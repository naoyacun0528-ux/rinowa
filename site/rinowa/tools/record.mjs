// 本物の Web 版で、チャットの吹き出しが次々と出てくる様子を録画して img/live.mp4 / live.webm にする。
// 会話はすべて合成データ。  node tools/record.mjs   （手順は shots.mjs の冒頭と同じ）
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { startStudio } from "./studio.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const IMG = path.join(HERE, "..", "img");
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), "rinowa-rec-"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const S = await startStudio();
const me = await S.makeUser("me", "あおい", "のんびり返信します", { width: 390, height: 844, scale: 2, mobile: true });
const minato = await S.makeUser("minato", "ミナト", "夕方はだいたい散歩してる", { width: 390, height: 844 });

const now = Date.now();
const room = `rec${now}`;
const ids = await S.openConversation(minato, [me], room, { type: "direct" }, now - 3500e3);
const photo = await S.makePhoto(minato, room);

// はじまりの2通（少し前のやり取り）
await S.send(minato, room, ids, { t: "text", b: "おつかれさま！" }, now - 3600e3, "h0");
await me.page.evaluate(() => window.engine.receive());
await S.send(me, room, ids, { t: "text", b: "そっちもね、ありがとう" }, now - 3500e3, "h1");
await S.lastLine(room, me, now - 3500e3);
await me.page.evaluate(() => window.engine.receive());
await S.boot(me);

const p = me.page;
// 一度開いて閉じ、既読にしてから開き直す（「ここから未読」の線を出さない）
await p.locator(".chat-item").first().click();
await p.locator(".message-row").first().waitFor();
await sleep(2500);
await p.getByRole("button", { name: "戻る", exact: true }).click();
await p.locator(".chat-item").first().waitFor();
await sleep(600);
await p.locator(".chat-item").first().click();
await p.locator(".message-row").first().waitFor();
await p.waitForFunction(() => [...document.querySelectorAll(".message-avatar-slot img")].every((i) => i.complete && i.naturalWidth));
const composer = p.getByPlaceholder("メッセージ", { exact: true });
await composer.waitFor({ timeout: 30000 });
await p.waitForFunction(() => !document.querySelector('textarea[aria-label="メッセージ"]')?.disabled, null, { timeout: 30000 });
await sleep(800);

// ---- 録画のはじまり
const cdp = await me.context.newCDPSession(p);
const frames = [];
cdp.on("Page.screencastFrame", async (f) => {
  frames.push({ data: f.data, t: f.metadata.timestamp });
  await cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
});
await cdp.send("Page.startScreencast", { format: "jpeg", quality: 92, maxWidth: 780, maxHeight: 1688, everyNthFrame: 1 });
const mark = {}; // 場面の時刻（ポスターに使う）
const t0 = Date.now();
await sleep(900);

let n = 0;
const friend = async (content, wait) => {
  await S.send(minato, room, ids, content, Date.now(), `r${String(n++).padStart(2, "0")}`);
  await sleep(wait);
};
// 自分の返事は、入力欄に文字を出さずに送る（見せたいのは吹き出しが出てくるところだけ）
await p.addStyleTag({ content: 'textarea[aria-label="メッセージ"]{color:transparent!important;caret-color:transparent!important}textarea::placeholder{color:transparent!important}' });
const say = async (text, wait) => {
  await composer.fill(text);
  await p.getByRole("button", { name: "送信", exact: true }).click();
  await sleep(wait);
};

await friend({ t: "text", b: "今日の夕方、駅前で待ち合わせでいい？" }, 1300);
await say("いいよ！何時にする？", 1100);
await friend({ t: "text", b: "6時にしよっか" }, 1100);
await say("了解！", 1000);
await friend({ t: "text", b: "さっきの空、きれいだったよ" }, 800);
await friend(photo, 1500);
await say("わ、すごい！", 1000);
await friend({ t: "sticker", s: "st_iine" }, 1300);
await say("ありがとう", 1000);
mark.rich = Date.now() - t0;
await friend({ t: "text", b: "改札のところで待ってるね" }, 2400);
const total = Date.now() - t0;

await cdp.send("Page.stopScreencast");
await S.browser.close();
console.log("frames", frames.length, "total ms", total, S.errors.length ? "page errors: " + S.errors.join(" | ") : "");

// ---- 動画にする（フレームの時刻どおりに並べる）
const list = [];
frames.forEach((f, i) => {
  const name = `f${String(i).padStart(5, "0")}.jpg`;
  fs.writeFileSync(path.join(WORK, name), Buffer.from(f.data, "base64"));
  const next = frames[i + 1] ? frames[i + 1].t : f.t + 0.7;
  list.push(`file '${name}'`, `duration ${Math.max(0.001, Math.min(3, next - f.t)).toFixed(4)}`);
});
list.push(`file 'f${String(frames.length - 1).padStart(5, "0")}.jpg'`);
fs.writeFileSync(path.join(WORK, "list.txt"), list.join("\n"));
const secs = frames.at(-1).t + 0.7 - frames[0].t;
const vf = `fps=30,scale=780:1688:flags=lanczos,fade=t=in:st=0:d=0.3,fade=t=out:st=${(secs - 0.5).toFixed(2)}:d=0.5,format=yuv420p`;
const ff = (args) => execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args], { cwd: WORK });
ff(["-f", "concat", "-safe", "0", "-i", "list.txt", "-vf", vf, "-c:v", "libx264", "-preset", "slow", "-crf", "23", "-movflags", "+faststart", "-an", path.join(IMG, "live.mp4")]);
ff(["-f", "concat", "-safe", "0", "-i", "list.txt", "-vf", vf, "-c:v", "libvpx-vp9", "-b:v", "0", "-crf", "36", "-row-mt", "1", "-an", path.join(IMG, "live.webm")]);
// ポスター: 動画の最初の1コマ（読み込み中に見えるもの）と、にぎやかな1コマ（動かさない設定のとき）
ff(["-i", path.join(WORK, "f00000.jpg"), "-vf", "scale=780:1688", "-c:v", "libwebp", "-quality", "86", path.join(IMG, "live-poster.webp")]);
const richAt = ((frames[0].t + mark.rich / 1000) - frames[0].t).toFixed(2);
ff(["-i", path.join(IMG, "live.mp4"), "-ss", richAt, "-frames:v", "1", "-vf", "scale=780:1688", "-c:v", "libwebp", "-quality", "86", path.join(IMG, "live-rich.webp")]);
fs.rmSync(WORK, { recursive: true, force: true });
console.log(JSON.stringify({ seconds: +secs.toFixed(2), richAt: +richAt }));
for (const f of ["live.mp4", "live.webm", "live-poster.webp", "live-rich.webp"]) console.log(f, fs.statSync(path.join(IMG, f)).size, "bytes");
