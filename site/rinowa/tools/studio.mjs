// 録画・撮影で使う共通の部品。会話はすべて合成データで、本物の Web 版を手元の試験環境につなぐ。
//
// 規則は「確認済みのメール＋パスワード」しか通さず、端末の信頼もサーバーしか書けない。
// そこで試験環境の口でアカウントを作って確認まで済ませ、アプリ自身の経路で端末を信頼させる。
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(HERE, "..", "..", "..", "web", "package.json"));
export const { chromium } = require("playwright-core");

export const BASE = "http://127.0.0.1:5173/rinowa/app/";
export const CHROME = "C:/Program Files/Google/Chrome/Application/chrome.exe";
const AUTH = "http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts";
const FS = "http://127.0.0.1:8080/v1/projects/echo-cfe37/databases/(default)/documents";

export const PALETTE = {
  me: ["#5BC08A", "#1E7A52", "あ"],
  minato: ["#7FB8F5", "#3F6FD1", "ミ"],
  hana: ["#F6A8C0", "#D2557F", "H"],
  yuki: ["#F8C77A", "#D9822B", "ゆ"],
  sora: ["#A9A3F2", "#5B50C9", "S"],
};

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
export async function admin(pathName, fields) {
  const r = await fetch(`${FS}/${pathName}`, { method: "PATCH", headers: { Authorization: "Bearer owner", "content-type": "application/json" }, body: JSON.stringify({ fields }) });
  if (!r.ok) throw new Error(`${pathName} ${r.status} ${await r.text()}`);
}

export async function startStudio() {
  const firebaseSrc = await (await fetch(`${BASE}src/firebase.ts`)).text();
  const deps = Object.fromEntries(["auth", "firestore"].map((n) => [n, firebaseSrc.match(new RegExp(`"([^"\\n]*firebase_${n}\\.js[^"\\n]*)"`))[1]]));
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const media = new Map(); // 暗号化メディアの置き場（サーバー代わり）
  const errors = [];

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

  async function makeUser(key, displayName, status, viewport) {
    const account = await verifiedAccount(key);
    const context = await browser.newContext({
      viewport, deviceScaleFactor: viewport.scale ?? 1, isMobile: !!viewport.mobile, hasTouch: !!viewport.mobile,
      locale: "ja-JP", timezoneId: "Asia/Tokyo",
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
        // 頭文字の入った丸いアイコン
        const c = document.createElement("canvas");
        c.width = c.height = 192;
        const g = c.getContext("2d");
        const grad = g.createLinearGradient(0, 0, 192, 192);
        grad.addColorStop(0, colors[0]); grad.addColorStop(1, colors[1]);
        g.fillStyle = grad; g.fillRect(0, 0, 192, 192);
        g.fillStyle = "rgba(255,255,255,.95)";
        g.font = "700 96px 'Hiragino Sans','Yu Gothic','Segoe UI',sans-serif";
        g.textAlign = "center"; g.textBaseline = "middle";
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

  // 夕焼けの写真のような絵を描いて、暗号化メディアとして置く
  function makePhoto(user, room) {
    return user.page.evaluate(
      async ({ room }) => {
        const { uploadMedia, base64 } = await import("/rinowa/app/src/media.ts");
        const W = 1280, H = 960;
        const c = document.createElement("canvas");
        c.width = W; c.height = H;
        const g = c.getContext("2d");
        const sky = g.createLinearGradient(0, 0, 0, H * 0.62);
        sky.addColorStop(0, "#2B2A6B"); sky.addColorStop(.38, "#9A4B8C"); sky.addColorStop(.7, "#F08A5D"); sky.addColorStop(1, "#FFD08A");
        g.fillStyle = sky; g.fillRect(0, 0, W, H);
        const sun = g.createRadialGradient(W * .5, H * .5, 10, W * .5, H * .5, 420);
        sun.addColorStop(0, "rgba(255,244,214,1)"); sun.addColorStop(.18, "rgba(255,226,160,.95)"); sun.addColorStop(1, "rgba(255,200,130,0)");
        g.fillStyle = sun; g.fillRect(0, 0, W, H);
        const ridge = (base, amp, seed, color) => {
          g.fillStyle = color; g.beginPath(); g.moveTo(0, H);
          for (let x = 0; x <= W; x += 6) g.lineTo(x, base + Math.sin(x / 140 + seed) * amp + Math.sin(x / 47 + seed * 2) * amp * .35);
          g.lineTo(W, H); g.closePath(); g.fill();
        };
        ridge(H * .56, 46, 1, "#5A3A78"); ridge(H * .62, 34, 3, "#3B2A5E");
        const water = g.createLinearGradient(0, H * .64, 0, H);
        water.addColorStop(0, "#E58A63"); water.addColorStop(1, "#2A2352");
        g.fillStyle = water; g.fillRect(0, H * .64, W, H * .36);
        for (let i = 0; i < 90; i++) {
          const y = H * .65 + i * 7.2, w = 40 + (i * 37) % 220;
          g.fillStyle = `rgba(255,236,190,${Math.max(0, .5 - i / 190)})`;
          g.fillRect(W / 2 - w / 2 + Math.sin(i * 1.7) * 26, y, w, 2.4);
        }
        g.fillStyle = "#1D1840";
        for (let x = 0, i = 0; x < W; i++) { const bw = 36 + (i * 53) % 70, bh = 60 + (i * 97) % 190; g.fillRect(x, H * .64 - bh, bw, bh + 4); x += bw + 4; }
        const jpg = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.9));
        const bytes = new Uint8Array(await jpg.arrayBuffer());
        const t = document.createElement("canvas"); t.width = 120; t.height = 90;
        t.getContext("2d").drawImage(c, 0, 0, 120, 90);
        const th = new Uint8Array(await (await new Promise((r) => t.toBlob(r, "image/jpeg", 0.7))).arrayBuffer());
        return { t: "image", ...(await uploadMedia(bytes, "perm", undefined, undefined, room)), w: W, h: H, th: base64(th) };
      },
      { room },
    );
  }

  // 暗号化は本物。置くときだけ管理用の口を使う（規則は送信時刻を「いま」に固定するため）
  async function send(user, room, ids, content, at, id, reactions = {}) {
    const ciphertext = await user.page.evaluate(
      ({ room, ids, content }) => window.engine.encrypt(room, ids, JSON.stringify(content)),
      { room, ids, content },
    );
    const map = Object.fromEntries(Object.entries(reactions).map(([k, v]) => [k, { integerValue: String(v) }]));
    await admin(`conversations/${room}/messages/${id}`, {
      senderId: { stringValue: user.uid }, kind: { stringValue: "enc" }, ciphertext: { stringValue: ciphertext },
      sentAt: { timestampValue: new Date(at).toISOString() }, reactions: { mapValue: { fields: map } },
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

  // 一覧は会話の最後の1行（鍵マーク付き）を見て、端末で復号して見せる
  async function lastLine(room, who, at) {
    await admin(`conversations/${room}?updateMask.fieldPaths=lastMessage&updateMask.fieldPaths=lastMessageAt`, {
      lastMessage: { mapValue: { fields: { preview: { stringValue: "🔒 メッセージ" }, senderId: { stringValue: who.uid }, kind: { stringValue: "enc" } } } },
      lastMessageAt: { timestampValue: new Date(at).toISOString() },
    });
  }

  // アプリ本体を起こす（読み込み用の仮の画面を外して、本物を起動する）
  async function boot(user) {
    await user.page.evaluate(() => window.engine.close());
    await user.page.unroute("**/src/main.tsx");
    await user.page.evaluate(async () => { await import(`/rinowa/app/src/main.tsx?shot=${Date.now()}`); });
    await user.page.locator(".chat-item").first().waitFor({ timeout: 30000 });
  }

  return { browser, errors, makeUser, makePhoto, send, openConversation, lastLine, boot, deps };
}
