import { testOutput } from './testFiles.mjs';
import { browserExecutable } from './browser.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { readFile, mkdir } from 'node:fs/promises';
import { verifyRegistration, dismissSetup, passDeviceCheck } from './registration-helper.mjs';
const base = 'http://127.0.0.1:5173/app/', password = 'LocalTest123!', secret = 'BackupTest123!';
const browser = await chromium.launch({ executablePath: browserExecutable(), headless: true });
const errors = [], output = testOutput(import.meta.url); await mkdir(output, { recursive: true });
async function page() { const p = await (await browser.newContext()).newPage(); p.on('pageerror', error => errors.push(error.message)); return p; }
async function register(p, email) {
  await p.goto(base); await p.getByText('新しくアカウントを作る').click();
  await p.getByLabel('メールアドレス').fill(email);
  await p.getByLabel('パスワード', { exact: true }).fill(password);
  await p.getByLabel('パスワード（確認）', { exact: true }).fill(password);
  await p.getByRole('button', { name: '確認メールを送って登録する', exact: true }).click();
  await p.getByRole('heading', { name: 'メールをご確認ください' }).waitFor();
}
const emailA = `onboarding-a-${Date.now()}@example.test`, emailB = `onboarding-b-${Date.now()}@example.test`;
try {
  const a = await page(), b = await page();
  await a.goto(base); await a.getByText('新しくアカウントを作る').click();
  const submit = a.getByRole('button', { name: '確認メールを送って登録する' });
  for (const bad of ['12345678', 'abcdefgh', 'abcd1234', 'a1!sho']) {
    await a.getByLabel('パスワード', { exact: true }).fill(bad); await a.getByLabel('パスワード（確認）').fill(bad); assert.equal(await submit.isDisabled(), true);
  }
  assert.equal(await a.getByRole('button', { name: 'Appleで続ける' }).count(), 0); assert.equal(await a.getByRole('button', { name: 'LINEで続ける' }).count(), 0);
  assert.equal(await a.locator('.google-button img').evaluate(image => image.complete && image.naturalWidth > 0), true);
  await register(a, emailA);
  const gate = await a.evaluate(async () => {
    const { auth, db } = await import('/app/src/firebase.ts');
    const { getDoc, setDoc, doc } = await import((await (await fetch('/app/src/firebase.ts')).text()).match(/from\s+"([^"]*firebase_firestore[^"]*)"/)[1]);
    const uid = auth.currentUser.uid; let denied = false;
    try { await setDoc(doc(db, 'users', uid), { displayName: 'unverified' }); } catch (error) { denied = error.code === 'permission-denied'; }
    return { denied, verified: auth.currentUser.emailVerified };
  });
  assert.deepEqual(gate, { denied: true, verified: false }); assert.equal(await a.locator('.app-shell').count(), 0);
  await verifyRegistration(a, emailA, base); await register(b, emailB); await verifyRegistration(b, emailB, base);
  console.log('PASS: password rules, confirmation, official Google asset, hidden unconfigured providers and backend verification gate.');
  await a.screenshot({ path: `${output}/registered-desktop.png` });
  await b.getByRole('button', { name: 'アカウント', exact: true }).click();
  await b.waitForFunction(() => /^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(document.querySelector('.info-card strong')?.textContent || ''));
  const invite = (await b.locator('.info-card strong').innerText()).replace('-', '');
  await a.getByRole('button', { name: '新しい会話' }).click(); await a.getByPlaceholder('ABCD-EFGH').fill(invite); await a.getByRole('button', { name: '相手を探す' }).click();
  await a.getByPlaceholder('メッセージ', { exact: true }).fill('synthetic-key-backup'); await a.getByRole('button', { name: '送信', exact: true }).click();
  await b.getByRole('button', { name: '戻る', exact: true }).click(); await b.locator('.chat-item').first().click(); await b.getByRole('main').getByText('synthetic-key-backup', { exact: true }).waitFor();
  await b.getByRole('button', { name: '承諾', exact: true }).click();
  const fixture = await a.evaluate(async () => {
    const { auth, db } = await import('/app/src/firebase.ts');
    const { getDocs, query, where, collection } = await import((await (await fetch('/app/src/firebase.ts')).text()).match(/from\s+"([^"]*firebase_firestore[^"]*)"/)[1]);
    const conversation = (await getDocs(query(collection(db, 'conversations'), where('memberIds', 'array-contains', auth.currentUser.uid)))).docs[0].id;
    const message = (await getDocs(collection(db, 'conversations', conversation, 'messages'))).docs[0].data();
    return { uid: auth.currentUser.uid, conversation, sender: message.senderId, ciphertext: message.ciphertext };
  });
  await a.getByRole('button', { name: 'アカウント', exact: true }).click(); await a.getByRole('button', { name: 'バックアップ', exact: false }).click();
  await a.getByLabel('バックアップパスワード', { exact: true }).fill(secret); await a.getByLabel('バックアップパスワード（確認・作成時のみ）', { exact: true }).fill(secret);
  const downloaded = a.waitForEvent('download'); await a.getByRole('button', { name: 'バックアップを保存', exact: true }).click(); const bytes = await readFile(await (await downloaded).path());
  assert.equal(bytes.includes(Buffer.from('synthetic-key-backup')), false); assert.equal(bytes.includes(Buffer.from('MEGOLM SESSION DATA')), false);
  await a.context().close(); await b.context().close();
  const c = await page(); await c.goto(base); await c.getByLabel('メールアドレス').fill(emailA); await c.getByLabel('パスワード', { exact: true }).fill(password); await c.getByRole('button', { name: 'ログイン', exact: true }).click();
  await passDeviceCheck(c);
  await c.getByRole('dialog', { name: 'Rinowaの初期設定' }).waitFor(); await dismissSetup(c);
  await c.getByText('メッセージ', { exact: true }).waitFor();
  // 暗号の保存先は1つの画面しか開けない。アプリを離れてから、部品だけで確かめる。
  await c.goto(base + 'icon.svg');
  const restored = await c.evaluate(async ({ encoded, secret, fixture }) => {
    const { WebCrypto } = await import('/app/src/crypto.ts'); const { restoreBackup, saveBackupSettings, backupSettings } = await import('/app/src/automaticBackup.ts'); const { openBackup } = await import('/app/src/backup.ts');
    const bytes = Uint8Array.from(atob(encoded), c => c.charCodeAt(0)); const archive = JSON.parse(await openBackup(bytes, secret));
    const engine = await WebCrypto.open(fixture.uid); let wrong = false, wrongOwner = false;
    try { await restoreBackup(fixture.uid, engine, bytes, 'Incorrect123!'); } catch { wrong = true; }
    try { await restoreBackup('different-owner', engine, bytes, secret); } catch { wrongOwner = true; }
    const count = await restoreBackup(fixture.uid, engine, bytes, secret);
    const plain = await engine.decrypt(fixture.conversation, fixture.sender, fixture.ciphertext);
    await saveBackupSettings(fixture.uid, { password: secret, enabled: true, lastSaved: 123 }); const settings = await backupSettings(fixture.uid);
    const db = await new Promise(resolve => { const r = indexedDB.open('rinowa-backup-settings'); r.onsuccess = () => resolve(r.result); }); const record = await new Promise(resolve => { const r = db.transaction('settings').objectStore('settings').get(fixture.uid); r.onsuccess = () => resolve(r.result); }); db.close();
    await saveBackupSettings(fixture.uid, null); await engine.close();
    return { hasKeys: typeof archive.roomKeys === 'string' && archive.roomKeys.includes('MEGOLM SESSION DATA'), count, wrong, wrongOwner, plain: JSON.parse(plain).b, localPassword: settings.password === secret, encryptedLocal: record.key.extractable === false && !new TextDecoder().decode(record.sealed).includes(secret), cleared: await backupSettings(fixture.uid) === null };
  }, { encoded: bytes.toString('base64'), secret, fixture });
  assert.deepEqual(restored, { hasKeys: true, count: 1, wrong: true, wrongOwner: true, plain: 'synthetic-key-backup', localPassword: true, encryptedLocal: true, cleared: true });
  await c.goto(base);
  await c.locator('.chat-item').first().click(); await c.getByRole('main').getByText('synthetic-key-backup', { exact: true }).waitFor(); assert.equal(await c.locator('.history-banner').count(), 0);
  console.log('PASS: encrypted history and Matrix key backup, fresh-browser SDK key decryption, wrong password/owner rejection and protected local automatic-backup password.');
  await c.screenshot({ path: `${output}/restored-desktop.png` });
  const iphone = await (await browser.newContext({ viewport: { width: 390, height: 844 }, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1', isMobile: true, hasTouch: true })).newPage();
  await iphone.goto(base); await iphone.getByLabel('メールアドレス').fill(emailA); await iphone.getByLabel('パスワード', { exact: true }).fill(password); await iphone.getByRole('button', { name: 'ログイン', exact: true }).click();
  await passDeviceCheck(iphone);
  // ホーム画面に追加するまで iPhone では通知を使えない。押せない「通知をオンにする」を見せず、追加の手順を出す。
  const setup = iphone.getByRole('dialog', { name: 'Rinowaの初期設定' }); await setup.waitFor(); await setup.getByText(/共有メニュー/).waitFor();
  assert.equal(await setup.getByRole('button', { name: '通知をオンにする' }).count(), 0); await setup.getByRole('button', { name: '通知なしでブラウザを使う' }).waitFor();
  await iphone.screenshot({ path: `${output}/iphone-notification-guide.png` }); assert.equal(await iphone.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  console.log('PASS: iPhone browser guide requires Home Screen before notification permission; mobile layout fits. OS permission/delivery are not hardware tested.');
  assert.deepEqual(errors, []);
} finally { await browser.close(); }
