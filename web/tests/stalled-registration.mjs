import { browserExecutable } from './browser.mjs';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { chromium, webkit } from 'playwright-core';
const root = new URL('../', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const release = JSON.parse(await readFile(new URL('../dist/update/release.json', import.meta.url), 'utf8'));
const expected = (await readFile(new URL('../dist/index.html', import.meta.url), 'utf8')).match(/assets\/index-[^" ]+\.js/)[0];
const css = (await readFile(new URL('../dist/index.html', import.meta.url), 'utf8')).match(/assets\/index-[^" ]+\.css/)[0];
const oldEntry = '/rinowa/app/shell-' + 'c'.repeat(20) + '.html', oldName = 'rinowa-shell-' + 'c'.repeat(20);
const base = 'http://127.0.0.1:8093';
const oldHTML = '<!doctype html><h1>Legacy 3.0.8</h1><textarea aria-label="Existing draft"></textarea>';
const worker = `const name='${oldName}';self.addEventListener('install',e=>e.waitUntil(caches.open(name).then(c=>c.add('${oldEntry}'))));self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));self.addEventListener('fetch',e=>{const u=new URL(e.request.url);const nav=e.request.mode==='navigate'&&(u.pathname==='/rinowa/app/'||u.pathname==='/rinowa/app/index.html'||/^\\/rinowa\\/app\\/shell-[a-f0-9]{20}\\.html$/.test(u.pathname));const asset=u.pathname.startsWith('/rinowa/app/assets/')||u.pathname==='/rinowa/app/manifest.webmanifest';if(nav||asset)e.respondWith((async()=>{const c=await caches.open(name);return await c.match(nav?'${oldEntry}':u.pathname)||await caches.match(u.pathname)||fetch(e.request);})());});self.addEventListener('message',e=>{if(e.data?.type==='rinowa-release')e.ports[0]?.postMessage({version:'3.0.8',revision:'${'c'.repeat(20)}'});});`;
const metadata = (await readFile(new URL('../src/releaseSignal.ts', import.meta.url), 'utf8')).split('export function watchWebRelease')[0].slice((await readFile(new URL('../src/releaseSignal.ts', import.meta.url), 'utf8')).indexOf('export type'));
const settingsJS = (await build({ absWorkingDir: root, stdin: { contents: `import React from 'react';import{createRoot}from'react-dom/client';import{VersionSettings}from'./src/VersionSettings';createRoot(document.getElementById('root')).render(React.createElement(VersionSettings,{onBack(){}}));`, resolveDir: root, loader: 'tsx' }, bundle: true, write: false, format: 'iife', define: { 'import.meta.env.PROD': 'true', 'import.meta.env.BASE_URL': '"/rinowa/app/"', __APP_VERSION__: '"3.0.14"' }, plugins: [{ name: 'local-publication', setup(b) { b.onResolve({ filter: /releaseSignal$/ }, () => ({ path: 'publication', namespace: 'fixture' })); b.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: metadata + 'export function watchWebRelease(){return()=>{}};', loader: 'ts' })); } }] })).outputFiles[0].text;
let failManifest = true, failAsset = false;
const server = createServer(async (request, response) => {
  const requested = new URL(request.url, base);
  const path = requested.pathname === '/rinowa/update/file.php' ? '/rinowa/app/' + requested.searchParams.get('name') : requested.pathname;
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('Content-Type', path.endsWith('.js') ? 'application/javascript' : path.endsWith('.css') ? 'text/css' : path.endsWith('.wasm') ? 'application/wasm' : path === '/settings' || path.endsWith('.html') || path.endsWith('/') ? 'text/html' : path.endsWith('.json') || path.endsWith('.php') ? 'application/json' : 'application/octet-stream');
  try {
    if (path === oldEntry || path === '/rinowa/app/') response.end(oldHTML);
    else if (path === '/rinowa/app/sw.js') response.end(worker);
    else if (path === '/settings') response.end(`<link rel="stylesheet" href="/rinowa/app/${css}"><div id="root"></div><script src="/settings.js"></script>`);
    else if (path === '/settings.js') response.end(settingsJS);
    else if (failManifest && /files-[a-f0-9]{20}\.json$/.test(path)) { response.writeHead(503); response.end(); }
    else if (failAsset && path.endsWith('.wasm')) { response.writeHead(503); response.end(); }
    else {
      const relative = path.startsWith('/rinowa/update/') ? `update/${path.slice('/rinowa/update/'.length) || 'index.html'}` : path.slice('/rinowa/app/'.length);
      if (relative.includes('..')) throw new Error('path');
      response.end(await readFile(new URL(`../dist/${relative === 'update/release.php' ? 'update/release.json' : relative}`, import.meta.url)));
    }
  } catch { response.writeHead(404); response.end(); }
});
await new Promise(resolve => server.listen(8093, '127.0.0.1', resolve));
const useWebKit = process.argv.includes('--webkit');
const browser = await (useWebKit ? webkit : chromium).launch({ headless: true, ...(useWebKit ? {} : { executablePath: browserExecutable() }) });
try {
  const context = await browser.newContext(), existing = await context.newPage();
  await existing.goto(`${base}/rinowa/app/`);
  await existing.evaluate(async () => { await navigator.serviceWorker.register('/rinowa/app/sw.js'); await navigator.serviceWorker.ready; localStorage.setItem('synthetic-session', 'keep'); });
  await existing.evaluate(async name => { await (await caches.open(name)).put('/rinowa/app/manifest.webmanifest', new Response('old public manifest', {headers:{'Content-Type':'application/manifest+json'}})); }, oldName);
  await existing.reload(); await existing.getByLabel('Existing draft').fill('Preserved synthetic draft');
  // 実際に見た「登録・更新がいつまでも終わらない」状態を再現する。古い本物の
  // worker は動かしたまま。変えるのはこの使い捨ての状態だけ。
  await context.addInitScript(() => { navigator.serviceWorker.register = () => new Promise(() => {}); });
  const recovery = await context.newPage(); await recovery.goto(`${base}/rinowa/app/repair.html`);
  await recovery.getByRole('button', { name: 'もう一度試す' }).waitFor();
  assert.equal(await recovery.getByRole('link', { name: 'Rinowaを開く' }).isVisible(), false);
  assert.equal(await recovery.evaluate(async name => (await (await caches.open(name)).match('/rinowa/app/shell-'+'c'.repeat(20)+'.html')).text(), oldName), oldHTML);
  failManifest = false; failAsset = true;
  await recovery.getByRole('button', { name: 'もう一度試す' }).click();
  await recovery.getByRole('button', { name: 'もう一度試す' }).waitFor();
  assert.equal(await recovery.getByRole('link', { name: 'Rinowaを開く' }).isVisible(), false);
  failAsset = false; await recovery.getByRole('button', { name: 'もう一度試す' }).click();
  await recovery.getByRole('link', { name: 'Rinowaを開く' }).waitFor({ timeout: 30000 });
  assert.equal(await recovery.locator('#status').textContent(), '更新しました。');
  assert.equal(await recovery.locator('#worker-note').isVisible(), true, 'Do not claim the notification worker updated when registration is still pending');
  await recovery.getByRole('link', { name: 'Rinowaを開く' }).click();
  await recovery.getByRole('button', { name: 'Googleで続ける' }).waitFor();
  assert.equal(await recovery.locator(`script[src$="${expected}"]`).count(), 1);
  assert.equal(await recovery.locator('meta[name="rinowa-version"]').getAttribute('content'), release.version);
  assert.equal(await recovery.evaluate(() => localStorage.getItem('synthetic-session')), 'keep');
  assert.equal(await existing.getByLabel('Existing draft').inputValue(), 'Preserved synthetic draft');
  assert.equal(await recovery.evaluate(async () => (await navigator.serviceWorker.getRegistration()).active.scriptURL.endsWith('/sw.js')), true);
  const rootPage = await context.newPage(); await rootPage.goto(`${base}/rinowa/app/`);
  await rootPage.getByRole('button', { name: 'Googleで続ける' }).waitFor();
  assert.equal(await rootPage.locator(`script[src$="${expected}"]`).count(), 1);
  await rootPage.goto(`${base}/rinowa/app/?settings=version`);
  await rootPage.getByText(`Web ${release.version}`, { exact: true }).waitFor();
  assert.equal(new URL(rootPage.url()).pathname, '/rinowa/app/');
  console.log('PASS in-scope recovery bypasses a permanently stalled registration, validates every public file, repairs the legacy root, preserves old input/session, and reports notification-worker readiness separately.');
  if (!useWebKit) {
    await context.setOffline(true); await rootPage.reload();
    await rootPage.getByText(`Web ${release.version}`, { exact: true }).waitFor();
    console.log('PASS repaired root reopens offline under the original 3.0.8 controller.');
  }
  await context.close();
  const manualContext = await browser.newContext();
  await manualContext.addInitScript(() => { navigator.serviceWorker.register = () => new Promise(() => {}); });
  const manual = await manualContext.newPage(); await manual.goto(`${base}/settings`);
  await manual.waitForFunction(async version => {
    const response = await (await caches.open('rinowa-boot')).match('/rinowa/app/.boot-release');
    return response && (await response.json()).version === version;
  }, release.version);
  assert.equal(await manual.getByText('Web 3.0.14', { exact: true }).isVisible(), true);
  assert.equal(new URL(manual.url()).pathname, '/settings');
  console.log('PASS automatic staging finishes without reloading the open version screen.');
  await manual.getByRole('button', { name: 'アップデートを確認' }).click();
  await manual.getByRole('status').filter({ hasText: `Web ${release.version} にアップデートできます` }).waitFor();
  await manual.getByRole('button', { name: 'アップデートする' }).click();
  await manual.getByRole('button', { name: 'Googleで続ける' }).waitFor({ timeout: 30000 });
  assert.equal(await manual.locator(`script[src$="${expected}"]`).count(), 1);
  console.log('PASS actual settings completes the front-end update even when registration never settles.');
  await manualContext.close();
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }
