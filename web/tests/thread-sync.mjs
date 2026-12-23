// 鍵がまだ届いていないメッセージを、読み込み中の吹き出しではなく同期の表示にすることを確かめる。
import { browserExecutable } from './browser.mjs';
import { verifyRegistration } from './registration-helper.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const base = process.env.TEST_URL || 'http://127.0.0.1:5173/app/';
if (!new URL(base).hostname.match(/^(127\.0\.0\.1|localhost)$/)) {
  throw new Error('This test creates accounts and must only use local emulators.');
}
const store = 'http://127.0.0.1:8080/v1/projects/echo-cfe37/databases/(default)/documents';
const admin = { Authorization: 'Bearer owner', 'Content-Type': 'application/json' };
const browser = await chromium.launch({ executablePath: browserExecutable(), headless: true });
try {
  const contexts = await Promise.all([browser.newContext(), browser.newContext()]);
  const [a, b] = await Promise.all(contexts.map(context => context.newPage()));
  async function register(page, label) {
    await page.goto(base);
    await page.getByText('新しくアカウントを作る').click();
    const email = `rinowa-sync-${label}-${Date.now()}@example.test`;
    await page.getByLabel('メールアドレス').fill(email);
    await page.getByLabel('パスワード', { exact: true }).fill('LocalTest123!');
    await page.getByLabel('パスワード（確認）').fill('LocalTest123!');
    await page.getByRole('button', { name: '確認メールを送って登録する', exact: true }).click();
    await verifyRegistration(page, email, base);
    await page.getByText('メッセージ', { exact: true }).waitFor({ timeout: 30000 });
  }
  await register(a, 'a');
  await register(b, 'b');
  await b.getByRole('button', { name: 'アカウント', exact: true }).click();
  await b.waitForFunction(() => /^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(document.querySelector('.info-card strong')?.textContent || ''));
  const invite = (await b.locator('.info-card strong').innerText()).replace('-', '');
  await a.getByRole('button', { name: '新しい会話', exact: true }).click();
  await a.getByPlaceholder('ABCD-EFGH').fill(invite);
  await a.getByRole('button', { name: '相手を探す', exact: true }).click();
  const composer = a.getByPlaceholder('メッセージ', { exact: true });
  await composer.waitFor({ timeout: 30000 });
  const first = `sync-first-${Date.now()}`;
  await composer.fill(first);
  await a.getByRole('button', { name: '送信', exact: true }).click();
  await a.getByText(first, { exact: true }).waitFor({ timeout: 30000 });
  await b.getByRole('button', { name: '戻る', exact: true }).click();
  await b.locator('.chat-item').first().click();
  await b.locator('.messages').getByText(first, { exact: true }).waitFor({ timeout: 30000 });
  assert.equal(await b.locator('.thread-sync').count(), 0);

  // いま送った1通を探して、鍵IDだけを存在しないものに替える。「鍵がまだ来ていない」と同じ状態になる。
  const get = async url => (await fetch(url, { headers: admin })).json();
  let target = null;
  const me = await a.evaluate(async () => (await import('/app/src/firebase.ts')).auth.currentUser.uid);
  // 前の試験が作った会話も並ぶので、最後のページまで見る。
  const rooms = [];
  let page = { nextPageToken: '' };
  do {
    page = await get(`${store}/conversations?pageSize=300&pageToken=${encodeURIComponent(page.nextPageToken)}`);
    rooms.push(...(page.documents || []));
  } while (page.nextPageToken);
  for (const room of rooms) {
    // 並べて動いているほかの試験の会話には触らない。
    if (!room.fields.memberIds?.arrayValue?.values?.some(value => value.stringValue === me)) continue;
    const id = room.name.split('/').pop();
    for (const row of (await get(`${store}/conversations/${id}/messages`)).documents || [])
      if (row.fields.kind?.stringValue === 'enc' && (!target || row.createTime > target.createTime)) target = row;
  }
  assert.ok(target, 'the encrypted message exists in the emulator');
  const original = target.fields.ciphertext.stringValue;
  const locked = JSON.stringify({ ...JSON.parse(original), session_id: 'A'.repeat(43) });
  const write = async ciphertext => {
    const response = await fetch(`http://127.0.0.1:8080/v1/${target.name}?updateMask.fieldPaths=ciphertext`, {
      method: 'PATCH', headers: admin, body: JSON.stringify({ fields: { ciphertext: { stringValue: ciphertext } } }),
    });
    assert.equal(response.status, 200);
  };
  await write(locked);
  // 「鍵の受け渡しが終わった」の5秒後には、表示が「読めない」に変わる。遅い機械ではそちらが先に出て
  // 同期中の表示を捕まえられないので、この試験では終わったことにしない。
  await contexts[1].addInitScript(() => {
    window.addEventListener('rinowa-history-synced', event => event.stopImmediatePropagation(), true);
  });
  await b.reload();
  await b.locator('.chat-item').first().click();
  const alone = b.locator('.thread-sync.alone');
  await alone.filter({ hasText: 'メッセージを同期しています' }).filter({ hasText: 'スマホから受け取っています' }).waitFor({ timeout: 30000 });
  assert.equal(await b.locator('.thread-sync-spinner').count(), 1);
  assert.equal(await b.locator('.messages .message-row').count(), 0);
  assert.equal(await b.getByText('読み込み中…').count(), 0);
  console.log('PASS: a thread with no readable message shows a spinner and what to do, not loading bubbles.');

  const second = `sync-second-${Date.now()}`;
  await composer.fill(second);
  await a.getByRole('button', { name: '送信', exact: true }).click();
  await b.locator('.messages').getByText(second, { exact: true }).waitFor({ timeout: 30000 });
  await b.locator('.thread-sync.bar').filter({ hasText: '1件のメッセージを同期中' }).waitFor({ timeout: 30000 });
  assert.equal(await b.locator('.messages .pending-message').count(), 0);
  console.log('PASS: readable messages stay visible with a slim sync bar for the rest.');

  await b.getByRole('button', { name: '読めないメッセージを消す', exact: true }).click({ timeout: 30000 });
  await b.getByRole('button', { name: 'やめる', exact: true }).click();
  assert.equal(await b.locator('.thread-sync').count(), 1);
  await b.getByRole('button', { name: '読めないメッセージを消す', exact: true }).click();
  await b.getByRole('button', { name: '消す', exact: true }).click();
  await b.locator('.thread-sync').waitFor({ state: 'detached', timeout: 10000 });
  assert.equal(await b.locator('.messages').getByText(second, { exact: true }).count(), 1);
  const kept = await get(`http://127.0.0.1:8080/v1/${target.name}`);
  assert.equal(kept.fields.ciphertext.stringValue, locked);
  console.log('PASS: unreadable messages can be cleared from view; readable ones and the server copy stay.');

  await b.reload();
  await b.locator('.chat-item').first().click();
  await b.locator('.messages').getByText(second, { exact: true }).waitFor({ timeout: 30000 });
  await b.waitForTimeout(3000);
  assert.equal(await b.locator('.thread-sync').count(), 0);
  console.log('PASS: cleared messages stay cleared after a reload.');

  await write(original);
  await b.locator('.messages').getByText(first, { exact: true }).waitFor({ timeout: 30000 });
  await b.locator('.thread-sync').waitFor({ state: 'detached', timeout: 30000 });
  console.log('PASS: the sync state goes away once the message can be decrypted.');
} finally { await browser.close(); }
