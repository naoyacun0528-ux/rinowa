import { browserExecutable } from './browser.mjs';
import assert from 'node:assert/strict';
import { pbkdf2Sync, createDecipheriv, createCipheriv, randomBytes } from 'node:crypto';
import { chromium } from 'playwright-core';
const browser = await chromium.launch({ executablePath: browserExecutable(), headless: true });
try {
  const page = await browser.newPage(); await page.goto('http://127.0.0.1:5173/rinowa/app/');
  const secret = 'local-test-長い合言葉', text = 'backup-相互確認';
  const sealed = Buffer.from(await page.evaluate(async ({ secret, text }) => {
    const { sealBackup } = await import('/rinowa/app/src/backup.ts');
    const { base64 } = await import('/rinowa/app/src/media.ts');
    return base64(await sealBackup(text, secret));
  }, { secret, text }), 'base64');
  assert.equal(sealed.subarray(0, 8).toString('hex'), '4c4f57414e424b01');
  const key = pbkdf2Sync(secret, sealed.subarray(12, 28), sealed.readUInt32BE(8), 32, 'sha256');
  const decipher = createDecipheriv('aes-256-gcm', key, sealed.subarray(28, 40)); decipher.setAAD(sealed.subarray(0, 40)); decipher.setAuthTag(sealed.subarray(-16));
  assert.equal(Buffer.concat([decipher.update(sealed.subarray(40, -16)), decipher.final()]).toString('utf8'), text);
  const header = Buffer.alloc(44); header.set(Buffer.from('LOWANBK')); header[7] = 1; header.writeUInt32BE(600000, 8); header.set(randomBytes(28), 12);
  const cipher = createCipheriv('aes-256-gcm', pbkdf2Sync(secret, header.subarray(12, 28), 600000, 32, 'sha256'), header.subarray(28)); cipher.setAAD(header);
  const fixture = Buffer.concat([header, cipher.update(text, 'utf8'), cipher.final(), cipher.getAuthTag()]);
  const opened = await page.evaluate(async ({ encoded, secret }) => {
    const { openBackup } = await import('/rinowa/app/src/backup.ts');
    const { unbase64 } = await import('/rinowa/app/src/media.ts');
    const bytes = unbase64(encoded), text = await openBackup(bytes, secret);
    let wrong = false, corrupted = false;
    try { await openBackup(bytes, 'wrong-secret'); } catch { wrong = true; }
    bytes[bytes.length - 1] ^= 1;
    try { await openBackup(bytes, secret); } catch { corrupted = true; }
    return { text, wrong, corrupted };
  }, { encoded: fixture.toString('base64'), secret });
  assert.deepEqual(opened, { text, wrong: true, corrupted: true });
  console.log('PASS: LOWANBK v1 interoperability, wrong passphrase and tampering rejection.');
} finally { await browser.close(); }
