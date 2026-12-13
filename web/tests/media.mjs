import { browserExecutable } from './browser.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
if (!process.env.TINK_JAR) throw new Error('Set TINK_JAR to the Android Tink dependency.');
const browser = await chromium.launch({ executablePath: browserExecutable(), headless: true });
const folder = await mkdtemp(join(tmpdir(), 'rinowa-media-'));
try {
  const page = await browser.newPage(); await page.goto('http://127.0.0.1:5173/rinowa/app/');
  for (const length of [0, 1, 1048520, 1048521, 2097104, 2097105]) {
    const key = Buffer.from(Array.from({ length: 32 }, (_, i) => i));
    const plain = Buffer.from(Array.from({ length }, (_, i) => i % 251));
    await writeFile(join(folder, 'key.bin'), key); await writeFile(join(folder, 'plain.bin'), plain);
    execFileSync('java', ['-cp', process.env.TINK_JAR, 'tests/MediaFixture.java', folder, 'seal']);
    const java = await readFile(join(folder, 'java.bin'));
    const result = await page.evaluate(async ({ ciphertext, length }) => {
      const media = await import('/rinowa/app/src/media.ts');
      const key = Uint8Array.from({ length: 32 }, (_, i) => i);
      const bytes = Uint8Array.from(atob(ciphertext), c => c.charCodeAt(0));
      const opened = await media.openMedia(bytes, key);
      const plain = Uint8Array.from({ length }, (_, i) => i % 251);
      const sealed = await media.sealMedia(plain, key);
      const fetched = [];
      const range = await media.mediaRangeReader(bytes.slice(0, 40), bytes.length, key, async (start, end) => { fetched.push([start, end]); return bytes.slice(start, end + 1); });
      if (range.length !== length) throw Error('Incorrect plaintext range length');
      for (const [start, end] of length ? [[0, Math.min(length - 1, 100)], [Math.max(0, length - 100), length - 1], [Math.max(0, Math.min(length - 1, 1048510)), Math.min(length - 1, 1048540)]] : []) {
        const result = []; for await (const part of range.read(start, end, new AbortController().signal)) result.push(...part);
        if (result.length !== end - start + 1 || result.some((b, i) => b !== (start + i) % 251)) throw Error('Incorrect authenticated range bytes');
      }
      if (fetched.some(([start, end]) => end - start + 1 > 1048576)) throw Error('Range fetched more than one segment');
      range.clear();
      let rejected = false; bytes[bytes.length - 1] ^= 1;
      try { await media.openMedia(bytes, key); } catch { rejected = true; }
      return { equal: opened.length === length && opened.every((b, i) => b === i % 251), sealed: media.base64(sealed), rejected };
    }, { ciphertext: java.toString('base64'), length });
    assert.equal(result.equal, true); assert.equal(result.rejected, true);
    await writeFile(join(folder, 'web.bin'), Buffer.from(result.sealed, 'base64'));
    execFileSync('java', ['-cp', process.env.TINK_JAR, 'tests/MediaFixture.java', folder, 'open']);
    assert.deepEqual(await readFile(join(folder, 'opened.bin')), plain);
    console.log(`PASS: Android Tink ↔ WebCrypto, ${length} bytes, tampering rejected.`);
  }
} finally { await browser.close(); await rm(folder, { recursive: true }); }
