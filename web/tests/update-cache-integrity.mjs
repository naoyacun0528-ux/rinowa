import { browserExecutable } from './browser.mjs';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { chromium, webkit } from 'playwright-core';

const base = 'http://127.0.0.1:8091';
const release = JSON.parse(await readFile(new URL('../dist/update/release.json', import.meta.url), 'utf8'));
const expected = (await readFile(new URL('../dist/index.html', import.meta.url), 'utf8')).match(/assets\/index-[^" ]+\.js/)[0];
const oldRevision = 'a'.repeat(20), oldEntry = `/rinowa/app/shell-${oldRevision}.html`;
const oldHTML = '<!doctype html><h1>Old 3.0.11 fixture</h1><textarea aria-label="Synthetic draft"></textarea>';
// この作り物は 3.0.11 の掃除の動きを再現する。待機中の worker が
// 入れ終えたキャッシュでも、ほかの本体のキャッシュをすべて消す。
const oldWorker = `const cacheName='rinowa-shell-${oldRevision}';
self.addEventListener('install',e=>e.waitUntil(caches.open(cacheName).then(c=>c.add('${oldEntry}'))));
self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));
self.addEventListener('fetch',e=>{if(e.request.mode==='navigate')e.respondWith(caches.open(cacheName).then(c=>c.match('${oldEntry}')));});
self.addEventListener('message',e=>{
 if(e.data?.type==='rinowa-release')e.ports[0]?.postMessage({version:'3.0.11',revision:'${oldRevision}'});
 if(e.data?.type==='rinowa-prune-cache'&&e.data.version==='3.0.11')e.waitUntil((async()=>{for(const n of await caches.keys())if(n.startsWith('rinowa-shell-')&&n!==cacheName)await caches.delete(n);e.ports[0]?.postMessage('pruned');})());
});`;
let latest = false, failRepair = false;
const server = createServer(async (request, response) => {
  const url = new URL(request.url, base), path = url.pathname;
  const update = path.startsWith('/rinowa/update/');
  const relative = update ? `update/${path.slice('/rinowa/update/'.length) || 'index.html'}` : path.slice('/rinowa/app/'.length) || 'index.html';
  if ((!update && !path.startsWith('/rinowa/app/')) || relative.includes('..')) { response.writeHead(404); response.end(); return; }
  response.setHeader('Cache-Control', 'no-store');
  // 古い worker の範囲の外で、今の PHP の経路をまねる。
  if (relative === 'update/file.php') {
    const name = url.searchParams.get('name') || '';
    if (url.searchParams.get('revision') !== release.revision || !/^(assets\/)?[A-Za-z0-9_.-]+$/.test(name)) { response.writeHead(404); response.end(); return; }
    response.setHeader('Content-Type', name.endsWith('.js') ? 'application/javascript' : name.endsWith('.css') ? 'text/css' : name.endsWith('.wasm') ? 'application/wasm' : name.endsWith('.html') ? 'text/html' : 'application/octet-stream');
    try {
      if (failRepair && name.endsWith('.wasm')) { response.writeHead(503); response.end(); }
      else response.end(await readFile(new URL(`../dist/${name}`, import.meta.url)));
    } catch { response.writeHead(404); response.end(); }
    return;
  }
  response.setHeader('Content-Type', relative.endsWith('.js') ? 'application/javascript' : relative.endsWith('.css') ? 'text/css' : relative.endsWith('.wasm') ? 'application/wasm' : relative.endsWith('.html') ? 'text/html' : relative.endsWith('.php') ? 'application/json' : 'application/octet-stream');
  try {
    if (path === oldEntry || relative === 'index.html') response.end(oldHTML);
    else if (!latest && relative === 'sw.js') response.end(oldWorker);
    else if (failRepair && relative.endsWith('.wasm')) { response.writeHead(503); response.end(); }
    else response.end(await readFile(new URL(`../dist/${relative === 'update/release.php' ? 'update/release.json' : relative}`, import.meta.url)));
  } catch { response.writeHead(404); response.end(); }
});
await new Promise(resolve => server.listen(8091, '127.0.0.1', resolve));
const useWebKit = process.argv.includes('--webkit');
const browser = await (useWebKit ? webkit : chromium).launch({ headless: true, ...(useWebKit ? {} : { executablePath: browserExecutable() }) });
try {
  const context = await browser.newContext(), old = await context.newPage();
  await old.goto(`${base}/rinowa/app/`);
  await old.evaluate(async () => { await navigator.serviceWorker.register('/rinowa/app/sw.js'); await navigator.serviceWorker.ready; localStorage.setItem('synthetic-preserved-login', 'keep'); });
  await old.reload(); await old.getByLabel('Synthetic draft').fill('Preserved synthetic draft');
  latest = true;
  await old.evaluate(async () => { await (await navigator.serviceWorker.getRegistration()).update(); });
  let installed = false;
  for (let i = 0; i < 100; i++) {
    if (await old.evaluate(async () => (await navigator.serviceWorker.getRegistration()).waiting?.state === 'installed')) { installed = true; break; }
    await old.waitForTimeout(100);
  }
  assert.equal(installed, true);
  const targetCache = `rinowa-shell-${release.revision}`;
  assert.equal(await old.evaluate(name => caches.has(name), targetCache), true);
  await old.evaluate(async () => {
    const reg = await navigator.serviceWorker.getRegistration(), channel = new MessageChannel();
    await new Promise(resolve => { channel.port1.onmessage = resolve; reg.active.postMessage({ type: 'rinowa-prune-cache', version: '3.0.11' }, [channel.port2]); });
  });
  assert.equal(await old.evaluate(name => caches.has(name), targetCache), false);
  console.log('REPRODUCED: 3.0.11 worker pruning removes the fully installed newer shell cache.');
  const recovery = await context.newPage();
  await recovery.goto(`${base}/rinowa/update/`);
  await recovery.getByRole('link', { name: 'Rinowaを開く' }).waitFor({ timeout: 45000 });
  assert.equal(await recovery.evaluate(name => caches.has(name), targetCache), true, 'Success must restore the deleted newer shell, not just report its worker version');
  await recovery.getByRole('link', { name: 'Rinowaを開く' }).click();
  await recovery.getByRole('button', { name: 'Googleで続ける' }).waitFor();
  assert.equal(await recovery.locator(`script[src$="${expected}"]`).count(), 1);
  assert.equal(await recovery.evaluate(() => localStorage.getItem('synthetic-preserved-login')), 'keep');
  assert.equal(await old.getByLabel('Synthetic draft').inputValue(), 'Preserved synthetic draft');
  console.log('PASS recovery repairs a shell deleted by the legacy worker, loads the exact latest build despite a stale network entry, and preserves the old draft and login fixture.');
  // 修復に失敗したら、入れ終えた今の worker でも「準備完了」と言ってはいけない。
  await recovery.evaluate(name => caches.delete(name), targetCache); failRepair = true;
  const failed = await context.newPage(); await failed.goto(`${base}/rinowa/update/`);
  await failed.getByRole('button', { name: 'もう一度試す' }).waitFor({ timeout: 45000 });
  assert.equal(await failed.getByRole('link', { name: 'Rinowaを開く' }).isVisible(), false);
  failRepair = false; await failed.getByRole('button', { name: 'もう一度試す' }).click();
  await failed.getByRole('link', { name: 'Rinowaを開く' }).waitFor({ timeout: 45000 });
  await failed.getByRole('link', { name: 'Rinowaを開く' }).click();
  await failed.getByRole('button', { name: 'Googleで続ける' }).waitFor();
  console.log('PASS missing-cache repair failure never reports completion and retry recovers the exact build.');
  if (!useWebKit) {
    await context.setOffline(true); await failed.reload();
    await failed.getByRole('button', { name: 'Googleで続ける' }).waitFor();
    console.log('PASS repaired recovery update reopens offline in Chromium.');
  } else console.log('NOT VERIFIED: offline reopening; the Windows WebKit port reports an internal navigation error when its context is offline.');
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }
