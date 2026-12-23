// 時間のかかる操作を押したら、押したボタンだけに処理中の印が出て、終われば消えること。
// 灰色になるだけだと、ただ押せなくなったように見える。
import { browserExecutable } from './browser.mjs';
import { base, engineDevice } from './accounts.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ executablePath: browserExecutable(), headless: true });
const timer = setTimeout(() => { console.error('busy-buttons timeout'); void browser.close(); }, 60000);
const shots = process.env.SHOTS;
try {
  const owner = await engineDevice(browser, 'busy-owner');
  const page = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  let release;
  const hold = pattern => page.route(pattern, async route => { await new Promise(resolve => { release = resolve; }); await route.continue().catch(() => {}); });
  const spinning = () => page.locator('button[aria-busy="true"]').evaluateAll(rows => rows.map(row => ({ text: row.textContent, opacity: getComputedStyle(row).opacity, spinner: !!row.querySelector('.button-spinner') })));

  await page.goto(base);
  await page.getByRole('button', { name: 'ログイン', exact: true }).waitFor();
  assert.deepEqual(await spinning(), []);
  await hold('**/accounts:signInWithPassword**');
  await page.getByLabel('メールアドレス').fill(owner.email);
  await page.getByLabel('パスワード', { exact: true }).fill('WrongPassword1!');
  await page.getByRole('button', { name: 'ログイン', exact: true }).click();
  await page.locator('button[aria-busy="true"]').waitFor();
  assert.deepEqual(await spinning(), [{ text: 'ログインしています…', opacity: '1', spinner: true }], '回るのは押したボタンだけで、色も落とさない');
  assert.equal(await page.getByRole('button', { name: 'Googleで続ける' }).isDisabled(), true, 'ほかのボタンは押せない');
  if (shots) await page.screenshot({ path: `${shots}/busy-login.png` });
  release();
  await page.getByRole('alert').waitFor();
  assert.deepEqual(await spinning(), [], '失敗したら印を消して、また押せる');
  await page.unroute('**/accounts:signInWithPassword**');
  console.log('PASS only the pressed button shows progress, and it stops when the request fails.');

  // 正しいパスワード。2台目なので、確認のコードを求められる。
  await page.getByLabel('パスワード', { exact: true }).fill('LocalTest123!');
  await page.getByRole('button', { name: 'ログイン', exact: true }).click();
  await page.getByRole('heading', { name: '端末の確認' }).waitFor({ timeout: 20000 });
  await page.getByRole('button', { name: '認証コードをメールで送る' }).click();
  await page.getByLabel('認証コード').fill('000000');
  await hold('**/trustedDevices/**');
  await page.getByRole('button', { name: '確認してログイン' }).click();
  await page.locator('button[aria-busy="true"]').waitFor();
  assert.deepEqual((await spinning()).map(row => row.text), ['確認しています…']);
  if (shots) await page.screenshot({ path: `${shots}/busy-code.png` });
  console.log('PASS checking the code shows progress on its own button.');
} finally { clearTimeout(timer); await browser.close(); }
