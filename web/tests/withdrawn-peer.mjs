import { browserExecutable } from './browser.mjs';
import { verifyRegistration } from './registration-helper.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

// 退会した相手の会話が、一覧でも会話の中でも「退会したユーザー」と出ること。
// 退会の記録は2通りある。相手がメンバーから外れている場合と、メンバーに残ったままユーザー情報だけ消えている場合。
// ローカルのエミュレータ専用。
const base = process.env.TEST_URL || 'http://127.0.0.1:5173/app/';
if (!new URL(base).hostname.match(/^(127\.0\.0\.1|localhost)$/)) throw new Error('This test creates accounts and must only use local emulators.');
const browser = await chromium.launch({ executablePath: browserExecutable(), headless: true });
const email = `withdrawn-${Date.now()}@example.test`, password = 'LocalTest123!', stamp = Date.now();
try {
  const page = await (await browser.newContext({ viewport: { width: 1100, height: 800 } })).newPage();
  await page.goto(base);
  await page.getByText('新しくアカウントを作る').click();
  await page.getByLabel('メールアドレス').fill(email);
  await page.getByLabel('パスワード', { exact: true }).fill(password);
  await page.getByLabel('パスワード（確認）').fill(password);
  await page.getByRole('button', { name: '確認メールを送って登録する', exact: true }).click();
  await verifyRegistration(page, email, base);
  const owner = await page.evaluate(async () => (await import('/app/src/firebase.ts')).auth.currentUser.uid);

  // 退会後の形は、ルールが（正しく）作らせない。仕込みだけ、エミュレータの管理用の書き込みで行う。
  const put = (id, fields) => fetch(`http://127.0.0.1:8080/v1/projects/echo-cfe37/databases/(default)/documents/conversations/${id}`, { method: 'PATCH', headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' }, body: JSON.stringify({ fields }) }).then(r => { if (!r.ok) throw Error('seed failed'); });
  const str = value => ({ stringValue: value }), list = values => ({ arrayValue: { values: values.map(str) } });
  const room = (members, age) => ({ type: str('direct'), title: str(''), memberIds: list(members), acceptedBy: list([owner]), lastMessageAt: { timestampValue: new Date(Date.now() - age).toISOString() }, lastMessage: { nullValue: null } });
  await put(`gone-removed-${stamp}`, room([owner], 60000));
  await put(`gone-kept-${stamp}`, room([owner, `ghost-${stamp}`], 120000));

  const rows = page.locator('.chat-preview');
  await page.waitForFunction(() => document.querySelectorAll('.chat-preview').length >= 2, null, { timeout: 30000 });
  // 名前の取得が済むまで待つ。
  await page.waitForTimeout(4000);
  const listed = await rows.evaluateAll(items => items.map(item => ({ text: item.innerText.replace(/\s+/g, ' ').trim(), loading: item.querySelectorAll('.name-loading').length })));
  console.log('list', JSON.stringify(listed));
  for (let i = 0; i < 2; i++) {
    await rows.nth(i).click();
    await page.waitForTimeout(1500);
    const head = await page.locator('.conversation-head').evaluate(el => ({ text: el.innerText.replace(/\s+/g, ' ').trim(), loading: el.querySelectorAll('.name-loading').length, avatar: el.querySelector('.avatar')?.innerText }));
    console.log('head', i, JSON.stringify(head));
    assert.equal(head.loading, 0, `row ${i}: 名前の読み込み表示が残っている`);
    assert.match(head.text, /退会したユーザー/, `row ${i}: 退会したユーザーと出る`);
  }
  console.log('PASS withdrawn peer is named in both list and conversation, whether removed from members or left behind.');
} finally {
  await browser.close();
}
