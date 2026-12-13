import { browserExecutable } from './browser.mjs';
import { verifyRegistration, dismissSetup } from './registration-helper.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
const base = 'http://127.0.0.1:5173/rinowa/app/';
const browser = await chromium.launch({ executablePath: browserExecutable(), headless: true });
const password = 'LocalTest123!', email = `destination-${Date.now()}@example.test`;
const errors = [];
const ownerDrive = { emailAddress: 'synthetic-backup@example.test', permissionId: 'synthetic-drive-id' };
let driveUser = ownerDrive;
let uploads = 0;
const fakeIdentity = `window.google={accounts:{oauth2:{initTokenClient(options){window.oauthOptions={hint:options.hint,scope:options.scope};return {requestAccessToken(request){window.oauthRequest=request;queueMicrotask(()=>options.callback({access_token:'synthetic-local-token'}));}};}}}};`;
async function create(address, register) {
  const context = await browser.newContext(), page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.route('https://accounts.google.com/gsi/client', route => route.fulfill({ contentType: 'application/javascript', body: fakeIdentity }));
  await page.route('https://www.googleapis.com/drive/v3/**', route => route.fulfill({ json: route.request().url().includes('/about?') ? { user: driveUser } : { files: [] } }));
  await page.route('https://www.googleapis.com/upload/drive/v3/**', async route => { uploads++; assert.equal(route.request().postDataBuffer().includes(Buffer.from('BackupTest123!')), false); await route.fulfill({ json: { id: 'synthetic-backup' } }); });
  await page.goto(base);
  if (register) await page.getByText('新しくアカウントを作る').click();
  await page.getByLabel('メールアドレス').fill(address); await page.getByLabel('パスワード', { exact: true }).fill(password);
  if (register) await page.getByLabel('パスワード（確認）').fill(password);
  await page.getByRole('button', { name: register ? '確認メールを送って登録する' : 'ログイン', exact: true }).click();
  if (register) await verifyRegistration(page, address, base);
  await page.getByText('メッセージ', { exact: true }).waitFor({ timeout: 30000 });
  await dismissSetup(page);
  return page;
}
async function backup(page) {
  await page.getByRole('button', { name: 'アカウント', exact: true }).click();
  await page.getByRole('button', { name: 'バックアップ', exact: false }).click();
}
try {
  const first = await create(email, true); await backup(first);
  const owner = await first.evaluate(async () => (await import('/rinowa/app/src/firebase.ts')).auth.currentUser.uid);
  await first.getByRole('button', { name: 'Googleドライブに接続', exact: true }).click();
  await first.getByText('このブラウザでも使用できます', { exact: true }).waitFor();
  await first.getByLabel('バックアップパスワード', { exact: true }).fill('BackupTest123!');
  await first.getByLabel('バックアップパスワード（確認・作成時のみ）', { exact: true }).fill('BackupTest123!');
  await first.getByRole('button', { name: '自動バックアップを設定', exact: true }).click();
  try { await first.getByText('自動バックアップ: 有効', { exact: true }).waitFor({ timeout: 5000 }); }
  catch (error) { console.log('Synthetic setup state:', await first.locator('.backup-auto').innerText(), 'alerts:', await first.getByRole('alert').allTextContents()); throw error; }
  await first.waitForFunction(() => [...document.querySelectorAll('.backup-auto p')].some(p => p.textContent.startsWith('最終保存:')));
  assert.equal(uploads, 1);
  const throttled = await first.evaluate(async () => {
    const { auth } = await import('/rinowa/app/src/firebase.ts'), { WebCrypto } = await import('/rinowa/app/src/crypto.ts'), { automaticBackup } = await import('/rinowa/app/src/automaticBackup.ts');
    const engine = await WebCrypto.open(auth.currentUser.uid); await automaticBackup(auth.currentUser.uid, [], engine, 'synthetic-local-token'); engine.close(); return true;
  });
  assert.equal(throttled, true); assert.equal(uploads, 1);
  console.log('PASS: automatic encrypted Drive upload after setup and interval throttle; no recovery password in the upload. Google API is mocked.');
  assert.equal(await first.evaluate(async () => (await import('/rinowa/app/src/firebase.ts')).auth.currentUser.uid), owner, 'Drive connection never changes the password-based Rinowa identity');
  const fields = await first.evaluate(async owner => {
    const { db } = await import('/rinowa/app/src/firebase.ts');
    const { getDoc, doc } = await import((await (await fetch('/rinowa/app/src/firebase.ts')).text()).match(/from\s+"([^"]*firebase_firestore[^"]*)"/)[1]);
    return Object.keys((await getDoc(doc(db, 'users', owner, 'settings', 'backup'))).data()).sort();
  }, owner);
  assert.deepEqual(fields, ['accountId', 'email', 'provider', 'updatedAt'], 'No token or backup phrase is stored with the account');
  const second = await create(email, false); await backup(second);
  await second.getByText(ownerDrive.emailAddress, { exact: true }).waitFor();
  await second.getByRole('button', { name: '保存先のGoogleドライブを使用する', exact: true }).click();
  await second.getByText('このブラウザでも使用できます', { exact: true }).waitFor();
  assert.equal(await second.evaluate(() => window.oauthOptions.hint), ownerDrive.emailAddress);
  assert.equal(await second.evaluate(() => window.oauthRequest.prompt), '');
  await second.reload(); await backup(second);
  await second.getByText(ownerDrive.emailAddress, { exact: true }).waitFor();
  driveUser = { emailAddress: 'different-backup@example.test', permissionId: 'different-drive-id' };
  await second.getByRole('button', { name: '保存先のGoogleドライブを使用する', exact: true }).click();
  await second.getByRole('alert').filter({ hasText: '異なるGoogleアカウント' }).waitFor();
  assert.equal(await second.getByText('このブラウザでも使用できます', { exact: true }).count(), 0);
  await first.getByText(ownerDrive.emailAddress, { exact: true }).waitFor();
  console.log('PASS: destination syncs to a fresh browser; permission uses the saved account hint; mismatched accounts are rejected; Rinowa identity stays unchanged.');
  const outsider = await create(`outsider-${Date.now()}@example.test`, true);
  const denied = await outsider.evaluate(async owner => {
    const { db } = await import('/rinowa/app/src/firebase.ts');
    const { getDoc, doc } = await import((await (await fetch('/rinowa/app/src/firebase.ts')).text()).match(/from\s+"([^"]*firebase_firestore[^"]*)"/)[1]);
    try { await getDoc(doc(db, 'users', owner, 'settings', 'backup')); return false; } catch (error) { return error.code === 'permission-denied'; }
  }, owner);
  assert.equal(denied, true, 'Other Rinowa users cannot read the backup destination');
  assert.deepEqual(errors, []);
  console.log('PASS: backup destination is private account metadata; no OAuth token or backup phrase is shared. Google consent/API responses are mocked.');
} finally { await browser.close(); }
