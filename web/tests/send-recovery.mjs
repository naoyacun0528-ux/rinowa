// 通信が切れても、画面を閉じても、書いたものが順番どおり1回だけ届くこと。
import { browserExecutable } from './browser.mjs';
import { list, put, register, str } from './accounts.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ executablePath: browserExecutable(), headless: true });
const timer = setTimeout(() => { console.error('send recovery timeout'); void browser.close(); }, 200000);
try {
  const [a, b] = await Promise.all([register(browser, 'recover-a'), register(browser, 'recover-b')]);
  const id = `recover-${Date.now()}`, now = { timestampValue: new Date().toISOString() };
  await put(`conversations/${id}`, { type: str('direct'), title: { nullValue: null }, memberIds: list([a.uid, b.uid]), acceptedBy: list([a.uid, b.uid]), createdAt: now, lastMessageAt: now, lastMessage: { nullValue: null } });
  for (const { page } of [a, b]) await page.locator('.chat-item').first().click({ timeout: 20000 });
  const write = async text => { await a.page.getByLabel('メッセージ', { exact: true }).fill(text); await a.page.getByRole('button', { name: '送信', exact: true }).click(); };
  const received = () => b.page.locator('.bubble').allInnerTexts().then(rows => rows.map(row => row.trim()));
  await write('はじめ'); await b.page.getByText('はじめ', { exact: true }).last().waitFor({ timeout: 30000 });

  await a.context.setOffline(true);
  for (const text of ['圏外1', '圏外2', '圏外3']) await write(text);
  await a.page.waitForTimeout(2500);
  assert.equal(await a.page.getByText('未送信 · 再送').count(), 0, '圏外のあいだは、失敗ではなく送信中');
  await a.context.setOffline(false);
  await b.page.getByText('圏外3', { exact: true }).last().waitFor({ timeout: 45000 });
  assert.deepEqual(await received(), ['はじめ', '圏外1', '圏外2', '圏外3']);
  console.log('PASS messages written offline arrive by themselves, in order.');

  // 書き込みだけを止めて閉じる。開き直すと続きから届く。
  await a.context.route('**/documents:commit', route => route.abort());
  await write('閉じる前');
  await a.page.waitForTimeout(1500);
  await a.page.reload();
  await a.context.unroute('**/documents:commit');
  await b.page.getByText('閉じる前', { exact: true }).last().waitFor({ timeout: 45000 });
  await a.page.waitForTimeout(1500);
  assert.equal((await received()).filter(text => text === '閉じる前').length, 1);
  console.log('PASS a message interrupted by closing the page is finished on return, once.');
} finally { clearTimeout(timer); await browser.close(); }
