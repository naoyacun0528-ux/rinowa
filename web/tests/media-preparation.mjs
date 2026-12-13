import { testOutput } from './testFiles.mjs';
import { browserExecutable } from './browser.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';

const base = process.env.TEST_URL || 'http://127.0.0.1:5173/rinowa/app/';
if (!['localhost', '127.0.0.1'].includes(new URL(base).hostname)) throw new Error('Use a local development server.');
const output = resolve(testOutput(import.meta.url));
await mkdir(output, { recursive: true });
const landscape = resolve(output, 'input-landscape.mp4'), rotated = resolve(output, 'input-rotated.mov'), small = resolve(output, 'input-small.mp4');
const encode = (path, size, audio) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `testsrc2=size=${size}:rate=60`, ...(audio ? ['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000'] : []), '-t', '2', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '18', ...(audio ? ['-c:a', 'aac'] : []), '-metadata', 'location=+35.0000+139.0000/', '-metadata', 'title=Private source title', path]);
encode(landscape, '1920x1080', true); encode(small, '640x360', false);
execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-display_rotation', '90', '-i', landscape, '-c', 'copy', rotated]);
const browser = await chromium.launch({ executablePath: browserExecutable(), headless: true });
const report = [];
try {
  const page = await browser.newPage(); await page.goto(base);
  const photos = await page.evaluate(async () => {
    const { imageBytes } = await import('/rinowa/app/src/media.ts');
    const canvas = document.createElement('canvas'); canvas.width = 4096; canvas.height = 3072;
    const context = canvas.getContext('2d'), pixels = context.createImageData(canvas.width, canvas.height);
    let seed = 42;
    for (let i = 0; i < pixels.data.length; i += 4) { seed = (Math.imul(seed, 1664525) + 1013904223) | 0; pixels.data[i] = seed & 255; pixels.data[i + 1] = (seed >>> 8) & 255; pixels.data[i + 2] = (seed >>> 16) & 255; pixels.data[i + 3] = 255; }
    context.putImageData(pixels, 0, 0);
    const input = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    const full = await imageBytes(input), thumb = await imageBytes(input, 32, .7, 6144, .2);
    canvas.width = 16; canvas.height = 16;
    const transparent = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    const flattened = await imageBytes(transparent);
    const bitmap = await createImageBitmap(new Blob([flattened.bytes])); context.drawImage(bitmap, 0, 0); bitmap.close();
    return { source: input.size, full: { size: full.bytes.length, w: full.w, h: full.h }, thumb: { size: thumb.bytes.length, w: thumb.w, h: thumb.h }, transparentPixel: [...context.getImageData(0, 0, 1, 1).data] };
  });
  assert.ok(photos.full.size <= 614400); assert.ok(Math.max(photos.full.w, photos.full.h) <= 2048);
  assert.ok(Math.abs(photos.full.w / photos.full.h - 4 / 3) < .005);
  assert.ok(photos.thumb.size <= 6144); assert.equal(Math.max(photos.thumb.w, photos.thumb.h), 32);
  assert.deepEqual(photos.transparentPixel, [255, 255, 255, 255]);
  report.push({ photo: photos }); console.log('PASS: detailed photo ≤600KB / 2048px, thumbnail ≤6KB / 32px, transparency flattened.');
  for (const [name, path, expected, hasAudio] of [['landscape', landscape, [1280, 720], true], ['rotated', rotated, [720, 1280], true], ['small', small, [640, 360], false]]) {
    const bytes = await readFile(path);
    const result = await page.evaluate(async ({ value, name }) => {
      const { prepareVideo } = await import('/rinowa/app/src/video.ts');
      const { base64 } = await import('/rinowa/app/src/media.ts');
      const source = new File([Uint8Array.from(atob(value), c => c.charCodeAt(0))], name, { type: 'video/mp4' });
      const progress = [];
      const video = await prepareVideo(source, p => progress.push(p));
      return { bytes: base64(video.bytes), w: video.w, h: video.h, ms: video.ms, progress };
    }, { value: bytes.toString('base64'), name: path });
    const encoded = resolve(output, `${name}-720p.mp4`); await writeFile(encoded, Buffer.from(result.bytes, 'base64'));
    const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', encoded], { encoding: 'utf8' }));
    const video = probe.streams.find(s => s.codec_type === 'video'), audio = probe.streams.find(s => s.codec_type === 'audio');
    assert.deepEqual([video.width, video.height], expected); assert.deepEqual([result.w, result.h], expected);
    assert.equal(video.codec_name, 'h264'); assert.equal(video.avg_frame_rate, '30/1');
    assert.equal(!!audio, hasAudio); if (hasAudio) assert.equal(audio.codec_name, 'aac');
    assert.ok(result.ms >= 1900 && result.ms <= 2200); assert.equal(result.progress.at(-1), 100);
    assert.ok(!JSON.stringify(probe).includes('Private source title')); assert.ok(!JSON.stringify(probe.format.tags).includes('location'));
    assert.ok(!video.side_data_list?.some(data => data.rotation));
    report.push({ video: name, sourceBytes: bytes.length, encodedBytes: Buffer.from(result.bytes, 'base64').length, dimensions: expected, audio: hasAudio, durationMs: result.ms });
    console.log(`PASS: ${name}, ${expected.join('×')}, H.264/30fps${hasAudio ? ' + AAC' : ''}, no source location/title/rotation tags.`);
  }
  const cancel = await page.evaluate(async value => {
    const { prepareVideo } = await import('/rinowa/app/src/video.ts');
    const controller = new AbortController();
    try { await prepareVideo(new File([Uint8Array.from(atob(value), c => c.charCodeAt(0))], 'cancel.mp4'), p => { if (p > 0) controller.abort(); }, controller.signal); return false; }
    catch { return controller.signal.aborted; }
  }, (await readFile(landscape)).toString('base64'));
  assert.equal(cancel, true); console.log('PASS: cancellation interrupts conversion.');
  await writeFile(resolve(output, 'media-results.json'), JSON.stringify(report, null, 2));
} finally { await browser.close(); }
