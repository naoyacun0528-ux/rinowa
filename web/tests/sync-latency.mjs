import { testOutput } from './testFiles.mjs';
import { browserExecutable } from './browser.mjs';
import { verifyRegistration, dismissSetup } from './registration-helper.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { mkdir, readFile } from 'node:fs/promises';

const base = process.env.TEST_URL || 'http://127.0.0.1:5173/rinowa/app/';
if (!/^(localhost|127\.0\.0\.1)$/.test(new URL(base).hostname)) throw new Error('Local emulators required');
const output = testOutput(import.meta.url);
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ executablePath: browserExecutable(), headless: true });
const errors = [];
const password = 'LocalTest123!';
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
  await page.getByLabel('パスワード', { exact: true }).fill(password);
  if (register) await page.getByLabel('パスワード（確認）').fill(password);
  await page.getByRole('button', { name: register ? '確認メールを送って登録する' : 'ログイン', exact: true }).click();
  if (register) await verifyRegistration(page, address, base);
  await page.getByText('メッセージ', { exact: true }).waitFor({ timeout: 30000 });
  await dismissSetup(page);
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

  const c = await pageIn({ viewport: { width: 1920, height: 1080 } });
  await login(c, email); await c.locator('.chat-item').first().click();
  await c.getByText('synthetic-before-new-browser',{exact:true}).waitFor({timeout:30000});
  console.log('PASS: automatic pre-login history synchronization without backup, Drive or password.');
  for (const width of [1920,2560]) {
    await c.setViewportSize({width,height:1080});
    await c.getByRole('button',{name:'アカウント',exact:true}).click();
    const bounds=await c.locator('.detail-page').boundingBox();
    const sidebar=await c.locator('.sidebar').boundingBox();
    assert.ok(bounds.width > width-sidebar.width-2,JSON.stringify({bounds,sidebar}));
    assert.ok(Math.abs(bounds.x-sidebar.width)<2);
    assert.equal(await c.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
    await c.screenshot({path:`${output}/account-${width}.png`,animations:'disabled'});
    await c.getByRole('button',{name:'バックアップ',exact:false}).click();
    await c.getByText('大切なやり取りを保存',{exact:true}).waitFor();
    assert.equal(await c.getByText('合言葉',{exact:true}).count(),0);
    await c.getByLabel('バックアップパスワード',{exact:true}).fill('123456');
    assert.equal(await c.getByRole('button',{name:'バックアップを保存',exact:true}).isDisabled(),true);
    await c.getByLabel('バックアップパスワード',{exact:true}).fill('Backup123!');
    await c.getByLabel('バックアップパスワード（確認・作成時のみ）',{exact:true}).fill('Backup123!');
    assert.equal(await c.getByRole('button',{name:'バックアップを保存',exact:true}).isEnabled(),true);
    await c.getByRole('button',{name:'戻る',exact:true}).click();
    await c.getByRole('button',{name:'戻る',exact:true}).click();
  }
  console.log('PASS: account/backup fill desktop pane; password policy and confirmation.');
  await a.getByRole('button',{name:'新しい会話',exact:true}).click();
  await a.getByRole('button',{name:'グループを作る',exact:true}).click();
  await a.getByLabel('グループ名').fill('Synthetic B');
  await a.getByPlaceholder('ABCD-EFGH').fill(invite);
  await a.getByRole('button',{name:'グループを作成',exact:true}).click();
  await send(a,'synthetic-only-in-B');
  await c.evaluate(async()=>{
    const {WebCrypto}=await import('/rinowa/app/src/crypto.ts');
    window.originalDecrypt=WebCrypto.prototype.decryptStatus;
    WebCrypto.prototype.decryptStatus=async function(...args){await new Promise(r=>setTimeout(r,3000));return window.originalDecrypt.apply(this,args)};
  });
  await c.locator('.chat-item').filter({hasText:'Synthetic B'}).click();
  await c.locator('.conversation-head').getByText('Synthetic B',{exact:true}).waitFor();
  assert.equal(await c.getByText('synthetic-before-new-browser',{exact:true}).count(),0,'A history never appears below B header');
  await c.getByText('synthetic-only-in-B',{exact:true}).waitFor({timeout:30000});
  await c.evaluate(async()=>{const {WebCrypto}=await import('/rinowa/app/src/crypto.ts');WebCrypto.prototype.decryptStatus=window.originalDecrypt});
  await c.locator('.chat-item').filter({hasNotText:'Synthetic B'}).first().click();
  await c.getByText('synthetic-before-new-browser',{exact:true}).waitFor();
  console.log('PASS: delayed decryption while switching A to B never displays A messages below B profile.');
  await c.evaluate(async()=>{
    const {WebCrypto}=await import('/rinowa/app/src/crypto.ts');
    const original=WebCrypto.prototype.queryKeys;window.keyQueries=0;
    WebCrypto.prototype.queryKeys=async function(...args){window.keyQueries++;return original.apply(this,args)};
  });
  for (let index=0;index<3;index++) {
    const start=Date.now();await send(c,`synthetic-fast-${index}`);
    await b.getByText(`synthetic-fast-${index}`,{exact:true}).waitFor({timeout:30000});
    await c.locator('.message-row').filter({hasText:`synthetic-fast-${index}`}).getByText('既読',{exact:true}).waitFor({timeout:30000});
    console.log(`METRIC: local synthetic send-to-render-and-read ${Date.now()-start} ms`);
  }
  assert.equal(await c.evaluate(()=>window.keyQueries),0,'no repeat device queries for warmed sends');
  console.log('PASS: repeated sends avoid key queries and update read receipts.');
  await c.evaluate(async()=>{
    const {WebCrypto}=await import('/rinowa/app/src/crypto.ts');const original=WebCrypto.prototype.encrypt;
    WebCrypto.prototype.encrypt=async function(...args){await new Promise(r=>setTimeout(r,3000));return original.apply(this,args)};
  });
  const start=Date.now();await send(c,'synthetic-delayed-send');
  const pending=c.locator('.message-row').filter({hasText:'synthetic-delayed-send'});
  await pending.waitFor({timeout:1500});assert.ok(Date.now()-start<1500);
  assert.equal(await pending.locator('.message-time').count(),0);
  await b.getByText('synthetic-delayed-send',{exact:true}).waitFor({timeout:30000});
  await pending.locator('.message-time').waitFor({timeout:30000});assert.equal(await pending.count(),1);
  console.log('PASS: immediate feedback, acknowledged timestamp, no duplicate.');
  assert.deepEqual(errors,[]);
} finally {await browser.close();}
