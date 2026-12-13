import { browserExecutable } from './browser.mjs';
import { verifyRegistration, dismissSetup } from './registration-helper.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

// 新しい端末でログインするときは、メールの認証コードを入力するまでアプリに入れない。
// 使っている端末（最初の端末）には何も出ない。ローカルのエミュレータ専用。

const base = process.env.TEST_URL || 'http://127.0.0.1:5173/rinowa/app/';
if (!new URL(base).hostname.match(/^(127\.0\.0\.1|localhost)$/)) {
  throw new Error('This test creates accounts and must only use local emulators.');
}
const browser = await chromium.launch({ executablePath: browserExecutable(), headless: true });
const timer = setTimeout(() => { console.error('Login gate test timeout'); void browser.close(); }, 240000);
const email = `gate-${Date.now()}@example.test`, password = 'LocalTest123!';
const gate = page => page.getByRole('heading', { name: '新しい端末の確認' });
try {
  // 最初の端末: 登録してそのまま入れる。確認ページは出ない。
  const first = await (await browser.newContext()).newPage();
  const seen = [];
  first.on('framenavigated', () => void gate(first).count().then(count => count && seen.push('gate')).catch(() => {}));
  await first.goto(base);
  await first.getByText('新しくアカウントを作る').click();
  await first.getByLabel('メールアドレス').fill(email);
  await first.getByLabel('パスワード', { exact: true }).fill(password);
  await first.getByLabel('パスワード（確認）').fill(password);
  await first.getByRole('button', { name: '確認メールを送って登録する', exact: true }).click();
  await verifyRegistration(first, email, base);
  assert.equal(await gate(first).count(), 0, 'the first device is not asked for a code');
  await first.reload();
  await first.getByText('メッセージ', { exact: true }).waitFor({ timeout: 30000 });
  assert.equal(await gate(first).count(), 0, 'a device already in use is not asked again');
  console.log('PASS 最初の端末と、すでに使っている端末には確認が出ない');

  // 2台目: ログインしても、コードを入力するまでアプリに入れない。
  const second = await (await browser.newContext()).newPage();
  await second.goto(base);
  await second.getByLabel('メールアドレス').fill(email);
  await second.getByLabel('パスワード', { exact: true }).fill(password);
  await second.getByRole('button', { name: 'ログイン', exact: true }).click();
  await gate(second).waitFor({ timeout: 30000 });
  assert.equal(await second.locator('.sidebar').count(), 0, 'the app is not shown before the code');
  await second.getByRole('button', { name: '認証コードをメールで送る' }).click();
  await second.getByLabel('認証コード').fill('111111');
  await second.getByRole('button', { name: '確認してログイン' }).click();
  await second.getByRole('alert').filter({ hasText: 'コードが違います' }).waitFor();
  assert.equal(await second.locator('.sidebar').count(), 0, 'a wrong code does not let the device in');
  await second.getByLabel('認証コード').fill('000000');
  await second.getByRole('button', { name: '確認してログイン' }).click();
  await second.waitForFunction(() => document.querySelector('[aria-label="Rinowaの初期設定"]') || document.querySelector('.sidebar'), { timeout: 30000 });
  await dismissSetup(second);
  await second.getByText('メッセージ', { exact: true }).waitFor({ timeout: 30000 });
  console.log('PASS 2台目はコードを入力してからログインできる');

  // 確認が済んだ端末は、次からは聞かれない。
  await second.reload();
  await second.getByText('メッセージ', { exact: true }).waitFor({ timeout: 30000 });
  assert.equal(await gate(second).count(), 0, 'a verified device is not asked again');
  assert.deepEqual(seen, [], 'the first device never saw the gate');
  console.log('PASS 確認済みの端末は再起動しても聞かれない');
} finally { clearTimeout(timer); await browser.close(); }
