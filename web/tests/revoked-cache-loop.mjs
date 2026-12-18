import { browserExecutable } from './browser.mjs';
import { verifyRegistration } from './registration-helper.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

// 取り消されたあとに確認し直した端末が、再読み込みを繰り返さないこと。
// ブラウザに残っている古い「取り消し済み」の保存分を、いまの状態と取り違えると、
// 確認し直したあとも再読み込み → 保存分を見て再読み込み…が止まらなくなる。
// ローカルのエミュレータ専用。
const base = process.env.TEST_URL || 'http://127.0.0.1:5173/app/';
if (!new URL(base).hostname.match(/^(127\.0\.0\.1|localhost)$/)) throw new Error('This test creates accounts and must only use local emulators.');
const browser = await chromium.launch({ executablePath: browserExecutable(), headless: true });
const email = `revoked-${Date.now()}@example.test`, password = 'LocalTest123!';
const store = 'http://127.0.0.1:8080/v1/projects/echo-cfe37/databases/(default)/documents';
const admin = { Authorization: 'Bearer owner', 'Content-Type': 'application/json' };
try {
  const page = await (await browser.newContext()).newPage();
  let loads = 0;
  page.on('framenavigated', frame => { if (frame === page.mainFrame()) loads++; });
  await page.goto(base);
  await page.getByText('新しくアカウントを作る').click();
  await page.getByLabel('メールアドレス').fill(email);
  await page.getByLabel('パスワード', { exact: true }).fill(password);
  await page.getByLabel('パスワード（確認）').fill(password);
  await page.getByRole('button', { name: '確認メールを送って登録する', exact: true }).click();
  await verifyRegistration(page, email, base);
  const owner = await page.evaluate(async () => (await import('/app/src/firebase.ts')).auth.currentUser.uid);
  const listed = await (await fetch(`${store}/users/${owner}/trustedDevices`, { headers: admin })).json();
  const device = listed.documents[0].name.split('/').pop();
  const setRevoked = value => fetch(`${store}/users/${owner}/trustedDevices/${device}?updateMask.fieldPaths=revoked`, { method: 'PATCH', headers: admin, body: JSON.stringify({ fields: { revoked: { booleanValue: value } } }) }).then(r => { if (!r.ok) throw Error('patch failed'); });

  // 別の端末から取り消された。開いている端末は再読み込みして、メールの確認に戻る。
  await setRevoked(true);
  await page.getByRole('heading', { name: '新しい端末の確認' }).waitFor({ timeout: 30000 });
  // 確認し直した（サーバーの記録は、取り消しが外れた）。この間、画面は記録を見ていないので、ブラウザには古い「取り消し済み」が残る。
  await setRevoked(false);
  const before = loads;
  await page.reload();
  await page.getByText('メッセージ', { exact: true }).waitFor({ timeout: 30000 });
  // 入れたあと、しばらく待っても再読み込みが続かない。
  await page.waitForTimeout(6000);
  const extra = loads - before;
  assert.ok(extra <= 2, `確認し直したあとに ${extra} 回も再読み込みされた`);
  assert.equal(await page.getByText('メッセージ', { exact: true }).count(), 1, 'アプリに入ったまま');
  console.log(`PASS re-verified device is not reloaded by a stale cached revocation (extra loads: ${extra}).`);
} finally {
  await browser.close();
}
