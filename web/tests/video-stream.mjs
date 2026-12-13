import { browserExecutable } from './browser.mjs';
import assert from 'node:assert/strict';
import { readFile, writeFile, rm, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
const folder = await mkdtemp(join(tmpdir(), 'rinowa-stream-'));
const workerFile = 'public/test-video-worker.js';
const browser = await chromium.launch({ executablePath: browserExecutable(), headless: true });
try {
  if (!process.env.TINK_JAR) throw Error('Set TINK_JAR');
  const fixture = join(folder, 'fixture.mp4');
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=60', '-t', '2', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '18', '-movflags', '+faststart', fixture]);
  const source = await readFile(fixture);
  const key = Buffer.from(Array.from({ length: 32 }, (_, i) => i));
  await writeFile(join(folder, 'key.bin'), key); await writeFile(join(folder, 'plain.bin'), source);
  execFileSync('java', ['-cp', process.env.TINK_JAR, 'tests/MediaFixture.java', folder, 'seal']);
  const cipher = await readFile(join(folder, 'java.bin'));
  const worker = await build({ stdin: { contents: `import {relayVideoRange} from './src/swVideo.ts'; self.addEventListener('install',e=>e.waitUntil(self.skipWaiting())); self.addEventListener('activate',e=>e.waitUntil(self.clients.claim())); self.addEventListener('message',e=>{if(e.data?.type==='rinowa-video-capabilities')e.ports[0].postMessage({videoRange:1});}); self.addEventListener('fetch',e=>{const m=/\\/_media\\/([a-f0-9]{32})\\.mp4$/.exec(new URL(e.request.url).pathname);if(m)e.respondWith(relayVideoRange(e,self,m[1]));});`, resolveDir: process.cwd() }, bundle: true, write: false, format: 'iife' });
  await writeFile(workerFile, worker.outputFiles[0].text);
  const context = await browser.newContext(); const page = await context.newPage();
  let requested = 0, requests = 0, tamper = false;
  await context.route('**/src/main.tsx', route => route.fulfill({ contentType: 'application/javascript', body: '' }));
  await context.route('**/src/firebase.ts', route => route.fulfill({ contentType: 'application/javascript', body: `export const auth={currentUser:{uid:'synthetic',getIdToken:async()=> 'synthetic-token'}};window.syntheticAuth=auth;export const db={};` }));
  await context.route('**/src/attestation.ts', route => route.fulfill({ contentType: 'application/javascript', body: 'export const appCheckHeaders=async()=>({});' }));
  await context.route('**/src/videoStream.ts', async route => {
    const response = await route.fetch(); const body = (await response.text()).replace(/import\s*\{\s*onAuthStateChanged\s*\}\s*from\s*[^;]+;/, 'const onAuthStateChanged=(_auth, callback)=>{window.syntheticAuthChange=callback;return()=>{}};');
    await route.fulfill({ response, body });
  });
  await context.route('**/media_get.php?*', route => {
    assert.equal(route.request().headers().authorization, 'Bearer synthetic-token');
    const match = /^bytes=(\d+)-(\d+)$/.exec(route.request().headers().range || ''); assert.ok(match);
    const start = Number(match[1]), end = Number(match[2]); assert.ok(end - start < 1048576);
    const body = Buffer.from(cipher.subarray(start, end + 1)); if (tamper && start > 0) body[body.length - 1] ^= 1;
    requested += body.length; requests++;
    return route.fulfill({ status: 206, headers: { 'Content-Range': `bytes ${start}-${end}/${cipher.length}`, 'Content-Length': String(body.length), 'Content-Type': 'application/octet-stream' }, body });
  });
  await page.goto('http://127.0.0.1:5173/rinowa/app/');
  await page.evaluate(async () => { await navigator.serviceWorker.register('/rinowa/app/test-video-worker.js', { scope: '/rinowa/app/' }); await navigator.serviceWorker.ready; if (!navigator.serviceWorker.controller) await new Promise(resolve => navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true })); });
  const url = await page.evaluate(async k => { const { openVideoStream } = await import('/rinowa/app/src/videoStream.ts'); window.stream = await openVideoStream('a'.repeat(64), k); return window.stream.url; }, key.toString('base64'));
  const first = await page.evaluate(async url => { const response = await fetch(url, { headers: { Range: 'bytes=0-99' } }); return { status: response.status, bytes: [...new Uint8Array(await response.arrayBuffer())], range: response.headers.get('Content-Range') }; }, url);
  assert.equal(first.status, 206); assert.deepEqual(Buffer.from(first.bytes), source.subarray(0, 100)); assert.equal(first.range, `bytes 0-99/${source.length}`);
  assert.ok(requested < cipher.length / 2); assert.equal(requests, 2);
  const tail = await page.evaluate(async url => { const response = await fetch(url, { headers: { Range: 'bytes=-100' } }); return [...new Uint8Array(await response.arrayBuffer())]; }, url);
  assert.deepEqual(Buffer.from(tail), source.subarray(-100));
  assert.equal(await page.evaluate(async url => (await fetch(url, { headers: { Range: 'bytes=999999999-' } })).status, url), 416);
  const dimensions = await page.evaluate(async url => {
    const video = document.createElement('video'); video.muted = true; video.playsInline = true; video.src = url; document.body.append(video);
    await Promise.race([new Promise((resolve, reject) => { video.onloadeddata = resolve; video.onerror = () => reject(Error('Playback failed')); }), new Promise((_, reject) => setTimeout(() => reject(Error('Playback timeout')), 15000))]);
    await video.play(); const result = [video.videoWidth, video.videoHeight]; video.removeAttribute('src'); video.load(); video.remove(); return result;
  }, url);
  assert.deepEqual(dimensions, [1920, 1080]);
  const other = await context.newPage(); await other.goto('http://127.0.0.1:5173/rinowa/app/');
  await other.evaluate(() => import('/rinowa/app/src/videoStream.ts'));
  assert.equal(await other.evaluate(async url => (await fetch(url)).status, url), 404);
  await page.evaluate(() => window.stream.close());
  assert.equal(await page.evaluate(async url => (await fetch(url)).status, url), 404);
  tamper = true;
  const rejected = await page.evaluate(async k => {
    const { openVideoStream } = await import('/rinowa/app/src/videoStream.ts'); const stream = await openVideoStream('a'.repeat(64), k);
    try { await (await fetch(stream.url, { headers: { Range: 'bytes=0-99' } })).arrayBuffer(); return false; } catch { return true; } finally { stream.close(); }
  }, key.toString('base64'));
  assert.equal(rejected, true);
  console.log('PASS video streaming: Android Tink ciphertext, bounded Range reads, tail seeking, MP4 playback, 416, cross-tab denial, close revocation and tampering rejection.');
} finally { await browser.close(); await rm(workerFile, { force: true }); await rm(folder, { recursive: true }); }
