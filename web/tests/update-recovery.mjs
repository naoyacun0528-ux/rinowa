import { browserExecutable } from './browser.mjs';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

let latest = false, failRelease = true;
const oldWorker = `self.addEventListener('install',e=>e.waitUntil(caches.open('rinowa-shell-stuck-fixture').then(c=>c.add('/app/'))));self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));self.addEventListener('fetch',e=>{if(new URL(e.request.url).pathname==='/app/')e.respondWith(caches.match('/app/'));});`;
const server = createServer(async (request, response) => {
  const requested = new URL(request.url, 'http://localhost');
  const path = requested.pathname === '/update/file.php' ? '/app/' + requested.searchParams.get('name') : requested.pathname;
  const update = path.startsWith('/update/');
  const relative = update ? `update/${path.slice('/update/'.length) || 'index.html'}` : path.slice('/app/'.length) || 'index.html';
  if ((!update && !path.startsWith('/app/')) || relative.includes('..')) { response.writeHead(404); response.end(); return; }
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('Content-Type', relative.endsWith('.js') ? 'application/javascript' : relative.endsWith('.css') ? 'text/css' : relative.endsWith('.html') ? 'text/html' : relative.endsWith('.wasm') ? 'application/wasm' : relative.endsWith('.json') ? 'application/json' : 'application/octet-stream');
  try {
    if (relative === 'update/release.php' && failRelease) { response.writeHead(503); response.end(); }
    else if (!latest && relative === 'sw.js') response.end(oldWorker);
    // 公開の入口はずっと古いまま。worker は自分の変わらない入口を使わなければならない。
    else if (relative === 'index.html') response.end('<!doctype html><h1>Old fixture</h1>');
    else response.end(await readFile(new URL(`../dist/${relative === 'update/release.php' ? 'update/release.json' : relative}`, import.meta.url)));
  } catch { response.writeHead(404); response.end(); }
});
await new Promise(resolve => server.listen(8089, '127.0.0.1', resolve));
const browser = await chromium.launch({ executablePath: browserExecutable(), headless: true });
try {
  const context = await browser.newContext();
  const oldPage = await context.newPage();
  await oldPage.goto('http://127.0.0.1:8089/app/');
  await oldPage.evaluate(async () => {
    await navigator.serviceWorker.register('/app/sw.js'); await navigator.serviceWorker.ready;
    localStorage.setItem('synthetic-login-preservation', 'keep');
    const db = await new Promise((resolve, reject) => { const r = indexedDB.open('synthetic-update-preservation', 1); r.onupgradeneeded = () => r.result.createObjectStore('keys'); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
    const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt','decrypt']);
    await new Promise((resolve,reject) => { const tx = db.transaction('keys','readwrite'); tx.objectStore('keys').put(key,'protected'); tx.oncomplete = resolve; tx.onerror = reject; }); db.close();
  });
  await oldPage.reload(); await oldPage.getByRole('heading', { name: 'Old fixture' }).waitFor();
  latest = true;
  const recovery = await context.newPage();
  await recovery.goto('http://127.0.0.1:8089/update/');
  await recovery.getByRole('button', { name: 'もう一度試す' }).waitFor();
  assert.equal(await recovery.locator('#open').isVisible(), false, 'Failed update must not claim success');
  failRelease = false;
  await recovery.getByRole('button', { name: 'もう一度試す' }).click();
  await recovery.getByRole('link', { name: 'Rinowaを開く' }).waitFor({ timeout: 30000 });
  assert.equal(await recovery.locator('#status').textContent(), '更新しました。');
  await recovery.getByRole('link', { name: 'Rinowaを開く' }).click();
  await recovery.getByRole('button', { name: 'Googleで続ける' }).waitFor();
  const expected = (await readFile(new URL('../dist/index.html', import.meta.url), 'utf8')).match(/assets\/index-[^" ]+\.js/)[0];
  assert.equal(await recovery.locator(`script[src$="${expected}"]`).count(), 1);
  assert.deepEqual(await recovery.evaluate(async () => {
    const db = await new Promise(resolve => { const r=indexedDB.open('synthetic-update-preservation');r.onsuccess=()=>resolve(r.result); });
    const key = await new Promise(resolve => { const r=db.transaction('keys').objectStore('keys').get('protected');r.onsuccess=()=>resolve(r.result); }); db.close();
    return { login:localStorage.getItem('synthetic-login-preservation'), keyPresent:key instanceof CryptoKey, extractable:key.extractable };
  }), { login:'keep',keyPresent:true,extractable:false });
  await context.setOffline(true); await recovery.reload();
  await recovery.getByRole('button', { name: 'Googleで続ける' }).waitFor();
  console.log('PASS outside-scope recovery with an old tab open and old server entry, failed-release retry, exact latest build, preserved local storage and non-exportable key, offline reload.');
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }
