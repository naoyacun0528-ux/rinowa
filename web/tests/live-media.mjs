import { videoFixture } from './testFiles.mjs';
import { browserExecutable } from './browser.mjs';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { chromium } from 'playwright-core';

// 匿名のブラウザで手元の変換だけを行う。メディアのサーバーには何も送らない。
const base = 'https://echo.nextlab.blog/rinowa/app/';
const bundle = (await readdir('dist/assets')).find(name => /^video-[\w-]+\.js$/.test(name));
assert.ok(bundle);
assert.equal((await fetch(`${base}assets/${bundle}`)).status, 200);
const browser = await chromium.launch({ executablePath: browserExecutable(), headless: true });
try {
  const page = await browser.newPage(), uploads = [];
  page.on('request', request => { if (request.method() === 'POST' && request.url().includes('/media.php')) uploads.push(request.url()); });
  await page.goto(base);
  const result = await page.evaluate(async ({ url, source }) => {
    const module = await import(url);
    const prepare = module.prepareVideo || Object.values(module).find(value => value && typeof value.prepareVideo === 'function')?.prepareVideo;
    if (!prepare) throw new Error('The deployed video preparation export is missing.');
    const file = new File([Uint8Array.from(atob(source), c => c.charCodeAt(0))], 'rotation.mov', { type: 'video/quicktime' });
    const output = await prepare(file, () => {});
    const blob = new Blob([output.bytes], { type: 'video/mp4' }), video = document.createElement('video');
    video.src = URL.createObjectURL(blob); video.muted = true; video.playsInline = true;
    await new Promise((resolve, reject) => { video.onloadeddata = resolve; video.onerror = reject; });
    const metadata = { w: video.videoWidth, h: video.videoHeight, ms: output.ms, bytes: output.bytes.length };
    URL.revokeObjectURL(video.src); return metadata;
  }, { url: `${base}assets/${bundle}`, source: (await readFile(videoFixture())).toString('base64') });
  assert.deepEqual([result.w, result.h], [720, 1280]); assert.ok(result.bytes > 0); assert.ok(result.ms >= 1900 && result.ms <= 2200);
  assert.deepEqual(uploads, []);
  console.log('PASS: deployed production bundle converts a rotated MOV to 720×1280 MP4 locally; no uploads.');
} finally { await browser.close(); }
