// 画面を通さずに、暗号の部品だけを動かす端末を作る。ローカルのエミュレータ専用。
import { verifyRegistration } from './registration-helper.mjs';

export const base = process.env.TEST_URL || 'http://127.0.0.1:5173/app/';
if (!/^(127\.0\.0\.1|localhost)$/.test(new URL(base).hostname)) throw new Error('This test creates accounts and must only use local emulators.');
export const store = 'http://127.0.0.1:8080/v1/projects/echo-cfe37/databases/(default)/documents';
export const admin = { Authorization: 'Bearer owner', 'Content-Type': 'application/json' };
const password = 'LocalTest123!';

/** 管理者の権限で文書を置く。ルールが作らせない形を仕込むときに使う。 */
export async function put(path, fields) {
  const response = await fetch(`${store}/${path}`, { method: 'PATCH', headers: admin, body: JSON.stringify({ fields }) });
  if (!response.ok) throw Error(`seed failed: ${response.status} ${await response.text()}`);
}
export const str = value => ({ stringValue: value });
export const list = values => ({ arrayValue: { values: values.map(str) } });

/** 登録して確認済みにし、暗号エンジンを開いた端末。 */
export async function engineDevice(browser, label) {
  const email = `${label}-${Date.now()}@example.test`;
  const context = await browser.newContext(), page = await context.newPage();
  await page.goto(base + 'icon.svg');
  await page.evaluate(async ({ address, password }) => {
    const source = await (await fetch('/app/src/firebase.ts')).text();
    const f = await import('/app/src/firebase.ts');
    const a = await import(source.match(/from\s+"([^"]*firebase_auth[^"]*)"/)[1]);
    window.fs = await import(source.match(/from\s+"([^"]*firebase_firestore[^"]*)"/)[1]);
    await a.createUserWithEmailAndPassword(f.auth, address, password);
    const lookup = await (await fetch('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:update?key=emulator', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' },
      body: JSON.stringify({ localId: f.auth.currentUser.uid, emailVerified: true }),
    })).json();
    if (lookup.error) throw Error(JSON.stringify(lookup.error));
    await f.auth.currentUser.reload(); await f.auth.currentUser.getIdToken(true);
    window.owner = f.auth.currentUser.uid; window.db = f.db;
    const { WebCrypto } = await import('/app/src/crypto.ts');
    window.engine = await WebCrypto.open(window.owner);
    await window.engine.ensureTrusted();
    // アプリの起動と同じ順：公開 → 受信（在庫の確認）→ 足りない鍵の公開。
    await window.engine.pump();
    await window.engine.receive();
    await window.engine.pump();
  }, { address: email, password });
  return { page, context, email, ...(await page.evaluate(() => ({ uid: window.owner, device: window.engine.device }))) };
}

/** 同じアカウントの別の端末。メールのコードで確認してから開く。 */
export async function anotherDevice(browser, email) {
  const context = await browser.newContext(), page = await context.newPage();
  await page.goto(base + 'icon.svg');
  await page.evaluate(async ({ email, password }) => {
    const source = await (await fetch('/app/src/firebase.ts')).text();
    const f = await import('/app/src/firebase.ts');
    const a = await import(source.match(/from\s+"([^"]*firebase_auth[^"]*)"/)[1]);
    window.fs = await import(source.match(/from\s+"([^"]*firebase_firestore[^"]*)"/)[1]);
    await a.signInWithEmailAndPassword(f.auth, email, password);
    window.owner = f.auth.currentUser.uid; window.db = f.db;
    const { WebCrypto } = await import('/app/src/crypto.ts');
    window.engine = await WebCrypto.open(window.owner);
    await window.engine.ensureTrusted();
    if (window.engine.trustState !== 'trusted') await window.engine.submitDeviceCode('000000');
    if (window.engine.trustState !== 'trusted') throw Error('device was not verified');
    await window.engine.pump(); await window.engine.receive(); await window.engine.pump();
  }, { email, password });
  return { page, context, ...(await page.evaluate(() => ({ uid: window.owner, device: window.engine.device }))) };
}

/** 画面から登録し、一覧まで進んだ利用者。 */
export async function register(browser, label, options = {}) {
  const context = await browser.newContext(options), page = await context.newPage();
  const email = `${label}-${Date.now()}@example.test`;
  await page.goto(base);
  await page.getByText('新しくアカウントを作る').click();
  await page.getByLabel('メールアドレス').fill(email);
  await page.getByLabel('パスワード', { exact: true }).fill(password);
  await page.getByLabel('パスワード（確認）').fill(password);
  await page.getByRole('button', { name: '確認メールを送って登録する', exact: true }).click();
  await verifyRegistration(page, email, base);
  const uid = await page.evaluate(async () => (await import('/app/src/firebase.ts')).auth.currentUser.uid);
  return { page, context, email, uid };
}
