import { testOutput } from './testFiles.mjs';
import { browserExecutable } from './browser.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { readFile, writeFile, mkdir } from 'node:fs/promises';

const folder = testOutput(import.meta.url);
await mkdir(folder, { recursive: true });
const fixtures = JSON.parse(await readFile('../research/wire/cloud-fixtures.json', 'utf8'));
const browser = await chromium.launch({ executablePath: browserExecutable(), headless: true });
try {
  const page = await browser.newPage();
  await page.goto('http://127.0.0.1:5173/rinowa/app/icon.svg');
  const result = await page.evaluate(async fixtures => (await import('/rinowa/app/tests/yosegi-fixture.ts')).makeWebPackets(fixtures), fixtures);
  await writeFile(`${folder}/web-packets.json`, JSON.stringify(result));
  await writeFile(`${folder}/web-metrics.json`, JSON.stringify(result.rows.map(({name, format, plainBytes, cipherBytes}) => ({name, format, plainBytes, cipherBytes})), null, 2));
  const rejected = await page.evaluate(async () => {
    const { normaliseCloudPayload, sealCloudPayload } = await import('/rinowa/app/src/cloudPayloadCodec.ts');
    for (const d of ['', '@@@', 'A'.repeat(90000)]) { let refused = false; try { normaliseCloudPayload(JSON.stringify({ t:'yosegi-v1', d })); } catch { refused = true; } if (!refused) return false; }
    assertFallback: for (const content of [{ t:'call', v:false, o:'completed', sec:5 }, { t:'image', id:'fixture', k:'key' }]) {
      if (sealCloudPayload(content, 'ABCDEFGHIJKLMNOPQRST', 'ABCDEFGHIJKLMNOPQRSTUVWXYZab', 10, true) !== JSON.stringify(content)) return false;
    }
    return true;
  });
  assert.equal(rejected, true);
  console.log('PASS browser frozen reference vectors, actual Megolm payload measurements, legacy/default JSON, invalid-frame rejection and media/call JSON fallback.');
  if (process.env.READ_NATIVE === '1') {
    const packet = JSON.parse(await readFile(`${folder}/native-packets.json`, 'utf8'));
    const metrics = await page.evaluate(async packet => (await import('/rinowa/app/tests/yosegi-fixture.ts')).readNativePackets(packet), packet);
    await writeFile(`${folder}/native-metrics.json`, JSON.stringify(metrics, null, 2));
    assert.equal(metrics.length, fixtures.length * 2);
    console.log('PASS Android native SDK → browser SDK: both formats, Japanese/emoji/text/sticker/reply.');
  }
} finally { await browser.close(); }
