// まだ1通もない会話を、開き直しても「読み込んでいます」のままにしないこと。
import { browserExecutable } from './browser.mjs';
import { list, put, register, str } from './accounts.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ executablePath: browserExecutable(), headless: true });
const timer = setTimeout(() => { console.error('empty thread timeout'); void browser.close(); }, 110000);
try {
  const { page, uid } = await register(browser, 'empty-thread');
  const id = `empty-${Date.now()}`;
  await put(`conversations/${id}`, { type: str('group'), title: str('からっぽ'), memberIds: list([uid, 'someone']), acceptedBy: list([uid]), createdAt: { timestampValue: new Date().toISOString() }, lastMessageAt: { timestampValue: new Date().toISOString() }, lastMessage: { nullValue: null } });
  for (let round = 0; round < 4; round++) {
    await page.locator('.chat-item').first().click({ timeout: 20000 });
    await page.getByText('会話のはじまりです').waitFor({ timeout: 8000 })
      .catch(() => assert.fail(`${round + 1}回目に開いたとき、読み込み中のまま: ${''}`));
    await page.waitForTimeout(800);
    await page.reload();
  }
  console.log('PASS an empty conversation settles every time it is opened.');
} finally { clearTimeout(timer); await browser.close(); }
