// 会話の検索：4つの切り替え、メッセージの一覧、該当の行へ飛んでマーカーが付くこと。
import { browserExecutable } from './browser.mjs';
import { verifyRegistration } from './registration-helper.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const base = process.env.TEST_URL || 'http://127.0.0.1:5173/app/';
if (!new URL(base).hostname.match(/^(127\.0\.0\.1|localhost)$/)) {
  throw new Error('This test creates accounts and must only use local emulators.');
}
const browser = await chromium.launch({ executablePath: browserExecutable(), headless: true });
try {
  const contexts = await Promise.all([browser.newContext(), browser.newContext()]);
  const [a, b] = await Promise.all(contexts.map(context => context.newPage()));
  async function register(page, label) {
    await page.goto(base);
    await page.getByText('新しくアカウントを作る').click();
    const email = `rinowa-find-${label}-${Date.now()}@example.test`;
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
  for (const text of ['ラーメン食べたい', 'あとで電話する', '明日もらーめんでいい']) {
    await composer.fill(text);
    await a.getByRole('button', { name: '送信', exact: true }).click();
    await a.locator('.messages').getByText(text, { exact: true }).waitFor({ timeout: 30000 });
  }

  // 画面には送信直後に出る。検索はサーバーにある分を読むので、書き終わるのを待つ。
  await a.waitForFunction(() => !document.querySelector('.messages .delivery-state'), null, { timeout: 30000 });
  assert.equal(await a.locator('.search-panel').count(), 0, 'the search field is not shown until asked for');
  await a.getByRole('button', { name: '検索', exact: true }).click();
  const input = a.getByLabel('検索する語');
  await input.fill('らーめん');
  assert.equal(await a.getByRole('tab', { name: 'すべて' }).getAttribute('aria-selected'), 'true');
  const group = a.locator('.search-result').filter({ hasText: '2件のメッセージ' });
  await group.waitFor({ timeout: 30000 });
  console.log('PASS: message search folds kana and groups hits by conversation.');

  await a.getByRole('tab', { name: 'トーク' }).click();
  await a.locator('.search-note').filter({ hasText: '見つかりませんでした' }).waitFor();
  await a.getByRole('tab', { name: '友だち' }).click();
  await input.fill('rinowa-find-b');
  await a.locator('.search-result').first().waitFor();
  console.log('PASS: talk and friend tabs search names, not message bodies.');

  await a.getByRole('tab', { name: 'メッセージ' }).click();
  await input.fill('らーめん');
  await group.click();
  const hits = a.locator('.search-result.hit');
  assert.equal(await hits.count(), 2);
  assert.ok((await hits.first().innerText()).includes('明日も'), 'newest first');
  assert.equal(await hits.locator('time').count(), 2);
  assert.equal(await hits.locator('mark.search-mark').count(), 2);
  await hits.filter({ hasText: '食べたい' }).click();
  const marked = a.locator('.messages mark.search-mark');
  await marked.waitFor({ timeout: 30000 });
  assert.equal(await marked.count(), 1);
  assert.equal(await marked.innerText(), 'ラーメン');
  console.log('PASS: a hit opens the conversation at that message with only that word marked.');

  // 送信を取り消した文は、検索にも残さない。
  a.once('dialog', dialog => dialog.accept());
  await a.locator('.messages').getByText('食べたい').click();
  await a.getByRole('button', { name: '送信を取り消す', exact: true }).click();
  await a.locator('.messages').getByText('食べたい').waitFor({ state: 'detached', timeout: 30000 });
  await a.getByRole('button', { name: '検索を閉じる', exact: true }).click();
  if (await a.locator('.search-panel').count()) await a.getByRole('button', { name: '検索を閉じる', exact: true }).click();
  await a.getByRole('button', { name: '検索', exact: true }).click();
  await a.getByLabel('検索する語').fill('食べたい');
  await a.locator('.search-note').filter({ hasText: '見つかりませんでした' }).waitFor({ timeout: 30000 });
  console.log('PASS: a retracted message disappears from search.');
} finally { await browser.close(); }
