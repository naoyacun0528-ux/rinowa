import { browserExecutable } from './browser.mjs';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const release = JSON.parse(await readFile(new URL('../dist/update/release.json', import.meta.url), 'utf8'));
const expected = (await readFile(new URL('../dist/index.html', import.meta.url), 'utf8')).match(/assets\/index-[^" ]+\.js/)[0];
const browser = await chromium.launch({ executablePath: browserExecutable(), headless: true });
try {
  // 新しく隔離した、ログインしていないブラウザ。人のメッセージや認証は使わない。
  const context = await browser.newContext();
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('https://echo.nextlab.blog/rinowa/update/');
  await page.getByRole('link', { name:'Rinowaを開く' }).waitFor({ timeout:60000 });
  assert.equal(await page.locator('#status').textContent(), '更新しました。');
  assert.equal(await page.locator('#version').textContent(), `Web ${release.version}`);
  await page.getByRole('link', { name:'Rinowaを開く' }).click();
  await page.getByRole('button', { name:'Googleで続ける' }).waitFor();
  assert.equal(await page.locator(`script[src$="${expected}"]`).count(), 1);
  assert.equal(await page.locator('meta[name="rinowa-version"]').getAttribute('content'), release.version);
  assert.equal(await page.evaluate(() => !!navigator.serviceWorker.controller), true);
  assert.deepEqual(errors, []);
  const touch = page.locator('link[rel="apple-touch-icon"]');
  assert.equal(await touch.getAttribute('sizes'), '180x180');
  const image = await page.request.get(new URL(await touch.getAttribute('href'), page.url()).href);
  assert.equal(image.ok(), true); assert.match(image.headers()['content-type'], /image\/png/);
  assert.deepEqual(await image.body(), await readFile(new URL('../public/rinowa-icon-180-v2.png', import.meta.url)));
  const manifestResponse = await page.request.get(new URL(await page.locator('link[rel="manifest"]').getAttribute('href'), page.url()).href);
  const manifest = await manifestResponse.json(); assert.equal(manifest.display, 'standalone');
  for (const icon of manifest.icons) {
    const reply = await page.request.get(new URL(icon.src, manifestResponse.url()).href); assert.equal(reply.ok(), true);
    assert.deepEqual(await reply.body(), await readFile(new URL('../public/'+icon.src, import.meta.url)));
  }
  console.log('PASS public Safari touch icon and manifest icons return the current PNG bytes; manifest remains standalone.');
  await context.setOffline(true); await page.reload();
  await page.getByRole('button', { name:'Googleで続ける' }).waitFor();
  console.log(`PASS public recovery validates Web ${release.version} and its worker revision, opens exact latest bundle, and reopens offline.`);
  await context.setOffline(false);
  // 変えるのはこの使い捨ての状態だけ。人のブラウザの設定には触れない。
  await page.evaluate(name => caches.delete(name), `rinowa-shell-${release.revision}`);
  await page.goto(`https://echo.nextlab.blog/rinowa/update/?repair=${release.version}`);
  await page.getByRole('link', { name:'Rinowaを開く' }).waitFor({ timeout:60000 });
  assert.equal(await page.locator('#status').textContent(), '更新しました。');
  assert.equal(await page.locator('#version').textContent(), `Web ${release.version}`);
  assert.match(await page.getByRole('link', { name:'Rinowaを開く' }).getAttribute('href'), new RegExp(`launch-${release.revision}\\.html`));
  await page.getByRole('link', { name:'Rinowaを開く' }).click();
  await page.getByRole('button', { name:'Googleで続ける' }).waitFor();
  assert.equal(await page.locator(`script[src$="${expected}"]`).count(), 1);
  assert.equal(await page.locator('meta[name="rinowa-version"]').getAttribute('content'), release.version);
  await page.waitForURL(url => url.pathname === '/rinowa/app/', { timeout:10000 });
  await page.goto('https://echo.nextlab.blog/rinowa/app/?settings=version');
  await page.getByText(`Web ${release.version}`, { exact:true }).waitFor();
  await page.getByRole('button', { name:'アップデートを確認' }).click();
  await page.getByRole('status').filter({ hasText:'最新のバージョンです' }).waitFor();
  assert.equal(await page.getByRole('button', { name:'アップデートする', exact:true }).count(), 0);
  await page.reload();
  await page.getByText(`Web ${release.version}`, { exact:true }).waitFor();
  console.log(`PASS actual public settings displays Web ${release.version}, reports no repeated update, and preserves the release after reload.`);
  console.log(`PASS published Web ${release.version} repairs a missing shell cache and boots the exact release at the canonical app URL.`);
} finally { await browser.close(); }
