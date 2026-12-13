import { testOutput } from './testFiles.mjs';
import { browserExecutable } from './browser.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { mkdir } from 'node:fs/promises';
const base = 'https://echo.nextlab.blog/rinowa/app/';
const response = await fetch(base); assert.equal(response.status, 200);
const html = await response.text();
const js = html.match(/src="([^"]+\.js)"/)[1];
const script = await (await fetch(new URL(js, base))).text();
const wasm = script.match(/\/rinowa\/app\/assets\/[^"'\s]+\.wasm/)[0];
const wasmResponse = await fetch(new URL(wasm, base), { method: 'HEAD' });
assert.equal(wasmResponse.status, 200); assert.match(wasmResponse.headers.get('content-type'), /application\/wasm/);
assert.equal((await fetch(new URL('manifest.webmanifest', base))).status, 200);
assert.equal((await fetch(new URL('sw.js', base))).status, 200);
const browser = await chromium.launch({ executablePath: browserExecutable(), headless: true });
await mkdir(testOutput(import.meta.url), { recursive: true });
try {
  for (const [name, viewport] of [['desktop', { width: 1920, height: 800 }], ['mobile', { width: 390, height: 844 }]]) {
    const page = await browser.newPage({ viewport }); const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.goto(base); await page.getByRole('button', { name: 'ログイン', exact: true }).waitFor({ timeout: 30000 });
    assert.equal(await page.locator('svg.brand-glyph path').last().evaluate(path => getComputedStyle(path).stroke), 'rgb(242, 118, 47)');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, 'No horizontal overflow');
    await page.screenshot({ path: testOutput(import.meta.url, `${name}.png`), fullPage: true, animations: 'disabled' });
    assert.deepEqual(errors, []); await page.close();
  }
  console.log('PASS: live page, JavaScript, WASM MIME, manifest, worker and desktop/mobile startup.');
} finally { await browser.close(); }
