import { testOutput } from './testFiles.mjs';
import { browserExecutable } from './browser.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { mkdir, readFile } from 'node:fs/promises';

const base = process.env.TEST_URL || 'http://127.0.0.1:5173/rinowa/app/';
if (!/^(localhost|127\.0\.0\.1)$/.test(new URL(base).hostname)) throw new Error('Local emulators required');
const output = testOutput(import.meta.url);
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ executablePath: browserExecutable(), headless: true });
const errors = [];
const password = 'LocalTestPassword123!', secret = 'local-history-backup-passphrase';
const email = `history-a-${Date.now()}@example.test`;
async function pageIn(options = {}) {
  const context = await browser.newContext(options), page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  return page;
}
async function login(page, address, register = false) {
  await page.goto(base);
  if (register) await page.getByText('新しくアカウントを作る').click();
  await page.getByLabel('メールアドレス').fill(address);
  await page.getByLabel('パスワード').fill(password);
  await page.getByRole('button', { name: register ? 'アカウントを作成' : 'ログイン', exact: true }).click();
  await page.getByText('メッセージ', { exact: true }).waitFor({ timeout: 30000 });
}
async function send(page, body) {
  await page.getByPlaceholder('メッセージを入力').fill(body);
  await page.getByRole('button', { name: '送信', exact: true }).click();
}
try {
  const mobile = await pageIn({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  for (const scheme of ['light', 'dark']) {
    await mobile.emulateMedia({ colorScheme: scheme }); await mobile.goto(base);
    await mobile.getByRole('button', { name: 'ログイン', exact: true }).waitFor();
    assert.equal(await mobile.locator('svg.brand-glyph path').last().evaluate(path => getComputedStyle(path).stroke), 'rgb(242, 118, 47)');
    assert.equal(await mobile.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await mobile.screenshot({ path: `${output}/login-${scheme}.png`, animations: 'disabled' });
  }
  await mobile.context().close();
  console.log('PASS: mobile Chrome login mark stays orange in light and dark modes.');
  const a = await pageIn(), b = await pageIn();
  await login(a, email, true); await login(b, `history-b-${Date.now()}@example.test`, true);
  await b.getByRole('button', { name: 'アカウント', exact: true }).click();
  await b.waitForFunction(() => /^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(document.querySelector('.info-card strong')?.textContent || ''));
  const invite = (await b.locator('.info-card strong').innerText()).replace('-', '');
  await a.getByRole('button', { name: '新しい会話', exact: true }).click();
  await a.getByPlaceholder('ABCD-EFGH').fill(invite);
  await a.getByRole('button', { name: '相手を探す', exact: true }).click();
  await a.getByPlaceholder('メッセージを入力').waitFor({ timeout: 30000 });
  await send(a, 'synthetic-before-new-browser');
  await b.getByRole('button', { name: '戻る', exact: true }).click();
  await b.locator('.chat-item').first().click();
  await b.getByText('synthetic-before-new-browser', { exact: true }).waitFor({ timeout: 30000 });
  await b.getByRole('button', { name: '承諾', exact: true }).click();
  await a.locator('.message-row').last().locator('.message-time').waitFor({ timeout: 30000 });
  await a.getByRole('button', { name: 'アカウント', exact: true }).click();
  await a.getByRole('button', { name: 'バックアップ', exact: false }).click();
  await a.getByLabel('合言葉').fill(secret);
  const download = a.waitForEvent('download');
  await a.getByRole('button', { name: 'バックアップを保存', exact: true }).click();
  const backup = await readFile(await (await download).path());
  assert.equal(backup.includes(Buffer.from('synthetic-before-new-browser')), false);
  const ids = await a.evaluate(async () => {
    const { auth, db } = await import('/rinowa/app/src/firebase.ts');
    const { getDocs, query, where, collection, deleteDoc, doc } = await import((await (await fetch('/rinowa/app/src/firebase.ts')).text()).match(/from\s+"([^"]*firebase_firestore[^"]*)"/)[1]);
    const chats = await getDocs(query(collection(db, 'conversations'), where('memberIds', 'array-contains', auth.currentUser.uid)));
    const conversation = chats.docs[0].id, owner = auth.currentUser.uid;
    await deleteDoc(doc(db, 'conversations', conversation, 'reads', owner));
    return { conversation, owner };
  });
  await a.context().close();
  const c = await pageIn({ viewport: { width: 1920, height: 1080 } });
  await login(c, email); await c.locator('.chat-item').first().click();
  await c.getByRole('region', { name: '履歴の引き継ぎ' }).waitFor({ timeout: 30000 });
  assert.equal(await c.getByText('synthetic-before-new-browser', { exact: true }).count(), 0);
  assert.equal(await c.evaluate(async ({ conversation, owner }) => {
    const { db } = await import('/rinowa/app/src/firebase.ts');
    const { getDoc, doc } = await import((await (await fetch('/rinowa/app/src/firebase.ts')).text()).match(/from\s+"([^"]*firebase_firestore[^"]*)"/)[1]);
    return (await getDoc(doc(db, 'conversations', conversation, 'reads', owner))).exists();
  }, ids), false, 'Unreadable history never advances read receipts');
  for (const width of [1920, 2560]) {
    await c.setViewportSize({ width, height: 1080 });
    assert.deepEqual(await c.locator('.app-shell').evaluate(shell => ({ left: shell.getBoundingClientRect().left, width: shell.getBoundingClientRect().width })), { left: 0, width });
    assert.equal(await c.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  }
  await c.screenshot({ path: `${output}/desktop-history.png`, animations: 'disabled' });
  console.log('PASS: a new browser identifies pre-login missing keys, no false read receipt, no desktop side margins.');
  await send(b, 'synthetic-after-new-browser');
  await c.getByText('synthetic-after-new-browser', { exact: true }).waitFor({ timeout: 30000 });
  await c.getByRole('button', { name: '履歴を引き継ぐ', exact: true }).click();
  await c.getByRole('heading', { name: 'Android版から履歴を引き継ぐ' }).waitFor();
  await c.getByLabel('合言葉').fill('wrong-passphrase');
  await c.locator('input[type=file]').setInputFiles({ name: 'history.backup', mimeType: 'application/octet-stream', buffer: backup });
  await c.getByRole('alert').waitFor({ timeout: 30000 });
  await c.locator('input[type=file]').setInputFiles([]);
  await c.getByLabel('合言葉').fill(secret);
  await c.locator('input[type=file]').setInputFiles({ name: 'history.backup', mimeType: 'application/octet-stream', buffer: backup });
  await c.getByText('synthetic-before-new-browser', { exact: true }).waitFor({ timeout: 30000 });
  assert.equal(await c.getByRole('region', { name: '履歴の引き継ぎ' }).count(), 0);
  await c.reload(); await c.locator('.chat-item').first().click();
  await c.getByText('synthetic-before-new-browser', { exact: true }).waitFor({ timeout: 30000 });
  console.log('PASS: new messages decrypt; wrong backup phrase is rejected; history import survives reload.');
  // 通信より前の暗号化を遅らせ、報告された「何も起きない時間」を再現する。
  await c.evaluate(async () => {
    const { WebCrypto } = await import('/rinowa/app/src/crypto.ts');
    const original = WebCrypto.prototype.encrypt;
    WebCrypto.prototype.encrypt = async function(...args) { await new Promise(resolve => setTimeout(resolve, 3000)); return original.apply(this, args); };
  });
  const start = Date.now(); await send(c, 'synthetic-delayed-send');
  const pending = c.locator('.message-row').filter({ hasText: 'synthetic-delayed-send' });
  await pending.waitFor({ timeout: 800 });
  assert.ok(Date.now() - start < 1200, 'Bubble appears before encryption delay');
  assert.equal(await pending.locator('.message-time').count(), 0);
  await pending.getByRole('status').waitFor();
  assert.equal(await c.getByPlaceholder('メッセージを入力').inputValue(), '');
  await send(c, 'synthetic-next-send');
  await c.getByText('synthetic-next-send', { exact: true }).waitFor({ timeout: 800 });
  await pending.locator('.message-time').waitFor({ timeout: 30000 });
  await b.getByText('synthetic-delayed-send', { exact: true }).waitFor({ timeout: 30000 });
  await b.getByText('synthetic-next-send', { exact: true }).waitFor({ timeout: 30000 });
  assert.equal(await c.getByText('synthetic-delayed-send', { exact: true }).count(), 1);
  console.log('PASS: immediate bubble and cleared composer during a 3-second delay; timestamp after acknowledgement; consecutive sends.');
  await c.evaluate(async () => {
    const { WebCrypto } = await import('/rinowa/app/src/crypto.ts');
    WebCrypto.prototype.encrypt = async () => { throw new Error('Synthetic offline test'); };
  });
  await send(c, 'synthetic-failed-send');
  const failed = c.locator('.message-row').filter({ hasText: 'synthetic-failed-send' });
  await failed.getByRole('button', { name: '未送信 · 再送', exact: true }).waitFor({ timeout: 30000 });
  assert.equal(await failed.locator('.message-time').count(), 0);
  await c.waitForFunction(async () => {
    const database = await new Promise((resolve, reject) => { const request = indexedDB.open('rinowa-outbox'); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
    try {
      const records = await new Promise(resolve => { const request = database.transaction('messages').objectStore('messages').getAll(); request.onsuccess = () => resolve(request.result); });
      return records.length > 0 && records.every(record => record.key.extractable === false && record.bytes instanceof ArrayBuffer && !new TextDecoder().decode(record.bytes).includes('synthetic-failed-send'));
    } finally { database.close(); }
  });
  await c.reload(); await c.locator('.chat-item').first().click();
  await failed.getByRole('button', { name: '未送信 · 再送', exact: true }).waitFor();
  await failed.getByRole('button', { name: '未送信 · 再送', exact: true }).click();
  await b.getByText('synthetic-failed-send', { exact: true }).waitFor({ timeout: 30000 });
  await failed.locator('.message-time').waitFor({ timeout: 30000 });
  assert.equal(await c.getByText('synthetic-failed-send', { exact: true }).count(), 1);
  await c.setViewportSize({ width: 390, height: 844 });
  await c.screenshot({ path: `${output}/mobile-chat.png`, animations: 'disabled' });
  await c.getByRole('button', { name: '戻る', exact: true }).click();
  await c.getByRole('button', { name: 'アカウント', exact: true }).click();
  await c.getByRole('button', { name: '表示モード', exact: false }).click();
  assert.equal(await c.getByRole('radio', { name: 'システム', exact: true }).isChecked(), true);
  await c.emulateMedia({ colorScheme: 'dark' });
  await c.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  await c.getByRole('radio', { name: 'ライト', exact: true }).check();
  assert.equal(await c.evaluate(() => document.documentElement.dataset.theme), 'light');
  assert.equal(await c.locator('.app-shell').evaluate(shell => getComputedStyle(shell).backgroundColor), 'rgb(242, 237, 231)');
  await c.reload();
  await c.getByRole('button', { name: 'アカウント', exact: true }).click();
  await c.getByRole('button', { name: '表示モード', exact: false }).click();
  assert.equal(await c.getByRole('radio', { name: 'ライト', exact: true }).isChecked(), true);
  await c.emulateMedia({ colorScheme: 'light' });
  await c.getByRole('radio', { name: 'ダーク', exact: true }).check();
  assert.equal(await c.locator('.app-shell').evaluate(shell => getComputedStyle(shell).backgroundColor), 'rgb(18, 17, 16)');
  await c.screenshot({ path: `${output}/theme-dark.png`, animations: 'disabled' });
  await c.getByRole('radio', { name: 'システム', exact: true }).check();
  await c.waitForFunction(() => document.documentElement.dataset.theme === 'light');
  await c.emulateMedia({ colorScheme: 'dark' });
  await c.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  await c.getByRole('button', { name: '戻る', exact: true }).click();
  await c.getByRole('button', { name: '戻る', exact: true }).click();
  await c.locator('.chat-item').first().click();
  await c.locator('.message-row').last().waitFor();
  console.log('PASS: default system theme follows live device changes; explicit light/dark override the device and survive reload.');
  await c.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal(await c.locator('.message-row').last().evaluate(row => getComputedStyle(row).animationName), 'none');
  assert.deepEqual(errors, [], 'No browser runtime errors');
  console.log('PASS: encrypted unsent storage survives reload; retry delivers one message; reduced-motion preference respected.');
} finally { await browser.close(); }
