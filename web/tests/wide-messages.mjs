import { browserExecutable } from './browser.mjs';
import { verifyRegistration } from './registration-helper.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

// 広い画面でも、トークの吹き出しが中央の細い列に寄らず、背景いっぱいを使うこと。
// ローカルのエミュレータ専用。
const base = process.env.TEST_URL || 'http://127.0.0.1:5173/app/';
if (!new URL(base).hostname.match(/^(127\.0\.0\.1|localhost)$/)) throw new Error('This test creates accounts and must only use local emulators.');
const browser = await chromium.launch({ executablePath: browserExecutable(), headless: true });
const email = `wide-${Date.now()}@example.test`, password = 'LocalTest123!', stamp = Date.now();
try {
  const page = await (await browser.newContext({ viewport: { width: 1600, height: 900 } })).newPage();
  await page.goto(base);
  await page.getByText('新しくアカウントを作る').click();
  await page.getByLabel('メールアドレス').fill(email);
  await page.getByLabel('パスワード', { exact: true }).fill(password);
  await page.getByLabel('パスワード（確認）').fill(password);
  await page.getByRole('button', { name: '確認メールを送って登録する', exact: true }).click();
  await verifyRegistration(page, email, base);
  const owner = await page.evaluate(async () => (await import('/app/src/firebase.ts')).auth.currentUser.uid);

  const put = (id, fields) => fetch(`http://127.0.0.1:8080/v1/projects/echo-cfe37/databases/(default)/documents/conversations/${id}`, { method: 'PATCH', headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' }, body: JSON.stringify({ fields }) }).then(r => { if (!r.ok) throw Error('seed failed'); });
  const str = value => ({ stringValue: value }), list = values => ({ arrayValue: { values: values.map(str) } });
  await put(`wide-${stamp}`, { type: str('direct'), title: str(''), memberIds: list([owner]), acceptedBy: list([owner]), lastMessageAt: { timestampValue: new Date().toISOString() }, lastMessage: { nullValue: null } });
  await page.waitForFunction(() => document.querySelectorAll('.chat-preview').length >= 1, null, { timeout: 30000 });
  await page.locator('.chat-preview').first().click();
  const area = await page.locator('.messages').evaluate(el => { const style = getComputedStyle(el), box = el.getBoundingClientRect(); return { left: parseFloat(style.paddingLeft), right: parseFloat(style.paddingRight), width: box.width }; });
  console.log('messages', JSON.stringify(area));
  assert.ok(area.width > 1000, '広い画面で試している');
  assert.ok(area.left <= 30 && area.right <= 30, `広い画面で左右の余白が ${area.left}/${area.right}px も空いている（中央の列に寄っている）`);
  console.log('PASS messages use the full width of a wide pane.');
} finally {
  await browser.close();
}
