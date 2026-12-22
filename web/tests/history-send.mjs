import { testOutput } from './testFiles.mjs';
import { browserExecutable } from './browser.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { mkdir, readFile } from 'node:fs/promises';
import { appModule, register } from './accounts.mjs';
import { dismissSetup, passDeviceCheck } from './registration-helper.mjs';

const base = process.env.TEST_URL || 'http://127.0.0.1:5173/app/';
if (!/^(localhost|127\.0\.0\.1)$/.test(new URL(base).hostname)) throw new Error('Local emulators required');
const output = testOutput(import.meta.url);
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ executablePath: browserExecutable(), headless: true });
const errors = [];
const password = 'LocalTest123!', secret = 'BackupTest123!';
async function pageIn(options = {}) {
  const context = await browser.newContext(options), page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  return page;
}
async function send(page, body) {
  await page.getByPlaceholder('メッセージ', { exact: true }).fill(body);
  await page.getByRole('button', { name: '送信', exact: true }).click();
}
const row = (page, body) => page.locator('.message-row').filter({ hasText: body });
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
  const [first, second] = await Promise.all([register(browser, 'history-a'), register(browser, 'history-b')]);
  const a = first.page, b = second.page;
  for (const page of [a, b]) page.on('pageerror', error => errors.push(error.message));
  await b.getByRole('button', { name: 'アカウント', exact: true }).click();
  await b.waitForFunction(() => /^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(document.querySelector('.info-card strong')?.textContent || ''));
  const invite = (await b.locator('.info-card strong').innerText()).replace('-', '');
  await a.getByRole('button', { name: '新しい会話', exact: true }).click();
  await a.getByPlaceholder('ABCD-EFGH').fill(invite);
  await a.getByRole('button', { name: '相手を探す', exact: true }).click();
  await a.getByPlaceholder('メッセージ', { exact: true }).waitFor({ timeout: 30000 });
  await send(a, 'synthetic-before-new-browser');
  await b.getByRole('button', { name: '戻る', exact: true }).click();
  await b.locator('.chat-item').first().click();
  await row(b, 'synthetic-before-new-browser').waitFor({ timeout: 30000 });
  await b.getByRole('button', { name: '承諾', exact: true }).click();
  await a.locator('.message-row').last().locator('.message-time').waitFor({ timeout: 30000 });
  await a.getByRole('button', { name: 'アカウント', exact: true }).click();
  await a.getByRole('button', { name: 'バックアップ', exact: false }).click();
  await a.getByLabel('バックアップパスワード', { exact: true }).fill(secret);
  await a.getByLabel('バックアップパスワード（確認・作成時のみ）', { exact: true }).fill(secret);
  const download = a.waitForEvent('download');
  await a.getByRole('button', { name: 'バックアップを保存', exact: true }).click();
  const backup = await readFile(await (await download).path());
  assert.equal(backup.includes(Buffer.from('synthetic-before-new-browser')), false);
  const ids = await a.evaluate(async () => {
    const { auth, db } = await import('/app/src/firebase.ts');
    const { getDocs, query, where, collection, deleteDoc, doc } = await import((await (await fetch('/app/src/firebase.ts')).text()).match(/from\s+"([^"]*firebase_firestore[^"]*)"/)[1]);
    const chats = await getDocs(query(collection(db, 'conversations'), where('memberIds', 'array-contains', auth.currentUser.uid)));
    const conversation = chats.docs[0].id, owner = auth.currentUser.uid;
    await deleteDoc(doc(db, 'conversations', conversation, 'reads', owner));
    return { conversation, owner };
  });
  await a.context().close();
  const c = await pageIn({ viewport: { width: 1920, height: 1080 } });
  await c.goto(base);
  await c.getByLabel('メールアドレス').fill(first.email); await c.getByLabel('パスワード', { exact: true }).fill(password);
  await c.getByRole('button', { name: 'ログイン', exact: true }).click();
  await passDeviceCheck(c);
  await c.getByRole('dialog', { name: 'Rinowaの初期設定' }).waitFor(); await dismissSetup(c);
  await c.locator('.chat-item').first().click();
  // 前の端末は閉じている。待っていることと、どうすれば進むかを出す。
  await c.locator('.thread-sync').filter({ hasText: 'メッセージを同期しています' }).waitFor({ timeout: 30000 });
  assert.equal(await c.getByText('synthetic-before-new-browser', { exact: true }).count(), 0);
  assert.equal(await c.evaluate(async ({ conversation, owner }) => {
    const { db } = await import('/app/src/firebase.ts');
    const { getDoc, doc } = await import((await (await fetch('/app/src/firebase.ts')).text()).match(/from\s+"([^"]*firebase_firestore[^"]*)"/)[1]);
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
  await row(c, 'synthetic-after-new-browser').waitFor({ timeout: 30000 });
  await c.getByRole('button', { name: 'アカウント', exact: true }).click();
  await c.getByRole('button', { name: 'バックアップ', exact: false }).click();
  const file = { name: 'history.backup', mimeType: 'application/octet-stream', buffer: backup };
  await c.getByLabel('バックアップパスワード', { exact: true }).fill('Incorrect123!');
  await c.locator('input[type=file]').setInputFiles(file);
  await c.getByRole('alert').waitFor({ timeout: 30000 });
  await c.getByLabel('バックアップパスワード', { exact: true }).fill(secret);
  await c.locator('input[type=file]').setInputFiles(file);
  await c.getByRole('alert').filter({ hasText: 'このブラウザに復元しました' }).waitFor({ timeout: 30000 });
  await c.reload(); await c.locator('.chat-item').first().click();
  await row(c, 'synthetic-before-new-browser').waitFor({ timeout: 30000 });
  assert.equal(await c.locator('.thread-sync').count(), 0);
  console.log('PASS: new messages decrypt; a wrong backup password is rejected; the restored history survives reload.');
  // 通信より前の暗号化を遅らせ、報告された「何も起きない時間」を再現する。
  await c.evaluate(async source => {
    const { WebCrypto } = await import(source);
    const original = WebCrypto.prototype.encrypt;
    WebCrypto.prototype.encrypt = async function(...args) { await new Promise(resolve => setTimeout(resolve, 3000)); return original.apply(this, args); };
  }, await appModule('crypto'));
  const start = Date.now(); await send(c, 'synthetic-delayed-send');
  const pending = c.locator('.message-row').filter({ hasText: 'synthetic-delayed-send' });
  await pending.waitFor({ timeout: 800 });
  assert.ok(Date.now() - start < 1200, 'Bubble appears before encryption delay');
  assert.equal(await pending.locator('.message-time').count(), 0);
  await pending.getByRole('status').waitFor();
  assert.equal(await c.getByPlaceholder('メッセージ', { exact: true }).inputValue(), '');
  await send(c, 'synthetic-next-send');
  await row(c, 'synthetic-next-send').waitFor({ timeout: 800 });
  // 続けて送った分は、時刻を最後の1行にまとめて出す。
  await row(c, 'synthetic-next-send').locator('.message-time').waitFor({ timeout: 30000 });
  assert.equal(await pending.locator('.delivery-state').count(), 0);
  await row(b, 'synthetic-delayed-send').waitFor({ timeout: 30000 });
  await row(b, 'synthetic-next-send').waitFor({ timeout: 30000 });
  assert.equal(await row(c, 'synthetic-delayed-send').count(), 1);
  console.log('PASS: immediate bubble and cleared composer during a 3-second delay; timestamp after acknowledgement; consecutive sends.');
  await c.evaluate(async source => {
    const { WebCrypto } = await import(source);
    WebCrypto.prototype.encrypt = async () => { throw new Error('Synthetic offline test'); };
  }, await appModule('crypto'));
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
  // 10分を過ぎた書きかけは、開き直しても勝手に送らない。押したときだけ送る。
  const age = minutes => c.evaluate(async ({ source, minutes }) => {
    const { updateOutbox } = await import(source);
    const { auth } = await import('/app/src/firebase.ts');
    await updateOutbox(auth.currentUser.uid, rows => rows.map(row => ({ ...row, sentAt: Date.now() - minutes * 60000 })));
  }, { source: outbox, minutes });
  const outbox = await appModule('outbox');
  await age(11);
  await c.reload(); await c.locator('.chat-item').first().click();
  await failed.getByRole('button', { name: '未送信 · 再送', exact: true }).waitFor();
  await c.waitForTimeout(3000);
  assert.equal(await row(b, 'synthetic-failed-send').count(), 0, 'An old unsent message waits for the person');
  await failed.getByRole('button', { name: '未送信 · 再送', exact: true }).click();
  await row(b, 'synthetic-failed-send').waitFor({ timeout: 30000 });
  await failed.locator('.message-time').waitFor({ timeout: 30000 });
  assert.equal(await row(c, 'synthetic-failed-send').count(), 1);
  await c.setViewportSize({ width: 390, height: 844 });
  await c.screenshot({ path: `${output}/mobile-chat.png`, animations: 'disabled' });
  // 会話の前に開いていたバックアップの設定へ戻り、もう一度戻るとアカウントの一覧。
  await c.getByRole('button', { name: '戻る', exact: true }).click();
  await c.getByRole('heading', { name: 'バックアップ', exact: true }).waitFor();
  await c.getByRole('button', { name: '戻る', exact: true }).click();
  await c.getByRole('button', { name: '表示モード', exact: false }).click();
  const choice = name => c.getByRole('radio', { name, exact: true });
  const theme = () => c.evaluate(() => document.documentElement.dataset.theme);
  // 選ぶまでは、端末がダークでも明るい配色。
  assert.equal(await choice('標準（明るい配色）').isChecked(), true);
  await c.emulateMedia({ colorScheme: 'dark' });
  assert.equal(await theme(), 'light');
  await choice('ダーク').check();
  assert.equal(await c.locator('.app-shell').evaluate(shell => getComputedStyle(shell).backgroundColor), 'rgb(23, 34, 28)');
  await c.screenshot({ path: `${output}/theme-dark.png`, animations: 'disabled' });
  await c.emulateMedia({ colorScheme: 'light' });
  await c.reload();
  // 読み込み直しても、開いていた画面と選んだ配色に戻る。
  await choice('ダーク').waitFor({ timeout: 30000 });
  assert.equal(await choice('ダーク').isChecked(), true);
  assert.equal(await theme(), 'dark');
  await choice('システム').check();
  await c.waitForFunction(() => document.documentElement.dataset.theme === 'light');
  await c.emulateMedia({ colorScheme: 'dark' });
  await c.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  await c.getByRole('button', { name: '戻る', exact: true }).click();
  await c.getByRole('button', { name: '戻る', exact: true }).click();
  // アカウントを開く前に見ていた会話へ戻る。
  await c.locator('.message-row').last().waitFor();
  console.log('PASS: the light theme is the default; an explicit choice overrides the device and survives reload; the system choice follows live device changes.');
  await c.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal(await c.locator('.message-row').last().evaluate(row => getComputedStyle(row).animationName), 'none');
  assert.deepEqual(errors, [], 'No browser runtime errors');
  console.log('PASS: encrypted unsent storage survives reload; an old one waits for a tap and is delivered once; reduced-motion preference respected.');
} finally { await browser.close(); }
