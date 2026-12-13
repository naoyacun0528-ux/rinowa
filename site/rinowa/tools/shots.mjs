// 紹介サイト用の画面写真を撮る。会話はすべて合成データ。実際の会話は一切映らない。
//
//   1. リポジトリ直下で  npx firebase-tools emulators:start --only auth,firestore --project echo-cfe37
//   2. web で            npm run dev -- --mode test --port 5173
//   3. node site/rinowa/tools/shots.mjs
//
// 本物の Web 版をエミュレータに繋ぎ、友人役のアカウントから本物の暗号化で送る。
// 画面は作り物ではなく、アプリそのものの描画。
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, "..", "shots");
const require = createRequire(path.join(HERE, "..", "..", "..", "web", "package.json"));
const { chromium } = require("playwright-core");

const BASE = "http://127.0.0.1:5173/rinowa/app/";
const CHROME = "C:/Program Files/Google/Chrome/Application/chrome.exe";
await mkdir(OUT, { recursive: true });

const firebaseSrc = await (await fetch(`${BASE}src/firebase.ts`)).text();
const deps = Object.fromEntries(
  ["auth", "firestore"].map((n) => [n, firebaseSrc.match(new RegExp(`"([^"\\n]*firebase_${n}\\.js[^"\\n]*)"`))[1]]),
);

const browser = await chromium.launch({ executablePath: existsSync(CHROME) ? CHROME : undefined, headless: true });
const media = new Map();
const errors = [];

// 暗号化メディアの置き場はサーバー代わりにメモリへ。
async function wireMedia(page) {
  await page.route("**/media.php?*", async (route) => {
    const id = new URL(route.request().url()).searchParams.get("id");
    media.set(id, Buffer.concat([media.get(id) || Buffer.alloc(0), route.request().postDataBuffer()]));
    await route.fulfill({ json: { ok: true } });
  });
  await page.route("**/media_get.php?*", (route) => {
    const id = new URL(route.request().url()).searchParams.get("id");
    return route.fulfill({ contentType: "application/octet-stream", body: media.get(id) });
  });
}

const PALETTE = {
  me: ["#5BC08A", "#1E7A52", "あ"],
  minato: ["#7FB8F5", "#3F6FD1", "ミ"],
  hana: ["#F6A8C0", "#D2557F", "H"],
  yuki: ["#F8C77A", "#D9822B", "ゆ"],
  sora: ["#A9A3F2", "#5B50C9", "S"],
};

// 規則は「確認済みのメール＋パスワード」しか通さない。エミュレータの口で作って確認まで済ませる。
const AUTH = "http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts";
async function post(name, body) {
  const r = await fetch(`${AUTH}:${name}?key=local`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${name} ${r.status} ${await r.text()}`);
  return r.json();
}
async function verifiedAccount(key) {
  const email = `synthetic-${key}-${Date.now()}@example.test`, password = "LocalTest123!";
  const { idToken } = await post("signUp", { email, password, returnSecureToken: true });
  await post("sendOobCode", { requestType: "VERIFY_EMAIL", idToken });
  const codes = await (await fetch("http://127.0.0.1:9099/emulator/v1/projects/echo-cfe37/oobCodes")).json();
  const oobCode = codes.oobCodes.findLast((c) => c.email === email && c.requestType === "VERIFY_EMAIL").oobCode;
  await post("update", { oobCode });
  return { email, password };
}

async function makeUser(key, displayName, status, viewport) {
  const account = await verifiedAccount(key);
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor: viewport.scale ?? 1,
    isMobile: !!viewport.mobile,
    hasTouch: !!viewport.mobile,
    locale: "ja-JP",
    timezoneId: "Asia/Tokyo",
  });
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(`${key}: ${e.message}`));
  await wireMedia(page);
  await page.route("**/src/main.tsx", (route) => route.fulfill({ contentType: "application/javascript", body: "" }));
  await page.goto(BASE);
  const uid = await page.evaluate(
    async ({ deps, displayName, status, colors, account }) => {
      window.deps = deps;
      const { auth, db } = await import("/rinowa/app/src/firebase.ts");
      if (!auth.emulatorConfig) throw new Error("Use local emulators only");
      const { signInWithEmailAndPassword } = await import(deps.auth);
      const { doc, setDoc, Bytes } = await import(deps.firestore);
      const { WebCrypto } = await import("/rinowa/app/src/crypto.ts");
      const user = (await signInWithEmailAndPassword(auth, account.email, account.password)).user;
      await setDoc(doc(db, "users", user.uid), { displayName, statusMessage: status, inviteCode: "SYNTH" + Math.random().toString(36).slice(2, 6).toUpperCase() });
      // 頭文字の入った丸いアイコンを描く。
      const c = document.createElement("canvas");
      c.width = c.height = 192;
      const g = c.getContext("2d");
      const grad = g.createLinearGradient(0, 0, 192, 192);
      grad.addColorStop(0, colors[0]);
      grad.addColorStop(1, colors[1]);
      g.fillStyle = grad;
      g.fillRect(0, 0, 192, 192);
      g.fillStyle = "rgba(255,255,255,.95)";
      g.font = "700 96px 'Hiragino Sans','Yu Gothic','Segoe UI',sans-serif";
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.fillText(colors[2], 96, 102);
      const blob = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.92));
      await setDoc(doc(db, "users", user.uid, "public", "photo"), { bytes: Bytes.fromUint8Array(new Uint8Array(await blob.arrayBuffer())) });
      localStorage.setItem(`rinowa-setup-step:${user.uid}`, "done");
      localStorage.setItem("rinowa-theme", "light");
      window.engine = await WebCrypto.open(user.uid);
      await window.engine.ensureTrusted();
      await window.engine.pump();
      return user.uid;
    },
    { deps, displayName, status, colors: PALETTE[key], account },
  );
  return { key, page, context, uid };
}

// 夕焼けの写真のような絵を描いて暗号化メディアとして送る。
async function makePhoto(user, room, kind) {
  return user.page.evaluate(
    async ({ room, kind }) => {
      const { uploadMedia, base64 } = await import("/rinowa/app/src/media.ts");
      const W = 1280, H = 960;
      const c = document.createElement("canvas");
      c.width = W; c.height = H;
      const g = c.getContext("2d");
      const sky = g.createLinearGradient(0, 0, 0, H * 0.62);
      if (kind === "sunset") { sky.addColorStop(0, "#2B2A6B"); sky.addColorStop(.38, "#9A4B8C"); sky.addColorStop(.7, "#F08A5D"); sky.addColorStop(1, "#FFD08A"); }
      else { sky.addColorStop(0, "#6FB4F2"); sky.addColorStop(.7, "#BFE3FA"); sky.addColorStop(1, "#F4FBFF"); }
      g.fillStyle = sky; g.fillRect(0, 0, W, H);
      // 太陽
      const sun = g.createRadialGradient(W * .5, H * .5, 10, W * .5, H * .5, 420);
      sun.addColorStop(0, "rgba(255,244,214,1)"); sun.addColorStop(.18, "rgba(255,226,160,.95)"); sun.addColorStop(1, "rgba(255,200,130,0)");
      g.fillStyle = sun; g.fillRect(0, 0, W, H);
      // 遠景の山と手前の街並み
      const ridge = (base, amp, seed, color) => {
        g.fillStyle = color; g.beginPath(); g.moveTo(0, H);
        for (let x = 0; x <= W; x += 6) g.lineTo(x, base + Math.sin(x / 140 + seed) * amp + Math.sin(x / 47 + seed * 2) * amp * .35);
        g.lineTo(W, H); g.closePath(); g.fill();
      };
      ridge(H * .56, 46, 1, kind === "sunset" ? "#5A3A78" : "#8FB4D8");
      ridge(H * .62, 34, 3, kind === "sunset" ? "#3B2A5E" : "#6E9BC8");
      // 水面
      const water = g.createLinearGradient(0, H * .64, 0, H);
      water.addColorStop(0, kind === "sunset" ? "#E58A63" : "#7FC1EE"); water.addColorStop(1, kind === "sunset" ? "#2A2352" : "#2F6FA8");
      g.fillStyle = water; g.fillRect(0, H * .64, W, H * .36);
      for (let i = 0; i < 90; i++) {
        const y = H * .65 + i * 7.2, w = 40 + (i * 37) % 220;
        g.fillStyle = `rgba(255,236,190,${Math.max(0, .5 - i / 190)})`;
        g.fillRect(W / 2 - w / 2 + Math.sin(i * 1.7) * 26, y, w, 2.4);
      }
      // ビルのシルエット
      g.fillStyle = kind === "sunset" ? "#1D1840" : "#2B4E78";
      for (let x = 0, i = 0; x < W; i++) { const bw = 36 + (i * 53) % 70, bh = 60 + (i * 97) % 190; g.fillRect(x, H * .64 - bh, bw, bh + 4); x += bw + 4; }
      const png = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.9));
      const bytes = new Uint8Array(await png.arrayBuffer());
      const t = document.createElement("canvas"); t.width = 120; t.height = 90;
      t.getContext("2d").drawImage(c, 0, 0, 120, 90);
      const th = new Uint8Array(await (await new Promise((r) => t.toBlob(r, "image/jpeg", 0.7))).arrayBuffer());
      return { t: "image", ...(await uploadMedia(bytes, "perm", undefined, undefined, room)), w: W, h: H, th: base64(th) };
    },
    { room, kind },
  );
}

// 暗号化は本物。置くときだけ管理用の口を使う（規則は送信時刻を「いま」に固定するため）。
const FS = "http://127.0.0.1:8080/v1/projects/echo-cfe37/databases/(default)/documents";
async function admin(pathName, fields) {
  const r = await fetch(`${FS}/${pathName}`, { method: "PATCH", headers: { Authorization: "Bearer owner", "content-type": "application/json" }, body: JSON.stringify({ fields }) });
  if (!r.ok) throw new Error(`${pathName} ${r.status} ${await r.text()}`);
}
async function send(user, room, ids, content, at, id, reactions = {}) {
  const ciphertext = await user.page.evaluate(
    ({ room, ids, content }) => window.engine.encrypt(room, ids, JSON.stringify(content)),
    { room, ids, content },
  );
  const map = Object.fromEntries(Object.entries(reactions).map(([k, v]) => [k, { integerValue: String(v) }]));
  await admin(`conversations/${room}/messages/${id}`, {
    senderId: { stringValue: user.uid },
    kind: { stringValue: "enc" },
    ciphertext: { stringValue: ciphertext },
    sentAt: { timestampValue: new Date(at).toISOString() },
    reactions: { mapValue: { fields: map } },
  });
}

async function openConversation(creator, others, id, spec, lastAt) {
  const ids = [creator.uid, ...others.map((o) => o.uid)];
  await creator.page.evaluate(
    async ({ id, spec, ids, lastAt }) => {
      const { db } = await import("/rinowa/app/src/firebase.ts");
      const { doc, setDoc, updateDoc, Timestamp, serverTimestamp } = await import(window.deps.firestore);
      // 作成時は規則が「いま」の時刻を要求する。並び順に使う時刻は作ったあとで置く。
      await setDoc(doc(db, "conversations", id), { type: spec.type, title: spec.title || "", memberIds: ids, acceptedBy: [ids[0]], createdAt: serverTimestamp(), updatedAt: serverTimestamp(), lastMessageAt: serverTimestamp() });
      await updateDoc(doc(db, "conversations", id), { lastMessageAt: Timestamp.fromMillis(lastAt) });
    },
    { id, spec, ids, lastAt },
  );
  for (const o of others) {
    await o.page.evaluate(async ({ id, uid }) => {
      const { db } = await import("/rinowa/app/src/firebase.ts");
      const { doc, updateDoc, arrayUnion } = await import(window.deps.firestore);
      await updateDoc(doc(db, "conversations", id), { acceptedBy: arrayUnion(uid) });
    }, { id, uid: o.uid });
  }
  return ids;
}

const MOBILE = { width: 390, height: 844, scale: 3, mobile: true };
const me = await makeUser("me", "あおい", "のんびり返信します", MOBILE);
const minato = await makeUser("minato", "ミナト", "夕方はだいたい散歩してる", { width: 390, height: 844 });
const hana = await makeUser("hana", "Hana", "写真と散歩が好き", { width: 390, height: 844 });
const yuki = await makeUser("yuki", "ゆうき", "運転担当", { width: 390, height: 844 });
const sora = await makeUser("sora", "Sora", "音楽係", { width: 390, height: 844 });

const now = Date.now();
const ago = (m) => now - m * 60000;
const tag = `s${now}`;

// ---- ミナトとの会話（主役）
const roomM = `${tag}-minato`;
const idsM = await openConversation(minato, [me], roomM, { type: "direct" }, ago(2));
const photo = await makePhoto(me, roomM, "sunset");
let n = 0;
const sendM = async (u, c, m, r) => { await send(u, roomM, idsM, c, ago(m), `m${String(n++).padStart(2, "0")}`, r); };
await sendM(minato, { t: "text", b: "今日の夕方、駅前で待ち合わせでいい？" }, 46);
await me.page.evaluate(() => window.engine.receive());
await sendM(me, { t: "text", b: "いいよ！何時にする？" }, 44);
await sendM(minato, { t: "text", b: "6時にしよっか" }, 43);
await me.page.evaluate(() => window.engine.receive());
await sendM(me, { t: "text", b: "了解。さっきの空、きれいだったから送るね", r: { id: "m02", name: "ミナト", excerpt: "6時にしよっか" } }, 31);
await sendM(me, photo, 31, { [minato.uid]: 0 });
await sendM(minato, { t: "text", b: "うわ、すごい色" }, 28);
await sendM(minato, { t: "sticker", s: "st_iine" }, 2);

// ---- Hana
const roomH = `${tag}-hana`;
const idsH = await openConversation(hana, [me], roomH, { type: "direct" }, ago(9));
await send(hana, roomH, idsH, { t: "text", b: "さっきの写真、データ送ってもらえる？" }, ago(26), "h0");
await send(hana, roomH, idsH, { t: "call", o: "completed", sec: 754, v: false }, ago(20), "h1");
await send(hana, roomH, idsH, { t: "text", b: "ありがとう、助かった！" }, ago(9), "h2");

// ---- グループ
const roomG = `${tag}-group`;
const idsG = await openConversation(yuki, [me, sora], roomG, { type: "group", title: "週末ドライブ" }, ago(55));
await send(yuki, roomG, idsG, { t: "text", b: "土曜、朝8時に出発でどう？" }, ago(120), "g0");
await send(sora, roomG, idsG, { t: "text", b: "いいね、運転は交代で" }, ago(110), "g1");
await me.page.evaluate(() => window.engine.receive());
await send(me, roomG, idsG, { t: "text", b: "お菓子は任せて" }, ago(90), "g2");
await send(sora, roomG, idsG, { t: "sticker", s: "st_ok" }, ago(80), "g3");
await send(yuki, roomG, idsG, { t: "text", b: "海沿いのルートにしよう。写真もたくさん撮れそう" }, ago(55), "g4");

// ---- ゆうき・Sora の個別
const roomY = `${tag}-yuki`;
const idsY = await openConversation(yuki, [me], roomY, { type: "direct" }, ago(190));
await send(yuki, roomY, idsY, { t: "text", b: "了解、また明日ね" }, ago(190), "y0");
const roomS = `${tag}-sora`;
const idsS = await openConversation(sora, [me], roomS, { type: "direct" }, ago(1500));
await send(sora, roomS, idsS, { t: "sticker", s: "st_otsukare" }, ago(1500), "s0");

// 一覧は会話の最後の1行（鍵マーク付き）を見て、端末で復号して見せる。
async function lastLine(room, who, at) {
  await admin(`conversations/${room}?updateMask.fieldPaths=lastMessage&updateMask.fieldPaths=lastMessageAt`, {
    lastMessage: { mapValue: { fields: { preview: { stringValue: "🔒 メッセージ" }, senderId: { stringValue: who.uid }, kind: { stringValue: "enc" } } } },
    lastMessageAt: { timestampValue: new Date(at).toISOString() },
  });
}
await lastLine(roomM, minato, ago(2));
await lastLine(roomH, hana, ago(9));
await lastLine(roomG, yuki, ago(55));
await lastLine(roomY, yuki, ago(190));
await lastLine(roomS, sora, ago(1500));

// 受信側にも全部の鍵を渡してから、友人役の画面を閉じる。
await me.page.evaluate(() => window.engine.receive());
for (const u of [minato, hana, yuki, sora]) { await u.page.evaluate(() => window.engine.pump()); }


await me.page.evaluate(() => window.engine.close());
await me.page.unroute("**/src/main.tsx");

async function boot(page) {
  await page.evaluate(async () => { await import(`/rinowa/app/src/main.tsx?shot=${Date.now()}`); });
  await page.locator(".chat-item").first().waitFor({ timeout: 30000 });
  await page.waitForTimeout(1500);
}
async function theme(page, t) {
  await page.evaluate(async (t) => { const { setTheme } = await import("/rinowa/app/src/theme.ts"); setTheme(t); }, t);
  await page.waitForTimeout(500);
}
const shot = (page, name, opts = {}) => page.screenshot({ path: path.join(OUT, name), ...opts });

await boot(me.page);
const p = me.page;

for (const t of ["light", "dark"]) {
  await theme(p, t);
  await shot(p, `home-${t}.png`);
}

// ---- ミナトの会話
await theme(p, "light");
await p.locator(".chat-item").filter({ hasText: "ミナト" }).first().click();
await p.locator(".message-row").first().waitFor();
await p.waitForFunction(() => [...document.querySelectorAll(".message-avatar-slot img")].every((i) => i.complete && i.naturalWidth));
await p.waitForFunction(() => [...document.querySelectorAll(".bubble img")].every((i) => i.complete && i.naturalWidth), null, { timeout: 15000 }).catch(() => {});
await p.waitForTimeout(1800);
for (const t of ["light", "dark"]) {
  await theme(p, t);
  await shot(p, `chat-${t}.png`);
}

// ---- スタンプ
await theme(p, "light");
await p.getByRole("button", { name: "スタンプ", exact: true }).click();
await p.waitForTimeout(900);
await shot(p, "stickers-light.png");
await p.getByRole("button", { name: "スタンプ", exact: true }).click().catch(() => {});

// ---- 写真ビューア
await p.getByRole("button", { name: "写真を開く", exact: true }).first().click().catch(() => {});
await p.waitForTimeout(1200);
await shot(p, "viewer.png");
await p.getByRole("button", { name: "写真を閉じる" }).click().catch(() => {});

// ---- 戻ってグループ
await p.goBack().catch(() => {});
await p.waitForTimeout(600);
const g = p.locator(".chat-item").filter({ hasText: "週末ドライブ" }).first();
if (await g.isVisible().catch(() => false)) {
  await g.click();
  await p.locator(".message-row").first().waitFor();
  await p.waitForTimeout(1500);
  await shot(p, "group-light.png");
}

// ---- デスクトップ幅
await p.setViewportSize({ width: 1440, height: 900 });
await p.waitForTimeout(600);
await p.locator(".chat-item").filter({ hasText: "ミナト" }).first().click().catch(() => {});
await p.waitForTimeout(1800);
await theme(p, "light");
await shot(p, "desktop-light.png");
await theme(p, "dark");
await shot(p, "desktop-dark.png");

await browser.close();
console.log(errors.length ? "ページ内エラー:\n" + errors.join("\n") : "撮影完了 →", OUT);
