import { browserExecutable } from './browser.mjs';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
let latest = false;
const oldWorker = `self.addEventListener('install', e => e.waitUntil(caches.open('rinowa-shell-old-fixture').then(c => c.add('/rinowa/app/')))); self.addEventListener('activate', e => e.waitUntil(self.clients.claim())); self.addEventListener('fetch', e => { if(e.request.mode==='navigate') e.respondWith(caches.match('/rinowa/app/')); });`;
const server = createServer(async (request, response) => {
  const path = new URL(request.url, 'http://localhost').pathname;
  const relative = path.slice('/rinowa/app/'.length) || 'index.html';
  if (!path.startsWith('/rinowa/app/') || relative.includes('..')) { response.writeHead(404); response.end(); return; }
  response.setHeader('Cache-Control', 'no-cache');
  const type = relative.endsWith('.js') ? 'application/javascript' : relative.endsWith('.css') ? 'text/css' : relative.endsWith('.html') ? 'text/html' : relative.endsWith('.wasm') ? 'application/wasm' : relative.endsWith('.webmanifest') ? 'application/manifest+json' : 'application/octet-stream';
  response.setHeader('Content-Type', type);
  try {
    if (!latest && relative === 'sw.js') response.end(oldWorker);
    else if (relative === 'index.html') response.end('<!doctype html><h1>Old fixture</h1>');
    else response.end(await readFile(new URL(`../dist/${relative}`, import.meta.url)));
  } catch { response.writeHead(404); response.end(); }
});
await new Promise(resolve => server.listen(8089, '127.0.0.1', resolve));
const browser = await chromium.launch({ executablePath: browserExecutable(), headless: true });
try {
  const page = await browser.newPage();
  page.on("pageerror", error => console.log("PAGE", error.message));
  page.context().on("console", message => { if (message.type() === "error") console.log("BROWSER", message.text().slice(0, 500)); });
  const cdp = await page.context().newCDPSession(page);
  cdp.on("Target.attachedToTarget", event => { void cdp.send("Target.sendMessageToTarget", { sessionId: event.sessionId, message: JSON.stringify({ id: 1, method: "Runtime.enable" }) }); });
  cdp.on("Target.receivedMessageFromTarget", event => { const message = JSON.parse(event.message); if (message.method === "Runtime.exceptionThrown") console.log("WORKER", message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text); });
  await cdp.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: false });
  await page.goto('http://127.0.0.1:8089/rinowa/app/');
  await page.evaluate(async () => { await navigator.serviceWorker.register('/rinowa/app/sw.js'); await navigator.serviceWorker.ready; });
  await page.reload(); await page.getByRole('heading', { name: 'Old fixture' }).waitFor();
  await page.evaluate(() => { window.oldController = navigator.serviceWorker.controller; });
  latest = true;
  await page.evaluate(async () => { const registration = await navigator.serviceWorker.getRegistration(); await registration.update(); });
  await page.waitForFunction(async () => !!(await navigator.serviceWorker.getRegistration()).waiting, null, { timeout: 30000 });
  assert.equal(await page.evaluate(() => navigator.serviceWorker.controller === window.oldController), true);
  await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration(), worker = registration.waiting;
    await new Promise(resolve => { worker.addEventListener('statechange', () => { if (worker.state === 'activated') resolve(); }); worker.postMessage({ type: 'rinowa-activate' }); });
  });
  await page.reload();
  await page.getByRole('button', { name: 'Googleで続ける' }).waitFor({ timeout: 4000 });
  const expected = (await readFile(new URL('../dist/index.html', import.meta.url), 'utf8')).match(/assets\/index-[^" ]+\.js/)[0];
  assert.equal(await page.locator(`script[src$="${expected}"]`).count(), 1);
  await page.context().setOffline(true); await page.reload();
  await page.getByRole('button', { name: 'Googleで続ける' }).waitFor();
  const manifest = JSON.parse(await readFile(new URL('../dist/manifest.webmanifest', import.meta.url), 'utf8'));
  assert.equal(manifest.display, 'standalone'); assert.equal(manifest.scope, '/rinowa/app/');
  console.log('PASS explicit update uses the immutable new entry even while the mutable deployment entry is old; offline shell and standalone manifest.');
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

